# Contributing

Thanks for helping. For anything larger than a small fix, please open an issue first so we can agree on the approach.

## Set up

```sh
corepack enable
pnpm install
pnpm dev
```

## Before you open a pull request

```sh
pnpm check
pnpm test:e2e
```

- Keep a pull request to one change, and say how you tested it.
- Add a test for new behavior and for every bug you fix.
- Add a comment only when the code cannot show the reason.

## What the code relies on

- **The page shows only what happened.** Every number and state on screen comes from an event of the run. Do not add decorative telemetry.
- **Recorded and live runs share one path.** Components never ask which one is playing, apart from the `REPLAY` badge.
- **State changes only in the reducer,** `src/lib/run/reducer.ts`.
- **Only `/api/contact` can send email.** `tests/unit/send-isolation.test.ts` fails if any other module can reach the sender.
- **Environment variables are read in `src/env.ts` only.**
- **Everything works with a keyboard and with reduced motion.**
