#!/usr/bin/env node
/**
 * balance-the-books.test.mjs — the v1 test plan, run against the app's
 * real lib code (src/lib), staged and bundled with esbuild, executed
 * under node. Prints PASS/FAIL per assertion and exits non-zero on any
 * failure.
 *
 * Coverage:
 *  - Generator: solvability + EXACTLY ONE solution across 365 dates,
 *    determinism, amount ranges, unique labels, healthy positive
 *    target, tile counts within the day's tier range.
 *  - Tier schedule: deterministic, distribution near the 30/45/25
 *    mix across a year, never three Hard days in a row.
 *  - Difficulty metric: every puzzle satisfies its tier's band
 *    (near misses, solution ratio, negatives, spread), and the tiers
 *    separate on aggregate — Hard puzzles carry measurably more
 *    near misses than Easy ones.
 *  - Win detection: the solution set wins; partial sets don't; a
 *    handcrafted puzzle with negative tiles behaves.
 *  - Streak logic: first solve, same-day re-solve (no double count),
 *    next-day extension, miss-a-day break, display liveness, best.
 *  - Share text: the exact published format, tier word included.
 *
 * Usage: node tests/balance-the-books.test.mjs   (from the app root)
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const staging = join(here, ".staging");
const esbuildBin = join(root, "node_modules", ".bin", "esbuild");

rmSync(staging, { recursive: true, force: true });
mkdirSync(join(staging, "lib"), { recursive: true });
for (const f of ["prng.ts", "dates.ts", "puzzle.ts", "streak.ts", "share.ts"]) {
  cpSync(join(root, "src", "lib", f), join(staging, "lib", f));
}

const driver = `
import assert from "node:assert/strict";
import { addDays } from "./lib/dates";
import {
  generatePuzzle, solvePuzzle, isWinningSelection,
  tierForDate, puzzleMetrics, tierWord,
  type Tile,
} from "./lib/puzzle";
import {
  emptyStreakState, recordSolve, isSolvedToday, streakForDisplay,
} from "./lib/streak";
import { buildShareText, formatTime } from "./lib/share";

let passed = 0;
const failures: string[] = [];
function check(name: string, fn: () => void) {
  try { fn(); passed++; console.log("PASS", name); }
  catch (err) { failures.push(name); console.log("FAIL", name, String(err)); }
}

// ── Generator across a full year of dates ─────────────────────────────
const start = "2026-01-01";
const yearKeys: string[] = [];
for (let i = 0; i < 365; i++) yearKeys.push(addDays(start, i));

check("generator: every one of 365 dates yields exactly one solution", () => {
  for (const key of yearKeys) {
    const p = generatePuzzle(key);
    const sols = solvePuzzle(p.tiles, p.target);
    assert.equal(sols.length, 1, key + " has " + sols.length + " solutions");
    assert.deepEqual(sols[0], p.solution, key + " solution mismatch");
  }
});

check("generator: solution sums to the target on all 365 dates", () => {
  for (const key of yearKeys) {
    const p = generatePuzzle(key);
    const sum = p.solution.reduce((s, i) => s + p.tiles[i].amount, 0);
    assert.equal(sum, p.target, key);
    assert.ok(p.target >= 40, key + " target too small: " + p.target);
  }
});

check("generator: deterministic — same date, same puzzle", () => {
  for (const key of ["2026-11-27", "2026-11-28", "2027-02-14", "2026-12-25"]) {
    assert.deepEqual(generatePuzzle(key), generatePuzzle(key), key);
  }
});

check("generator: different dates give different puzzles", () => {
  const a = generatePuzzle("2026-11-27");
  const b = generatePuzzle("2026-11-28");
  assert.notDeepEqual(
    a.tiles.map((t) => t.amount),
    b.tiles.map((t) => t.amount),
  );
});

check("generator: tile counts stay inside the day's tier range", () => {
  const ranges: Record<string, [number, number]> = {
    easy: [5, 6], standard: [7, 7], hard: [8, 9],
  };
  for (const key of yearKeys) {
    const p = generatePuzzle(key);
    assert.equal(p.tier, tierForDate(key), key + " tier mismatch");
    const [lo, hi] = ranges[p.tier];
    assert.ok(p.tiles.length >= lo && p.tiles.length <= hi,
      key + " (" + p.tier + ") has " + p.tiles.length + " tiles");
  }
});

check("generator: amounts whole dollars within $8–$480, labels unique", () => {
  for (const key of yearKeys) {
    const p = generatePuzzle(key);
    const labels = new Set(p.tiles.map((t) => t.label));
    assert.equal(labels.size, p.tiles.length, key + " duplicate label");
    for (const t of p.tiles) {
      assert.ok(Number.isInteger(t.amount), key + " non-integer");
      assert.ok(Math.abs(t.amount) >= 8 && Math.abs(t.amount) <= 480,
        key + " amount out of range: " + t.amount);
    }
  }
});

// ── Tier schedule ─────────────────────────────────────────────────────
check("schedule: tier is deterministic and not a weekday pattern", () => {
  for (const key of ["2026-11-27", "2026-11-28", "2027-02-14", "2026-12-25"]) {
    assert.equal(tierForDate(key), tierForDate(key), key);
  }
  // A fixed weekday ramp would give every Monday the same tier.
  const mondays = yearKeys.filter((k) => {
    const [y, m, d] = k.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d)).getUTCDay() === 1;
  });
  const mondayTiers = new Set(mondays.map((k) => tierForDate(k)));
  assert.ok(mondayTiers.size > 1, "all Mondays share one tier — weekday pattern");
});

check("schedule: year mix lands near 30% Easy / 45% Standard / 25% Hard", () => {
  const counts = { easy: 0, standard: 0, hard: 0 };
  for (const key of yearKeys) counts[tierForDate(key)]++;
  // Blocks of 20 days carry an exact 6/9/5 mix, so a 365-day window
  // (18 full blocks + 5 days) must sit close to 110 / 164 / 91.
  assert.ok(counts.easy >= 95 && counts.easy <= 125, "easy=" + counts.easy);
  assert.ok(counts.standard >= 150 && counts.standard <= 180, "standard=" + counts.standard);
  assert.ok(counts.hard >= 75 && counts.hard <= 105, "hard=" + counts.hard);
});

check("schedule: never three Hard days in a row", () => {
  let run = 0;
  for (const key of yearKeys) {
    run = tierForDate(key) === "hard" ? run + 1 : 0;
    assert.ok(run <= 2, "three Hard days ending at " + key);
  }
});

// ── Difficulty metric ─────────────────────────────────────────────────
check("metric: every puzzle satisfies its tier's band", () => {
  for (const key of yearKeys) {
    const p = generatePuzzle(key);
    const m = puzzleMetrics(p);
    if (p.tier === "easy") {
      assert.ok(m.nearMisses <= 3, key + " easy nearMisses=" + m.nearMisses);
      assert.ok(m.negativeCount <= 1, key + " easy negatives=" + m.negativeCount);
      assert.ok(m.solutionRatio <= 0.42 || m.solutionRatio >= 0.72,
        key + " easy ratio=" + m.solutionRatio);
    } else if (p.tier === "standard") {
      assert.ok(m.nearMisses >= 4 && m.nearMisses <= 11,
        key + " standard nearMisses=" + m.nearMisses);
      assert.ok(m.negativeCount >= 1 && m.negativeCount <= 2,
        key + " standard negatives=" + m.negativeCount);
    } else {
      assert.ok(m.nearMisses >= 10, key + " hard nearMisses=" + m.nearMisses);
      assert.ok(m.negativeCount >= 2 && m.negativeCount <= 3,
        key + " hard negatives=" + m.negativeCount);
      assert.ok(Math.abs(m.solutionRatio - 0.5) <= 0.15,
        key + " hard ratio=" + m.solutionRatio);
      assert.ok(m.amountSpread <= 230, key + " hard spread=" + m.amountSpread);
    }
  }
});

check("metric: tiers separate — Hard puzzles average far more near misses than Easy", () => {
  const sums = { easy: 0, standard: 0, hard: 0 };
  const ns = { easy: 0, standard: 0, hard: 0 };
  for (const key of yearKeys) {
    const p = generatePuzzle(key);
    sums[p.tier] += puzzleMetrics(p).nearMisses;
    ns[p.tier]++;
  }
  const mean = (t: string) => sums[t] / ns[t];
  assert.ok(mean("standard") > mean("easy") + 2,
    "standard mean " + mean("standard") + " vs easy " + mean("easy"));
  assert.ok(mean("hard") > mean("standard") + 4,
    "hard mean " + mean("hard") + " vs standard " + mean("standard"));
  assert.ok(mean("hard") > mean("easy") + 8,
    "hard mean " + mean("hard") + " vs easy " + mean("easy"));
});

// ── Win detection ─────────────────────────────────────────────────────
check("win: the solution set wins; dropping any tile breaks it", () => {
  const p = generatePuzzle("2026-11-28");
  assert.ok(isWinningSelection(p, new Set(p.solution)));
  for (const idx of p.solution) {
    const partial = new Set(p.solution.filter((i) => i !== idx));
    assert.ok(!isWinningSelection(p, partial), "partial set won at " + idx);
  }
  assert.ok(!isWinningSelection(p, new Set()), "empty set won");
});

check("win: handcrafted puzzle with negative tiles", () => {
  const tiles: Tile[] = [
    { id: 0, label: "Card sales", amount: 200 },
    { id: 1, label: "Refund", amount: -50 },
    { id: 2, label: "Cash sales", amount: 90 },
    { id: 3, label: "Fuel", amount: -30 },
  ];
  const p = { dateKey: "2026-11-28", tiles, target: 240, solution: [0, 1, 2], tier: "standard" as const };
  assert.ok(isWinningSelection(p, new Set([0, 1, 2])), "200 - 50 + 90 = 240");
  assert.ok(!isWinningSelection(p, new Set([0, 2])), "290 is not 240");
  assert.ok(!isWinningSelection(p, new Set([0, 1, 2, 3])), "210 is not 240");
});

// ── Streak logic ──────────────────────────────────────────────────────
const D = "2026-11-27";
check("streak: first solve starts at 1", () => {
  const s = recordSolve(emptyStreakState(), D, 95);
  assert.equal(s.currentStreak, 1);
  assert.equal(s.bestStreak, 1);
  assert.ok(isSolvedToday(s, D));
  assert.equal(s.lastSolveSeconds, 95);
});

check("streak: same-day re-solve does not double count or rewrite the time", () => {
  const s1 = recordSolve(emptyStreakState(), D, 95);
  const s2 = recordSolve(s1, D, 40);
  assert.equal(s2.currentStreak, 1);
  assert.equal(s2.lastSolveSeconds, 95, "first time of the day stands");
});

check("streak: next-day solve extends the streak", () => {
  let s = recordSolve(emptyStreakState(), D, 95);
  s = recordSolve(s, addDays(D, 1), 80);
  assert.equal(s.currentStreak, 2);
  assert.equal(s.bestStreak, 2);
  s = recordSolve(s, addDays(D, 2), 70);
  assert.equal(s.currentStreak, 3);
});

check("streak: a missed day breaks the streak; best is kept", () => {
  let s = recordSolve(emptyStreakState(), D, 95);
  s = recordSolve(s, addDays(D, 1), 80);
  assert.equal(s.currentStreak, 2);
  s = recordSolve(s, addDays(D, 3), 60); // skipped day D+2
  assert.equal(s.currentStreak, 1, "streak restarts at 1");
  assert.equal(s.bestStreak, 2, "best survives the break");
});

check("streak: display is alive today and yesterday, dead after a missed day", () => {
  const s = recordSolve(emptyStreakState(), D, 95);
  assert.equal(streakForDisplay(s, D), 1);
  assert.equal(streakForDisplay(s, addDays(D, 1)), 1, "still alive the next morning");
  assert.equal(streakForDisplay(s, addDays(D, 2)), 0, "broken after a missed day");
  assert.equal(streakForDisplay(emptyStreakState(), D), 0);
});

// ── Share text ────────────────────────────────────────────────────────
check("share: exact format, tier word included", () => {
  assert.equal(formatTime(84), "1:24");
  assert.equal(formatTime(9), "0:09");
  assert.equal(formatTime(600), "10:00");
  assert.equal(tierWord("easy"), "Easy");
  assert.equal(tierWord("standard"), "Standard");
  assert.equal(tierWord("hard"), "Hard");
  const text = buildShareText({ dateKey: "2026-11-28", seconds: 84, streak: 6, tier: "hard" });
  assert.equal(
    text,
    "Balance the Books · Nov 28 (Hard) — solved in 1:24 · Streak: 6\\n" +
      "Play today's puzzle: https://balance-the-books.vercel.app",
  );
});

console.log("\\n" + passed + " passed, " + failures.length + " failed");
if (failures.length) process.exit(1);
`;

writeFileSync(join(staging, "driver.ts"), driver);
execFileSync(
  esbuildBin,
  [
    join(staging, "driver.ts"),
    "--bundle",
    "--platform=node",
    "--format=esm",
    `--outfile=${join(staging, "driver.mjs")}`,
  ],
  { stdio: "inherit" },
);
execFileSync(process.execPath, [join(staging, "driver.mjs")], {
  stdio: "inherit",
});
