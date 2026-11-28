/**
 * streak.ts — the streak state machine (pure functions; storage lives
 * in storage.ts). Rules:
 *  - Only today's puzzle counts. Solving it records the day.
 *  - Solving again the same day never double-counts.
 *  - Solving the day after your last solve extends the streak by one.
 *  - Missing a day breaks the streak: the next solve starts again at 1.
 *  - Best streak is the high-water mark and never decreases.
 */
import { addDays } from "./dates";

export interface StreakState {
  /** Date key of the most recent solved day, or null if never solved. */
  lastSolvedDate: string | null;
  currentStreak: number;
  bestStreak: number;
  /** Date key solved in the current session record (== lastSolvedDate when set today). */
  solvedDate: string | null;
  /** Seconds taken on the most recent solve (for the share line). */
  lastSolveSeconds: number | null;
}

export function emptyStreakState(): StreakState {
  return {
    lastSolvedDate: null,
    currentStreak: 0,
    bestStreak: 0,
    solvedDate: null,
    lastSolveSeconds: null,
  };
}

/**
 * Record a solve of `dateKey`'s puzzle in `seconds`. Returns the new
 * state; a same-day re-solve returns a state with the streak untouched
 * (only the recorded time updates if it is the first solve of the day —
 * replays never rewrite the day's record).
 */
export function recordSolve(
  state: StreakState,
  dateKey: string,
  seconds: number,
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
  };
}

/** True when today's puzzle has already been solved and counted. */
export function isSolvedToday(state: StreakState, today: string): boolean {
  return state.solvedDate === today;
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
