import { useEffect, useMemo, useRef, useState } from "react";
import { longDate, todayKey } from "./lib/dates";
import {
  formatMoney,
  formatTileAmount,
  generatePuzzle,
  isWinningSelection,
  selectionTotal,
  tierHeadline,
} from "./lib/puzzle";
import {
  formatCountdown,
  isSolvedToday,
  puzzleAvailability,
  recordSolve,
  streakForDisplay,
  type StreakState,
} from "./lib/streak";
import { loadStreakState, saveStreakState } from "./lib/storage";
import { buildShareText, formatTime } from "./lib/share";

type Mode = "playing" | "won" | "done" | "replay";

const HUB_URL = "https://powerties-apps.vercel.app";

export default function App() {
  const [streak, setStreak] = useState<StreakState>(() => loadStreakState());
  const [puzzleKey, setPuzzleKey] = useState<string>(() => todayKey());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const puzzle = useMemo(() => generatePuzzle(puzzleKey), [puzzleKey]);
  const alreadySolved = isSolvedToday(streak, puzzleKey);

  const [mode, setMode] = useState<Mode>(alreadySolved ? "done" : "playing");
  const [selected, setSelected] = useState<ReadonlySet<number>>(
    alreadySolved ? new Set(puzzle.solution) : new Set(),
  );
  const [revealed, setRevealed] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [running, setRunning] = useState(false);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const startRef = useRef<number | null>(null);

  const displayStreak = streakForDisplay(streak, puzzleKey);
  const total = selectionTotal(puzzle, selected);
  const diff = puzzle.target - total;

  // Once-per-day lockout: today's puzzle may be the "next" one and
  // still inside its unlock window (solved the previous puzzle less
  // than 12 hours ago, or before today's date even started).
  const availability = puzzleAvailability(streak, puzzleKey, nowMs);
  const blocked = availability === "locked";
  const unlockAt = streak.nextUnlockAt;

  // Clock — keeps the countdown live and notices the unlock moment
  // and the calendar rollover without a manual refresh.
  useEffect(() => {
    const tick = () => setNowMs(Date.now());
    const id = window.setInterval(tick, 500);
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // Day rollover — once the calendar has moved on AND the next puzzle
  // is unlocked, swap it in and reset the board.
  useEffect(() => {
    const t = todayKey();
    if (t === puzzleKey) return;
    if (puzzleAvailability(streak, t, nowMs) === "locked") return;
    setPuzzleKey(t);
    setSelected(new Set());
    setRevealed(false);
    setElapsed(0);
    startRef.current = null;
    setRunning(false);
    setShareNote(null);
    setMode(isSolvedToday(streak, t) ? "done" : "playing");
  }, [nowMs, puzzleKey, streak]);

  // Timer — runs from the first tap until the win.
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      if (startRef.current != null) {
        setElapsed(Math.floor((performance.now() - startRef.current) / 1000));
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [running]);

  function startTimerIfNeeded() {
    if (startRef.current == null) {
      startRef.current = performance.now();
      setRunning(true);
    }
  }

  function toggleTile(index: number) {
    if (mode === "done" || mode === "won") return;
    startTimerIfNeeded();
    const next = new Set(selected);
    if (next.has(index)) next.delete(index);
    else next.add(index);
    setSelected(next);
    if (isWinningSelection(puzzle, next)) {
      const seconds =
        startRef.current != null
          ? Math.floor((performance.now() - startRef.current) / 1000)
          : elapsed;
      setElapsed(seconds);
      if (mode === "playing") {
        const updated = recordSolve(streak, puzzleKey, seconds, Date.now());
        setStreak(updated);
        saveStreakState(updated);
        setMode("won");
      } else {
        setMode("replay");
        setRevealed(false);
        setShareNote("Solved again — nice. Today's streak is already counted.");
      }
      setRunning(false);
    }
  }

  function clearPicks() {
    if (mode === "done" || mode === "won") return;
    setSelected(new Set());
    setRevealed(false);
  }

  function playAgain() {
    // Replay for fun: the day is already counted, nothing re-records.
    setSelected(new Set());
    setRevealed(false);
    setElapsed(0);
    startRef.current = null;
    setRunning(false);
    setShareNote(null);
    setMode("replay");
  }

  async function share() {
    const seconds =
      mode === "done" || mode === "won"
        ? (streak.lastSolveSeconds ?? elapsed)
        : elapsed;
    const text = buildShareText({
      dateKey: puzzleKey,
      seconds,
      streak: streakForDisplay(streak, puzzleKey),
      tier: puzzle.tier,
    });
    try {
      if (navigator.share) {
        await navigator.share({ text });
        setShareNote(null);
        return;
      }
      throw new Error("no share sheet");
    } catch {
      try {
        await navigator.clipboard.writeText(text);
        setShareNote("Result copied — paste it anywhere.");
      } catch {
        setShareNote(text);
      }
    }
  }

  const solved = mode === "won" || mode === "done";
  const tilesLocked = solved;

  const countdown =
    unlockAt != null && nowMs < unlockAt ? (
      <p className="btb-countdown" role="timer">
        Next puzzle in {formatCountdown(unlockAt - nowMs)}
      </p>
    ) : null;

  // Keith's rule for all games: the way out to the other apps is a
  // proper button at the END of an end-state panel — never a link at
  // the top or in the middle of the game.
  const exploreButton = (
    <div className="btb-explore">
      <a className="btb-btn btb-btn-explore" href={HUB_URL}>
        Explore the other PowerTies apps
      </a>
    </div>
  );

  return (
    <main className="btb-shell">
      <header className="btb-header">
        <p className="btb-eyebrow">PowerTies · Daily Puzzle</p>
        <h1 className="btb-title">Balance the Books</h1>
        <p className="btb-date">{longDate(puzzleKey)}</p>
        {!blocked && <p className="btb-tier">{tierHeadline(puzzle.tier)}</p>}
        <div className="btb-stats" aria-label="Your streaks">
          <span className="btb-stat">
            Streak <strong>{displayStreak}</strong>
          </span>
          <span className="btb-stat">
            Best <strong>{streak.bestStreak}</strong>
          </span>
          <span className="btb-stat">
            Time <strong>{formatTime(elapsed)}</strong>
          </span>
        </div>
      </header>

      {blocked ? (
        <section className="btb-banner btb-banner-win btb-locked" role="status">
          <h2>One puzzle a day.</h2>
          <p>
            You balanced the last set of books, and the lesson gets a
            day to settle before the next one. Today's puzzle unlocks
            when the countdown ends.
          </p>
          {countdown}
          {exploreButton}
        </section>
      ) : (
        <>
          <p className="btb-intro">
            Close out the day. Below are today's transactions — some of them
            make up the bank deposit, and the rest don't belong in it. Tap the
            ones that add up to the deposit <em>exactly</em>.
          </p>

          <section className="btb-target" aria-label="Today's deposit target">
            <div>
              <p className="btb-target-label">Today's bank deposit</p>
              <p className="btb-target-value">{formatMoney(puzzle.target)}</p>
            </div>
            <div className="btb-total">
              <p className="btb-target-label">Your picks total</p>
              <p className="btb-total-value">{formatMoney(total)}</p>
              <p className="btb-diff" role="status">
                {solved
                  ? "Balanced to the dollar."
                  : selected.size === 0
                    ? "Tap transactions to start."
                    : diff > 0
                      ? `${formatMoney(diff)} to go`
                      : diff < 0
                        ? `Over by ${formatMoney(-diff)}`
                        : "Balanced to the dollar."}
              </p>
            </div>
          </section>

          {solved && (
            <section className="btb-banner btb-banner-win btb-locked" role="status">
              <h2>Today's books are balanced.</h2>
              <p>
                {mode === "won" ? (
                  <>
                    Solved in {formatTime(elapsed)} · Streak: {displayStreak}{" "}
                    · Best: {streak.bestStreak}
                  </>
                ) : (
                  <>
                    You solved today's puzzle in{" "}
                    {formatTime(streak.lastSolveSeconds ?? 0)} · Streak:{" "}
                    {displayStreak} · Best: {streak.bestStreak}
                  </>
                )}
              </p>
              {countdown}
              <div className="btb-banner-actions">
                <button
                  type="button"
                  className="btb-btn btb-btn-primary"
                  onClick={share}
                >
                  Share your result
                </button>
                <button
                  type="button"
                  className="btb-btn btb-btn-quiet"
                  onClick={playAgain}
                >
                  Play it again for fun
                </button>
              </div>
              {shareNote ? <p className="btb-note">{shareNote}</p> : null}
              {exploreButton}
            </section>
          )}

          {mode === "replay" && shareNote && (
            <p className="btb-note btb-note-center">{shareNote}</p>
          )}

          {revealed && !solved && (
            <section className="btb-banner" role="status">
              <h2>That's the mix.</h2>
              <p>
                The highlighted transactions are the ones in today's deposit.
                Clear your picks and try to rebuild it yourself — solving still
                counts.
              </p>
            </section>
          )}

          <section className="btb-grid" aria-label="Today's transactions">
            {puzzle.tiles.map((tile, i) => {
              const isPicked = selected.has(i);
              const isAnswer = revealed && puzzle.solution.includes(i);
              return (
                <button
                  key={tile.id}
                  type="button"
                  className={[
                    "btb-tile",
                    tile.amount < 0 ? "btb-tile-out" : "btb-tile-in",
                    isPicked ? "btb-tile-picked" : "",
                    isAnswer ? "btb-tile-answer" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  aria-pressed={isPicked}
                  disabled={tilesLocked}
                  onClick={() => toggleTile(i)}
                >
                  <span className="btb-tile-label">{tile.label}</span>
                  <span className="btb-tile-amount">
                    {formatTileAmount(tile.amount)}
                  </span>
                </button>
              );
            })}
          </section>

          {!solved && (
            <div className="btb-actions">
              <button type="button" className="btb-btn" onClick={clearPicks}>
                Clear picks
              </button>
              <button
                type="button"
                className="btb-btn"
                onClick={() => setRevealed(true)}
                disabled={revealed}
              >
                See the answer
              </button>
            </div>
          )}
        </>
      )}

      <footer className="btb-footer">
        <p>
          No losing here — only solving. One scored play a day, and a
          fresh day's books land every morning.
        </p>
        <p className="btb-footer-brand">
          Balance the Books is a free daily puzzle from PowerTies
          Consulting Group.
        </p>
      </footer>
    </main>
  );
}
