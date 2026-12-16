# S8-5: admin, settings and shell surfaces on package parts (150 frozen UI-lint violations → 0)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the 26 files in `packages/channel-web/src/components/admin/`, `components/settings/` and the top-level `components/*.tsx` that carry frozen UI-lint violations carry none. Each is rebuilt from package parts first. The package gains one part, `BulletList`, because three callers here need it. Two channel-web composites cover what no package part can: `BrandWordmark` and `LogoPreviewTile`. The three S8-4 follow-ups owned here land too: ConnectorToolPermissions' legend becomes `VerdictLegend`, SlackTab's leftover-app link becomes `ExternalLink`, and the admin Slack token steps become `Markdown`.

**Repo name of this plan:** `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-5-admin-settings.md`. The controller commits it there.

**Census** (`main` `65e613bad`: S8-1, S8-2 and S8-4 merged). Measured with `eslint` over the 26 files and an empty suppressions file (the command is under Global Constraints):

| File (under `packages/channel-web/src/components/`) | no-classname | no-raw-elements | no-arbitrary-values | composites-only-preset | total |
|---|---|---|---|---|---|
| `admin/SlackTab.tsx` | 6 | 14 | 0 | 0 | 20 |
| `admin/RoleCard.tsx` | 6 | 7 | 3 | 0 | 16 |
| `BrandMark.tsx` | 6 | 6 | 2 | 1 | 15 |
| `admin/BrandingTab.tsx` | 6 | 6 | 2 | 0 | 14 |
| `settings/DirectoryListingRow.tsx` | 6 | 6 | 0 | 0 | 12 |
| `settings/ConnectorToolPermissions.tsx` | 6 | 5 | 0 | 0 | 11 |
| `settings/SkillForm.tsx` | 4 | 6 | 0 | 0 | 10 |
| `admin/ModelCatalogPane.tsx` | 2 | 4 | 0 | 0 | 6 |
| `PersonalUsageLine.tsx` | 1 | 4 | 0 | 0 | 5 |
| `AppsApprovePage.tsx` | 2 | 2 | 0 | 0 | 4 |
| `UserMenu.tsx` | 2 | 2 | 0 | 0 | 4 |
| `admin/SlackBotRequests.tsx` | 1 | 3 | 0 | 0 | 4 |
| `admin/AgentToolPicker.tsx` | 1 | 2 | 0 | 0 | 3 |
| `admin/UsageTab.tsx` | 0 | 3 | 0 | 0 | 3 |
| `settings/AwaitingReviewSection.tsx` | 2 | 1 | 0 | 0 | 3 |
| `settings/ConnectorDirectory.tsx` | 1 | 2 | 0 | 0 | 3 |
| `settings/RequestLeftOutNotice.tsx` | 1 | 2 | 0 | 0 | 3 |
| `ErrorBoundary.tsx` | 1 | 1 | 0 | 0 | 2 |
| `admin/SelectedModelsPane.tsx` | 1 | 1 | 0 | 0 | 2 |
| `admin/StorageTab.tsx` | 1 | 1 | 0 | 0 | 2 |
| `settings/RememberedSitesPanel.tsx` | 1 | 1 | 0 | 0 | 2 |
| `settings/SkillsAppStore.tsx` | 2 | 0 | 0 | 0 | 2 |
| `admin/AuthProvidersTab.tsx` | 0 | 1 | 0 | 0 | 1 |
| `admin/AuthoredSkillsSection.tsx` | 0 | 1 | 0 | 0 | 1 |
| `settings/ConnectorOAuthConnect.tsx` | 0 | 1 | 0 | 0 | 1 |
| `settings/ConnectorsTab.tsx` | 0 | 1 | 0 | 0 | 1 |
| **total** | **59** | **83** | **7** | **1** | **150** |

The totals match `eslint-suppressions.json` exactly. Some raw elements aren't counted because they aren't on the configured ban list yet. They are in the rule's replacement table, though, and the list widens before S8 ends. They are three raw `<section>` (`admin/SelectedModelsPane.tsx:37`, `settings/ConnectorToolPermissions.tsx:107`, `AppsApprovePage.tsx:130`) and two raw `<button>` (`settings/AwaitingReviewSection.tsx:48`, `settings/SkillForm.tsx:645`). This plan removes all five.

The one `composites-only-preset` hit is BrandMark's `ax-brand`. That's a hand-written class in `index.css:131` that shares the preset's prefix. The proper fix deletes the class, not only its use (call 3).

