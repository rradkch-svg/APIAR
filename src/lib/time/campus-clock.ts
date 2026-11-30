import { TIME_SLOT_META, type ActivitySchedule, type TimeSlot } from "@/lib/personas/metadata";

export interface CampusClockSnapshot {
  date: Date;
  day: number;
  hour: number;
  minute: number;
  hhmm: string;
  slot: TimeSlot;
  slotMeta: (typeof TIME_SLOT_META)[TimeSlot];
}

/**
 * Maps a 24-hour clock hour (0..23) faithfully to the corresponding Campus TimeSlot.
 * - 05:00..11:59 -> morning
 * - 12:00..17:59 -> afternoon
 * - 18:00..22:59 -> evening
 * - 23:00..04:59 -> late_night
 */
export function getSlotFromHour(hour: number): TimeSlot {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h >= 5 && h < 12) return "morning";
  if (h >= 12 && h < 18) return "afternoon";
  if (h >= 18 && h < 23) return "evening";
  return "late_night";
}

export function getCampusDate(clockOffsetMinutes = 0, nowMs = Date.now()): Date {
  return new Date(nowMs + clockOffsetMinutes * 60_000);
}

export function formatClockHHMM(date: Date): string {
  const h = String(date.getHours()).padStart(2, "0");
  const m = String(date.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

export function getCampusClockSnapshot(
  clockOffsetMinutes = 0,
  currentDay = 1,
  nowMs = Date.now()
): CampusClockSnapshot {
  const date = getCampusDate(clockOffsetMinutes, nowMs);
  const hour = date.getHours();
  const minute = date.getMinutes();
  const slot = getSlotFromHour(hour);
  return {
    date,
    day: Math.max(1, currentDay),
    hour,
    minute,
    hhmm: formatClockHHMM(date),
    slot,
    slotMeta: TIME_SLOT_META[slot],
  };
}

/**
 * Checks whether a persona is genuinely awake/online at the exact campus clock hour.
 * Respects peak_hours [start, end] (including overnight ranges like [20, 4])
 * and active_slots so early birds sleep at 3am and night owls sleep at 8am.
 */
export function isPersonaOnlineAtHour(
  schedule: ActivitySchedule | Record<string, unknown> | null | undefined,
  hour: number
): boolean {
  if (!schedule || typeof schedule !== "object") return true;
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  const peak = (schedule as ActivitySchedule).peak_hours;
  if (Array.isArray(peak) && peak.length === 2) {
    const [rawStart, rawEnd] = peak;
    const start = ((Math.floor(Number(rawStart)) % 24) + 24) % 24;
    const end = ((Math.floor(Number(rawEnd)) % 24) + 24) % 24;
    if (start <= end) {
      return h >= start && h <= end;
    }
    // Overnight wrap-around (e.g. 20 -> 4 means 20..23 or 0..4)
    return h >= start || h <= end;
  }
  const slots = (schedule as ActivitySchedule).active_slots;
  if (Array.isArray(slots) && slots.length > 0) {
    return slots.includes(getSlotFromHour(h));
  }
  return true;
}

/**
 * Computes how many whole calendar days elapsed when adding deltaMinutes to a timestamp.
 */
export function computeCalendarDayDelta(
  currentOffsetMinutes: number,
  deltaMinutes: number,
  nowMs = Date.now()
): number {
  const before = getCampusDate(currentOffsetMinutes, nowMs);
  const after = getCampusDate(currentOffsetMinutes + deltaMinutes, nowMs);
  const startOfBefore = new Date(before.getFullYear(), before.getMonth(), before.getDate()).getTime();
  const startOfAfter = new Date(after.getFullYear(), after.getMonth(), after.getDate()).getTime();
  return Math.max(0, Math.round((startOfAfter - startOfBefore) / (24 * 60 * 60 * 1000)));
}
