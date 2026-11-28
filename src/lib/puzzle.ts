/**
 * puzzle.ts — the Balance the Books daily puzzle.
 *
 * You are closing out a small business's day. The bank deposit is the
 * target; the transaction tiles are the day's money in and money out.
 * The player wins by selecting the subset of tiles that sums EXACTLY
 * to the deposit.
 *
 * Generation is deterministic from the calendar date (seeded PRNG),
 * done entirely client-side: no server, no database. The generator
 * only accepts a candidate after the solver proves it has EXACTLY ONE
 * solution subset, so every day's puzzle is guaranteed solvable and
 * fair. Difficulty ramps gently across the week by tile count.
 */
import { hashString, mulberry32, randInt, shuffled } from "./prng";
import { dayOfWeek } from "./dates";

export interface Tile {
  id: number;
  label: string;
  /** Whole dollars. Positive = money in, negative = money out. */
  amount: number;
}

export interface Puzzle {
  dateKey: string;
  tiles: Tile[];
  /** The day's bank deposit — the sum to hit exactly. */
  target: number;
  /** Indices into tiles[] forming the unique solution. */
  solution: number[];
}

interface PoolEntry {
  label: string;
  min: number;
  max: number;
}

/** Money in. Amounts are realistic small-business figures, $8–$480. */
const MONEY_IN: PoolEntry[] = [
  { label: "Card sales", min: 40, max: 480 },
  { label: "Cash sales", min: 25, max: 320 },
  { label: "Online order", min: 30, max: 420 },
  { label: "Service call", min: 60, max: 480 },
  { label: "Parts sale", min: 18, max: 260 },
  { label: "Catering deposit", min: 100, max: 480 },
  { label: "Gift card sale", min: 25, max: 200 },
  { label: "Consulting session", min: 90, max: 400 },
  { label: "Delivery orders", min: 30, max: 300 },
  { label: "Rush job", min: 70, max: 450 },
  { label: "Repair job", min: 55, max: 380 },
  { label: "Install deposit", min: 120, max: 480 },
];

/** Money out (stored as positive magnitudes; the tile amount is negative). */
const MONEY_OUT: PoolEntry[] = [
  { label: "Refund", min: 20, max: 180 },
  { label: "Supply run", min: 25, max: 220 },
  { label: "Fuel", min: 18, max: 95 },
  { label: "Card processing fee", min: 8, max: 60 },
  { label: "Bank fee", min: 12, max: 45 },
  { label: "Tool rental", min: 30, max: 160 },
  { label: "Permit fee", min: 25, max: 150 },
  { label: "Restock", min: 60, max: 240 },
  { label: "Ad spend", min: 20, max: 180 },
  { label: "Delivery fee", min: 10, max: 70 },
];

/**
 * Tiles per day of week — a gentle ramp across the week.
 * Mon/Tue 6 · Wed/Thu 7 · Fri/Sat 8 · Sun 7 (Sunday still plays;
 * the no-posts rule is about social posts, not the app).
 */
export function tileCountForDate(dateKey: string): number {
  switch (dayOfWeek(dateKey)) {
    case 1:
    case 2:
      return 6;
    case 3:
    case 4:
      return 7;
    case 5:
    case 6:
      return 8;
    default:
      return 7; // Sunday
  }
}

/**
 * Every subset of tile indices whose amounts sum to the target.
 * n ≤ 8 tiles, so full enumeration is at most 256 subsets.
 */
export function solvePuzzle(tiles: readonly Tile[], target: number): number[][] {
  const solutions: number[][] = [];
  const n = tiles.length;
  for (let mask = 1; mask < 1 << n; mask++) {
    let sum = 0;
    const subset: number[] = [];
    for (let i = 0; i < n; i++) {
      if (mask & (1 << i)) {
        sum += tiles[i].amount;
        subset.push(i);
      }
    }
    if (sum === target) solutions.push(subset);
  }
  return solutions;
}

function drawAmount(rng: () => number, entry: PoolEntry): number {
  return randInt(rng, entry.min, entry.max);
}

/**
 * Generate the puzzle for a date key ("YYYY-MM-DD"). Deterministic:
 * the same date always yields the same puzzle, for every player.
 */
export function generatePuzzle(dateKey: string): Puzzle {
  const rng = mulberry32(hashString(`balance-the-books:${dateKey}`));
  const n = tileCountForDate(dateKey);

  for (let attempt = 0; attempt < 2000; attempt++) {
    // Solution size: 3 up to n-2, so the day always mixes in and out tiles.
    const k = randInt(rng, 3, n - 2);

    // Pick distinct labels: k for the solution, n-k decoys.
    const inPool = shuffled(rng, MONEY_IN);
    const outPool = shuffled(rng, MONEY_OUT);
    // Guarantee at least one money-out tile in the whole puzzle.
    const outCount = randInt(rng, 1, Math.min(3, n - 3));
    const inCount = n - outCount;
    const chosen: { entry: PoolEntry; sign: 1 | -1 }[] = [
      ...inPool.slice(0, inCount).map((entry) => ({ entry, sign: 1 as const })),
      ...outPool.slice(0, outCount).map((entry) => ({ entry, sign: -1 as const })),
    ];
    const tilesRaw = chosen.map(({ entry, sign }) => ({
      label: entry.label,
      amount: sign * drawAmount(rng, entry),
    }));

    // The first k tiles (pre-shuffle) are the intended solution.
    const target = tilesRaw
      .slice(0, k)
      .reduce((sum, t) => sum + t.amount, 0);
    // A day's deposit should be a healthy positive number.
    if (target < 40) continue;

    const tiles: Tile[] = shuffled(rng, tilesRaw).map((t, i) => ({
      id: i,
      label: t.label,
      amount: t.amount,
    }));

    const solutions = solvePuzzle(tiles, target);
    if (solutions.length === 1) {
      return { dateKey, tiles, target, solution: solutions[0] };
    }
  }
  // The search above is deterministic and, with these ranges, accepts a
  // candidate within a handful of attempts; reaching here would mean the
  // pools changed badly. Fail loudly rather than ship an unfair puzzle.
  throw new Error(`Could not generate a unique-solution puzzle for ${dateKey}`);
}

/** True when the selected tile indices sum exactly to the target. */
export function isWinningSelection(
  puzzle: Puzzle,
  selected: ReadonlySet<number>,
): boolean {
  if (selected.size === 0) return false;
  let sum = 0;
  for (const i of selected) sum += puzzle.tiles[i].amount;
  return sum === puzzle.target;
}

/** Sum of the currently selected tiles (for the running total). */
export function selectionTotal(
  puzzle: Puzzle,
  selected: ReadonlySet<number>,
): number {
  let sum = 0;
  for (const i of selected) sum += puzzle.tiles[i].amount;
  return sum;
}

/** "$123" / "-$45" formatting for whole-dollar amounts. */
export function formatMoney(amount: number): string {
  return amount < 0 ? `-$${Math.abs(amount)}` : `$${amount}`;
}

/** "+$123" / "-$45" formatting for tiles (money in is explicit). */
export function formatTileAmount(amount: number): string {
  return amount < 0 ? `-$${Math.abs(amount)}` : `+$${amount}`;
}
