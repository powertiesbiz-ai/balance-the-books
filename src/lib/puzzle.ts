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
 * fair.
 *
 * Difficulty (v2): each day has a tier — Easy, Standard, or Hard —
 * drawn from a date-seeded schedule (see tierForDate), NOT a fixed
 * weekday pattern. Tile count alone doesn't make a puzzle hard, so
 * candidates are also scored with a real metric (see puzzleMetrics):
 * how many subsets land within $25 of the target ("near misses" —
 * the decoys that make guessing fail), how big the solution is
 * relative to the tile count, and how many money-out tiles are in
 * play. A candidate is only accepted when its metric lands inside
 * the day's tier band.
 */
import { hashString, mulberry32, randInt, shuffled } from "./prng";

export interface Tile {
  id: number;
  label: string;
  /** Whole dollars. Positive = money in, negative = money out. */
  amount: number;
}

export type Tier = "easy" | "standard" | "hard";

export interface Puzzle {
  dateKey: string;
  tiles: Tile[];
  /** The day's bank deposit — the sum to hit exactly. */
  target: number;
  /** Indices into tiles[] forming the unique solution. */
  solution: number[];
  /** The day's difficulty tier (same for every player that day). */
  tier: Tier;
}

/** Difficulty measurements for a puzzle, from the exhaustive solver. */
export interface PuzzleMetrics {
  tileCount: number;
  solutionSize: number;
  /** solutionSize / tileCount — hardest near one half. */
  solutionRatio: number;
  /**
   * Non-solution subsets whose sum lands within $25 of the target.
   * These are what defeat guessing: the closer a wrong pick can get,
   * the less a lucky tap can stumble onto the exact answer.
   */
  nearMisses: number;
  /** How many tiles are money out (negative). */
  negativeCount: number;
  /** max|amount| − min|amount| — smaller means amounts cluster tighter. */
  amountSpread: number;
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

/* ── The tier schedule ───────────────────────────────────────────────
 * Tiers are dealt in blocks of 20 days with a fixed mix — 6 Easy,
 * 9 Standard, 5 Hard (30% / 45% / 25%) — shuffled by a seed keyed to
 * the block, then repaired so three Hard days never land in a row,
 * including across block boundaries. Same schedule for every player;
 * no weekday pattern to learn.
 */

const SCHEDULE_EPOCH = "2025-01-01";
const BLOCK_DAYS = 20;
const BLOCK_MIX: readonly Tier[] = [
  ...Array<Tier>(6).fill("easy"),
  ...Array<Tier>(9).fill("standard"),
  ...Array<Tier>(5).fill("hard"),
];

/**
 * A known-good block used only if repair ever failed to converge:
 * exact mix, no Hard run longer than one, opens with two non-Hard
 * days and ends on a single Hard, so it is safe against any
 * neighbouring block on either side.
 */
const CANONICAL_BLOCK: readonly Tier[] = [
  "easy", "standard", "hard", "standard", "easy",
  "standard", "hard", "standard", "standard", "easy",
  "hard", "standard", "easy", "standard", "hard",
  "standard", "easy", "standard", "easy", "hard",
];

/** Whole days from the schedule epoch to a date key (UTC math). */
function dayIndexFromEpoch(dateKey: string): number {
  const parse = (key: string) => {
    const [y, m, d] = key.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((parse(dateKey) - parse(SCHEDULE_EPOCH)) / 86_400_000);
}

/** Total "excess" Hard days in runs of 3+: sum of (runLength − 2). */
function hardExcess(seq: readonly Tier[]): number {
  let excess = 0;
  let run = 0;
  for (const t of seq) {
    run = t === "hard" ? run + 1 : 0;
    if (run > 2) excess += 1;
  }
  return excess;
}

/**
 * Repair a shuffled block so no three Hard days run in a row. The
 * previous block's last two days are fixed context on the left; only
 * this block's own days move. Each accepted swap strictly lowers the
 * total Hard-run excess, so the loop terminates.
 */
function repairBlock(
  block: Tier[],
  context: readonly Tier[],
): Tier[] {
  const ctx = context.slice(-2);
  const out = [...block];
  for (let step = 0; step < 100; step++) {
    const ext: Tier[] = [...ctx, ...out];
    if (hardExcess(ext) === 0) return out;
    const before = hardExcess(ext);
    let swapped = false;
    // Find the last Hard of the first over-long run (an in-block index).
    let runStart = -1;
    let run = 0;
    let runEnd = -1;
    for (let i = 0; i < ext.length; i++) {
      if (ext[i] === "hard") {
        if (run === 0) runStart = i;
        run++;
        if (run >= 3) {
          runEnd = i;
          break;
        }
      } else {
        run = 0;
      }
    }
    if (runEnd < ctx.length) return [...CANONICAL_BLOCK]; // unreachable: context ≤ 2
    // Swap that Hard with the first non-Hard (outside the run) whose
    // move strictly reduces the excess.
    for (let j = ctx.length; j < ext.length; j++) {
      if (ext[j] === "hard" || (j >= runStart && j <= runEnd)) continue;
      const trial = [...ext];
      trial[runEnd] = ext[j];
      trial[j] = "hard";
      if (hardExcess(trial) < before) {
        out[runEnd - ctx.length] = ext[j];
        out[j - ctx.length] = "hard";
        swapped = true;
        break;
      }
    }
    if (!swapped) return [...CANONICAL_BLOCK];
  }
  return [...CANONICAL_BLOCK];
}

const blockCache: Tier[][] = [];

function blockSequence(blockIdx: number): Tier[] {
  for (let b = blockCache.length; b <= blockIdx; b++) {
    const rng = mulberry32(hashString(`balance-the-books:schedule:${b}`));
    const raw = shuffled(rng, BLOCK_MIX);
    const prev = b > 0 ? blockCache[b - 1] : [];
    blockCache.push(repairBlock(raw, prev.slice(-2)));
  }
  return blockCache[blockIdx];
}

/** The difficulty tier for a date key — same for every player. */
export function tierForDate(dateKey: string): Tier {
  const idx = dayIndexFromEpoch(dateKey);
  if (idx < 0) return "standard";
  const block = Math.floor(idx / BLOCK_DAYS);
  return blockSequence(block)[idx - block * BLOCK_DAYS];
}

/** "Easy" / "Standard" / "Hard" — the word used in the share line. */
export function tierWord(tier: Tier): string {
  return tier === "easy" ? "Easy" : tier === "hard" ? "Hard" : "Standard";
}

/** The label shown on the puzzle screen. */
export function tierHeadline(tier: Tier): string {
  return tier === "easy"
    ? "Today: an easy one"
    : tier === "hard"
      ? "Today: a hard one"
      : "Today: standard";
}

/* ── The solver + metric ───────────────────────────────────────────── */

interface Analysis {
  solutions: number[][];
  nearMisses: number;
}

const NEAR_MISS_WINDOW = 25;

/**
 * One exhaustive pass over all subsets: every subset summing exactly
 * to the target, plus the count of near misses (non-solution subsets
 * within $25 of the target). n ≤ 9 tiles → at most 512 subsets.
 */
function analyzePuzzle(tiles: readonly Tile[], target: number): Analysis {
  const solutions: number[][] = [];
  let nearMisses = 0;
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
    else if (Math.abs(sum - target) <= NEAR_MISS_WINDOW) nearMisses++;
  }
  return { solutions, nearMisses };
}

/** Every subset of tile indices whose amounts sum to the target. */
export function solvePuzzle(tiles: readonly Tile[], target: number): number[][] {
  return analyzePuzzle(tiles, target).solutions;
}

/** The difficulty metric for a puzzle (see PuzzleMetrics). */
export function puzzleMetrics(puzzle: {
  tiles: readonly Tile[];
  target: number;
  solution: readonly number[];
}): PuzzleMetrics {
  const { tiles, target, solution } = puzzle;
  const { nearMisses } = analyzePuzzle(tiles, target);
  const magnitudes = tiles.map((t) => Math.abs(t.amount));
  return {
    tileCount: tiles.length,
    solutionSize: solution.length,
    solutionRatio: solution.length / tiles.length,
    nearMisses,
    negativeCount: tiles.filter((t) => t.amount < 0).length,
    amountSpread: Math.max(...magnitudes) - Math.min(...magnitudes),
  };
}

/* ── Generation per tier ───────────────────────────────────────────── */

interface TierSpec {
  tileCounts: number[];
  solutionSizes: (n: number) => number[];
  outCounts: number[];
  /** Draw all amounts from one tight band so the numbers cluster. */
  clusteredAmounts: boolean;
  band: (m: PuzzleMetrics) => boolean;
}

const TIER_SPECS: Record<Tier, TierSpec> = {
  easy: {
    tileCounts: [5, 6],
    // Solution clearly small or clearly large — never near half.
    solutionSizes: (n) => (n === 5 ? [2, 4] : [2, 5]),
    outCounts: [0, 1],
    clusteredAmounts: false,
    band: (m) =>
      m.nearMisses <= 3 &&
      m.negativeCount <= 1 &&
      (m.solutionRatio <= 0.42 || m.solutionRatio >= 0.72),
  },
  standard: {
    tileCounts: [7],
    solutionSizes: () => [3, 4],
    outCounts: [1, 2],
    clusteredAmounts: false,
    band: (m) =>
      m.nearMisses >= 4 && m.nearMisses <= 11 && m.negativeCount >= 1,
  },
  hard: {
    tileCounts: [8, 9],
    // Solution near half the tiles.
    solutionSizes: (n) => (n === 8 ? [3, 4, 5] : [4, 5]),
    outCounts: [2, 3],
    clusteredAmounts: true,
    band: (m) =>
      m.nearMisses >= 10 &&
      m.negativeCount >= 2 &&
      Math.abs(m.solutionRatio - 0.5) <= 0.15 &&
      m.amountSpread <= 230,
  },
};

/** Clustered amount band for Hard days (magnitudes, whole dollars). */
const CLUSTER_MIN = 45;
const CLUSTER_MAX = 265;

function drawAmount(
  rng: () => number,
  entry: PoolEntry,
  clustered: boolean,
): number {
  return clustered
    ? randInt(rng, CLUSTER_MIN, CLUSTER_MAX)
    : randInt(rng, entry.min, entry.max);
}

/**
 * Generate the puzzle for a date key ("YYYY-MM-DD"). Deterministic:
 * the same date always yields the same puzzle, for every player.
 */
export function generatePuzzle(dateKey: string): Puzzle {
  const tier = tierForDate(dateKey);
  const spec = TIER_SPECS[tier];
  const rng = mulberry32(hashString(`balance-the-books:${dateKey}`));

  for (let attempt = 0; attempt < 4000; attempt++) {
    const n = spec.tileCounts[randInt(rng, 0, spec.tileCounts.length - 1)];
    const sizes = spec.solutionSizes(n);
    const k = sizes[randInt(rng, 0, sizes.length - 1)];
    const outCount =
      spec.outCounts[randInt(rng, 0, spec.outCounts.length - 1)];
    const inCount = n - outCount;

    // Pick distinct labels: inCount money-in, outCount money-out.
    const inPool = shuffled(rng, MONEY_IN);
    const outPool = shuffled(rng, MONEY_OUT);
    const tagged: { label: string; amount: number; inSolution: boolean }[] = [
      ...inPool.slice(0, inCount).map((entry) => ({
        label: entry.label,
        amount: drawAmount(rng, entry, spec.clusteredAmounts),
        inSolution: false,
      })),
      ...outPool.slice(0, outCount).map((entry) => ({
        label: entry.label,
        amount: -drawAmount(rng, entry, spec.clusteredAmounts),
        inSolution: false,
      })),
    ];

    // Choose which k tiles form the intended solution.
    const order = shuffled(rng, tagged.map((_, i) => i));
    for (let j = 0; j < k; j++) tagged[order[j]].inSolution = true;
    const target = tagged
      .filter((t) => t.inSolution)
      .reduce((sum, t) => sum + t.amount, 0);
    // A day's deposit should be a healthy positive number.
    if (target < 40) continue;

    const tiles: Tile[] = shuffled(rng, tagged).map((t, i) => ({
      id: i,
      label: t.label,
      amount: t.amount,
    }));

    const { solutions } = analyzePuzzle(tiles, target);
    if (solutions.length !== 1) continue;

    const metrics = puzzleMetrics({ tiles, target, solution: solutions[0] });
    if (!spec.band(metrics)) continue;

    return { dateKey, tiles, target, solution: solutions[0], tier };
  }
  // The search above is deterministic and, with these bands, accepts a
  // candidate within a handful of attempts; reaching here would mean
  // the pools or bands changed badly. Fail loudly rather than ship an
  // unfair puzzle.
  throw new Error(`Could not generate a ${tier} puzzle for ${dateKey}`);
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
