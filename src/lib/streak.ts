/**
 * streak.ts — the streak state machine (pure functions; storage lives
 * in storage.ts). Rules:
 *  - Only today's puzzle counts. Solving it records the day.
 *  - Solving again the same day never double-counts.
 *  - Solving the day after your last solve extends the streak by one.
 *  - Missing a day breaks the streak: the next solve starts again at 1.
 *  - Best streak is the high-water mark and never decreases.
 *
 * Once-per-day lockout (Keith's rule, Nov 27, 2026 — applies to all
 * PowerTies hub games): one scored play per day. After a solve, the
 * NEXT puzzle unlocks at the later of (a) the next calendar day's
 * start (local time) and (b) 12 hours after the solve. The lockout
 * never breaks a streak by itself: it only delays the next puzzle
 * within its own calendar day, and a solve on that day still counts
 * for that day.
 */
import { addDays, startOfDayMs } from "./dates";

/** How long after a solve the next puzzle stays locked, at minimum. */
export const UNLOCK_DELAY_MS = 12 * 60 * 60 * 1000;

export interface StreakState {
  /** Date key of the most recent solved day, or null if never solved. */
  lastSolvedDate: string | null;
  currentStreak: number;
  bestStreak: number;
  /** Date key solved in the current session record (== lastSolvedDate when set today). */
  solvedDate: string | null;
  /** Seconds taken on the most recent solve (for the share line). */
  lastSolveSeconds: number | null;
  /** Epoch ms of the most recent counted solve, or null if unknown
   *  (states saved before the lockout rule existed). */
  lastSolveAt: number | null;
  /** Epoch ms when the next puzzle unlocks after the most recent
   *  solve, or null if nothing has been solved yet. */
  nextUnlockAt: number | null;
}

export function emptyStreakState(): StreakState {
  return {
    lastSolvedDate: null,
    currentStreak: 0,
    bestStreak: 0,
    solvedDate: null,
    lastSolveSeconds: null,
    lastSolveAt: null,
    nextUnlockAt: null,
  };
}

/**
 * When the puzzle after `solvedDateKey`'s unlocks: the later of the
 * next calendar day's local start and 12 hours after the solve. A
 * null solve time (pre-rule saves) falls back to the next day's start.
 */
export function computeUnlockAt(
  solvedDateKey: string,
  solvedAtMs: number | null,
): number {
  const nextDayStart = startOfDayMs(addDays(solvedDateKey, 1));
  if (solvedAtMs == null) return nextDayStart;
  return Math.max(nextDayStart, solvedAtMs + UNLOCK_DELAY_MS);
}

/**
 * Fill a possibly-partial (or pre-lockout-rule) saved state out to a
 * full StreakState. A state saved before the rule existed has no
 * nextUnlockAt: it is derived from the recorded solve day, using the
 * recorded solve time when one exists and the next day's start when
 * it doesn't.
 */
export function normalizeStreakState(
  parsed: Partial<StreakState>,
): StreakState {
  const state: StreakState = {
    lastSolvedDate:
      typeof parsed.lastSolvedDate === "string" ? parsed.lastSolvedDate : null,
    currentStreak:
      typeof parsed.currentStreak === "number" ? parsed.currentStreak : 0,
    bestStreak: typeof parsed.bestStreak === "number" ? parsed.bestStreak : 0,
    solvedDate: typeof parsed.solvedDate === "string" ? parsed.solvedDate : null,
    lastSolveSeconds:
      typeof parsed.lastSolveSeconds === "number"
        ? parsed.lastSolveSeconds
        : null,
    lastSolveAt:
      typeof parsed.lastSolveAt === "number" ? parsed.lastSolveAt : null,
    nextUnlockAt:
      typeof parsed.nextUnlockAt === "number" ? parsed.nextUnlockAt : null,
  };
  if (state.nextUnlockAt == null && state.solvedDate != null) {
    state.nextUnlockAt = computeUnlockAt(state.solvedDate, state.lastSolveAt);
  }
  return state;
}

/**
 * Record a solve of `dateKey`'s puzzle in `seconds`. Returns the new
 * state; a same-day re-solve returns a state with the streak untouched
 * (only the recorded time updates if it is the first solve of the day —
 * replays never rewrite the day's record). A counted solve also stamps
 * the lockout: when it happened and when the next puzzle unlocks.
 */
export function recordSolve(
  state: StreakState,
  dateKey: string,
  seconds: number,
  solvedAtMs: number = Date.now(),
): StreakState {
  if (state.solvedDate === dateKey) {
    // Already counted today — no double count, keep the first time.
    return state;
  }
  const continues = state.lastSolvedDate === addDays(dateKey, -1);
  const currentStreak = continues ? state.currentStreak + 1 : 1;
  return {
    lastSolvedDate: dateKey,
    currentStreak,
    bestStreak: Math.max(state.bestStreak, currentStreak),
    solvedDate: dateKey,
    lastSolveSeconds: seconds,
    lastSolveAt: solvedAtMs,
    nextUnlockAt: computeUnlockAt(dateKey, solvedAtMs),
  };
}

/** True when today's puzzle has already been solved and counted. */
export function isSolvedToday(state: StreakState, today: string): boolean {
  return state.solvedDate === today;
}

/** True while the next puzzle is still inside its lockout window. */
export function isLockedOut(state: StreakState, nowMs: number): boolean {
  return state.nextUnlockAt != null && nowMs < state.nextUnlockAt;
}

export type PuzzleAvailability = "solved" | "locked" | "open";

/**
 * Whether `dateKey`'s puzzle can be played at `nowMs`: "solved" when
 * it is the day already counted, "locked" when it is the next puzzle
 * and its unlock moment hasn't arrived, otherwise "open".
 */
export function puzzleAvailability(
  state: StreakState,
  dateKey: string,
  nowMs: number,
): PuzzleAvailability {
  if (state.solvedDate === dateKey) return "solved";
  if (isLockedOut(state, nowMs)) return "locked";
  return "open";
}

/** "7:42:10" — hours unpadded, minutes/seconds two digits, never negative. */
export function formatCountdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return `${h}:${mm}:${ss}`;
}

/**
 * The streak to show today: the stored streak is still alive if the
 * last solve was today or yesterday; once a full day has been missed
 * it displays as 0 (the next solve starts a fresh streak at 1).
 */
export function streakForDisplay(state: StreakState, today: string): number {
  if (!state.lastSolvedDate) return 0;
  if (state.lastSolvedDate === today) return state.currentStreak;
  if (state.lastSolvedDate === addDays(today, -1)) return state.currentStreak;
  return 0;
}