**Architecture:**
- Task 1 moves theme-contrast's two scanner proofs off classes this plan removes.
- Task 2: the package gains `BulletList` + `BulletItem`, Markdown's bulleted list for a short list built from data. Its three callers land in Tasks 4–5.
- Task 3: the brand surfaces (BrandMark, Admin › Branding) move onto two new composites. `.ax-brand` and `fontFamily.brand` are deleted.
- Tasks 4–11: the files move, area by area, with their tests.
- Tasks 12–15: the census and the prune; the story baselines; the docs and the shard; the gate and the PR body.

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), `@project-ax/ui` on Radix, the restricted `ax-` Tailwind preset, Vitest + Testing Library (jsdom). channel-web has the jest-dom matchers; `packages/ui` does not, so its tests use `getAttribute(...)`. Storybook 10 + Playwright + axe run in the digest-pinned Docker image.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`.
- §5.4: anything not on the list needs a design-system task. Task 2 is that task for `BulletList`; Task 14 adds its row.
- §5.3: cards don't nest. The preview tiles are `Card`s inside a `ListRow`'s expandable content, with no Card above them (`SettingsPage › Section › List`).

The roadmap's S8 row is `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:55`.

**User directive (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

**Reference diff.** Every target shape in this plan was applied to a scratch copy of `65e613bad` and verified there:
- the census over the 25 remaining files and both composites is `{} 0`;
- `eslint . --prune-suppressions` drops exactly the 26 files, at 59/83/7/1;
- `tsc -b` passes in channel-web, with its tests;
- the whole channel-web suite has 9,667 tests passing and none failing (the only failing files are the six Docker-backed server suites, which can't start without `DOCKER_HOST`);
- two focus pins were added after that run (Tasks 6 and 10), and every file that each task's run lists passes in full;
- the whole `@project-ax/ui` suite has 1,860 tests passing, `ui.css` is unchanged, and channel-web builds.

The diff is at `~/ax-ui-eval/s8-5/probe.diff` (56 files, +928/−547; `git apply --check` is clean at `65e613bad`). It is a reference for exact text, not a shortcut. Write each task's tests first, as the steps say, then bring the files to the target. Where the diff and this plan disagree, the plan wins.

---

## Package changes owned by S8-5

This list is for the cross-check against S8-3. S8-5 edits no existing package component and no shared package test file (`props.test-d.ts`, `button.test.tsx`, `ssr.test.tsx`, `touch-floor.test.tsx`). Its tests go in new files.

All paths are under `packages/ui/`.

| Path | Change | Task |
|---|---|---|
| `src/components/BulletList.tsx` | **New.** `BulletList` (`label`, `children`) and `BulletItem` (`children`). | 2 |
| `src/components/BulletList.stories.tsx` | **New.** `Components/BulletList`: `Basic`, `InANotice`. | 2 |
| `src/index.ts` | **One new line** after `:47` (the `List` export): `export { BulletList, BulletItem, type BulletListProps, type BulletItemProps } from './components/BulletList.js';` | 2 |
| `src/__tests__/bullet-list.test.tsx` | **New.** | 2 |
| `src/__tests__/props-s8-5.test-d.ts` | **New** (fold into `props.test-d.ts` at S8-6). | 2 |
| `ui.css` | Regenerated by `gen`. **Expected unchanged**: every class `BulletList` uses is already Markdown's. | 2 |
| `stories-test/__screenshots__/components-bulletlist--basic-{light,dark}.png`, `components-bulletlist--in-a-notice-{light,dark}.png` | **New** baselines (four PNGs). | 13 |

**New channel-web composites** (in `packages/channel-web/src/composites/`, each with a test in `composites/__tests__/`):
- `BrandWordmark`: the product's name drawn as its mark. CustomSection reason: "No package part draws a product's name as its mark: Text stops at body size, and a Heading would put the name in the page outline."
- `LogoPreviewTile`: one Admin › Branding preview tile, light or dark whatever the app's theme. CustomSection reason: "No package surface stays light or dark whatever the app's theme: the preview shows the logo on both."

`VerdictLegend` (S8-4's) is reused as is. Its CustomSection reason is the one its S8-4 caller (`workspace/ConnectorDetails.tsx:455`) already uses, word for word.

**Files edited outside the three scope folders** (all have to change because of a scope file):
- `packages/channel-web/src/__tests__/theme-contrast.test.ts` (Task 1). S8-3 may edit the same two checks; see the rebase rule.
- `packages/channel-web/src/__tests__/error-boundary.test.tsx` and `src/__tests__/user-menu.test.tsx` (Task 11): tests of scope files.
- `packages/channel-web/src/index.css` (`:131`, delete `.ax-brand`) and `packages/channel-web/tailwind.config.ts` (`:12`, delete `fontFamily.brand`) (Task 3).
- `packages/channel-web/src/lib/connector-directory.ts` (`:18` and `:129`): comments only, "shield" becomes "mark" (Task 7).
- `eslint-suppressions.json`: only through `pnpm lint:ui:prune`.
- The docs (Task 14): roadmap, spec, `DESIGN.md`, `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`, and the decisions shard.

**Not edited:**
- `components/workspace/*` (S8-3's, including `WorkspaceSidebar.tsx`, `AgentSlackBot.tsx` and `bits.tsx`; ConnectorToolPermissions keeps importing `TheirDescription` from `bits`).
- `components/slack/*` (SlackTab and SlackBotRequests only import the exported `SLACK_APPS_URL`).
- The composites `AppConnectionStatus`, `SidebarMenu` and `VerdictLegend`.
- The package's `Markdown.tsx`, `List.tsx`, `Text.tsx`, `Section.tsx` and `Fieldset.tsx`.

---

## Calls this plan makes

1. **`BulletList` + `BulletItem` go in the package.** It is Markdown's bulleted list (the same indent, disc and item spacing) for a short list a caller builds from data. It is generic, and it has three callers here: Slack's leftover apps (a link and a button in each item), an app's requested tools on the approve page, and a request's left-out items. `composites/AppConnectionStatus` is a later candidate.
   - `label` is required and becomes the list's `aria-label`. It is always our own words.
   - Items are React children, never markup.
   - `role="list"` is explicit, as in `List`.
   - Rejected:
     - `ListRow`: its title is one string, so it loses the `<bdi>` around a tool name and can't hold a link named by the bot's name.
     - A `Stack` of `Text`: loses the list semantics the tests pin (`getByRole('list', { name: TOOLS_ASKED })`).
     - `Markdown` built from server text: our rule is that Markdown sources are our own words.
     - Three look-alike composites.
2. **BrandMark's name is the `BrandWordmark` composite** at display size (30/600). With no logo it is in the brand colour, with a dot for a custom name. Beside an icon logo on the `xl` pages it is in the text colour. Beside an icon logo in the sidebar it is plain `Text role="body-strong"`.
   - `className` is dropped from `BrandMarkProps`; no caller passes it, and `tsc -b` proves it.
   - `workspace` stays as a documented, ignored prop. WorkspaceSidebar (S8-3's file) still passes it. Both go at S8-6.
   - The custom name's dot takes the name's colour (`ax-bg-current`) instead of `bg-primary`.
3. **`.ax-brand` (`index.css:131`) and `fontFamily.brand` (`tailwind.config.ts:12`) are deleted.** BrandMark was their only user. The composite uses the preset's `ax-text-brand` and `ax-font-sans`, which is Inter, the same face.
   - `--brand` and `colors.brand` stay: the composite reads `--ax-brand` through the preset, and deleting tokens is S8-6's cleanup.
   - `page-convention.test.ts`'s `font-brand` ban stays valid.
4. **The Branding preview tiles become `LogoPreviewTile`.** A package `Card flush` draws the frame. The tile that matches the app's theme sits on the card's surface. The other is filled with the text colour (`ax-bg-fg`) and draws in the surface colour (`ax-text-surface`), which is the other theme's look. The old fixed white and zinc swatches are gone. The function is the same: the logo is shown on a light and on a dark surface, whatever the app's theme.
   - Verified lesson: a tile with its own border and the raised fill failed `composites-css.test.ts` with ten cascade hazards. `ax-border`, `ax-border-line-border`, `ax-bg-action` and `ax-bg-surface-raised` all have forced-colors rules in `ui.css`, and `composites.css` loads after `ui.css`.
   - In `src/composites/`, never name such a class, **even in a comment**. Tailwind reads comments (memory, S7b-2), and the probe tripped on exactly that.
5. **A `CustomSection` reason is a plain string literal at every use.** A shared `const` fails the `custom-section` lint ("CustomSection's reason must be a plain string"), as the probe found. BrandMark and BrandingTab therefore write the reason twice.
6. **The Slack token steps are `Markdown` from module constants** built with the exported `SLACK_APPS_URL`: `CONNECT_TOKEN_STEPS` and `ADMIN_REPLACE_TOKEN_STEPS` in SlackTab, and `APPROVE_TOKEN_STEPS` in SlackBotRequests.
   - Never interpolate a name or a server value into them.
   - SlackBotRequests' constant is AgentSlackBot's `SELF_TOKEN_STEPS`, word for word. Sharing one export in `SlackConfigToken` waits for S8-3 (follow-up).
   - SlackBotRequests stops importing `SlackAppsLink`. SlackTab still uses it in `DisconnectedNotice`.
7. **SlackTab's leftover apps** become a `BulletList` labelled "Slack apps we couldn't delete". Each item is an `Inline wrap` holding an `ExternalLink` (the bot's name as text, the parsed https URL from `slackAppSettingsUrl`, a new tab) and the "I deleted it" `Button`. The Button keeps its existing `aria-label`. That label carries the bot's name and app id, as it does today: React escapes it, and tests pin it.
   - The lead and closing sentences become `Text role="meta"`.
   - `DisconnectedNotice`'s two `<p>` become fragments inside the Notice.
   - NeedsHttps' `<code>` becomes `Text role="code" inline`.
8. **AppsApprovePage.**
   - The outcomes become `Notice`s, still `role="status"`: approved is `success`; the framed and not-found outcomes are `info`. `EmptyState` is no longer imported.
   - The requested tools become `BulletList label={TOOLS_ASKED}` with `BulletItem › Text role="code" › <bdi>`. Block code already wraps anywhere, as the old `break-all` did.
   - The `id="apps-approve-tools"`/`aria-labelledby` pair becomes the list's label. The page's security header (`:1–37`) stays true.
9. **The Awaiting approval shelf** (settings/ConnectorsTab) becomes one `List label="Requests awaiting approval"` of `ListRow`s, and `admin/RoleCard.tsx` is deleted (its only caller).
   - The row's parts: `title` is the name; `meta` is "Requested <Timestamp>"; `below` has the asked-by caption and the "Would reach" line; `trailing` has Dismiss and Set it up.
   - The "request" pill is dropped: the section title "Awaiting approval (N)" says it.
   - The tests find a row by the name it shows, inside the named list. Two helpers go in `__tests__/connector-pages.tsx` (Task 6). The wrapper `div` with `data-testid="connector-request-<id>"` is gone, so this re-pin is required.
10. **ConnectorToolPermissions.**
    - `ToolGroup` becomes `Section title={label} description={caption}`. The region keeps its name (the heading), so the tests' `getByRole('region', { name: 'Looks things up' })` passes.
    - The suggestion note becomes `Text role="meta"`. Its test id goes: tests find the sentence itself, and `NOTE` is already a constant in the test.
    - The legend becomes `VerdictLegend` (the S8-4 follow-up).
11. **A verified publisher is a `StatusMark tone="success"`**, decorative, with the visually hidden " (verified)" kept. It replaces lucide's `ShieldCheck`. The test ids `directory-proof-domain` and `directory-proof-account` go (their spans are gone); tests find the words.
12. **Live words become `Text live="polite"`** (S8-2's part): ConnectorDirectory's result count, ModelCatalogPane's count line, and PersonalUsageLine's two totals. Each is still `role="status"`.
13. **A list of checkboxes becomes a named group.**
    - AgentToolPicker's per-area `ul aria-label="<area> tools"` becomes `Fieldset legend="<area> tools" hideLegend` around a `Grid columns={{ base: 2, md: 3 }} gap="sm"`.
    - ModelCatalogPane's per-provider `ul` becomes `Fieldset legend={`${p.name} models`} hideLegend`.
    - A fieldset is the standard grouping for related checkboxes, and its name comes from our own words plus the host's provider name. Neither legend can be blank: the guard needs a word, and " tools" / " models" is always there.
14. **Focus by ref, not by query.**
    - SelectedModelsPane becomes `Section title=… titleHidden titleRef`. After a removal, focus goes to the next row's actions `IconButton`, kept in a `Map` of refs, or to the hidden title when nothing is left. The old target was a raw `div tabIndex={-1}`; the `li button` query is gone.
    - AuthoredSkillsSection becomes `Section` (title and description) around its `Card`, like its sibling `SkillAttachmentsSection`. After a delete, focus lands on the title through `focusAfterRemoval(() => titleRef.current)`; the `span data-return-focus` goes.
15. **AwaitingReviewSection's hand-made ▸/▾ toggle becomes `Disclosure`.** It is collapsed by default, as before. `BundleReviewDialog` stays outside it.
16. **SkillForm.**
    - The connector chip's raw ✕ `<button>` becomes `IconButton label="Remove connector X" icon={X} intent="quiet" size="sm"`; the name is unchanged.
    - The parsed preview becomes `KeyValueList layout="stacked"`: Name as inline code; Description; Connectors as badges, or `Text role="meta" inline` "none".
17. **ErrorBoundary's fallback** becomes a danger `Notice` ("This part hit a snag", the body text, and Try again as its `action`, still `role="alert"`) with a `Reload page` `Button` below it, in a `Stack`. The centring wrapper goes.
18. **UserMenu's header** becomes a `Stack`: the avatar above the name and email, then the usage line and the version.
    - An `Inline`'s children don't shrink, so a truncating name beside the avatar would push the menu wide. S8-2's ask banner made the same call.
    - PersonalUsageLine loses its padded wrapper `div`.
19. **Small swaps.**
    - UsageTab: the meta `span`s become `Text inline role="meta"`.
    - StorageTab: the line becomes `Text role="body-strong"`.
    - AuthProvidersTab: the hint becomes `Text role="meta" inline id={hintId}`; the `aria-describedby` target is kept.
    - SkillsAppStore: the `code` becomes `Text role="code" inline`.
    - RememberedSitesPanel: the notice becomes `Text role="caption"`. It is not live, as before; that's a follow-up.
    - ConnectorOAuthConnect: the `div` around `ConnectionStatus` becomes `Inline gap="sm" wrap`.
    - ConnectorDirectory: the body `div` becomes `Stack gap="xl"`.
20. **theme-contrast's scanner proofs lean on the `@tailwind` directives.** S8-4's positive control already did this, because no component migration removes them. The two old anchors were BrandMark's `bg-primary` dot and "more than ten files paint `text-muted-foreground`", and this plan removes both: 18 files become 10. These are anti-vacuity checks for the scanner, not product assertions.
21. **Test policy** (S2B-1, S8-1, S8-4):
    - Behaviour assertions are kept.
    - A selector is re-pinned only where the DOM it keyed on is gone. These are the test ids on deleted wrappers and lucide's shield class, each listed in its task and in the PR body.
    - New behaviour gets a new test that fails first: the named groups, focus on the hidden title, and the named leftover-app list.
    - A behaviour that was never pinned and is about to move gets a characterization test first: the error fallback's alert and both buttons, the usage line's status, the menu header, the skill preview, BrandMark's hostile name, and two focus landings (dismissing a request, deleting an authored skill). Each passes before and after. Mutating the product so that its focus call is dropped turns each landing test red.
    - Package tests are new files.
22. **Story baselines are generated once, in Task 13 (their own task),** after the only new stories exist (Task 2) and every product change is in.

---

## Global Constraints

**Preflight (before Task 1):**
- `cd /Users/vpulim/dev/ai/ax-next-ui-s8-5`. Check `git log -1 --format=%h` is `65e613bad` and `git status --short` is empty.
- The worktree has no `node_modules`. Run `pnpm install --frozen-lockfile` (try `--offline` first), then `pnpm --filter "@ax/channel-web^..." run build`. channel-web's tests import built workspace packages: `@project-ax/ui`'s dist and its `tailwind-preset`, `@ax/apps-bridge-contract` and `@ax/ipc-protocol`.
- Run the census below. Expected: `{"ax-ui/no-classname":59,"ax-ui/no-raw-elements":83,"ax-ui/no-arbitrary-values":7,"ax-ui/composites-only-preset":1} 150`. Line numbers in this plan are from `65e613bad`. If `main` moved, trust the census output.

**Census command.** Run it after each area task and in Task 12. First, `SCRATCH=$(mktemp -d) && echo '{}' > "$SCRATCH/empty-supp.json"`. `--no-error-on-unmatched-pattern` lets the list keep `RoleCard.tsx` after Task 6 deletes it.

```bash
W=packages/channel-web/src/components
pnpm exec eslint --no-error-on-unmatched-pattern --suppressions-location "$SCRATCH/empty-supp.json" -f json \
  $W/admin/SlackTab.tsx $W/admin/RoleCard.tsx $W/BrandMark.tsx $W/admin/BrandingTab.tsx \
  $W/settings/DirectoryListingRow.tsx $W/settings/ConnectorToolPermissions.tsx $W/settings/SkillForm.tsx \
  $W/admin/ModelCatalogPane.tsx $W/PersonalUsageLine.tsx $W/AppsApprovePage.tsx $W/UserMenu.tsx \
  $W/admin/SlackBotRequests.tsx $W/admin/AgentToolPicker.tsx $W/admin/UsageTab.tsx \
  $W/settings/AwaitingReviewSection.tsx $W/settings/ConnectorDirectory.tsx $W/settings/RequestLeftOutNotice.tsx \
  $W/ErrorBoundary.tsx $W/admin/SelectedModelsPane.tsx $W/admin/StorageTab.tsx \
  $W/settings/RememberedSitesPanel.tsx $W/settings/SkillsAppStore.tsx $W/admin/AuthProvidersTab.tsx \
  $W/admin/AuthoredSkillsSection.tsx $W/settings/ConnectorOAuthConnect.tsx $W/settings/ConnectorsTab.tsx \
  packages/channel-web/src/composites/BrandWordmark.tsx packages/channel-web/src/composites/LogoPreviewTile.tsx \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);const c={};for(const f of r)for(const m of f.messages)c[m.ruleId]=(c[m.ruleId]||0)+1;console.log(r.length+" files",JSON.stringify(c),Object.values(c).reduce((a,b)=>a+b,0))})'
```

After a task, the files that task names must have no messages. To see which file a message is in, drop the `node` filter and read the JSON.

**Rules:**
- **Never add suppressions.** Never run `pnpm lint:ui:suppress`.
- After removing violations, run `pnpm lint:ui:prune` and stage `eslint-suppressions.json`; never hand-merge it. Totals only fall (`scripts/ui-suppressions-ratchet.mjs`).
- In channel-web: no `style` prop, no arbitrary Tailwind values, no `className` on raw elements, and no new raw `section` or `button`. Package internals and composites use the `ax-` preset only.
- In `src/composites/`, don't name a class in a comment. Never use a border class, `ax-bg-action` or `ax-bg-surface-raised` (call 4).
- A `CustomSection` reason is a string literal at each use (call 5).
- Only the files this plan names. Never touch `components/workspace/*` or `components/slack/*`, the shared package test files, or any existing package component.
- **No untrusted text in a new attribute.** Operator branding names, Slack bot names, third-party tool names, agent-written request text and publisher names stay text nodes. `BulletList` labels, `Fieldset` legends, `CustomSection` reasons and `Markdown` sources are our own words. The two that already carry a name are unchanged: "I deleted it"'s `aria-label` and the full logo's `alt`.
- Every existing behaviour test stays green (call 21). `pnpm --filter @ax/channel-web exec tsc -b` (channel-web includes its tests) and `pnpm lint` are clean at the end of each task.
- **Package edits (Task 2 only):**
  - They need the gitignored marker: `touch .ax-ds-task && git check-ignore .ax-ds-task` prints the path.
  - After the edit, run `pnpm --filter @project-ax/ui gen` (ui.css) and `pnpm --filter @project-ax/ui run build`: channel-web's tests and `composites.css` consume the built dist.
- Run tests with the filter before the script: `pnpm --filter @ax/channel-web exec vitest run <files>`.
- **Commit trailer on every commit:**
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01EQRs7YDj3dHzHhA8jhhgFa`
- Never run kubectl. Never edit the root `.claude/memory/*.md` archives; write shards only. No `Memory-Rewrite` trailer. Never push. The controller opens the PR.
- **Rebase rule.** S8-3 runs in parallel off `65e613bad`. If it merges first, rebase and resolve as follows.
  - `theme-contrast.test.ts`: keep `main`'s two checks if they no longer lean on `BrandMark.tsx` or on a count of `text-muted-foreground` files; otherwise apply Task 1 again.
  - `index.ts`: keep both export lines.
  - Regenerate `ui.css`, then re-run `pnpm lint:ui:prune`, the ratchet and channel-web's **full** suite. A composite cascade hazard shows up only when both sides are on one tree (memory, S5b-2b).

## Review Focus

1. **The directive.** The before/after comparison is about function. A different look is fine. A lost control, a lost name, a lost announcement or a lost focus landing is not.
2. **Untrusted text stays text** (call 21's hostile-string tests):
   - an operator's brand name (BrandMark, the preview tiles);
   - a Slack bot name (leftover link);
   - a third-party tool name (approve page);
   - agent-written request items;
   - a directory publisher.

   No new `href` or `src` source: ExternalLink renders the parsed URL from `slackAppSettingsUrl`, whose app id is already `^[A-Za-z0-9]{1,64}$`. The logos still come only from `logoUrl()` or a chosen file's `FileReader` preview, through the package `Image`.
3. **Every announcement survives:**
   - the error fallback is `role="alert"`;
   - the approve outcomes, the usage totals, the directory and model counts and the left-out note are `role="status"`;
   - a list is named where it was named before: the tools by `TOOLS_ASKED`, the shelf, the leftover apps.
4. **Focus landings** (each pinned by a test):
   - removing a model lands on the next row's actions, or on the hidden title (new assertion, Task 9);
   - deleting an authored skill lands on its section's title (new pin, Task 10);
   - dismissing a request still lands on New connector (new pin, Task 6).
5. **Nothing half-wired:** `BulletList` has its three callers in this PR; both composites have callers; `RoleCard` is deleted, not orphaned.
6. **Scope:** no file in `components/workspace/` or `components/slack/` changes, and no existing package component changes.

---

## Tasks

### Task 1: theme-contrast's scanner proofs stop leaning on classes S8-5 removes [tier: mechanical]

**Files:**
- Modify: `packages/channel-web/src/__tests__/theme-contrast.test.ts` (`:315–316` comment, `:656–663`, `:682`, `:851–853` comment).

**Why:** the last assertion of "reads this class in code, and not the fill or a longer name" needs `components/BrandMark.tsx` to paint `bg-primary`; Task 3 removes that. "the source scan can see the tree it is asserting about" needs more than ten files to paint `text-muted-foreground`; Tasks 3–11 leave exactly ten. Both are anti-vacuity proofs for the scanner (call 20).

- [ ] **Step 1:** Replace `:656–663` (the comment and the `bg-primary` expectation) with:

  ```ts
      // And the scan reads live files, so the empty result above is a scan that
      // read the tree and found no text painted with this token, not a scan that
      // read nothing. The proof leans on nothing a component migration removes
      // (it was BrandMark's `bg-primary` dot until S8-5): the `@tailwind`
      // directive of the stylesheet Tailwind compiles from.
      expect(filesPainting('@tailwind')).toEqual(expect.arrayContaining(['index.css']));
  ```

- [ ] **Step 2:** Replace `:682` (`expect(filesPainting('text-muted-foreground').length).toBeGreaterThan(10);`) with:

  ```ts
      // Real contents, not just names, and nothing a component migration removes
      // (this counted `text-muted-foreground` files until S8-5 left ten): the
      // `@tailwind` directives of the two stylesheets Tailwind compiles from.
      expect(filesPainting('@tailwind')).toEqual(
        expect.arrayContaining(['composites/composites.css', 'index.css']),
      );
  ```

- [ ] **Step 3:** Fix the two comments that Task 6 makes stale.
  - At `:315–316`, "and the admin `RoleCard`\n * pill." becomes "and the admin `RoleCard`\n * pill (deleted in S8-5).".
  - At `:851–853`, "`rule-soft` is the hairline border\n * ModelConfigTab and RoleCard draw, and there is no `--rule` token for\n * anything to paint as text." becomes "`rule-soft` was the hairline border\n * ModelConfigTab and RoleCard drew (nothing draws it since S8-5 deleted\n * RoleCard), and there is no `--rule` token for anything to paint as text.".
- [ ] **Step 4:** Run `pnpm --filter @ax/channel-web exec vitest run src/__tests__/theme-contrast.test.ts`. Expected: 151 passed. The checks hold both before and after Tasks 3–11.
- [ ] **Step 5:** Commit: `test(channel-web): theme-contrast's scanner proofs lean on the @tailwind directives (S8-5)`.

### Task 2: package — `BulletList` + `BulletItem` [tier: integration]

**Files:**
- Create: `packages/ui/src/components/BulletList.tsx`, `packages/ui/src/components/BulletList.stories.tsx`, `packages/ui/src/__tests__/bullet-list.test.tsx`, `packages/ui/src/__tests__/props-s8-5.test-d.ts`.
- Modify: `packages/ui/src/index.ts` (one line after `:47`).

**Interfaces:**

```ts
export interface BulletListProps { label: string; children: ReactNode }
export interface BulletItemProps { children: ReactNode }
export function BulletList(props: BulletListProps): JSX.Element; // <ul role="list" aria-label>
export function BulletItem(props: BulletItemProps): JSX.Element; // <li dir="auto">
```

- [ ] **Step 1:** `touch .ax-ds-task && git check-ignore .ax-ds-task`. Expected: the path is printed.
- [ ] **Step 2: Tests first.** Create `src/__tests__/bullet-list.test.tsx`:

  ```tsx
  // @vitest-environment jsdom
  import { cleanup, render, screen, within } from '@testing-library/react';
  import { renderToString } from 'react-dom/server';
  import { afterEach, describe, expect, it } from 'vitest';
  import { BulletItem, BulletList, Button, ExternalLink } from '../index.js';

  afterEach(cleanup);

  describe('BulletList', () => {
    it('is a list named by its label, one item per BulletItem, in order', () => {
      render(
        <BulletList label="What this request also asked for">
          <BulletItem>A Linear API key</BulletItem>
          <BulletItem>Read access to the Design team</BulletItem>
        </BulletList>,
      );
      const list = screen.getByRole('list', { name: 'What this request also asked for' });
      // jsdom gives a ul an implicit list role; the explicit one is List's habit (Safari can drop it from a restyled list).
      expect(list.getAttribute('role')).toBe('list');
      expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        'A Linear API key',
        'Read access to the Design team',
      ]);
    });

    it('keeps an item’s link and button reachable, in reading order', () => {
      render(
        <BulletList label="Slack apps we couldn't delete">
          <BulletItem>
            <ExternalLink href="https://api.slack.com/apps/A1">Juniper</ExternalLink>
            <Button intent="quiet" size="sm" onClick={() => {}}>
              I deleted it
            </Button>
          </BulletItem>
        </BulletList>,
      );
      const item = screen.getByRole('listitem');
      expect(within(item).getByRole('link', { name: 'Juniper' }).getAttribute('href')).toBe('https://api.slack.com/apps/A1');
      expect(within(item).getByRole('button', { name: 'I deleted it' })).toBeTruthy();
    });

    it('lets each item take its own direction', () => {
      render(
        <BulletList label="Names">
          <BulletItem>שלום</BulletItem>
        </BulletList>,
      );
      expect(screen.getByRole('listitem').getAttribute('dir')).toBe('auto');
    });

    it('draws markup in an item as text', () => {
      const words = '<img src=x onerror=alert(1)>';
      const { container } = render(
        <BulletList label="Items">
          <BulletItem>{words}</BulletItem>
        </BulletList>,
      );
      expect(container.querySelector('img')).toBeNull();
      expect(screen.getByRole('listitem').textContent).toBe(words);
    });

    it('server-renders with no style attribute', () => {
      const html = renderToString(
        <BulletList label="Items">
          <BulletItem>One</BulletItem>
        </BulletList>,
      );
      expect(html).toContain('<ul');
      expect(html).not.toContain('style=');
    });
  });
  ```

  Create `src/__tests__/props-s8-5.test-d.ts`:

  ```ts
  // S8-5's prop contracts, apart from props.test-d.ts while S8-3 runs in parallel; fold in at S8-6.
  import { describe, it } from 'vitest';
  import { BulletItem, BulletList } from '../index.js';

  describe('S8-5 props', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    it('BulletList: a label that names it, and items; no className', () => {
      const ok: P<typeof BulletList> = { label: 'Items', children: null };
      // @ts-expect-error the label is required: it names the list
      const bad1: P<typeof BulletList> = { children: null };
      // @ts-expect-error no className: the look is the package's
      const bad2: P<typeof BulletList> = { label: 'Items', children: null, className: 'x' };
      const item: P<typeof BulletItem> = { children: 'One' };
      // @ts-expect-error no className on an item either
      const bad3: P<typeof BulletItem> = { children: 'One', className: 'x' };
      void [ok, bad1, bad2, item, bad3];
    });
  });
  ```

  Run `pnpm --filter @project-ax/ui exec vitest run src/__tests__/bullet-list.test.tsx src/__tests__/props-s8-5.test-d.ts`. Expected: FAIL (no `BulletList` export).
- [ ] **Step 3:** Create `src/components/BulletList.tsx`:

  ```tsx
  import type { ReactNode } from 'react';

  export interface BulletListProps {
    /** Names the list for screen readers (its `aria-label`). Our own words, usually the sentence just above it. */
    label: string;
    /** `BulletItem`s. */
    children: ReactNode;
  }

  export interface BulletItemProps {
    /** Text or inline parts (a link, a button), drawn as given: React children, never markup. */
    children: ReactNode;
  }

  // Markdown's bulleted list (the same indent, disc and item spacing) for a short list a caller builds from data: a few
  // names, each maybe with a link or a button. It takes the type of the text around it (a Notice's body, a page's text).
  // Rows are `List`; prose is `Markdown`. role="list", as List: a restyled ul can lose its list role in Safari.
  export function BulletList({ label, children }: BulletListProps) {
    return (
      <ul role="list" aria-label={label} className="ax-m-none ax-ps-xl ax-list-outside ax-list-disc">
        {children}
      </ul>
    );
  }

  /** One item of a `BulletList`. `dir="auto"`, as Markdown's items: a right-to-left name sets its own line's direction. */
  export function BulletItem({ children }: BulletItemProps) {
    return (
      <li dir="auto" className="ax-mb-xs last:ax-mb-none">
        {children}
      </li>
    );
  }
  ```

  Add to `src/index.ts`, directly after `:47` (`export { List, ListRow, … } from './components/List.js';`):

  ```ts
  export { BulletList, BulletItem, type BulletListProps, type BulletItemProps } from './components/BulletList.js';
  ```

- [ ] **Step 4:** Create `src/components/BulletList.stories.tsx`:

  ```tsx
  import type { Meta, StoryObj } from '@storybook/react-vite';
  import { Inline } from '../layout/Inline.js';
  import { Stack } from '../layout/Stack.js';
  import { BulletItem, BulletList } from './BulletList.js';
  import { Button } from './Button.js';
  import { ExternalLink } from './ExternalLink.js';
  import { Notice } from './Notice.js';
  import { Text } from './Text.js';

  const meta = {
    title: 'Components/BulletList',
  } satisfies Meta;

  export default meta;
  type Story = StoryObj;

  // A short list a caller builds from data: each item drawn as given, as text.
  export const Basic: Story = {
    render: () => (
      <BulletList label="What this request also asked for">
        <BulletItem>A Linear API key</BulletItem>
        <BulletItem>Read access to the Design team&apos;s projects</BulletItem>
        <BulletItem>
          <Text role="code" inline>
            search_issues
          </Text>
        </BulletItem>
      </BulletList>
    ),
  };

  // Inside a Notice, with a link and a button in each item (the Slack leftover-app note).
  export const InANotice: Story = {
    render: () => (
      <Notice tone="info">
        <Stack gap="sm">
          <Text role="meta">We couldn&apos;t confirm these Slack apps were deleted, so they may still be on Slack:</Text>
          <BulletList label="Slack apps we couldn't delete">
            <BulletItem>
              <Inline gap="sm" wrap>
                <ExternalLink href="https://api.slack.com/apps/A01">Juniper</ExternalLink>
                <Button intent="quiet" size="sm" onClick={() => {}}>
                  I deleted it
                </Button>
              </Inline>
            </BulletItem>
            <BulletItem>
              <Inline gap="sm" wrap>
                <ExternalLink href="https://api.slack.com/apps/A02">Fern</ExternalLink>
                <Button intent="quiet" size="sm" onClick={() => {}}>
                  I deleted it
                </Button>
              </Inline>
            </BulletItem>
          </BulletList>
          <Text role="meta">Delete them on Slack, then tell us here.</Text>
        </Stack>
      </Notice>
    ),
  };
  ```

- [ ] **Step 5:** Run `pnpm --filter @project-ax/ui gen`, then `git diff --stat packages/ui/ui.css`. Expected: no change. If `ui.css` changed, stop and find out which class is new. Then run `pnpm --filter @project-ax/ui run build`.
- [ ] **Step 6:** Run the two test files again (expected: 6 passed, "Type Errors no errors"), then `pnpm --filter @project-ax/ui run typecheck`, `pnpm --filter @project-ax/ui exec vitest run src/__tests__/classes.test.ts` and `pnpm lint`. Expected: clean.
- [ ] **Step 7:** Commit: `feat(ui): BulletList — Markdown's bulleted list for a short list built from data (S8-5)`. Its callers land in Tasks 4–5 of this PR.

