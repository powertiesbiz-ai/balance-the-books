# Balance the Books

A free daily numbers puzzle from PowerTies. You are closing out a small
business's day: the bank deposit is the target, and you tap the day's
transactions — sales, refunds, supply runs, fees — that add up to it
exactly. Same puzzle for everyone each day, a two-minute solve, a
streak to protect, and a shareable result. Part of the PowerTies Apps
hub, listed in the Finance part as a free app.

- **Live:** https://balance-the-books.vercel.app
- **Stack:** Vite 5 + React 18 + TypeScript, plain CSS. No backend.
- **How it works:** the puzzle is generated in the browser from the
  calendar date (seeded PRNG), so every player gets the same puzzle on
  the same day with no server. The generator only accepts a candidate
  after a solver proves it has exactly one solution subset. Streaks
  live in the player's own browser (localStorage) — there is no player
  database, by design.
- **Play:** no sign-in. The hub card opens it free, signed in or out
  (the MLOT free-app precedent).

## Develop

```bash
npm install
npm run dev     # local dev server
npm test        # generator/streak/share tests against src/lib
npm run build   # tsc + vite build
```

Difficulty ramps gently across the week by tile count: Mon–Tue 6,
Wed–Thu 7, Fri–Sat 8, Sun 7.
