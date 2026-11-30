import { dbQuery } from "../db/client";
import { scaleDelayMs } from "../config/runtime";
import { type PersonaRow, type TimeSlot } from "../personas/metadata";
import {
  selectBotPostCommenters,
  selectUserPostCommenters,
  type SimpleEdge,
} from "./engagement-rules";
import { getCampusClockSnapshot } from "../time/campus-clock";

export interface PersonaWithState extends PersonaRow {
  user_affinity: number;
  user_trust: number;
  user_romantic_tension: number;
  user_mood: string;
  user_stage: string;
  persona_follows_back: boolean;
}

export interface ReplyEdgeCandidate {
  responder_id: string;
  relation_type: string;
  affinity: number;
  friction: number;
  shared_lore: string;
}

/**
 * Realistic engagement calculation:
 * - New user with 0 followers starts at 0 likes & a handful of campus Explore views (NO fake instant likes!).
 * - Existing campus personas have realistic campus follower engagement.
 */
export async function computeInitialPostEngagement(
  userId: string,
  postBody: string,
  isUserPost = true
): Promise<{ likesCount: number; viewsCount: number }> {
  if (!isUserPost) {
    const likes = 14 + Math.floor(Math.random() * 44);
    const views = likes * (4 + Math.floor(Math.random() * 4)) + Math.floor(Math.random() * 35);
    return { likesCount: likes, viewsCount: views };
  }

  const states = await dbQuery<{
    affinity: number;
    persona_follows_back: boolean;
    triggers: { positive?: string[] };
  }>(
    `SELECT ups.affinity, ups.persona_follows_back, p.triggers
     FROM user_persona_state ups
     JOIN personas p ON p.id = ups.persona_id
     WHERE ups.user_id = $1`,
    [userId]
  );

  const lower = postBody.toLowerCase();
  let followers = 0;
  let likes = 0;
  let views = 1;

  for (const row of states.rows) {
    if (row.persona_follows_back) followers += 1;
    const pos = Array.isArray(row.triggers?.positive) ? row.triggers.positive : [];
    const hit = pos.some((t) => lower.includes(t.toLowerCase()));
    if (row.persona_follows_back || row.affinity >= 25 || hit) views += 2;
    if ((row.persona_follows_back && row.affinity >= 35) || (row.affinity >= 45 && hit)) {
      likes += 1;
    }
  }

  if (followers === 0) {
    return { likesCount: 0, viewsCount: Math.max(2, views) };
  }

  return {
    likesCount: likes,
    viewsCount: Math.max(views + followers * 3, likes + 4),
  };
}

/**
 * Selects commenters realistically:
 * - Tagged personas (@handle / @id / @name) ALWAYS respond.
 * - On user posts, untagged personas decide based on random mood + relationship + topic triggers
 *   compared against their own personality threshold ("régua") — so not everyone responds!
 * - On bot posts, tagged personas + 1-3 graph friends/rivals comment so new posts always have AI discussion.
 */
export async function selectInitialCommenters(
  userId: string,
  postBody: string,
  currentSlot: TimeSlot,
  options?: { isUserPost?: boolean; authorPersonaId?: string | null; audience?: string }
): Promise<PersonaWithState[]> {
  const isUserPost = options?.isUserPost !== false;
  const audience = options?.audience || "campus";

  const [res, userClockRes] = await Promise.all([
    dbQuery<PersonaWithState & { is_close_friend?: boolean; is_rival?: boolean }>(
      `SELECT
         p.*,
         ups.affinity AS user_affinity,
         ups.trust AS user_trust,
         ups.romantic_tension AS user_romantic_tension,
         ups.current_mood AS user_mood,
         ups.relationship_stage AS user_stage,
         ups.persona_follows_back,
         ups.is_close_friend,
         ups.is_rival
       FROM personas p
       JOIN user_persona_state ups ON ups.persona_id = p.id
       WHERE ups.user_id = $1
         AND p.is_active = TRUE`,
      [userId]
    ),
    dbQuery<{ clock_offset_minutes: number; current_day: number }>(
      "SELECT clock_offset_minutes, current_day FROM users WHERE id = $1",
      [userId]
    ),
  ]);

  const all = res.rows;
  if (all.length === 0) return [];

  const clockRow = userClockRes.rows[0];
  const clock = getCampusClockSnapshot(
    clockRow?.clock_offset_minutes ?? 0,
    clockRow?.current_day ?? 1
  );

  if (isUserPost) {
    const picked = selectUserPostCommenters({
      postText: postBody,
      personas: all,
      getState: (pid) => {
        const found = all.find((x) => x.id === pid);
        if (!found) return null;
        return {
          affinity: found.user_affinity,
          trust: found.user_trust,
          romantic_tension: found.user_romantic_tension,
          current_mood: found.user_mood,
          relationship_stage: found.user_stage,
          persona_follows_back: found.persona_follows_back,
          is_close_friend: found.is_close_friend,
          is_rival: found.is_rival,
        };
      },
      clockHour: clock.hour,
      clockSlot: clock.slot,
      audience,
      maxUntagged: 5,
    });
    return picked.map((x) => x.persona);
  }

  // Bot post: mandatory @mentions + 1-3 graph friends/rivals
  const author = all.find((p) => p.id === options?.authorPersonaId);
  if (!author) return [];

  const edgesRes = await dbQuery<SimpleEdge>(
    `SELECT source_id, target_id, relation_type, affinity, friction, shared_lore
     FROM persona_edges
     WHERE source_id = $1 OR target_id = $1`,
    [author.id]
  );

  const picked = selectBotPostCommenters({
    postText: postBody,
    author,
    personas: all,
    edges: edgesRes.rows,
    clockHour: clock.hour,
    clockSlot: clock.slot,
  });
  return picked.map((x) => x.persona);
}