### Task 3: the brand — `BrandWordmark`, `LogoPreviewTile`, BrandMark, Admin › Branding [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/composites/BrandWordmark.tsx`, `composites/LogoPreviewTile.tsx`, `composites/__tests__/BrandWordmark.test.tsx`, `composites/__tests__/LogoPreviewTile.test.tsx`.
- Modify: `components/BrandMark.tsx`, `components/admin/BrandingTab.tsx` (`:14–15`, `:23`, `:101–162` (PreviewTile deleted), `:289`, `:351–366`), `src/index.css:131`, `tailwind.config.ts:12`, `components/__tests__/BrandMark.test.tsx` (one new `describe` at the end).

**Security** (security-checklist, prompt-injection and untrusted-content items). The name and the logos are the operator's branding, saved by an admin and served by our host. Keep every guard:
- logos draw only through the package `Image` (an `<img>` with `referrerPolicy="no-referrer"`; an SVG inside `<img>` can't run script);
- the sources are only `logoUrl(variant, version)` or the chosen file's `FileReader` preview, which passed `ALLOWED_LOGO_TYPES` in `onChoose` (unchanged);
- the name is a text node everywhere;
- the full logo's `alt={name}` is unchanged.

Nothing here adds an `href` or a `src` source.

**Interfaces:**

```ts
// composites/BrandWordmark.tsx
export interface BrandWordmarkProps { name: string; tone: 'brand' | 'plain'; dot?: boolean | undefined }
// composites/LogoPreviewTile.tsx
export interface LogoPreviewTileProps {
  surface: 'light' | 'dark'; src: string | null; invert: boolean; name: string; logoType: 'full' | 'icon';
}
// components/BrandMark.tsx
export interface BrandMarkProps { size?: BrandMarkSize; /** ignored since S8-5 */ workspace?: boolean } // className dropped
```

- [ ] **Step 1: Tests first.** Create `composites/__tests__/BrandWordmark.test.tsx`:

  ```tsx
  /** BrandWordmark: the product's name drawn as its mark. */
  import { describe, expect, it } from 'vitest';
  import { render } from '@testing-library/react';
  import { BrandWordmark } from '../BrandWordmark';

  describe('BrandWordmark', () => {
    it('draws the name in the brand colour, with no dot unless asked', () => {
      const { container } = render(<BrandWordmark name="ax" tone="brand" />);
      expect(container.textContent).toBe('ax');
      expect(container.firstElementChild).toHaveClass('ax-text-brand');
      expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
    });

    it('the plain tone draws the name in the text colour', () => {
      const { container } = render(<BrandWordmark name="Canopy" tone="plain" />);
      expect(container.firstElementChild).toHaveClass('ax-text-fg');
      expect(container.firstElementChild).not.toHaveClass('ax-text-brand');
    });

    it('the dot is decorative: hidden, and no words of its own', () => {
      const { container } = render(<BrandWordmark name="Canopy AI" tone="brand" dot />);
      const dot = container.querySelector('[aria-hidden="true"]');
      expect(dot).not.toBeNull();
      expect(dot!.textContent).toBe('');
      expect(container.textContent).toBe('Canopy AI');
    });

    it('draws a hostile name as text', () => {
      const name = '<img src=x onerror=alert(1)>';
      const { container } = render(<BrandWordmark name={name} tone="brand" dot />);
      expect(container.querySelector('img')).toBeNull();
      expect(container.textContent).toBe(name);
    });
  });
  ```

  Create `composites/__tests__/LogoPreviewTile.test.tsx`:

  ```tsx
  /** LogoPreviewTile: one branding preview tile, light or dark whatever the app's theme. */
  import { afterEach, describe, expect, it, vi } from 'vitest';
  import { render, screen } from '@testing-library/react';
  import * as theme from '@/lib/theme';
  import { LogoPreviewTile } from '../LogoPreviewTile';

  afterEach(() => vi.restoreAllMocks());

  const LOGO = '/api/branding/logo/light?v=V1';

  // The tile's surface: the element the mark sits in, inside the Card.
  function surfaceOf(el: HTMLElement): HTMLElement {
    return el.closest('div') as HTMLElement;
  }

  describe('LogoPreviewTile', () => {
    it.each([
      ['light', 'light', false],
      ['light', 'dark', true],
      ['dark', 'dark', false],
      ['dark', 'light', true],
    ] as const)('on a %s theme the %s tile is filled: %s', (app, surface, filled) => {
      vi.spyOn(theme, 'useResolvedTheme').mockReturnValue(app);
      render(<LogoPreviewTile surface={surface} src={null} invert={false} name="Canopy" logoType="full" />);
      const tile = surfaceOf(screen.getByText('Canopy'));
      if (filled) expect(tile).toHaveClass('ax-bg-fg', 'ax-text-surface');
      else expect(tile).not.toHaveClass('ax-bg-fg');
    });

    it('with no logo: a decorative dot and the name as text', () => {
      vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('light');
      const { container } = render(<LogoPreviewTile surface="light" src={null} invert={false} name="Canopy" logoType="icon" />);
      expect(container.querySelector('img')).toBeNull();
      const dot = container.querySelector('[aria-hidden="true"]');
      expect(dot).not.toBeNull();
      expect(dot!.textContent).toBe('');
      expect(container.textContent).toBe('Canopy');
    });

    it('an icon logo is decorative beside the name', () => {
      vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('light');
      const { container } = render(<LogoPreviewTile surface="light" src={LOGO} invert={false} name="Canopy" logoType="icon" />);
      const img = container.querySelector('img') as HTMLImageElement;
      expect(img.getAttribute('src')).toBe(LOGO);
      expect(img.getAttribute('alt')).toBe('');
      expect(img).toHaveAttribute('aria-hidden', 'true');
      expect(container.textContent).toBe('Canopy');
    });

    it('a full logo is the picture alone, named by the name', () => {
      vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('light');
      const { container } = render(<LogoPreviewTile surface="dark" src={LOGO} invert name="Canopy" logoType="full" />);
      const img = screen.getByRole('img', { name: 'Canopy' });
      expect(img.getAttribute('src')).toBe(LOGO);
      expect(container.textContent).toBe('');
    });

    it('inverts the picture only when asked (a light-only logo on the dark tile)', () => {
      vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('light');
      const { rerender } = render(<LogoPreviewTile surface="dark" src={LOGO} invert name="Canopy" logoType="full" />);
      expect(screen.getByRole('img', { name: 'Canopy' })).toHaveClass('ax-invert');
      rerender(<LogoPreviewTile surface="light" src={LOGO} invert={false} name="Canopy" logoType="full" />);
      expect(screen.getByRole('img', { name: 'Canopy' })).not.toHaveClass('ax-invert');
    });

    it('draws a hostile name as text', () => {
      vi.spyOn(theme, 'useResolvedTheme').mockReturnValue('dark');
      const name = '<img src=x onerror=alert(1)>';
      const { container } = render(<LogoPreviewTile surface="light" src={null} invert={false} name={name} logoType="icon" />);
      expect(container.querySelector('img')).toBeNull();
      expect(container.textContent).toBe(name);
    });
  });
  ```

  Append to `components/__tests__/BrandMark.test.tsx` (these are characterization tests and pass before and after):

  ```tsx
  describe('BrandMark — the name is words, never markup (S8-5)', () => {
    const hostile = '<img src=x onerror=alert(1)>';

    it('draws a hostile custom name as text, with no logo', () => {
      mockBranding({ ...base, name: hostile });
      mockTheme('light');
      const { container } = render(<BrandMark size="xl" />);
      expect(container.querySelector('img')).toBeNull();
      expect(container.textContent).toBe(hostile);
    });

    it('draws a hostile name as text beside an icon logo, in both sizes', () => {
      mockBranding({ ...base, name: hostile, logoType: 'icon', light: true, version: 'V4' });
      mockTheme('light');
      for (const size of ['md', 'xl'] as const) {
        const { container, unmount } = render(<BrandMark size={size} />);
        expect(container.querySelectorAll('img')).toHaveLength(1);
        expect(container.textContent).toBe(hostile);
        unmount();
      }
    });

    it("a custom name's dot is decorative", () => {
      mockBranding({ ...base, name: 'Canopy AI' });
      mockTheme('light');
      const { container } = render(<BrandMark />);
      const dot = container.querySelector('[aria-hidden="true"]');
      expect(dot).not.toBeNull();
      expect(dot!.textContent).toBe('');
    });
  });
  ```

  Run the three test files. Expected: the two composite files FAIL (no module); BrandMark passes.
- [ ] **Step 2:** Create `composites/BrandWordmark.tsx`:

  ```tsx
  /**
   * BrandWordmark (S8-5): the product's name drawn as its mark, at display size. `tone="brand"` is the brand colour
   * (BrandMark with no logo); `plain` is the text colour (beside an icon logo on the sign-in, boot and setup pages).
   * `dot` adds the decorative dot a custom name gets in place of the AX mark. The name is a text node: an operator's
   * name is never markup.
   *
   * A composite because no package part draws a name as a mark: `Text` stops at body size, and a `Heading` would put
   * the name in the page outline.
   */
  import { defineComposite } from '@project-ax/ui';

  export interface BrandWordmarkProps {
    name: string;
    tone: 'brand' | 'plain';
    dot?: boolean | undefined;
  }

  const ROOT = {
    brand: 'ax-inline-flex ax-min-w-none ax-items-center ax-gap-sm ax-font-sans ax-text-display ax-text-brand',
    plain: 'ax-inline-flex ax-min-w-none ax-items-center ax-gap-sm ax-font-sans ax-text-display ax-text-fg',
  } as const;
  const DOT = 'ax-inline-block ax-h-sm ax-w-sm ax-shrink-0 ax-rounded-full ax-bg-current';
  const NAME = 'ax-min-w-none ax-break-words';

  export const BrandWordmark = defineComposite({
    name: 'BrandWordmark',
    purpose: "The product's name drawn as its mark: display size, in the brand colour or the text colour, with an optional dot.",
    render: ({ name, tone, dot }: BrandWordmarkProps) => (
      <span className={ROOT[tone]}>
        {dot ? <span aria-hidden="true" className={DOT} /> : null}
        <span className={NAME}>{name}</span>
      </span>
    ),
  });
  ```

  Create `composites/LogoPreviewTile.tsx`. The header comment names no class; keep it that way (call 4).

  ```tsx
  /**
   * LogoPreviewTile (S8-5): one tile of Admin › Branding's preview, showing how the logo (or, with no logo, the name)
   * reads on a light or a dark surface, whatever the app's own theme. The tile that matches the theme sits on the
   * Card's surface; the other is filled with the text colour and draws in the surface colour, which is the other
   * theme's look. `invert` is the caller's: a light-only logo is inverted on the dark tile.
   *
   * The Card draws the frame and the fill: a border or surface class that ui.css also sets under forced colors would
   * override the package's own rule (composites.css loads after ui.css), and composites-css.test.ts refuses it. Don't
   * name such a class even in a comment: Tailwind reads comments too.
   */
  import type { ReactNode } from 'react';
  import { Card, defineComposite, Image } from '@project-ax/ui';
  import { useResolvedTheme } from '@/lib/theme';

  export interface LogoPreviewTileProps {
    surface: 'light' | 'dark';
    /** The logo to preview, or null for the name with a dot. */
    src: string | null;
    invert: boolean;
    /** The name to show, already defaulted ("ax" when the field is empty). */
    name: string;
    logoType: 'full' | 'icon';
  }

  const TILE = {
    same: 'ax-flex ax-items-center ax-justify-center ax-p-xl',
    other: 'ax-flex ax-items-center ax-justify-center ax-p-xl ax-bg-fg ax-text-surface',
  } as const;
  const MARK = 'ax-inline-flex ax-min-w-none ax-items-center ax-gap-sm ax-font-sans ax-text-heading';
  const DOT = 'ax-inline-block ax-h-sm ax-w-sm ax-shrink-0 ax-rounded-full ax-bg-current';
  const NAME = 'ax-min-w-none ax-break-words';

  function Tile({ surface, src, invert, name, logoType }: LogoPreviewTileProps) {
    const theme = useResolvedTheme();
    let mark: ReactNode;
    if (src === null) {
      mark = (
        <span className={MARK}>
          <span aria-hidden="true" className={DOT} />
          <span className={NAME}>{name}</span>
        </span>
      );
    } else if (logoType === 'icon') {
      mark = (
        <span className={MARK}>
          <Image src={src} alt="" size="sm" invert={invert} />
          <span className={NAME}>{name}</span>
        </span>
      );
    } else {
      mark = <Image src={src} alt={name} size="md" shape="wide" invert={invert} />;
    }
    return (
      <Card flush>
        <div className={surface === theme ? TILE.same : TILE.other}>{mark}</div>
      </Card>
    );
  }

  export const LogoPreviewTile = defineComposite({
    name: 'LogoPreviewTile',
    purpose: "One branding preview tile: how the logo or the name reads on a light or a dark surface, whatever the app's theme.",
    render: (props: LogoPreviewTileProps) => <Tile {...props} />,
  });
  ```

- [ ] **Step 3: BrandMark.** Bring it to `~/ax-ui-eval/s8-5/probe.diff`'s version:
  - Imports: `CustomSection, Image, Inline, Text` from the package, and `BrandWordmark`. Drop `cn` and the `SIZE` table.
  - `BrandMarkProps`: drop `className`. Add `/** Ignored since S8-5. WorkspaceSidebar (S8-3's file) still passes it; drop both at S8-6. */ workspace?: boolean;`, and don't destructure it.
  - `const logo = size === 'xl' ? 'md' : 'sm';`
  - No logo: `<Inline gap="sm">{name === 'ax' ? <AxDesignMark /> : null}<CustomSection reason="No package part draws a product's name as its mark: Text stops at body size, and a Heading would put the name in the page outline."><BrandWordmark name={name} tone="brand" dot={name !== 'ax'} /></CustomSection></Inline>`.
  - Icon logo: `<Inline gap="sm"><Image src={src} alt="" size={logo} invert={invert} />{size === 'xl' ? <CustomSection reason="…same literal…"><BrandWordmark name={name} tone="plain" /></CustomSection> : <Text role="body-strong">{name}</Text>}</Inline>`.
  - Full logo: `return <Image src={src} alt={name} size={logo} shape="wide" invert={invert} />;`.
  - Keep the two inline comments, about inverting a light-only logo and the full logo carrying its own wordmark.
  - **Stale header lines** (`:2–3` and `:17–18`). The header names "chat sidebar, admin sidebar, sign-in card, and setup wizard" and "19px/28px" sizes; neither is true. Replace them with "the product mark at the top of the workspace sidebar, the sign-in page, the boot screen and the setup wizard" and "`size` tracks the call-sites: `md` for the sidebar header, `xl` for the sign-in, boot and setup pages. It sizes the logo. The name is the `BrandWordmark` composite (display size), except beside an icon logo in the sidebar, where it is body text. The operator's name is always a text node." Also, "CSS-invert" becomes "invert", and "the Figma AX mark" becomes "the AX design mark".
- [ ] **Step 4: BrandingTab.**
  - Delete `PreviewTile` and its "Fixed light/dark swatches" comment (`:101–162`), and the `type ReactNode` and `cn` imports.
  - In the package import, `Image` goes and `CustomSection` and `Grid` come in.
  - Add `import { LogoPreviewTile } from '@/composites/LogoPreviewTile';`.
  - After `darkInvert` (`:289`), add `const display = name.length > 0 ? name : 'ax';`.
  - Replace the grid `div` (`:351–366`) with:

  ```tsx
  <Grid columns={2} gap="md">
    <CustomSection reason="No package surface stays light or dark whatever the app's theme: the preview shows the logo on both.">
      <LogoPreviewTile surface="light" src={lightSrc} invert={false} name={display} logoType={logoType} />
    </CustomSection>
    <CustomSection reason="No package surface stays light or dark whatever the app's theme: the preview shows the logo on both.">
      <LogoPreviewTile surface="dark" src={darkSrc} invert={darkInvert} name={display} logoType={logoType} />
    </CustomSection>
  </Grid>
  ```

  `lightSrc`, `darkSrc`, `darkChosen`, `darkInvert` and the "Clear branding" button stay exactly as they are.
- [ ] **Step 5:** Delete `.ax-brand { color: hsl(var(--brand)); }` (`src/index.css:131`) and `brand: ['Inter', 'sans-serif'],` (`tailwind.config.ts:12`). Then run `grep -rn "ax-brand\b\|font-brand" packages/channel-web/src packages/channel-web/index.html`. Expected: only `page-convention.test.ts` (its ban list).
- [ ] **Step 6:** Run `pnpm --filter @ax/channel-web exec vitest run src/composites src/components/__tests__/BrandMark.test.tsx src/__tests__/entry-surfaces.test.tsx src/components/admin/__tests__/BrandingTab.test.tsx src/__tests__/composites-css.test.ts src/__tests__/theme-contrast.test.ts src/__tests__/page-convention.test.ts src/__tests__/settings-url.test.tsx`. Expected: 23 files, 357 tests passing. `composites-css` is the cascade guard; if it lists a hazard, call 4 explains it. Then run `tsc -b`, the census (`BrandMark.tsx` and `BrandingTab.tsx` → no messages), `pnpm lint:ui:prune` and `pnpm lint`.
- [ ] **Step 7:** Commit: `feat(channel-web): the brand mark and the Branding preview on package parts — BrandWordmark, LogoPreviewTile; .ax-brand deleted (S8-5)`.

### Task 4: Admin › Slack — SlackTab and SlackBotRequests [tier: sensitive]

**Needs `security-checklist`** (untrusted Slack bot names; a link built from a server value). Record the note for the PR body.

**Files:**
- Modify: `components/admin/SlackTab.tsx` (imports `:47–71`; new constants before `DisconnectedNotice` `:116`; `:120–131`; `LeftoverAppsNote` `:186–222`; `NeedsHttps` `:244`; `ConnectForm` `:304–315`; `ReplaceTokenForm` `:525–532`).
- Modify: `components/admin/SlackBotRequests.tsx` (`:25–26`, a constant after `:41`, `:262–270`).
- Modify: `components/admin/__tests__/SlackTab.test.tsx` (one new test).

- [ ] **Step 1: Test first.** In `SlackTab.test.tsx`, add before "several apps: each listed and linked to its own page, even with the same name":

  ```tsx
  it("a leftover app's bot name is words, never markup, in a list named for what it holds", async () => {
    const hostile = '<img src=x onerror=alert(1)>';
    renderTab({ ...NOT_CONNECTED, leftoverApps: [{ ...LEFT, botName: hostile }] });
    const alert = await leftoverNote();
    const list = within(alert).getByRole('list', { name: "Slack apps we couldn't delete" });
    expect(within(list).getByRole('link', { name: hostile })).toHaveAttribute('href', 'https://api.slack.com/apps/A0CHZPVDJHX');
    expect(alert.querySelector('img')).toBeNull();
  });
  ```

  Expected: FAIL (the list has no name).
- [ ] **Step 2: SlackTab.**
  - Imports: add `BulletItem, BulletList, ExternalLink, Markdown` from the package, and change the slack import to `import { SLACK_APPS_URL, SlackAppsLink, TokenField } from '@/components/slack/SlackConfigToken';`.
  - Add before `DisconnectedNotice`:

  ```ts
  // The token steps. Our own words only: never interpolate a name or a server value into Markdown text.
  const CONNECT_TOKEN_STEPS = [
    `1. Open [Slack's app settings](${SLACK_APPS_URL}). Under **Your App Configuration Tokens**, click **Generate Token** for your workspace.`,
    '2. Paste both values below. We keep only the refresh token, encrypted, and nobody can read it back.',
    "3. Pick the bot's name and click **Connect**. Slack will ask you to **Allow** it.",
  ].join('\n');
  const ADMIN_REPLACE_TOKEN_STEPS = [
    `1. Open [Slack's app settings](${SLACK_APPS_URL}). Under **Your App Configuration Tokens**, click **Generate Token** for this workspace. The token has to come from someone who can manage this Slack app.`,
    '2. Paste its refresh token below. We keep it encrypted, and nobody can read it back.',
  ].join('\n');
  ```

  - `DisconnectedNotice`: each `<p>…</p>` becomes `<>…</>`.
  - `LeftoverAppsNote`: the two `<p>`s become `<Text role="meta">`. The `ul` becomes:

  ```tsx
  <BulletList label="Slack apps we couldn't delete">
    {apps.map((app) => (
      <BulletItem key={app.appId}>
        <Inline gap="sm" wrap>
          <ExternalLink href={slackAppSettingsUrl(app.appId)}>{app.botName}</ExternalLink>
          {/* Named for its app: two leftovers often share a name. */}
          <Button …unchanged…>I deleted it</Button>
        </Inline>
      </BulletItem>
    ))}
  </BulletList>
  ```

  - `NeedsHttps`: `<Text role="code" inline>onboarding.publicBaseUrl</Text>`.
  - `ConnectForm`'s `<ol>` becomes `<Markdown text={CONNECT_TOKEN_STEPS} />`; `ReplaceTokenForm`'s becomes `<Markdown text={ADMIN_REPLACE_TOKEN_STEPS} />`.
- [ ] **Step 3: SlackBotRequests.**
  - Import `Markdown`, and change the slack import to `import { SLACK_APPS_URL, TokenField } from '@/components/slack/SlackConfigToken';`.
  - Add after the `Load` type:

  ```ts
  // The token steps (AgentSlackBot's SELF_TOKEN_STEPS, word for word). Our own words only: never interpolate a name or a
  // server value into Markdown text.
  const APPROVE_TOKEN_STEPS = [
    `1. Open [Slack's app settings](${SLACK_APPS_URL}). Under **Your App Configuration Tokens**, click **Generate Token** for your workspace.`,
    '2. Paste the refresh token below. We keep it for every Slack app you set up here, so you only do this once.',
  ].join('\n');
  ```

  - `ApproveForm`'s `<ol>` becomes `<Markdown text={APPROVE_TOKEN_STEPS} />`.
- [ ] **Step 4:** Run `pnpm --filter @ax/channel-web exec vitest run src/components/admin/__tests__/SlackTab.test.tsx src/components/admin/__tests__/SlackBotRequests.test.tsx src/__tests__/admin-slack.test.tsx src/__tests__/settings-url.test.tsx src/__tests__/slack-admin-link-app.test.tsx src/__tests__/slack-bot-return-app.test.tsx src/__tests__/slack-install-return-app.test.tsx`. Expected: 7 files, 178 tests passing, with no other test edited. The existing tests already pin the link names, `href`, `target="_blank"`, `rel="noopener noreferrer"`, the "I deleted it" names and the steps list. Then run `tsc -b`, the census (both files → no messages), the prune and the lint.
- [ ] **Step 5:** Commit: `feat(channel-web): Admin › Slack on package parts — leftover apps in a BulletList with ExternalLink, token steps as Markdown (S8-5)`.

### Task 5: the approve page and a request's left-out items [tier: sensitive]

**Needs `security-checklist`.** This is the consent screen for a third-party app: third-party tool names, and agent-written request text. Add the answers to Task 4's note.

**Files:**
- Modify: `components/AppsApprovePage.tsx` (`:41–52` imports, `:127–133` `Outcome`, `:213–226` tools, `:337–339` callers).
- Modify: `components/settings/RequestLeftOutNotice.tsx`.
- Create: `components/settings/__tests__/RequestLeftOutNotice.test.tsx`.

- [ ] **Step 1: Test first.** Create `RequestLeftOutNotice.test.tsx`:

  ```tsx
  /** RequestLeftOutNotice: what an agent's connector request asked for that the form leaves out. */
  import { describe, expect, it } from 'vitest';
  import { render, screen, within } from '@testing-library/react';
  import { RequestLeftOutNotice } from '../RequestLeftOutNotice';

  describe('RequestLeftOutNotice', () => {
    it('lists every left-out item, in order, in a list named for what it holds', () => {
      render(<RequestLeftOutNotice items={['the npm package left-pad', 'a key named LOOSE_KEY']} />);
      const list = screen.getByRole('list', { name: 'What this request also asked for' });
      expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
        'the npm package left-pad',
        'a key named LOOSE_KEY',
      ]);
      expect(screen.getByText('This request also asked for:').closest('[role]')).toHaveAttribute('role', 'status');
    });

    it('draws an agent-written item as text, never markup', () => {
      const item = '<img src=x onerror=alert(1)>';
      const { container } = render(<RequestLeftOutNotice items={[item]} />);
      expect(container.querySelector('img')).toBeNull();
      expect(screen.getByRole('listitem').textContent).toBe(item);
    });

    it('draws nothing when nothing was left out', () => {
      const { container } = render(<RequestLeftOutNotice items={[]} />);
      expect(container.innerHTML).toBe('');
    });
  });
  ```

  Expected: the first test FAILS (an unnamed list); the other two pass.
- [ ] **Step 2: RequestLeftOutNotice.** The `ul` becomes `<BulletList label="What this request also asked for">{items.map((item, i) => (<BulletItem key={i}>{item}</BulletItem>))}</BulletList>`. Import `BulletItem, BulletList`.
- [ ] **Step 3: AppsApprovePage.**
  - Imports: add `BulletItem, BulletList`; remove `EmptyState`.
  - Change `Outcome` to:

  ```tsx
  /** A finished or refused page: one line of what happened, no way forward from here. A status Notice, so it is announced. */
  function Outcome({ tone, title, description }: { tone: 'success' | 'info'; title: string; description?: string }) {
    return <Notice tone={tone} title={title}>{description}</Notice>;
  }
  ```

  - The callers: `done` is `tone="success"`; `framed` and `not-found` are `tone="info"`.
  - The tools block becomes `<Text role="meta">{TOOLS_ASKED}</Text><BulletList label={TOOLS_ASKED}>{prompt.tools.map((name) => (<BulletItem key={name}><Text role="code"><bdi>{name}</bdi></Text></BulletItem>))}</BulletList>`. The `id="apps-approve-tools"` goes, because the list carries its own name.
  - The header comment (`:1–37`) stays as it is.
- [ ] **Step 4:** Run `pnpm --filter @ax/channel-web exec vitest run src/components/__tests__/AppsApprovePage.test.tsx src/components/settings/__tests__/RequestLeftOutNotice.test.tsx src/components/settings/__tests__/RemoteMcpConnectorForm.test.tsx`. Expected: 3 files, 135 tests passing. `RemoteMcpConnectorForm` renders the left-out note; its re-pins come in Task 7 and don't change the count. The approve tests already pin `getByRole('list', { name: TOOLS_ASKED })`, the item texts and `closest('[role="status"]')`. Then run `tsc -b`, the census, the prune and the lint.
- [ ] **Step 5:** Commit: `feat(channel-web): the approve page and a request's left-out items on BulletList; approve outcomes are Notices (S8-5)`.

