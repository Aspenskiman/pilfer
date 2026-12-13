# Pilfer

White elephant gift exchange you play live: a big screen (the **stage**) shows the game,
and everyone plays from their own phone. Open a gift or steal one, revenge turns when you
get robbed, a lock on the third steal, and **The Pit**: trade your pick with anyone who
hasn't gone yet, at any point in the game.

Live (temporary address): https://pilfer-lac.vercel.app
Formerly called Jamble. The Supabase project and some Stripe names still say Jamble.

## Stack

- Next.js 16 (App Router) + React 19 + Tailwind 4, hosted on Vercel
- Supabase: host sign-in, Postgres with row-level security, realtime, `gift-images` storage
- Stripe Checkout for paid games (one price per game, see `constants/tiers.ts`)
- Optional: Sentry (errors) and PostHog (analytics), both off until their keys are set

## Run it locally

```bash
npm ci
cp .env.example .env.local   # fill in the Supabase and Stripe test keys
npm run dev                  # http://localhost:3000
```

Checks before you push:

```bash
npx tsc --noEmit
npm run lint
npm run build
```

## How a game works

| Screen | Path | Who |
|---|---|---|
| Landing, pricing | `/` | everyone |
| Demo vs computer players | `/demo` | anyone, no account |
| Host dashboard, new game | `/dashboard`, `/dashboard/new` | signed-in host |
| Join with a code | `/join`, `/join/[code]` | players (no account, just a name) |
| Add your gift | `/game/[code]/submit` | players |
| Waiting room | `/game/[code]` | players |
| Phone controller | `/game/[code]/play` | players |
| Big screen | `/game/[code]/stage` | host's laptop or TV |
| Recap | `/game/[code]/recap` | everyone, once the host opens it |

All game rules live in Postgres functions (`pilfer_*`), so phones can't cheat. Clients can
only read; every write goes through a function that checks the player's session token.

## Database

Run these in the Supabase SQL editor, in order, on a new project:

1. `supabase/schema.sql`
2. `supabase/migrations/001_pilfer_schema_update.sql` through `005_the_pit.sql`

Each migration is safe to re-run. 004 is applied to the live `jamble` project (Nov 13 2026). 005 (pick trading) is not applied yet; apply it before deploying code that uses it.

## Branches and deploys

- `launch` is what Vercel serves in production. Merging to `launch` deploys.
- `master` is the GitHub default branch but was behind `launch` as of Dec 2026.
- Work on a feature branch and open a pull request into `launch`.

## Launching

`LAUNCH.md` is the step-by-step runbook: env vars, Stripe webhook, Supabase auth URLs, and a
rehearsal checklist to run with real phones before inviting people.
