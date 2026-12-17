# Final, 2026-12 (after S8-6)

Measured at commit `f9cf5dc00`. It sits next to `../2026-11-baseline/` (base commit `5e8fd3a76`) and uses the
baseline's own scope and method, so the numbers compare. Counts and story results only: nothing here comes from a
live surface or dev data.

Compare for function, not looks. The goal of the migration is that behaviour stays the same while pages reuse
package components (basic and composed) instead of re-implementing them. A page that looks a little different but
does the same thing is the expected result.

## Inventory counts (spec section 6.1, `packages/channel-web/src`, tests excluded)

| Measure | Baseline | Final |
|---|---|---|
| `.tsx` files | 212 | 201 (25 of them composites) |
| files with `className` | 202 | 20 (all 20 are composites) |
| raw `<div>` | 608 | 22 (21 in composites, 1 elsewhere) |
| arbitrary `[Npx]` values | 554 in 104 files | 0 in 0 files |
| arbitrary font sizes (`text-[Npx]`) | about 350 across 15 distinct sizes | 0 |
| `text-sm text-muted-foreground` | 87 | 0 |
| `text-xs text-muted-foreground` | 60 | 0 |
| `flex flex-col gap-2` | 52 | 0 |
| `flex flex-col gap-3` + `gap-4` | 68 (together) | 0 + 0 |
| `flex justify-end gap-2` | 18 | 0 |
| tokenized text-role sizes | 51 uses of tokenized sizes (not the same measure) | 7 distinct role sizes (+ the 16px touch field size) |
| dead code (`ProviderRow`, `KeyForm`, `StatusDot`, `AgentStateLabel`, `AdminPaneHeader`, `AdminNavItem`) | 6 names present | 0 references left |
| test files | 399 | 469 |
| test files using `querySelector` / `toHaveClass` | 84 (200 + 92 occurrences) | 111 (396 + 147 occurrences) |

Notes on comparability:
- The baseline's per-size font counts (`text-[13px]` x122 and so on) have no "after" row: the final count of
  arbitrary font sizes is 0, so there is nothing to list.
- "Tokenized sizes" is not a like-for-like row. The baseline counted uses of Tailwind's named sizes (51); the final
  command counts the distinct role sizes in `packages/ui/src/foundation/tokens.ts`. Both are shown, but they
  measure different things.
- The test-coupling rows went up, not down (test files 399 to 469; files using `querySelector`/`toHaveClass` 84 to 111). This README does not claim the coupling shrank. The count does not separate class assertions from plain DOM queries, and this pass did not find why the number grew. It is a known gap for a later pass.
- The six dead-code names have no remaining reference under `packages/channel-web/src`.

Commands (from the repo root; the same ones the baseline method uses):

```bash
F=$(git ls-files 'packages/channel-web/src/*.tsx' | grep -v -e '/__tests__/' -e '\.test\.tsx$')
C=$(echo "$F" | grep '/composites/')
echo "tsx files: $(echo "$F" | wc -l) (composites $(echo "$C" | wc -l))"
echo "files with className: $(echo "$F" | xargs grep -l 'className' | wc -l) (composites $(echo "$C" | xargs grep -l 'className' | wc -l))"
echo "raw <div>: $(echo "$F" | xargs grep -o '<div[ >]' | wc -l) (composites $(echo "$C" | xargs grep -o '<div[ >]' | wc -l))"
echo "arbitrary [Npx]: $(echo "$F" | xargs grep -oE '\[[0-9.]+px\]' | wc -l) in $(echo "$F" | xargs grep -lE '\[[0-9.]+px\]' | wc -l) files"
echo "arbitrary font sizes:"; echo "$F" | xargs grep -ohE 'text-\[[0-9.]+px\]' | sort | uniq -c
for s in 'text-sm text-muted-foreground' 'text-xs text-muted-foreground' 'flex flex-col gap-2' 'flex flex-col gap-3' 'flex flex-col gap-4' 'flex justify-end gap-2'; do echo "$s: $(echo "$F" | xargs grep -o "$s" | wc -l)"; done
echo "text-role sizes: $(grep -oE "size: '[0-9.]+px'" packages/ui/src/foundation/tokens.ts | sort -u | wc -l) (+ the 16px touch field size)"
T=$(git ls-files 'packages/channel-web/src/*.test.ts' 'packages/channel-web/src/*.test.tsx')
echo "test files: $(echo "$T" | wc -l); using querySelector/toHaveClass: $(echo "$T" | xargs grep -lE 'querySelector|toHaveClass' | wc -l); querySelector $(echo "$T" | xargs grep -o 'querySelector' | wc -l), toHaveClass $(echo "$T" | xargs grep -o 'toHaveClass' | wc -l)"
git grep -n -w -e ProviderRow -e KeyForm -e StatusDot -e AgentStateLabel -e AdminPaneHeader -e AdminNavItem -- packages/channel-web/src | head   # prints nothing
```

