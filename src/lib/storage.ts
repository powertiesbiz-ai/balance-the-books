/**
 * storage.ts — localStorage persistence for the streak state.
 * Local-first by design: the streak lives on the player's device.
 * There is no server and no database of players (Keith's standing rule).
 * Loading normalizes older saves (including pre-lockout-rule ones)
 * through streak.ts so every consumer sees a full StreakState.
 */
import {
  emptyStreakState,
  normalizeStreakState,
  type StreakState,
} from "./streak";

const STORAGE_KEY = "balance-the-books:v1";

export function loadStreakState(): StreakState {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return emptyStreakState();
    const parsed = JSON.parse(raw) as Partial<StreakState>;
    return normalizeStreakState(parsed);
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