export async function findReplyCandidatesForCommenter(
  commenterId: string,
  excludeIds: string[] = []
): Promise<ReplyEdgeCandidate[]> {
  const incoming = await dbQuery<ReplyEdgeCandidate>(
    `SELECT
       source_id AS responder_id,
       relation_type,
       affinity,
       friction,
       shared_lore
     FROM persona_edges
     WHERE target_id = $1
       AND (friction > 0.65 OR affinity > 75)
     ORDER BY friction DESC, affinity DESC`,
    [commenterId]
  );

  const outgoing = await dbQuery<ReplyEdgeCandidate>(
    `SELECT
       target_id AS responder_id,
       relation_type,
       affinity,
       friction,
       shared_lore
     FROM persona_edges
     WHERE source_id = $1
       AND (friction > 0.65 OR affinity > 75)
     ORDER BY friction DESC, affinity DESC`,
    [commenterId]
  );

  const seen = new Set<string>([commenterId, ...excludeIds]);
  const combined: ReplyEdgeCandidate[] = [];

  for (const row of [...incoming.rows, ...outgoing.rows]) {
    if (!seen.has(row.responder_id)) {
      seen.add(row.responder_id);
      combined.push(row);
    }
  }

  return combined.sort((a, b) => {
    const aFight = a.friction > 0.65 ? 1 : 0;
    const bFight = b.friction > 0.65 ? 1 : 0;
    if (aFight !== bFight) return bFight - aFight;
    return b.friction - a.friction || b.affinity - a.affinity;
  });
}

export async function scheduleFeedCascadeJobs(params: {
  userId: string;
  postId: string;
  postBody: string;
  imageCaption?: string | null;
  currentSlot: TimeSlot;
  isUserPost?: boolean;
  authorPersonaId?: string | null;
  audience?: string;
  extraDramaCommenter?: { personaId: string; reason: string } | null;
}): Promise<{
  scheduledCommenters: string[];
  plannedReplies: Array<{ parent: string; responder: string; relation: string }>;
}> {
  const commenters = await selectInitialCommenters(
    params.userId,
    `${params.postBody} ${params.imageCaption ?? ""}`,
    params.currentSlot,
    {
      isUserPost: params.isUserPost,
      authorPersonaId: params.authorPersonaId,
      audience: params.audience,
    }
  );

  const commenterIds = commenters.map((c) => c.id);
  const plannedReplies: Array<{ parent: string; responder: string; relation: string }> = [];
  let replyQuota = commenters.length >= 3 ? 2 : 1;

  for (let i = 0; i < commenters.length; i++) {
    const p = commenters[i];
    const [minSec, maxSec] = p.typing_style?.delay_sec_range || [14, 55];
    const literalMs = (minSec + Math.random() * Math.max(8, maxSec - minSec)) * 1000;
    const delayMs = scaleDelayMs(literalMs + i * 9000, i === 0 ? 4500 : 8000);

    let replyPlan: ReplyEdgeCandidate | null = null;
    if (replyQuota > 0) {
      const candidates = await findReplyCandidatesForCommenter(p.id, [
        ...plannedReplies.map((r) => r.responder),
        ...(params.authorPersonaId ? [params.authorPersonaId] : []),
      ]);
      if (candidates[0]) {
        replyPlan = candidates[0];
        replyQuota--;
        plannedReplies.push({
          parent: p.id,
          responder: candidates[0].responder_id,
          relation: candidates[0].relation_type,
        });
      }
    }

    const runAt = new Date(Date.now() + delayMs);
    await dbQuery(
      `INSERT INTO scheduled_jobs (user_id, job_type, payload, run_at, status)
       VALUES ($1, 'feed_comment', $2::jsonb, $3, 'pending')`,
      [
        params.userId,
        JSON.stringify({
          post_id: params.postId,
          persona_id: p.id,
          reply_plan: replyPlan,
        }),
        runAt.toISOString(),
      ]
    );
  }

  if (params.extraDramaCommenter && !commenterIds.includes(params.extraDramaCommenter.personaId)) {
    const runAt = new Date(Date.now() + scaleDelayMs(25000, 3500));
    await dbQuery(
      `INSERT INTO scheduled_jobs (user_id, job_type, payload, run_at, status)
       VALUES ($1, 'feed_comment', $2::jsonb, $3, 'pending')`,
      [
        params.userId,
        JSON.stringify({
          post_id: params.postId,
          persona_id: params.extraDramaCommenter.personaId,
          extra_context: params.extraDramaCommenter.reason,
          reply_plan: null,
        }),
        runAt.toISOString(),
      ]
    );
    commenterIds.push(params.extraDramaCommenter.personaId);
  }

  return { scheduledCommenters: commenterIds, plannedReplies };
}