## The qualitative rows (what carries each now)

Call counts are `<Name` JSX uses in `packages/channel-web/src` `.tsx`, tests excluded
(`git grep -hoE "<Name([ >/]|$)"`). All parts below are `@project-ax/ui` components unless noted.

| Spec row | Baseline | Now carried by | Calls | Composites left for it |
|---|---|---|---|---|
| list rows | about 20 implementations | `ListRow` | 65 in 40 files | none |
| navigation "active" style | 4 styles | `NavItem` | 10 in 5 files | none identified (`SidebarMenu` is a composite, not audited here) |
| confirm dialogs | about 22 hand-rolled | `ConfirmAction` | 37 in 30 files | none |
| other small dialogs | (part of the dialog count) | `FormDialog` | 26 in 23 files | none |
| loading | 5 languages | `AsyncState` | 110 in 59 files | `AgentLoadingPane`, `StillWorking` (composites that name loading; not audited for what they wrap) |
| error surfaces | 4 | `AsyncState` error state, and `Notice` | `Notice` 197 in 87 files | none |
| Save placement | 7 | `FormActions` and `SaveBar` | 16 in 15 files, and 14 in 14 files | none |
| time formatting | 7 formatters | `Timestamp` (and `formatTimestamp` for text) | `<Timestamp` 21 in 17 files; `formatTimestamp` 38 references | none |
| `Card` overrides | about 8 | `Card` takes no `className`, so none can exist | `Card` 49 in 40 files | none |
| centred-page framings | 5 | `FocusPage`, `BasePage` | 5 in 5 files, and 2 in 1 file | none |
| dialog widths | 7 | `FormDialog`'s three sizes (`sm`, `md`, `lg`) | `md` x17, `sm` x6, `lg` x1 | none |

Skeleton: no `<Skeleton` use is left in channel-web; loading goes through `AsyncState`.

The 25 composite files (the remaining `className` and raw `<div>` users) are listed by `ls
packages/channel-web/src/composites`. They are the places no package component fits yet, each wrapped in a
`CustomSection` with a reason on the page.

## Stories (committed)

- 372 stories (type story entries in `storybook-static/index.json`), each rendered in light and dark.
- One `pnpm --filter @project-ax/ui stories:update` run at this commit, in Docker: 812 Playwright tests, 812
  passed, 0 failed (39.2 minutes). The run also exercises the interaction checks, not only screenshots.
- 0 serious or critical axe violations. How this is backed: `packages/ui/stories-test/stories.spec.ts` runs
  axe (`AxeBuilder`) on every story and theme and fails the test if any violation has impact `serious` or
  `critical`. All 812 passed, so none were found. The run log does not print an axe line of its own; a pass of
  that test is the evidence. Minor and moderate impacts are not asserted on.