### Task 6: the Awaiting approval shelf — `List` + `ListRow`; RoleCard deleted [tier: integration]

**Files:**
- Modify: `components/settings/ConnectorsTab.tsx` (`:57–58` comment, `:62` import, `:84` import, `:331–376`).
- Delete: `components/admin/RoleCard.tsx`.
- Modify: `components/settings/__tests__/connector-pages.tsx` (helpers), `__tests__/ConnectorsTab.test.tsx` (`:21` import; 16 sites; one new test), `__tests__/ConnectorEditorPage.test.tsx` (`:18–25` import; `:213`, `:228`).

- [ ] **Step 1: Test helpers first.** In `__tests__/connector-pages.tsx`, add `screen` and `within` to its testing-library import, then add:

  ```ts
  /** The Connectors tab's Awaiting approval shelf: a package List with this name. */
  export const REQUESTS_LIST = 'Requests awaiting approval';

  /** A request's row on the Awaiting approval shelf, found by the name it shows (the row had a test id before S8-5). */
  export async function requestRow(name: string): Promise<HTMLElement> {
    const shelf = await screen.findByRole('list', { name: REQUESTS_LIST });
    return within(shelf).getByText(name).closest('li') as HTMLElement;
  }

  /** That row, or null when the shelf or the row is gone. */
  export function queryRequestRow(name: string): HTMLElement | null {
    const shelf = screen.queryByRole('list', { name: REQUESTS_LIST });
    return shelf === null ? null : (within(shelf).queryByText(name)?.closest('li') ?? null);
  }
  ```

