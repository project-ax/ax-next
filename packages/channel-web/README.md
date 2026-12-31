# `@ax/channel-web`

The browser UI for ax-next: the agent workspace, plus setup, sign-in and Settings. (The older chat screen was deleted in TASK-360; `/chat` now lands on `/`.)

## Getting started

```bash
pnpm install
pnpm --filter @ax/channel-web dev
```

Open http://localhost:5173. You'll see a login screen — click **Sign in with Google**. (It's a mock; no real OAuth round-trip happens. We just hand you a session cookie and pretend.)

You sign in as **Alice** (`alice@local`, regular user) by default. To sign in as the admin, hit `http://localhost:5173/api/auth/callback?user=u1` directly — that gives you the admin session, which unlocks the admin entries in the user menu.

## Two seeded users

| User | Email | Role |
|------|-------|------|
| `u1` | `admin@local` | admin |
| `u2` | `alice@local` | user |

## Mock data

Lives in `.mock-data/` at the package root. JSON files per collection: `users.json`, `agents.json`, `sessions.json`, `messages.json`, `teams.json`, `team-memberships.json`. Gitignored. Survives Vite restarts.

To reset: `rm -rf .mock-data/` and restart the dev server. The next launch re-seeds from `mock/seed.ts`.

## Testing

```bash
pnpm --filter @ax/channel-web test
```

Tests cover: design tokens, mock store + auth + sessions + completions + admin endpoints, every UI component, every state machine. ~120 tests, all hermetic (no shared state between tests).

## App screens in Storybook

```bash
pnpm storybook
```

Run it from the repo root and open http://localhost:6008. It builds what it needs, then shows the app's screens and, under "Building blocks", every `@project-ax/ui` part. They're two Storybooks sharing a sidebar, so ports 6006 and 6008 both need to be free. For the app's screens alone, use `pnpm --filter @ax/channel-web storybook`.

Every main screen, with made-up data and no backend. Each story is the whole app at one address. Use the toolbar to switch between phone, tablet and desktop, and between light and dark.

- **Stories** live in `stories/`, their sample data in `stories/data/`. A story names an address, a heading to wait for, and any answers that differ from the defaults in `data/base.ts`.
- **Every request needs a sample answer.** One without an answer is logged in the console and fails the story's test. Nothing reaches a network.
- **All of the data is invented.** Please keep it that way: no copies from a real or dev deployment.
- **Code text uses a fallback font.** The app loads its code font from Google, and stories stay offline.
- **The date is stopped** (`stories/lib/clock.ts`), so "5 min ago" stays 5 minutes ago.

CI (`app-stories`) checks each screen's screenshot, accessibility and sideways scroll. When you change a screen on purpose, remake the screenshots, look at them, and commit them:

```bash
pnpm --filter @ax/channel-web stories:update
```

That needs Docker, because fonts render differently on each system and we'd rather not argue with pixels. Problems we already know about are listed in `stories-test/known-problems.json`. The list is only meant to get shorter.

CI also clicks through rows, menus and the message box in two browsers, Chromium and WebKit (Safari's engine), because a row that works in one can be dead in the other. No pictures and no Docker:

```bash
pnpm --filter @ax/channel-web exec playwright install chromium webkit   # the first time
pnpm --filter @ax/channel-web build-storybook
pnpm --filter @ax/channel-web exec playwright test rows-and-menus
```

## Building for production

```bash
pnpm --filter @ax/channel-web build
```

Outputs to `dist/`. The mock backend is **not** in the production bundle — it's loaded via dynamic import inside the Vite plugin's `configureServer` hook, which only runs in dev/preview. You can verify with:

```bash
grep -r "createMockHandler\|mockMiddleware" dist/ || echo "OK: mock not in production"
```

## When the real backend lands

The mock implements `/api/auth/*`, `/api/agents`, `/api/chat/*`, `/api/admin/*`. When Week 9.5 (`@ax/auth`, `@ax/http-server`, `@ax/agents`) and Week 10–12 (`@ax/conversations`, `@ax/channel-chat-ui`) ship, the migration is:

1. The React tree (`src/`) survives unchanged. URL constants stay the same.
2. `mock/` directory gets deleted.
3. The `configureServer` plugin in `vite.config.ts` gets removed.
4. `@ax/channel-web` becomes a plugin that registers HTTP routes against `@ax/http-server`. The handlers live where `mock/` used to.

See `docs/plans/2026-04-25-chat-ui-pulled-forward.md` for the full handoff context.

## What's NOT in the MVP

- File uploads (the attach button is disabled — `/api/files/*` isn't implemented).
- Team management UI (read-only list; full CRUD ships with Week 9.5).
- Real auth / real persistence / real LLM streaming.

## Security posture (MVP)

This is the part we want to be loud about: **MVP ships pre-canary**. The `@ax/scanner-canary` plugin — the thing that vetoes outbound messages containing secrets and redacts LLM output — isn't wired in yet. It's tracked for Week 13+.

In the meantime, the admin panel renders a persistent banner saying so. We trust ourselves with our internal data, but we wouldn't ship this to outside users without canary in place — and neither should you. If you're standing up a deployment, please respect the banner.

## Manual smoke (12 steps)

See [`MANUAL_ACCEPTANCE.md`](./MANUAL_ACCEPTANCE.md) for the full runbook — login, send a message, admin flows, theme, collapse, edit-retry, agent switch.