- Screenshot baselines are in `packages/ui/stories-test/__screenshots__/`. This run added only the six new
  `Components/Icon` images; no existing baseline moved.

## Live surfaces

Captured at main `4067956fe` on the local kind cluster, through `capture-baseline.ts --kind` (the baseline's own
script, its navigation updated in the commit before this one): 28 routes x light/dark x 1440/390 = 112 screenshots,
0 failed. Signed in as an admin; the script only navigates and GETs. The PNGs and the raw `axe.json` stay in
`~/ax-ui-eval/2026-12-final/` (they show dev data; this repo is public). Only `axe-summary.json` (rule id, impact,
node count per route) is committed here, next to `../2026-11-baseline/axe-summary.json`.

Axe serious + critical nodes per route (light theme, 1440 wide), baseline 2026-11 to now:

| Route | 2026-11 | 2026-12 | Rules left |
|---|---|---|---|
| `sign-in` | 0 | 0 | none |
| `today` | 1 | 1 | `label-content-name-mismatch` |
| `agent-conversation` | 1 | 1 | `label-content-name-mismatch` |
| `agent-files` | 1 | 1 | `label-content-name-mismatch` |
| `tasks` | 1 | 1 | `label-content-name-mismatch` |
| `task` | 1 | 1 | `label-content-name-mismatch` |
| `agent-settings-instructions` | 1 | 1 | `label-content-name-mismatch` |
| `agent-settings-model` | 1 | 1 | `label-content-name-mismatch` |
| `agent-settings-connectors` | 1 | 1 | `label-content-name-mismatch` |
| `agent-settings-slack` | 1 | 1 | `label-content-name-mismatch` |
| `agent-settings-apps` | 1 | 1 | `label-content-name-mismatch` |
| `agent-settings-memory` | 1 | 1 | `label-content-name-mismatch` |
| `agent-settings-skills` | 1 | 1 | `label-content-name-mismatch` |
| `agent-settings-routines` | 1 | 1 | `label-content-name-mismatch` |
| `settings-skills` | 0 | 0 | none |
| `settings-sites` | 0 | 0 | none |
| `settings-agents` | 1 | 0 | none |
| `settings-routines` | 0 | 0 | none |
| `settings-storage` | 0 | 0 | none |
| `admin-connectors` | 0 | 0 | none |
| `admin-ai-model-keys` | 0 | 0 | none |
| `admin-models` | 5 | 0 | none |
| `admin-helper-model` | 0 | 0 | none |
| `admin-sign-in-methods` | 0 | 0 | none |
| `admin-teams` | 0 | 0 | none |
| `admin-slack` | 0 | 0 | none |
| `admin-branding` | 1 | 0 | none |
| `admin-usage` | 5 | 0 | none |
| **Total** | **25** | **13** | |

Four routes fell to 0 (Agents, Models, Branding, Usage: 12 nodes in all, the baseline's 5-node counts on Models and
Usage and one node each on Agents and Branding). The 13 routes still at 1 are one `label-content-name-mismatch` node
per page, on the shell routes (Today, Tasks, the agent pages and the agent settings tabs); the standalone Settings
and Admin pages have none. That node is the sidebar's agent switcher: its accessible name leaves out text it shows. It was in the baseline
too, and is carded as TASK-1360. Models' 0 holds with its list loaded, not only on the skeleton.

Changes to how the routes are reached (the states themselves are the same ones the baseline meant):
- Every Settings and Admin route also waits for its own pane heading (the tab label alone matches the sidebar).
- Every route waits for all `AsyncState` loading skeletons (`role=status`, `aria-busy`) to go. Without this, Models
  was shot as a grey skeleton and its axe count read 0 for the wrong reason.
- The theme is persisted in `localStorage` (`ax-theme`) before load, not set on `<html>` afterwards. The workspace
  shell re-reads the persisted theme when it mounts, which turned the `task` route light in its dark shots.
- No route was retired or merged; all 28 names and their states still exist.
