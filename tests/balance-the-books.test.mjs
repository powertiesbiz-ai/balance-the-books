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
 *  - Lockout (once-per-day rule): unlock = later of next day's start
 *    and solve + 12h; locked/open availability across the boundary;
 *    migration of pre-rule saved states; countdown formatting; the
 *    lockout never breaks a streak by itself.
 *  - Shared hub key: every save also writes
 *    powerties-games:streak:balance-the-books in the hub's shape.
 *  - Share text: the exact published format, tier word included.
 *  - Explore button (Keith's all-games rule): the way out to the
 *    other apps is a button-styled link to the hub at the END of the
 *    two end-state panels (solved + locked) — never a link at the
 *    top or in the middle of the game (checked against the App/CSS
 *    source, which is what this harness can reach).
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
for (const f of ["prng.ts", "dates.ts", "puzzle.ts", "streak.ts", "share.ts", "storage.ts"]) {
  cpSync(join(root, "src", "lib", f), join(staging, "lib", f));
}

const driver = `
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addDays, startOfDayMs } from "./lib/dates";
import {
  generatePuzzle, solvePuzzle, isWinningSelection,
  tierForDate, puzzleMetrics, tierWord,
  type Tile,
} from "./lib/puzzle";
import {
  emptyStreakState, recordSolve, isSolvedToday, streakForDisplay,
  computeUnlockAt, isLockedOut, puzzleAvailability, formatCountdown,
  normalizeStreakState,
} from "./lib/streak";
import { buildShareText, formatTime } from "./lib/share";
import { loadStreakState, saveStreakState, SHARED_STREAK_KEY } from "./lib/storage";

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

// ── Lockout: once-per-day rule ────────────────────────────────────────
// Local-time instants on day D = 2026-11-27 (built with the local Date
// constructor on both sides, so these hold in any timezone).
const at = (dayOffset: number, h: number, m = 0) =>
  new Date(2026, 10, 27 + dayOffset, h, m, 0).getTime();

check("lockout: solve at 07:00 unlocks at the next day's start", () => {
  assert.equal(computeUnlockAt(D, at(0, 7)), at(1, 0));
  assert.equal(computeUnlockAt(D, at(0, 7)), startOfDayMs(addDays(D, 1)));
});

check("lockout: solve at 14:00 unlocks 12 hours later, at 02:00", () => {
  assert.equal(computeUnlockAt(D, at(0, 14)), at(1, 2));
});

check("lockout: solve at 23:30 unlocks at 11:30 the next day", () => {
  assert.equal(computeUnlockAt(D, at(0, 23, 30)), at(1, 11, 30));
});

check("lockout: unknown solve time falls back to the next day's start", () => {
  assert.equal(computeUnlockAt(D, null), startOfDayMs(addDays(D, 1)));
});

check("lockout: recordSolve persists the unlock; availability flips at the moment", () => {
  const s = recordSolve(emptyStreakState(), D, 95, at(0, 14));
  assert.equal(s.lastSolveAt, at(0, 14));
  assert.equal(s.nextUnlockAt, at(1, 2));
  assert.ok(isLockedOut(s, at(1, 1, 59)));
  assert.ok(!isLockedOut(s, at(1, 2)), "open exactly at the unlock moment");
  assert.equal(puzzleAvailability(s, D, at(0, 15)), "solved");
  assert.equal(puzzleAvailability(s, addDays(D, 1), at(1, 1)), "locked");
  assert.equal(puzzleAvailability(s, addDays(D, 1), at(1, 2)), "open");
  assert.equal(puzzleAvailability(emptyStreakState(), D, at(0, 9)), "open");
});

check("lockout: same-day re-solve keeps the first solve's unlock moment", () => {
  const s1 = recordSolve(emptyStreakState(), D, 95, at(0, 14));
  const s2 = recordSolve(s1, D, 40, at(0, 18));
  assert.equal(s2.nextUnlockAt, at(1, 2), "unlock is not pushed out by a replay");
  assert.equal(s2.lastSolveAt, at(0, 14));
});

check("lockout: migration of a pre-rule saved state (no solve time recorded)", () => {
  const s = normalizeStreakState({
    lastSolvedDate: D, currentStreak: 2, bestStreak: 3,
    solvedDate: D, lastSolveSeconds: 95,
  });
  assert.equal(s.currentStreak, 2);
  assert.equal(s.bestStreak, 3);
  assert.equal(s.lastSolveSeconds, 95);
  assert.equal(s.lastSolveAt, null);
  assert.equal(s.nextUnlockAt, startOfDayMs(addDays(D, 1)),
    "unlock falls back to tomorrow 00:00 local");
});

check("lockout: migration with a recorded late solve uses the later of the two", () => {
  const s = normalizeStreakState({
    lastSolvedDate: D, currentStreak: 1, bestStreak: 1,
    solvedDate: D, lastSolveSeconds: 60, lastSolveAt: at(0, 23, 30),
  });
  assert.equal(s.nextUnlockAt, at(1, 11, 30));
  const fresh = normalizeStreakState({});
  assert.deepEqual(fresh, emptyStreakState());
});

check("lockout: countdown formatting", () => {
  assert.equal(formatCountdown(7 * 3600_000 + 42 * 60_000 + 10_000), "7:42:10");
  assert.equal(formatCountdown(0), "0:00:00");
  assert.equal(formatCountdown(65_000), "0:01:05");
  assert.equal(formatCountdown(26 * 3600_000), "26:00:00");
  assert.equal(formatCountdown(-1), "0:00:00", "never negative");
});

check("lockout: the lockout never breaks a streak by itself", () => {
  // Solve at 23:00 — the next puzzle stays locked until 11:00 the
  // next day, but solving it that same calendar day still extends.
  let s = recordSolve(emptyStreakState(), D, 95, at(0, 23));
  assert.equal(puzzleAvailability(s, addDays(D, 1), at(1, 10)), "locked");
  s = recordSolve(s, addDays(D, 1), 80, at(1, 11, 5));
  assert.equal(s.currentStreak, 2, "late unlock, same-day solve, streak extends");
  assert.equal(s.bestStreak, 2);
});

// ── Shared hub streak key ─────────────────────────────────────────────
check("shared hub key: every save writes the hub shape under the shared key", () => {
  const mem = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
    setItem: (k: string, v: string) => { mem.set(k, v); },
    removeItem: (k: string) => { mem.delete(k); },
  };
  try {
    assert.equal(SHARED_STREAK_KEY, "powerties-games:streak:balance-the-books");
    const s1 = recordSolve(emptyStreakState(), D, 95, at(0, 14));
    saveStreakState(s1);
    const raw1 = mem.get(SHARED_STREAK_KEY);
    assert.ok(raw1, "shared key written on solve");
    assert.deepEqual(JSON.parse(raw1), { current: 1, best: 1, lastPlayed: D });
    // The game's own record still round-trips through the same save.
    assert.deepEqual(loadStreakState(), s1);
    const s2 = recordSolve(s1, addDays(D, 1), 80, at(1, 12));
    saveStreakState(s2);
    assert.deepEqual(JSON.parse(mem.get(SHARED_STREAK_KEY)!),
      { current: 2, best: 2, lastPlayed: addDays(D, 1) },
      "shared key follows every state change");
  } finally {
    delete (globalThis as any).localStorage;
  }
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

// ── Explore-other-apps button (Keith's all-games rule) ───────────────
// A proper button at the END of an end-state panel — never a link at
// the top or in the middle of the game. Source-level checks: this
// harness bundles the lib, so the App/CSS source is what it can pin.
const appRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const appSrc = readFileSync(join(appRoot, "src", "App.tsx"), "utf8");
const cssSrc = readFileSync(join(appRoot, "src", "game.css"), "utf8");

check("ui: explore is a button-styled link to the hub, used at both end states", () => {
  assert.ok(appSrc.includes("Explore the other PowerTies apps"), "button label present");
  assert.ok(
    appSrc.includes('const HUB_URL = "https://powerties-apps.vercel.app"'),
    "hub URL is the apps hub",
  );
  assert.ok(appSrc.includes("btb-btn btb-btn-explore"), "explore element carries button classes");
  assert.ok(appSrc.includes("href={HUB_URL}"), "explore element links to the hub");
  assert.equal(
    appSrc.split("{exploreButton}").length - 1, 2,
    "rendered in exactly the two end-state panels",
  );
  assert.ok(!appSrc.includes("btb-hub-link"), "old text-link class gone from the App");
  assert.ok(!appSrc.includes("Visit the PowerTies apps hub"), "old link text gone");
  assert.ok(cssSrc.includes(".btb-btn-explore"), "explore button styling defined");
  assert.ok(!cssSrc.includes(".btb-hub-link"), "old link styling gone");
});

check("ui: no explore affordance at the top or middle; end panels render it last", () => {
  const header = appSrc.slice(appSrc.indexOf("<header"), appSrc.indexOf("</header>"));
  assert.ok(
    !header.includes("exploreButton") && !header.includes("HUB_URL"),
    "header carries no hub affordance",
  );
  const afterPanels = appSrc.slice(appSrc.indexOf('{mode === "replay"'));
  assert.ok(
    !afterPanels.includes("exploreButton"),
    "grid, play controls and footer carry no explore button",
  );
  const solvedPanel = appSrc.slice(appSrc.indexOf("Today's books are balanced"));
  const solvedSlice = solvedPanel.slice(0, solvedPanel.indexOf("</section>"));
  assert.ok(
    solvedSlice.indexOf("{exploreButton}") > solvedSlice.indexOf("Play it again for fun"),
    "solved panel: explore button renders after the action buttons",
  );
  const lockedPanel = appSrc.slice(appSrc.indexOf("One puzzle a day."));
  const lockedSlice = lockedPanel.slice(0, lockedPanel.indexOf("</section>"));
  assert.ok(
    lockedSlice.indexOf("{exploreButton}") > lockedSlice.indexOf("{countdown}"),
    "locked panel: explore button renders after the countdown",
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