- [ ] **Step 2: Re-pin** (required: the `div data-testid="connector-request-<id>"` wrapper is gone). In `ConnectorsTab.test.tsx`, import `{ openSettingsPage, queryRequestRow, requestRow, REQUESTS_LIST }`, then:
  - `:178` → `await requestRow('Linear')`
  - `:186` → `await requestRow('Notion')`
  - `:202` → `await requestRow('<img src=x onerror=alert(1)>')` (finding the row by that name proves the name is text)
  - `:224` → `within(screen.getByRole('list', { name: REQUESTS_LIST })).getAllByRole('listitem')`
  - `:255` → `await requestRow('Linear (Carol’s wording)')`
  - `:271` → `await requestRow('Linear')`
  - `:274` → `within(await requestRow('Notion'))`
  - `:299`, `:375`, `:412`, `:448` → `await requestRow('Linear')`
  - `:429` → `await requestRow('Notion')`
  - `:343` → `expect(await requestRow('Linear')).toBeInTheDocument()`
  - `:403` → `expect(queryRequestRow('Linear')).toBeNull()`
  - `:461` → `expect(queryRequestRow('Linear')).toBeNull()` (inside the `waitFor`)

  In `ConnectorEditorPage.test.tsx`, import `requestRow`; `:213` → `await requestRow('Linear')`; `:228` → `await requestRow('Notion')`.

  Run both files. Expected: 13 FAIL in `ConnectorsTab.test.tsx` and 2 in `ConnectorEditorPage.test.tsx` (no named list yet).
- [ ] **Step 2b: Pin the dismiss landing.** This is a characterization test: with the old row's test id in place of `requestRow`, it passed on the old tab, so it pins behaviour that already held. Here it finds the row through the named list, so it fails with the Step 2 re-pins until Step 3. Add it to `ConnectorsTab.test.tsx` directly above the test "after a connector is deleted, focus lands on New connector" (its comment starts "S5b Review Focus 3"):

  ```tsx
  // The dismissed request's row took its Dismiss button with it, so focus parks on the page's primary action.
  it('after a request is dismissed, focus lands on New connector', async () => {
    vi.spyOn(connectorsLib, 'listAuthoredProposals')
      .mockResolvedValueOnce([REQUEST_LINEAR]) // initial load
      .mockResolvedValue([]); // after dismiss → shelf empties
    vi.spyOn(connectorsLib, 'dismissAuthoredProposal').mockResolvedValue(undefined);
    render(<ConnectorsTab view="list" />);
    const dismiss = within(await requestRow('Linear')).getByRole('button', { name: 'Dismiss' });
    dismiss.focus(); // a real click focuses the button; fireEvent.click doesn't
    fireEvent.click(dismiss);
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /^dismiss$/i }));
    await waitFor(() => expect(queryRequestRow('Linear')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New connector' })));
  });
  ```

  Keep `dismiss.focus()`. Without it, when the whole file runs, the dialog hands focus back to the page's `h1` (focused as the page opened), and the test fails on the old tab and the new one alike. In a browser the click itself focuses the button. Measured: the test passes before and after; dropping `focusAfterRemoval` from `confirmDismiss` turns it red.
