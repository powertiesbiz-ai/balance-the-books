/**
 * share.ts — the plain-text result a player can share. Shareability is
 * the point of the daily-puzzle format: same puzzle for everyone, a
 * time, a streak, and the door back to the game.
 */
import { shortDate } from "./dates";
import { tierWord, type Tier } from "./puzzle";

export const APP_URL = "https://balance-the-books.vercel.app";

/** Seconds → "1:24". */
export function formatTime(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  const rest = String(s % 60).padStart(2, "0");
  return `${m}:${rest}`;
}

export function buildShareText(args: {
  dateKey: string;
  seconds: number;
  streak: number;
  tier: Tier;
}): string {
  const { dateKey, seconds, streak, tier } = args;
  return [
    `Balance the Books · ${shortDate(dateKey)} (${tierWord(tier)}) — solved in ${formatTime(seconds)} · Streak: ${streak}`,
    `Play today's puzzle: ${APP_URL}`,
  ].join("\n");
}
