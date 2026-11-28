#!/usr/bin/env node
/**
 * balance-the-books.test.mjs — the v1 test plan, run against the app's
 * real lib code (src/lib), staged and bundled with esbuild, executed
 * under node. Prints PASS/FAIL per assertion and exits non-zero on any
 * failure.
 *
 * Coverage:
 *  - Generator: solvability + EXACTLY ONE solution across 365 dates,
 *    determinism, tile-count ramp, amount ranges, unique labels,
 *    at least one money-out tile, healthy positive target.
 *  - Win detection: the solution set wins; partial sets don't; a
 *    handcrafted puzzle with negative tiles behaves.
 *  - Streak logic: first solve, same-day re-solve (no double count),
 *    next-day extension, miss-a-day break, display liveness, best.
 *  - Share text: the exact published format.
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
  generatePuzzle, solvePuzzle, tileCountForDate, isWinningSelection,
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

check("generator: tile-count ramp by weekday", () => {
  // 2026-11-23 is a Monday … 2026-11-29 a Sunday.
  const expect: Record<string, number> = {
    "2026-11-23": 6, "2026-11-24": 6, "2026-11-25": 7, "2026-11-26": 7,
    "2026-11-27": 8, "2026-11-28": 8, "2026-11-29": 7,
  };
  for (const [key, n] of Object.entries(expect)) {
    assert.equal(tileCountForDate(key), n, key);
    assert.equal(generatePuzzle(key).tiles.length, n, key);
  }
});

check("generator: amounts whole dollars within $8–$480, labels unique, has a money-out tile", () => {
  for (const key of yearKeys) {
    const p = generatePuzzle(key);
    const labels = new Set(p.tiles.map((t) => t.label));
    assert.equal(labels.size, p.tiles.length, key + " duplicate label");
    assert.ok(p.tiles.some((t) => t.amount < 0), key + " no negative tile");
    for (const t of p.tiles) {
      assert.ok(Number.isInteger(t.amount), key + " non-integer");
      assert.ok(Math.abs(t.amount) >= 8 && Math.abs(t.amount) <= 480,
        key + " amount out of range: " + t.amount);
    }
  }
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
  const p = { dateKey: "2026-11-28", tiles, target: 240, solution: [0, 1, 2] };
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
check("share: exact format", () => {
  assert.equal(formatTime(84), "1:24");
  assert.equal(formatTime(9), "0:09");
  assert.equal(formatTime(600), "10:00");
  const text = buildShareText({ dateKey: "2026-11-28", seconds: 84, streak: 6 });
  assert.equal(
    text,
    "Balance the Books · Nov 28 — solved in 1:24 · Streak: 6\\n" +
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