- [ ] **Step 3: ConnectorsTab.**
  - Remove the `RoleCard` import, and `Inline` from the package import (unused after this step; lint flags it).
  - Replace the `groups.map` inside `<Section title={`Awaiting approval (${groups.length})`}>` with:

  ```tsx
  <List label="Requests awaiting approval">
    {groups.map((g) => {
      const r = g.newest;
      const reach = proposalReach(r.proposal);
      return (
        <ListRow
          key={g.connectorId}
          title={r.name}
          // Requests from before an upgrade surface too, so the age helps an admin spot (and Dismiss) a stale one.
          meta={<>Requested <Timestamp value={r.updatedAt} /></>}
          below={
            <Stack gap="xs">
              <Text role="meta" wrap="words">{askedByCaption(g)}</Text>
              {reach.length > 0 && <Text role="meta" wrap="words">{`Would reach ${reach.join(', ')}`}</Text>}
            </Stack>
          }
          trailing={
            <>
              <Button intent="quiet" size="sm" onClick={() => setDismissing(g)}>Dismiss</Button>
              <Button intent="primary" size="sm" onClick={() => open({ kind: 'connector-request', connectorId: g.connectorId })}>
                Set it up
              </Button>
            </>
          }
        />
      );
    })}
  </List>
  ```

  - **Stale header line** (`:57–58`): "never raw HTML. shadcn primitives + semantic tokens\n * only (invariant #6)." becomes "never raw HTML. `@project-ax/ui` parts only (invariant #6).".
