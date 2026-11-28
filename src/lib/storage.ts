/**
 * storage.ts — localStorage persistence for the streak state.
 * Local-first by design: the streak lives on the player's device.
 * There is no server and no database of players (Keith's standing rule).
 */
import { emptyStreakState, type StreakState } from "./streak";

const STORAGE_KEY = "balance-the-books:v1";

export function loadStreakState(): StreakState {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return emptyStreakState();
    const parsed = JSON.parse(raw) as Partial<StreakState>;
    return {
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
    };
  } catch {
    return emptyStreakState();
  }
}

export function saveStreakState(state: StreakState): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Storage unavailable (private mode, etc.) — the game still plays;
    // the streak simply doesn't persist.
  }
}
