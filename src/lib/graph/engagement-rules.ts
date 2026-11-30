import { isPersonaOnline, type PersonaRow, type TimeSlot } from "@/lib/personas/metadata";

export interface PersonaRelationInput {
  affinity: number;
  trust: number;
  romantic_tension: number;
  current_mood: string;
  relationship_stage: string;
  persona_follows_back?: boolean;
  is_close_friend?: boolean;
  is_rival?: boolean;
}

export interface SimpleEdge {
  source_id: string;
  target_id: string;
  relation_type: string;
  affinity: number;
  friction: number;
  shared_lore: string;
}

/**
 * Detects any personas explicitly tagged/marked with @ in a post or comment
 * (matches @handle, @id, or @firstName case-insensitively).
 * Tagged personas are ALWAYS obligated to respond.
 */
export function detectTaggedPersonas<T extends Pick<PersonaRow, "id" | "handle" | "display_name">>(
  text: string,
  personas: T[],
  excludeId?: string | null
): T[] {
  if (!text || !text.includes("@")) return [];
  const rawTokens = text.match(/@[a-zA-Z0-9._]+/g) || [];
  if (rawTokens.length === 0) return [];
  const normalized = new Set(rawTokens.map((t) => t.toLowerCase().replace(/[.,!?;:]+$/, "")));

  const hits: T[] = [];
  for (const p of personas) {
    if (excludeId && p.id === excludeId) continue;
    const handleFull = p.handle.toLowerCase();
    const handleWithAt = handleFull.startsWith("@") ? handleFull : `@${handleFull}`;
    const idWithAt = `@${p.id.toLowerCase()}`;
    const firstName = p.display_name.replace(/'[^']*'/g, "").trim().split(/\s+/)[0]?.toLowerCase() || "";
    const firstWithAt = firstName ? `@${firstName}` : "";

    if (
      normalized.has(handleWithAt) ||
      normalized.has(idWithAt) ||
      (firstWithAt && normalized.has(firstWithAt))
    ) {
      hits.push(p);
    }
  }
  return hits;
}

/**
 * Individual personality response threshold ("régua") for deciding whether a persona
 * comments on a user's post when NOT explicitly tagged.
 * Lower = extroverted/chatty/quick to chime in. Higher = guarded/selective/aloof.
 */
const PERSONALITY_COMMENT_BAR: Record<string, number> = {
  // Social butterflies & chatty archetypes (low bar)
  chloe: 34,
  brody: 35,
  lauren: 38,
  matty: 39,
  bella: 40,
  parker: 40,
  nina: 42,
  // Balanced / chill (medium bar)
  leo: 48,
  mel: 50,
  gabe: 52,
  trey: 52,
  theo: 55,
  lucas: 56,
  // Selective / guarded / high-bar personalities
  claire: 63,
  maya: 65,
  camila: 66,
  helena: 68,
  jade: 70,
  ezra: 72,
  victor: 74,
  sofia: 75,
  cole: 78,
};

export function getPersonaCommentThreshold(persona: Pick<PersonaRow, "id" | "typing_style" | "gossip_propensity">): number {
  if (PERSONALITY_COMMENT_BAR[persona.id] !== undefined) {
    return PERSONALITY_COMMENT_BAR[persona.id];
  }
  const bubbles = persona.typing_style?.avg_bubbles ?? 2;
  const gossip = persona.gossip_propensity ?? 0.5;
  return Math.round(62 - bubbles * 4 - gossip * 10);
}

/**
 * Evaluates which personas comment on a USER's post:
 * 1. Anyone tagged with @handle / @id / @name is 100% OBLIGATED to respond.
 * 2. Everyone else rolls a random mood + relationship + topic trigger + awake score
 *    against their own personality threshold ("régua"). Not everyone responds — and
 *    sometimes 0 untagged people respond if the mood/relationship isn't there!
 */