- [ ] **Step 4:** `git rm packages/channel-web/src/components/admin/RoleCard.tsx`. Then `grep -rn RoleCard packages/channel-web/src`. Expected: only the two theme-contrast comments, which now say "deleted in S8-5".
- [ ] **Step 5:** Run `ConnectorsTab.test.tsx` and `ConnectorEditorPage.test.tsx`. Expected: 73 passed. Then run `pnpm --filter @ax/channel-web exec vitest run src/components/settings` (it includes `ConnectorsTab.new-connector.test.tsx`). Expected: PASS. The page outline test (`ConnectorsTab.test.tsx:769`) still reads `['h1: Connectors', 'h2: Awaiting approval (1)']`, because a ListRow's title isn't a heading. Then run `tsc -b`, the census (`settings/ConnectorsTab.tsx` → no messages; RoleCard is skipped), the prune (it drops RoleCard's entries because the file is gone) and the lint.
- [ ] **Step 6:** Commit: `feat(channel-web): the Awaiting approval shelf is a package List; RoleCard deleted (S8-5)`.

### Task 7: connector settings — tool permissions, the directory, OAuth status [tier: integration]

**Files:**
- Modify: `components/settings/ConnectorToolPermissions.tsx` (`:29` import; `ToolGroup` `:105–125`; the note `:185–188`; the legend `:230–240`).
- Modify: `components/settings/DirectoryListingRow.tsx` (`:13` comment, `:30–31` imports, `ProofLine` `:70–86`, the details value `:118–126`).
- Modify: `components/settings/ConnectorDirectory.tsx` (`:37` comment, `:384–386`, `:393`/`:410`).
- Modify: `components/settings/ConnectorOAuthConnect.tsx` (`:17` comment, `:139–141`).
- Modify: `components/settings/AllowedSitesPanel.tsx` (`:26–27` comment only; this file has 0 violations).
- Modify: `lib/connector-directory.ts` (comments `:18`, `:129`).
- Modify tests: `__tests__/RemoteMcpConnectorForm.test.tsx` (`:1678`, `:1697`, `:1700`, `:1727`, `:1750`, `:1759`), `__tests__/DirectoryListingRow.test.tsx` (`:52` title, `:54–60`, `:87–88`, `:94–96`, `:153`), `__tests__/ConnectorDirectory.test.tsx` (`:310–312`).

- [ ] **Step 1: Re-pin first** (required: the test ids and lucide's shield are gone).
  - `RemoteMcpConnectorForm.test.tsx`: `getByTestId('tool-permission-suggestions')).toHaveTextContent(NOTE)` → `getByText(NOTE)).toBeInTheDocument()`; `.toBeVisible()` → `getByText(NOTE)).toBeVisible()`; every `queryByTestId('tool-permission-suggestions')` → `queryByText(NOTE)`. `NOTE` is the test's constant at `:1667`.
  - `DirectoryListingRow.test.tsx`:
    - `:52` title: "…with a shield, …" → "…with a verified mark, …".
    - `:54` → `const proof = screen.getByText('Published by linear.app');`
    - `:57` → `expect(proof.querySelector('svg[data-tone="success"]')).toHaveAttribute('aria-hidden', 'true');` (comment: "The mark is decoration…")
    - `:60` → `expect(screen.queryByText(/^Community · /)).toBeNull();`
    - `:87` → `expect(screen.getByText('Community · quickmcp-dev')).toBeInTheDocument();`
    - `:88` → `expect(screen.queryByText(/^Published by /)).toBeNull();`
    - `:95` → `expect(document.querySelector('svg[data-tone="success"]')).toBeNull();` (comment: "No verified mark…")
    - `:153` → `expect(screen.getByText('Published by <i>pub</i>')).toBeInTheDocument();`
  - `ConnectorDirectory.test.tsx:310–312` → `within(linearRow).getByText('Published by linear.app')` and `within(communityRow).getByText('Community · quickmcp')`, each `.toBeInTheDocument()`.
- [ ] **Step 2: ConnectorToolPermissions.** Import `CustomSection, Section` from the package and `VerdictLegend` from `@/composites/VerdictLegend`.
  - `ToolGroup` becomes `<Section title={label} description={caption}><List label={`${label} tool permissions`} density="compact">…</List></Section>`.
  - The note becomes `<Text role="meta">Suggestions come from how the connector describes its tools — check them before saving.</Text>`, keeping the comment above it.
  - The legend `ul` becomes `<CustomSection reason="No package part is a key to an icon-only control's icons: List draws rows, and this is one short wrapping line."><VerdictLegend label="What each choice means" items={TOOL_VERDICT_OPTIONS} /></CustomSection>`.
  - `TOOL_VERDICT_OPTIONS` stays exported (ConnectorDetails uses it).
- [ ] **Step 3: DirectoryListingRow.** Remove the `ShieldCheck` import and import `StatusMark`.
  - `ProofLine` domain → `<><StatusMark tone="success" /> {`Published by ${entry.publisher}`}<Text inline visuallyHidden>{' (verified)'}</Text></>`.
  - `ProofLine` account → `<>{`Community · ${entry.publisher}`}</>`.
  - Its doc comment → "The row's publisher line. The verified mark is only for an exact `'domain'` proof; a screen reader hears "(verified)"."
  - The details value → `<Stack gap="xs"><Text wrap="words">{domain ? <><StatusMark tone="success" />{' '}</> : null}{entry.publisher}</Text><Text role="meta">{domain ? `The publisher proved they control ${entry.publisher}.` : 'A community listing. It isn’t checked against any company.'}</Text></Stack>`.
  - Header `:13–14`: "The shield\n * appears only" becomes "The verified\n * mark appears only".
- [ ] **Step 4: ConnectorDirectory.** `<div role="status"><Text role="meta">{statusText}</Text></div>` becomes `<Text role="meta" live="polite">{statusText}</Text>`; `<div className="flex flex-col gap-6">…</div>` becomes `<Stack gap="xl">…</Stack>`. **ConnectorOAuthConnect:** `<div><ConnectionStatus /></div>` becomes `<Inline gap="sm" wrap><ConnectionStatus /></Inline>`.
- [ ] **Step 5: Stale lines.**
  - `ConnectorDirectory.tsx:37`, `ConnectorOAuthConnect.tsx:17` and `AllowedSitesPanel.tsx:26–27`: "shadcn primitives + semantic tokens" (or "shadcn primitives and semantic tokens") becomes "`@project-ax/ui` parts".
  - `lib/connector-directory.ts:18`: "verified shield on a listing" becomes "verified mark on a listing". `:129`: "A verified shield must name who it verifies." becomes "A verified mark must name who it verifies."
- [ ] **Step 6:** Run `pnpm --filter @ax/channel-web exec vitest run src/components/settings src/lib/__tests__/connector-directory.test.ts src/components/workspace/__tests__/AgentConnectors.setup.test.tsx`. The last file is S8-3's folder: run it, don't edit it; it renders `ConnectorOAuthConnect`. Expected: PASS. The regions 'Looks things up' and 'Makes changes' still resolve. Then run `tsc -b`, the census (four files → no messages), the prune and the lint.
- [ ] **Step 7:** Commit: `feat(channel-web): connector settings on package parts — tool groups are Sections, the legend is VerdictLegend, a verified publisher is a StatusMark (S8-5)`.

### Task 8: skills and sites — SkillForm, AwaitingReviewSection, SkillsAppStore, RememberedSitesPanel [tier: integration]

**Files:**
- Modify: `components/settings/SkillForm.tsx` (imports `:25–35`; the chip `:645–652`; the preview `:705–726`).
- Modify: `components/settings/AwaitingReviewSection.tsx` (`:19`, `:27`, `:46–56`, `:97`, `:110`).
- Modify: `components/settings/SkillsAppStore.tsx` (`:36` comment, `:696`, `:702`).
- Modify: `components/settings/RememberedSitesPanel.tsx` (`:2` import, `:45` comment, `:214`).
- Modify: `components/settings/__tests__/SkillForm.test.tsx` (one test; add `within` to its import).

- [ ] **Step 1: Test first** (a characterization test: it passes before and after). Add this inside `describe('SkillForm (form-first)')`:

  ```tsx
  it('the raw editor previews what it parsed: the name, the description and the connectors', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm('greeter', 'A friendly skill.');
    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    const preview = (await screen.findByText('Parsed preview')).parentElement as HTMLElement;
    expect(within(preview).getByText('Name')).toBeInTheDocument();
    expect(within(preview).getByText('greeter')).toBeInTheDocument();
    expect(within(preview).getByText('Description')).toBeInTheDocument();
    expect(within(preview).getByText('A friendly skill.')).toBeInTheDocument();
    expect(within(preview).getByText('Connectors')).toBeInTheDocument();
    expect(within(preview).getByText('none')).toBeInTheDocument();
  });
  ```

- [ ] **Step 2: SkillForm.** Import `IconButton` and `KeyValueList`.
  - The chip's `<button …><X className="h-3 w-3" /></button>` becomes `<IconButton label={`Remove connector ${c}`} icon={X} intent="quiet" size="sm" onClick={() => removeConnector(c)} />`.
  - The preview's `<Stack gap="md">` of `div`s becomes:

  ```tsx
  <KeyValueList
    layout="stacked"
    items={[
      { label: 'Name', value: <Text role="code" inline>{parsed.value.id}</Text> },
      { label: 'Description', value: parsed.value.description },
      {
        label: 'Connectors',
        value:
          parsed.value.connectors.length === 0 ? (
            <Text role="meta" inline>none</Text>
          ) : (
            <Inline gap="xs" wrap>
              {parsed.value.connectors.map((c) => (
                <StatusBadge key={c} tone="neutral">{c}</StatusBadge>
              ))}
            </Inline>
          ),
      },
    ]}
  />
  ```

  It stays inside `InsetBlock`; fix the file's odd indentation there while you are in it.
- [ ] **Step 3: AwaitingReviewSection.** Import `Disclosure` and delete the `expanded` state.
  - The outer `div` + `button` + `{expanded && …}` becomes `<><Disclosure summary={`Awaiting review (${count})`}><Stack gap="sm">…unchanged…</Stack></Disclosure>{reviewing !== null && <BundleReviewDialog …unchanged… />}</>`.
- [ ] **Step 4:** SkillsAppStore: both `<code className="font-mono">{shareResult.skillId}</code>` become `<Text role="code" inline>{shareResult.skillId}</Text>`. RememberedSitesPanel: import `Text`; `<p className="px-1 text-xs text-muted-foreground">{notice}</p>` becomes `<Text role="caption">{notice}</Text>`, and the comment above it stays.
- [ ] **Step 5: Stale lines.** `SkillsAppStore.tsx:36` and `RememberedSitesPanel.tsx:45`: "shadcn primitives + semantic tokens only" becomes "`@project-ax/ui` parts only".
- [ ] **Step 6:** Run `pnpm --filter @ax/channel-web exec vitest run src/components/settings src/lib/__tests__/connector-directory.test.ts src/components/workspace/__tests__/AgentConnectors.setup.test.tsx`. Expected: 28 files, 595 tests passing.
  - "removes a connector chip" still finds `getByLabelText('Remove connector github')`.
  - AwaitingReviewSection has no test file of its own. `SkillsAppStore.test.tsx` covers it (`:256`, `:293`): it finds the toggle with `getByRole('button', { name: /Awaiting review/i })`, and Disclosure's trigger keeps that name.

  Then run `tsc -b`, the census (four files → no messages), the prune and the lint.
- [ ] **Step 7:** Commit: `feat(channel-web): skills and sites on package parts — IconButton chip, KeyValueList preview, Disclosure for awaiting review (S8-5)`.

### Task 9: models and tools — SelectedModelsPane, ModelCatalogPane, AgentToolPicker [tier: integration]

**Files:**
- Modify: `components/admin/SelectedModelsPane.tsx`, `components/admin/ModelCatalogPane.tsx` (`:3`; `:51–66`; `:118–130`), `components/admin/AgentToolPicker.tsx` (`:8`; `:114–127`).
- Modify tests: `components/admin/__tests__/ModelPanes.test.tsx` (add `within` to its import; one new test; one added assertion), `components/admin/__tests__/AgentToolPicker.test.tsx` (one new test).

- [ ] **Step 1: Tests first** (new behaviour: all three FAIL before the change).
  - In `ModelPanes.test.tsx`, before "a provider group starts open…":

  ```tsx
  it("each provider's models are a group named for the provider", () => {
    render(<Harness />);
    const group = screen.getByRole('group', { name: 'Anthropic models' });
    expect(within(group).getByRole('checkbox', { name: /Claude Opus 4\.7/ })).toBeInTheDocument();
    expect(within(group).queryByRole('checkbox', { name: /Kimi K3/ })).toBeNull();
  });
  ```

  - In "'Remove model' removes it and focus lands on the next row's actions", after the `document.body` check:

  ```tsx
  // With no row left, focus parks on the pane's title (read by screen readers only).
  expect(screen.getByRole('heading', { name: 'Available to users (0)' })).toHaveFocus();
  ```

  - In `AgentToolPicker.test.tsx`, before "ticking Routines picks its six tools":

  ```tsx
  it("each area's tools are a group named for the area", () => {
    setup();
    const group = screen.getByRole('group', { name: 'Routines tools' });
    expect(within(group).getAllByRole('checkbox').length).toBeGreaterThan(0);
  });
  ```

- [ ] **Step 2: SelectedModelsPane.** Imports: drop `Heading`, add `Section`.
  - Refs: `const titleRef = useRef<HTMLHeadingElement>(null); const actions = useRef(new Map<string, HTMLButtonElement>());`. The `listRef` goes.
  - The effect body becomes `const next = draft.allowed[Math.min(index, draft.allowed.length - 1)]; const target = next !== undefined ? actions.current.get(next) : titleRef.current; target?.focus();`. Update its comment: focus goes to the actions button of the row that took the removed row's place (or the one above it), and to the section's title when nothing is left.
  - `<section aria-label="Enabled models"><Heading visuallyHidden>…</Heading><div ref tabIndex={-1} className="outline-none">…</div></section>` becomes `<Section title={`Available to users (${draft.allowed.length})`} titleHidden titleRef={titleRef}>…</Section>`.
  - The menu trigger's `IconButton` gets `ref={(el) => { if (el) actions.current.set(ref, el); else actions.current.delete(ref); }}`. An IconButton ref under a Menu trigger is proven by the package's `icon-button-triggers.test.tsx`.
- [ ] **Step 3: ModelCatalogPane.** Import `Fieldset` and `Inline`.
  - The count row becomes `<Inline justify="between" wrap><Text role="meta" live="polite">{countLine(shownCount, total, filtering)}</Text>{…Select all…}</Inline>`.
  - The per-provider `ul` becomes `<Fieldset legend={`${p.name} models`} hideLegend>{p.models.map((m) => ( /* keep the "raw ref describes the box" comment */ <Checkbox key={m.ref} … />))}</Fieldset>`.
- [ ] **Step 4: AgentToolPicker.** Import `Grid`. The `ul aria-label` becomes `<Fieldset legend={`${area.label} tools`} hideLegend><Grid columns={{ base: 2, md: 3 }} gap="sm">{area.tools.map((name) => (<Checkbox key={name} … />))}</Grid></Fieldset>`.
- [ ] **Step 5:** Run `pnpm --filter @ax/channel-web exec vitest run src/components/admin/__tests__/ModelPanes.test.tsx src/components/admin/__tests__/ModelsTab.test.tsx src/components/admin/__tests__/AgentToolPicker.test.tsx`. Expected: PASS. ":118 heading has `ax-sr-only`" still holds, because `Section titleHidden` keeps the heading for screen readers only. Then run `tsc -b`, the census (three files → no messages), the prune and the lint.
- [ ] **Step 6:** Commit: `feat(channel-web): models and tools on package parts — named checkbox groups, focus by ref (S8-5)`.

### Task 10: small admin swaps — UsageTab, StorageTab, AuthProvidersTab, AuthoredSkillsSection [tier: integration]

**Files:**
- Modify: `components/admin/UsageTab.tsx:341`, `components/admin/StorageTab.tsx:154`, `components/admin/AuthProvidersTab.tsx:222`, `components/admin/AuthoredSkillsSection.tsx` (`:11` import, `:13–25`, `:43`, `:70–80`, `:126–127`, `:135–137`).
- Modify: `components/admin/__tests__/AuthoredSkillsSection.test.tsx` (one new test).

- [ ] **Step 1: Pin the delete landing first.** No test pins where focus lands after an authored-skill delete. Add this to `components/admin/__tests__/AuthoredSkillsSection.test.tsx`, directly above "surfaces a delete error and keeps the skill listed":

  ```tsx
  it('after a delete, focus lands on the section title, not on <body>', async () => {
    mockList.mockResolvedValueOnce([SKILL_CLEAN]); // initial load
    mockDelete.mockResolvedValue(undefined);
    mockList.mockResolvedValue([]); // post-delete refresh
    render(<AuthoredSkillsSection agentId={AGENT_ID} />);
    fireEvent.click(await screen.findByRole('button', { name: /Delete weather-api/i }));
    const confirm = screen.getAllByRole('button', { name: /^Delete$/ });
    fireEvent.click(confirm[confirm.length - 1]!);
    await waitFor(() => expect(screen.getByText('No authored skills.')).toBeInTheDocument());
    // The draft's row (and its Delete button) is gone: focus parks on the section's title.
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Authored Skills'));
  });
  ```

  Expected: it passes on the old file (the `data-return-focus` span holds exactly "Authored Skills") and on the new one (the Section's title). Measured: replacing `focusAfterRemoval(() => titleRef.current)` with nothing turns it red.
- [ ] **Step 2:**
  - UsageTab: `meta={<><Text inline role="meta">{formatUsd(user.spendUsd)}</Text> · <Text inline role="meta">{`${formatCount(user.turnsLast24h)} messages`}</Text>{subline && <> · <Text inline role="meta">{subline}</Text></>}</>}`.
  - StorageTab: `<Text role="body-strong">{line}</Text>`.
  - AuthProvidersTab: `meta: <Text role="meta" inline id={hintId}>No longer supported, so it does nothing. You can remove it.</Text>`. The `aria-describedby` that points at `hintId` stays.
- [ ] **Step 3: AuthoredSkillsSection.** Import `useRef` and `Section`, and drop `Text` from the package import (unused).
  - Add `const titleRef = useRef<HTMLHeadingElement>(null);`.
  - The root becomes `<Section title="Authored Skills" description="Skills this agent wrote in its workspace. Promote one to an installed skill, choosing the capabilities to grant." titleRef={titleRef}><Card><Stack gap="md">…unchanged…</Stack></Card></Section>`. The span with `data-return-focus` and the inner header `Stack` go.
  - After a delete: `focusAfterRemoval(() => titleRef.current);` with the comment "The draft's row is gone; park focus on the section's heading."
  - This is its sibling's shape (`SkillAttachmentsSection` is `Section title="Skills"` around a Card on AgentEditorPage).
- [ ] **Step 4:** Run `pnpm --filter @ax/channel-web exec vitest run src/components/admin src/__tests__/admin-auth-providers.test.tsx src/__tests__/settings-url.test.tsx`. `AuthoredSkillsSection.test.tsx` and `AgentForm.test.tsx` are in the admin folder. Expected: PASS (27 files, 651 tests once Task 11's usage test is in). Then run `tsc -b`, the census (four files → no messages), the prune and the lint.
- [ ] **Step 5:** Commit: `feat(channel-web): usage, storage, auth providers and authored skills on package parts (S8-5)`.

### Task 11: the shell — ErrorBoundary, PersonalUsageLine, UserMenu [tier: integration]

**Files:**
- Modify: `components/ErrorBoundary.tsx` (`:25`, `:88–110`), `components/PersonalUsageLine.tsx`, `components/UserMenu.tsx` (`:20`, `:71–82`).
- Modify tests: `src/__tests__/error-boundary.test.tsx`, `src/__tests__/user-menu.test.tsx`, `components/admin/__tests__/UsageFollowups.test.tsx` (one test each).

- [ ] **Step 1: Tests first** (characterization: each passes before and after).
  - `error-boundary.test.tsx`, before "try-again resets the boundary…":

  ```tsx
  it('the fallback is an alert, and offers both ways out: Try again and Reload page', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary surface="test">
        <Boom />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert').textContent).toMatch(/this part hit a snag/i);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload page' })).toBeTruthy();
  });
  ```

  - `UsageFollowups.test.tsx`, last in the `describe` that renders `PersonalUsageLine`:

  ```tsx
  it('the totals are a polite status, so a refresh is announced', async () => {
    wire();
    render(<PersonalUsageLine />);
    const spend = await screen.findByText('$0.30 of $10.00 used in the last 24 hours');
    expect(spend.closest('[role="status"]')).not.toBeNull();
    expect(screen.getByText('2 of 100 messages in the last hour').closest('[role="status"]')).not.toBeNull();
  });
  ```

  - `user-menu.test.tsx`, last in `describe('UserMenu')`:

  ```tsx
  it("the menu's header names the person: their name and email, then the version", () => {
    render(
      <UserProvider value={regularUser}>
        <UserMenu />
      </UserProvider>,
    );
    openMenu(/Alice/i);
    const menu = screen.getByRole('menu');
    expect(within(menu).getByText('alice@local')).toBeTruthy();
    expect(within(menu).getAllByText('Alice').length).toBeGreaterThan(0);
    expect(within(menu).getByText('ax v0.3')).toBeTruthy();
  });
  ```

- [ ] **Step 2: ErrorBoundary.** Import `Button, Inline, Notice, Stack`, and remove `Card` and `Text`. The fallback becomes:

  ```tsx
  <Stack gap="sm">
    {/* A danger Notice is the alert: it says what happened and offers Try again. */}
    <Notice tone="danger" title="This part hit a snag" action={{ label: 'Try again', onClick: this.handleRetry }}>
      Something went wrong showing this panel. Your chats and work are safe — give it another try, or reload the
      page for a fresh start.
    </Notice>
    <Inline>
      <Button onClick={this.handleReload}>Reload page</Button>
    </Inline>
  </Stack>
  ```

- [ ] **Step 3: PersonalUsageLine.** Import `Stack, Text`; the wrapper `div` goes. Return `failed ? <Notice …unchanged… /> : usage ? (<Stack gap="none"><Text role="caption" live="polite">{`${formatUsd(usage.spendUsd)} of ${formatUsd(usage.limits.dailySpendUsd)} used in the last 24 hours`}</Text><Text role="caption" live="polite">{`${usage.turnsLastHour} of ${usage.limits.turnsPerHour} messages in the last hour`}</Text></Stack>) : <AsyncState …unchanged… />`. The strings must match the old text exactly: the tests read them.
- [ ] **Step 4: UserMenu.** Import `Stack`. The `header` prop becomes the following. The comment sits inside the `header={…}` expression, where it is a JS comment; in a JSX child position a `//` line would render as text.

  ```tsx
  header={
    // The avatar sits above the name, so the name and the email can truncate in the menu's width (an Inline's
    // children don't shrink; S8-2's ask banner made the same call).
    <Stack gap="sm">
      <Avatar name={user.name} size="lg" shape="round" tone="neutral" />
      <Stack gap="none">
        <Text role="body-strong" truncate>{user.name}</Text>
        <Text role="caption" truncate>{user.email}</Text>
      </Stack>
      <PersonalUsageLine />
      <Text role="caption">ax v0.3</Text>
    </Stack>
  }
  ```

- [ ] **Step 5:** Run `pnpm --filter @ax/channel-web exec vitest run src/__tests__/error-boundary.test.tsx src/__tests__/error-boundary-wiring.test.tsx src/__tests__/user-menu.test.tsx src/components/__tests__/UserMenu.test.tsx src/components/__tests__/UserMenu.theme-keyboard.test.tsx src/components/admin/__tests__/UsageFollowups.test.tsx src/__tests__/theme-toggle.test.tsx src/__tests__/settings-return-focus.test.tsx`. Expected: 8 files, 52 tests passing. (`settings-return-focus` opens Settings from this menu.) Then run `tsc -b`, the census (three files → no messages), the prune and the lint.
- [ ] **Step 6:** Commit: `feat(channel-web): the error fallback, the usage line and the account menu header on package parts (S8-5)`.

### Task 12: census and prune [tier: mechanical]

- [ ] **Step 1:** Run the census command. Expected: `27 files {} 0`: 25 scope files, both composites, and RoleCard skipped.
- [ ] **Step 2:** Run `pnpm lint:ui:prune`, then this check:

  ```bash
  node -e "const s=require('./eslint-suppressions.json');const want=['admin/SlackTab','admin/RoleCard','BrandMark','admin/BrandingTab','settings/DirectoryListingRow','settings/ConnectorToolPermissions','settings/SkillForm','admin/ModelCatalogPane','PersonalUsageLine','AppsApprovePage','UserMenu','admin/SlackBotRequests','admin/AgentToolPicker','admin/UsageTab','settings/AwaitingReviewSection','settings/ConnectorDirectory','settings/RequestLeftOutNotice','ErrorBoundary','admin/SelectedModelsPane','admin/StorageTab','settings/RememberedSitesPanel','settings/SkillsAppStore','admin/AuthProvidersTab','admin/AuthoredSkillsSection','settings/ConnectorOAuthConnect','settings/ConnectorsTab'].map(p=>'packages/channel-web/src/components/'+p+'.tsx');console.log(want.filter(k=>k in s))"
  ```

  Expected: `[]`. The paths are full on purpose: `workspace/ConnectorsTab.tsx` is not this plan's.
- [ ] **Step 3:** Run `node scripts/ui-suppressions-ratchet.mjs origin/main` and `pnpm lint`. Expected: ok. If `main` hasn't moved, each rule's total falls by exactly 59/83/7/1 (`no-classname` 139 → 80, `no-raw-elements` 181 → 98, `no-arbitrary-values` 35 → 28, `composites-only-preset` 1 → 0).
- [ ] **Step 4:** If Step 2 pruned anything not already committed, commit it: `chore(channel-web): S8-5 suppressions pruned`.

### Task 13: story baselines [tier: mechanical]

The only new stories are Task 2's (`Components/BulletList`). This is a Docker step of about 45 minutes, so it is its own task.

- [ ] **Step 1: Baselines.** Run this once, after Task 12. The container installs and builds the package itself. If the rebase in Task 15 brings in package changes from S8-3, run it again then: S8-3's parts (a Notice, a Button) draw inside these stories.
  - Run `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update` (about 45 min). Expected: every story passes axe.
  - `git status packages/ui/stories-test/__screenshots__` should show only the four new PNGs: `components-bulletlist--basic-{light,dark}.png` and `components-bulletlist--in-a-notice-{light,dark}.png`.
  - No existing package component changed, so no existing baseline should move. If one does, state the reason or fix it.
- [ ] **Step 2:** Commit `test(ui): S8-5 story baselines` (the four PNGs only).

### Task 14: docs and the decisions shard [tier: mechanical]

**Files:**
- Modify: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md` (the S8 row, `:55`).
- Modify: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (the Patterns table header and a row after `KeyValueList`; the composites paragraph, after the S8-4 sentence).
- Modify: `DESIGN.md:151`, `DESIGN.md:157`.
- Modify: `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md` (`:93`, `:127`, `:191`).
- Check: `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-5-admin-settings.md`, this plan, is in the tree (the controller commits it; S8-1 precedent: the roadmap row cites the plan in the repo). If it isn't, copy `~/ax-ui-eval/s8-5/plan.md` there.
- Create: the shard. Use `target=$(scripts/memory-write-target.sh --shard decisions S8-5); mkdir -p "$(dirname "$target")"`; don't call the variable `path`. On 2026-12-16 the script prints `.claude/memory/decisions/2026-12-16-S8-5.md`, the name the controller asked for; on another day, keep the script's date.

**Edits:**
- [ ] **Roadmap.**
  - In the S8 row's S8-4 follow-ups, after "the admin Slack token steps → `Markdown`" add " (built in S8-5)".
  - Before ` | S6b, S7b |`, append:

  > **S8-5 built** (plan `2026-12-15-project-ax-ui-s8-5-admin-settings.md`): the admin, settings and top-level component files (`admin/` SlackTab, BrandingTab, SlackBotRequests, ModelCatalogPane, SelectedModelsPane, AgentToolPicker, UsageTab, StorageTab, AuthProvidersTab, AuthoredSkillsSection; `settings/` DirectoryListingRow, ConnectorToolPermissions, SkillForm, AwaitingReviewSection, ConnectorDirectory, RequestLeftOutNotice, RememberedSitesPanel, SkillsAppStore, ConnectorOAuthConnect, ConnectorsTab; BrandMark, AppsApprovePage, ErrorBoundary, PersonalUsageLine, UserMenu) are on package parts, and `admin/RoleCard` is deleted: 150 frozen violations → 0 (no-raw-elements 83, no-classname 59, no-arbitrary-values 7, composites-only-preset 1). The package gains `BulletList` + `BulletItem` (Markdown's bulleted list for a short list built from data: Slack's leftover apps, an app's requested tools, a request's left-out items). The Awaiting approval shelf is a `List` of `ListRow`s; the tool groups are `Section`s; lists of checkboxes are named `Fieldset` groups; the error fallback and the approve page's outcomes are `Notice`s; live counts are `Text live`; a verified publisher is a `StatusMark`; focus after a removal moves by ref. `.ax-brand` and the `brand` font are deleted. Two composites: `BrandWordmark` (the product's name drawn as its mark) and `LogoPreviewTile` (Admin › Branding's light and dark tiles). **S8-5 follow-ups:** drop BrandMark's ignored `workspace` prop with WorkspaceSidebar's call (S8-3's file); one shared Slack token-steps constant in `SlackConfigToken` for SlackBotRequests and AgentSlackBot (word for word today); `AppConnectionStatus`' list → `BulletList`; RememberedSitesPanel's notice → `Text live` (it isn't announced today); fold `props-s8-5.test-d.ts` into `props.test-d.ts` (S8-6); `colors.brand`, `colors['rule-soft']`, `--brand` and `--rule-soft` have no user outside composites now → S8-6's index.css cleanup; S8-walk rows: the Branding preview in both app themes (full, icon, no logo), the brand mark with a 128-character name at 390px (sign-in and sidebar), the error fallback in the conversation pane and in settings, the account menu header with a long name and email, an Awaiting approval row at 390px, and the approve page's tool list with a long tool name at 390px.

- [ ] **Spec:**
  - "**Patterns (16)**" (`:204`) becomes "**Patterns (17)**".
  - After the `KeyValueList` row (`:212`), add: "| `BulletList` + `BulletItem` | `label` (required) names it; items are text or inline parts (a link, a button). Markdown's bulleted list for a short list built from data (S8-5). Replaces the hand-made `ul`s of SlackTab's leftover apps, AppsApprovePage's requested tools and RequestLeftOutNotice. Rows are `List`; prose is `Markdown`. |"
  - In the composites paragraph, after "…`AccessNoticeScope` (the access disclosure's test handle) (S8-4).", add " `BrandWordmark` (the product's name drawn as its mark) and `LogoPreviewTile` (Admin › Branding's light and dark preview tiles) (S8-5)."
- [ ] **DESIGN.md:**
  - `:151`: at the end, add "A short bulleted list built from data (a few names, each maybe with a link or a button) is `BulletList`: it looks like Markdown's list, and its `label` names it for screen readers."
  - `:157`: after "All three draw through the package `Image`, at token sizes.", add "With no logo, and beside an icon logo on the sign-in, boot and setup pages, the name is the `BrandWordmark` composite (display size; the brand colour when there is no logo); beside an icon logo in the sidebar it is body text. Admin › Branding previews the logo on a light and a dark tile (`LogoPreviewTile`), whatever the app's theme."
- [ ] **s3-followups:**
  - `:93`: "only `.ax-brand` remains (S8)." becomes "`.ax-brand`, the last, was deleted in S8-5."
  - `:127`: at the end, add " **Done in S8-5:** the name is the `BrandWordmark` composite, and `.ax-brand` is deleted."
  - `:191`: "`.ax-brand` → S8" becomes "`.ax-brand` → **deleted in S8-5**".
- [ ] **Shard.** Write it with this text, adding any ruling made while building, marked R. The rows say 2026-12-16; if the script printed another date, use that date in the rows too, so the file name and the rows agree:

  ```markdown
  # S8-5 decisions (`@project-ax/ui` S8-5: admin, settings and the shell on package parts)

  Design: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§5.3, §5.4). Plan: `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-5-admin-settings.md`. Rulings made while building are marked R.

  | Date | Decision | Rationale | Alternatives |
  |---|---|---|---|
  | 2026-12-16 | **`BulletList` + `BulletItem`** in the package: Markdown's bulleted list (same indent, disc, item spacing) for a short list built from data. `label` required (its `aria-label`, our own words); items are React children; `role="list"`; `dir="auto"` per item. | Generic, with three callers (Slack's leftover apps with a link and a button each, the approve page's tools in `<bdi>` code, a request's left-out items) and a fourth candidate (AppConnectionStatus). Cost if wrong: one small component. | `ListRow` (one string title: no `<bdi>`, no link named by the bot); a Stack of Text (loses the named list the tests pin); Markdown built from server text (Markdown sources are our own words); three composites. |
  | 2026-12-16 | **`BrandWordmark` composite**; `.ax-brand` (index.css) and `fontFamily.brand` deleted; BrandMark drops `className` (no caller) and ignores `workspace` (WorkspaceSidebar, S8-3's, still passes it; both go at S8-6). | The composites-only-preset hit was a hand-written `ax-` class: the fix is the preset's `ax-text-brand`, not a renamed class. No package part draws a name as a mark (Text stops at body size; a Heading enters the outline). | A package `Brand` (one caller family); Heading (outline); keep `.ax-brand` under a new name. |
  | 2026-12-16 | **`LogoPreviewTile` composite**: a package `Card flush` frames it; the tile matching the app theme sits on the card surface, the other is filled with the text colour and draws in the surface colour. | The preview must show both light and dark whatever the theme; no package surface does. Measured: a bordered tile with the raised fill failed composites-css.test.ts with ten forced-colors hazards, so the frame and fill come from Card. Lesson repeated: Tailwind reads comments, so a composite never names such a class even in prose. | Fixed white/zinc swatches (raw colours, banned); a package "inverse surface" (one caller). |
  | 2026-12-16 | **Slack token steps are `Markdown`** from module constants built with `SLACK_APPS_URL` (SlackTab ×2, SlackBotRequests ×1); **leftover apps** are a `BulletList` of `ExternalLink` + "I deleted it". | S8-4 follow-ups. ExternalLink renders the parsed https URL (`slackAppSettingsUrl`, app id `^[A-Za-z0-9]{1,64}$`) and the bot name as text. SlackBotRequests' constant duplicates AgentSlackBot's words until S8-3 lands (follow-up: one export). | A composite list; keeping the raw `<a>`. |
  | 2026-12-16 | **The Awaiting approval shelf is one `List` of `ListRow`s**; RoleCard deleted; the "request" pill dropped. Tests find a row by the name it shows inside the named list (`requestRow`, `queryRequestRow` in `connector-pages.tsx`). | RoleCard re-implemented a list row. The section title already says "Awaiting approval". The test id lived on a wrapper div that is gone. | Keep RoleCard as a composite; keep a wrapper div for the test id. |
  | 2026-12-16 | **Lists of checkboxes are named `Fieldset` groups** (AgentToolPicker "<area> tools" in a Grid; ModelCatalogPane "<provider> models"). | A fieldset is the standard grouping for related checkboxes; the old `ul`s were the only grouping (one named, one not). Legends are our words plus the host's provider name and are never blank. | A Stack (loses the grouping); the package List (rows, not checkboxes). |
  | 2026-12-16 | **Focus by ref**: SelectedModelsPane parks focus on the next row's actions IconButton (a Map of refs) or its hidden Section title; AuthoredSkillsSection on its Section title (`focusAfterRemoval(() => titleRef.current)`). | Section's `titleRef` is the package's landing; the `li button` query and the `data-return-focus` span were hand-rolled. | Keep the query; a composite carrying the data attribute. |
  | 2026-12-16 | **The error fallback is a danger `Notice`** (Try again as its action, `role="alert"`) with Reload page below; **the approve page's outcomes are `Notice`s** (success/info, `role="status"`); **ToolGroup is a `Section`**; **a verified publisher is a `StatusMark`**; **live counts are `Text live`**. | Each replaces a hand-made version of a package part and keeps its announcement and its controls. | A Card with hand-placed buttons; EmptyState inside a raw `<section role="status">`. |
  | 2026-12-16 | **theme-contrast's scanner proofs lean on the `@tailwind` directives** (index.css, composites.css). | Their anchors (BrandMark's `bg-primary`, ">10 files paint `text-muted-foreground`") are exactly what S8 removes; S8-4's positive control already uses the directive. | Re-point to another class a later step removes. |
  | 2026-12-16 | **Tests**: package tests in new files (`bullet-list`, `props-s8-5.test-d`); re-pins only where the keyed DOM is gone (test ids on deleted wrappers, lucide's shield class); characterization tests before moving unpinned behaviour (fallback alert + both buttons, usage status, menu header, skill preview, BrandMark hostile name, the request-dismiss and authored-skill-delete focus landings; each passes before and after, and each landing test fails when its focus call is removed). The dismiss pin calls `focus()` on the Dismiss button before `fireEvent.click`. jsdom's click doesn't move focus, so without it, when the whole file runs, the dialog returns focus to the page's `h1` focused on open, on the old tab as on the new. | S8-3 runs in parallel and the shared package test files are off-limits; Bug Fix Policy spirit for behaviour about to move. | Edit the shared files and merge. |
  ```

- [ ] **Step:** Run `scripts/memory-append-check.sh origin/main`. Expected: ok.
- [ ] **Step:** Commit: `docs: S8-5 — roadmap, spec, DESIGN.md, S3 follow-ups and decisions shard`.

### Task 15: the gate and the PR body [tier: integration]

- [ ] Run, with `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` set:
  - `pnpm build`;
  - `pnpm lint`;
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`;
  - `pnpm --filter @project-ax/ui test`;
  - `pnpm --filter @ax/channel-web test`;
  - `pnpm test:eslint-rules`;
  - `pnpm test:scripts`;
  - `scripts/memory-append-check.sh origin/main`.

  Read the `Test Files … failed` line, not only the exit code. If a Docker-backed server suite fails on container start, re-run that file alone (memory: container-slot starvation).
- [ ] If S8-3 merged first, rebase (the rebase rule under Global Constraints), regenerate `ui.css`, re-run `pnpm lint:ui:prune`, the ratchet and this whole gate, including channel-web's full suite for `composites-css.test.ts`. If the rebase brought in changes under `packages/ui/src`, run Task 13 again too.
- [ ] Write the PR body to `~/ax-ui-eval/s8-5/pr-body.md`. It covers:
  - the directive, verbatim;
  - a before/after table of **function** per surface:
    - Branding preview;
    - the brand mark (sign-in, boot, setup, sidebar);
    - Admin › Slack (leftover note, token steps, approve dialog);
    - the approve page;
    - the Awaiting approval shelf;
    - tool permissions;
    - the directory row and details;
    - OAuth status;
    - the skill editor (chips, preview);
    - skills awaiting review;
    - the store's share notice;
    - remembered sites;
    - models (count, groups, removal focus);
    - the agent tool picker;
    - usage, storage and auth-provider rows;
    - authored skills;
    - the error fallback;
    - the account menu;
  - the calls above;
  - the census (150 → 0, by rule and by file);
  - the package changes, the composites and their reasons;
  - the security note (`security-checklist`) from Tasks 3–5. It also lists the untrusted text that Tasks 6, 7 and 10 re-render through package parts with no new sink, with the hostile-string tests that keep it text:
    - agent-written request names (`ConnectorsTab.test.tsx`, the `<img src=x onerror=alert(1)>` row);
    - directory publishers (`DirectoryListingRow.test.tsx:153`);
    - agent-authored skill ids, shown as before in a `ListRow`;
  - every re-pinned assertion, with file:line and the reason (Tasks 6 and 7), and every added test;
  - the UX calls for the reviewer to look at (below);
  - the follow-ups.

  End it with the session's two PR attribution lines (the "Generated with Claude Code" line and the session URL).

---

## Open questions for the human

None. These calls change what a person sees, but not what they can do, and the PR body names them for review:
- Call 17: the error fallback is a danger Notice at the top of the failed panel, with Try again inside it and Reload page below. It used to be a centred card.
- Call 8: the approve page's outcomes are a success or info Notice instead of an empty-state block.
- Call 9: the Awaiting approval requests are list rows instead of cards, and the "request" pill is gone (the section title says it).
- Call 18: the account menu's avatar sits above the name and email.
- Call 4: the Branding preview tiles follow the theme tokens inside Cards (the other theme's tile is filled with the text colour) instead of fixed white and zinc swatches.
- Call 11: a verified publisher shows a success mark instead of a shield icon; a screen reader still hears "(verified)".
- Call 2: the brand name is display size wherever the wordmark shows; beside an icon logo in the sidebar it is body text.
- Call 15: skills awaiting review open with Disclosure's chevron instead of ▸/▾ text arrows.