export function selectUserPostCommenters<T extends PersonaRow>(params: {
  postText: string;
  personas: T[];
  getState: (personaId: string) => PersonaRelationInput | null | undefined;
  clockHour: number;
  clockSlot: TimeSlot;
  audience?: string;
  maxUntagged?: number;
}): Array<{ persona: T; mandatory: boolean; reason: string; score: number }> {
  const { postText, personas, getState, clockHour, clockSlot, audience = "campus", maxUntagged = 5 } = params;
  const lower = postText.toLowerCase();

  const eligible =
    audience === "close_friends"
      ? personas.filter((p) => Boolean(getState(p.id)?.is_close_friend))
      : personas;

  // 1. Mandatory tagged personas (always included regardless of mood/bar/audience if mentioned)
  const tagged = detectTaggedPersonas(postText, personas);
  const taggedIds = new Set(tagged.map((p) => p.id));
  const result: Array<{ persona: T; mandatory: boolean; reason: string; score: number }> = tagged.map(
    (p) => ({
      persona: p,
      mandatory: true,
      reason: "tagged",
      score: 999,
    })
  );

  // 2. Personality-gated + random-mood + relationship evaluation for untagged personas
  const candidates: Array<{ persona: T; mandatory: boolean; reason: string; score: number }> = [];

  for (const p of eligible) {
    if (taggedIds.has(p.id)) continue;
    const st = getState(p.id);
    const affinity = st?.affinity ?? 0;
    const romantic = st?.romantic_tension ?? 0;
    const followsBack = Boolean(st?.persona_follows_back);
    const closeFriend = Boolean(st?.is_close_friend);
    const isRival = Boolean(st?.is_rival) || st?.relationship_stage === "rival";
    const mood = st?.current_mood || "chill";

    // Relationship contribution
    let relationScore =
      affinity * 0.48 +
      romantic * 0.25 +
      (followsBack ? 16 : 0) +
      (closeFriend ? 10 : 0) +
      (isRival ? 20 : 0);

    // Topic triggers (persona cares about what the post is about)
    const posTriggers = p.triggers?.positive || [];
    const negTriggers = p.triggers?.negative || [];
    let triggerHits = 0;
    for (const t of posTriggers) if (lower.includes(t.toLowerCase())) triggerHits += 1;
    for (const t of negTriggers) if (lower.includes(t.toLowerCase())) triggerHits += 1;
    relationScore += Math.min(24, triggerHits * 12);

    // Random mood roll (different every post!) + current emotional state modifier
    const randomMoodRoll = Math.random() * 34;
    const moodModifier =
      mood === "hyped" || mood === "flirty" || mood === "amused"
        ? 10
        : mood === "chill"
          ? 4
          : mood === "annoyed" || mood === "jealous"
            ? Math.random() < 0.55
              ? 12 // feels like throwing shade
              : -12 // feels like ignoring you
            : -6; // suspicious

    // Clock fidelity: awake personas are much more likely to see & reply
    const awake = isPersonaOnline(p.activity_schedule, clockSlot, clockHour);
    const onlineModifier = awake ? 8 : -16;

    const totalScore = relationScore + randomMoodRoll + moodModifier + onlineModifier;
    const bar = getPersonaCommentThreshold(p);

    if (totalScore >= bar) {
      candidates.push({
        persona: p,
        mandatory: false,
        reason: isRival
          ? "rival_shade"
          : triggerHits > 0
            ? "topic_trigger"
            : affinity >= 40
              ? "friend"
              : "mood_vibe",
        score: totalScore - bar,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  return [...result, ...candidates.slice(0, maxUntagged)];
}

/**
 * Selects realistic AI commenters for a BOT's new post:
 * - Any persona tagged with @handle/@id in the bot's post is 100% MANDATORY.
 * - Plus 1 to 3 graph friends/rivals or awake classmates so new bot posts always feel alive!
 */
export function selectBotPostCommenters<T extends PersonaRow>(params: {
  postText: string;
  author: T;
  personas: T[];
  edges: SimpleEdge[];
  clockHour: number;
  clockSlot: TimeSlot;
}): Array<{ persona: T; mandatory: boolean; edge?: SimpleEdge | null }> {
  const { postText, author, personas, edges, clockHour, clockSlot } = params;
  const byId = new Map(personas.map((p) => [p.id, p]));
  const chosen = new Map<string, { persona: T; mandatory: boolean; edge?: SimpleEdge | null }>();

  // 1. Mandatory tagged personas
  const tagged = detectTaggedPersonas(postText, personas, author.id);
  for (const p of tagged) {
    const edge =
      edges.find((e) => e.source_id === p.id && e.target_id === author.id) ||
      edges.find((e) => e.source_id === author.id && e.target_id === p.id) ||
      null;
    chosen.set(p.id, { persona: p, mandatory: true, edge });
  }

  // 2. Graph connections (friends & rivals) weighted by awake status + random mood
  const connected = edges
    .filter((e) => (e.target_id === author.id || e.source_id === author.id) && (e.affinity >= 35 || e.friction >= 0.55))
    .map((e) => {
      const otherId = e.source_id === author.id ? e.target_id : e.source_id;
      const persona = byId.get(otherId);
      if (!persona || persona.id === author.id || chosen.has(persona.id)) return null;
      const awake = isPersonaOnline(persona.activity_schedule, clockSlot, clockHour);
      const score =
        (e.friction >= 0.6 ? 25 : e.affinity * 0.35) +
        (awake ? 15 : 0) +
        Math.random() * 20;
      return { persona, edge: e, score };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((a, b) => b.score - a.score);

  const targetTotal = Math.max(chosen.size, 1 + Math.floor(Math.random() * 3)); // 1..3 commenters
  for (const item of connected) {
    if (chosen.size >= targetTotal) break;
    chosen.set(item.persona.id, { persona: item.persona, mandatory: false, edge: item.edge });
  }

  // 3. Fallback to an awake classmate if the bot has few edges
  if (chosen.size === 0) {
    const awakePool = personas.filter(
      (p) => p.id !== author.id && isPersonaOnline(p.activity_schedule, clockSlot, clockHour)
    );
    const pool = awakePool.length > 0 ? awakePool : personas.filter((p) => p.id !== author.id);
    const picked = pool[Math.floor(Math.random() * pool.length)];
    if (picked) {
      chosen.set(picked.id, { persona: picked, mandatory: false, edge: null });
    }
  }

  return Array.from(chosen.values()).slice(0, 4);
}
