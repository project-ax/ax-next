# S8-6: the finish — full lint lists, one Tailwind config, the `ax-ui` skill, the final count

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Each task heading carries one tier tag; map it to a model and effort without re-deciding.

**Goal:** the last build step of the `@project-ax/ui` migration. channel-web's two UI rules reach their full scope (every element the rule knows, `className` on every element) with zero violations; the package gains `Icon`; the last six raw `section`s become `Section`; channel-web keeps one Tailwind config (the restricted preset over `src/composites/**`) and `index.css` keeps only the chat-visuals token contract; `components.json` goes and the `shadcn` skill becomes a design-system-only porting reference; the `ax-ui` skill lands with generated references and a drift test; CLAUDE.md, DESIGN.md (moved to `packages/ui`), the agent and skill files that restate invariant #6, the spec and the roadmap say what is now true; and the §6.1 counts and the story axe/screenshot results are recorded next to the 2026-11 baseline.

**Repo name of this plan:** `docs/superpowers/plans/2026-12-16-project-ax-ui-s8-6-finish.md` (committed by the planner, with the decisions shard `.claude/memory/decisions/2026-12-16-S8-6.md`).

**One PR.** The docs half isn't true until the code half lands (CLAUDE.md's "no Tailwind outside composites", DESIGN.md's token names, the recount), and the skill's drift test would make each half regenerate the other's references after a rebase. The tasks are ordered so the independent ones can run in parallel inside the one branch (see "Order and lanes").

**Census** (`main` `093b3c8bd`: S8-1 … S8-5 merged; `eslint-suppressions.json` is `{}`). Measured with both rules at full scope (the command is under Global Constraints): **12 violations in 7 files.**

| Rule at full scope | Site (under `packages/channel-web/src/`) | What it is |
|---|---|---|
| no-raw-elements | `components/routines/RoutineConsentSection.tsx:69` | `<section aria-label="Task permissions" tabIndex={-1} data-return-focus=…>`: the Revoke landing |
| no-raw-elements | `components/workspace/LearnedInChat.tsx:211` | root `<section ref={rootRef} aria-labelledby="learned-in-chat-title">`: the IntersectionObserver's target |
| no-raw-elements | `components/workspace/TaskPage.tsx:1241` | `<section aria-label={`${agentName} asks`}>` around a warning Notice |
| no-raw-elements | `components/workspace/TaskPage.tsx:1555` | the missed-check-in banner: `<section aria-labelledby>` + a `Heading visuallyHidden` inside an `Inline` |
| no-raw-elements | `components/workspace/TaskPage.tsx:1607` | `DoneBanner`: `<section aria-label="Done">` around a success Notice |
| no-raw-elements | `components/workspace/TaskPage.tsx:1622` | `ClaimBanner`: `<section aria-labelledby>` named by a visible `Heading role="subheading"` inside an info Notice |
| no-classname | `components/credentials/CredentialSlotDialog.tsx:85` | `<Check aria-hidden className="size-3.5 shrink-0 text-foreground" />` |
| no-classname | `components/workspace/HomeComposer.tsx:211` | `<Zap size={13} aria-hidden className="inline align-middle text-primary" />` |
| no-classname | `components/workspace/TasksPage.tsx:257` | `mark={<Repeat2 aria-hidden className="size-3.5" />}` |
| no-classname | `components/workspace/TodayView.tsx:396` | `<CheckCircle2 size={14} className="shrink-0 text-primary" />` (no `aria-hidden`) |
| no-classname | `components/workspace/bits.tsx:117` | `VerdictMark`: `<v.Icon size={13} aria-label={v.label} className={cn('inline align-middle', v.tone)} />`, tones `text-primary`/`text-warning`/`text-destructive` (`:106-111`) |
| no-classname | `components/workspace/bits.tsx:328` | `<AlertTriangle size={10} aria-hidden="true" className="inline align-middle" />` |

Also measured at `093b3c8bd` (pages = `src/**/*.tsx` minus tests and `src/composites/`, 176 files):
- Raw `a`, `hr`, `code`, `details`, `summary`, `dialog`, `svg`, `button`, `article`: **0** in pages (grep hits are all comments).
- Phrasing tags in pages: `bdi` (isolation of untrusted names, many), `strong` ×5 (`AppsApprovePage.tsx:120`, `admin/SlackTab.tsx:143` ×2, `workspace/DecisionParts.tsx:67`, `workspace/ShareConfirmDialog.tsx:123`), `s` ×1 (`FactsMemory.tsx:325`), `q` ×1 (`TaskPage.tsx:1465`).
- These six icon sites (and VERDICT's tone strings) are **the only legacy-Tailwind classes left** in channel-web outside `src/composites/`. Nothing reads a legacy CSS variable at runtime except the chat-visuals contract (`VISUAL_TOKEN_NAMES`, `components/workspace/visual/visual-doc.ts`).
- `clsx` and `tailwind-merge` are used only by `src/lib/utils.ts` (`cn`), whose only caller is `bits.tsx:31/117`; `tailwindcss-animate` only by the legacy `tailwind.config.ts`. No `animate-in`/`fade-in`/… class anywhere.

**Spec refs:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §4 (Tailwind in two places), §5.5 (enforcement, agent hooks, repo docs), §5.6 (the `ax-ui` skill), §6.1 (baseline), §6.3 (the 11 rules), §6.4 step 8 (Finish), §6.5 (Final: re-run the counts and the baseline set). Roadmap S8 row: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:55`.

**User directive (verbatim):** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

---

## Calls this plan makes

1. **One PR** (above). Decisions shard row 1.
2. **"The full lists" = the rule's own table at full scope.** In the channel-web block, `ax-ui/no-raw-elements` and `ax-ui/no-classname` become plain `'error'` (no options): every tag the rule knows, and `className` on every element, components and member expressions included. An explicit `elements` list would silently miss a tag added to the table later.
3. **The rule's table gains `a`, `hr`, `code`, `details`/`summary`, `dialog` and `svg`.** 0 uses in pages, so no migration; each re-implements a part the package has. Replacement text: `a` → "ExternalLink, or Button / IconButton with `href`, or NavItem"; `hr` → "Divider"; `code` → "Text role=\"code\" / CodeBlock"; `details|summary` → "Disclosure"; `dialog` → "FormDialog / ConfirmAction"; `svg` → "Icon / StatusMark". A raw `<a>` would also skip ExternalLink's URL policy (absolute `http:`/`https:` only, parsed `href`, `rel="noopener noreferrer"`).
4. **`strong`, `em`, `s`, `q`, `bdi`, `br` stay allowed** (the dispatcher's "`strong` is a known gap" came from S8-3's plan note "raw elements not banned yet … `strong` ×2"; `strong` was never in the rule's table). They carry meaning, not layout; with `no-classname` full they can't take a class; and no part keeps the size of the words around them: `Text` always sets its role's size, so `Text body-strong` inside a meta-sized Notice (`SlackTab`, `DecisionStale`) or a page title (`AppsApprovePage`) would change it. `bdi` is how untrusted names are isolated. S8-3's swap of HomeComposer's `strong` for `Text inline role="body-strong"` was a same-size case and stays. If `strong` should be banned anyway, the package first needs an inherit-size emphasis (`Text inline emphasis`), which is a recommended Backlog card, not S8-6.
5. **The package gains `Icon`** (Task 3): `icon: LucideIcon`; `label?: string` (then `role="img"` + `aria-label`; omitted, the icon is decorative and `aria-hidden`); `tone?: IconTone` where `IconTone = 'accent' | StatusTone` (omitted: the colour of the words around it); one size, 12px (`ax-h-md ax-w-md`, StatusMark's), `ax-inline-block ax-align-middle ax-shrink-0`, `focusable="false"`; no `className`, `style` or `size`. It replaces all six icon sites and VerdictLegend's hand-sized glyph. S8-3 left these "until the package has an icon tone".
6. **Every raw `section` becomes the package `Section`** (Task 5). Each region keeps its accessible name.
   - `RoutineConsentSection`: `Section title="Task permissions" titleRef={titleRef}`, a **visible** title (its siblings on the tab, "Skill self-improvement" and "Default routines", have one); after a Revoke, focus lands on that heading by ref (`focusAfterRemoval(() => titleRef.current)`); `tabIndex={-1}` and `data-return-focus` go. A landing on an sr-only heading would draw no ring, hence visible.
   - `LearnedInChat` (root), TaskPage's ask banner, missed-check-in banner and `DoneBanner`: `Section titleHidden` with the name they have today.
   - `ClaimBanner`: the sentence is the Section's hidden title (region name + heading), and the visible copy inside the Notice becomes `<Text role="body-strong" spoken="">{sentence}</Text>`, so a screen reader hears it once.
   - `LearnedInChat`'s IntersectionObserver watches the Disclosure's summary button (`titleRef`, already held) instead of the root: the summary carries the "New" badge, so "on screen" now means the badge was seen.
7. **One Tailwind config** (Task 11). `tailwind.config.ts` becomes today's `tailwind.composites.config.ts` (preset + `src/composites/**`) plus `corePlugins: { preflight: true }`; `tailwind.composites.config.ts` is deleted; `composites.css`'s `@config` points at `tailwind.config.ts`; `index.css` keeps only `@tailwind base` (Preflight, and the `--tw-*` defaults the ring utilities read: `TurnAnchor.tsx:16-17`). Probed at `093b3c8bd`: the new base layer differs from the old only in Preflight's default border colour (`#e5e7eb` → `currentColor`, the CSS initial value, which is what every story is screenshotted under, since Storybook has no Preflight) and the font lists becoming `var(--ax-font-sans)` / `var(--ax-font-mono)`; composites were scanned and each border width has its colour in the same literal; the composites' utilities are unchanged (same preset, same content).
8. **`index.css` declares exactly the chat-visuals token contract** (Task 11): the 22 names in `VISUAL_TOKEN_NAMES` (17 `var(--ax-*)` aliases, `--radius`, `--chart-1` … `--chart-5`). `show_visual`'s description (`packages/tool-artifact-publish/src/show-visual.ts:43-45`) tells agents to use these names and `visual-doc.ts` reads them for the sandboxed frame. Every other alias is deleted, `--brand` and `--rule-soft` included (item 6), as are `--shadow-key`/`--shadow-action` (no reader) and `.settings-dialog` (no user). The app's own rules (`body`, `::selection`, caret, scrollbar) read `--ax-*` directly. The values agents see don't change (theme-parity keeps pinning them).
9. **Theme tests lose a block only with its subject** (Task 11; table there). `theme.test.ts` pins `declared names == VISUAL_TOKEN_NAMES`; the theme-parity fixture keeps only the kept aliases; `composites-css.test.ts` pins "one config, composites only, Preflight on".
10. **Dependencies removed from channel-web:** `tailwindcss-animate`, `clsx`, `tailwind-merge`; `src/lib/utils.ts` deleted (Task 4 deletes the file, Task 11 the deps and lockfile lines). Removal only. `security-checklist` (supply-chain section) in Task 11.
11. **`components.json` is deleted, not moved** (Task 9). Verified with `shadcn@4.24.1` on 2026-12-16: `info --json`, `view <item>` and `docs <item>` all work with `-c packages/ui` and **no** components.json (without one, `docs` defaults to Base UI links: pass `-b radix`); a `packages/ui/components.json` whose aliases don't resolve makes every command fail ("Could not resolve the following aliases … Configure path aliases in tsconfig.json or imports in package.json"); tsconfig `paths` would make `tsc --build` emit unresolved specifiers, and `add` would write shadcn-styled, unprefixed files the preset and lint reject anyway. So the `shadcn` skill becomes a design-system-only porting reference: read-only `view` / `docs -b radix` / `search` with `-c packages/ui`, pinned `shadcn@4.24.1`, `allowed-tools` narrowed to those three, and the auto-run `!`npx shadcn@latest info …`` context line dropped (it ran an unpinned third-party package on every skill load, for output that is now empty). `security-checklist` (supply chain, capability allowlist) in Task 9.
12. **The `ax-ui` skill** (Task 13): hand-written `SKILL.md` plus `references/archetypes.md`, `patterns.md`, `tokens.md`, generated by `packages/ui/scripts/build-skill.ts` from `src/index.ts`'s exports, the components' prop types and doc comments, their stories, and `foundation/tokens.ts` with the CSS names `theme-css.ts` writes. The drift check is a vitest test, "committed references are current" (the theme.css/ui.css pattern, so CI runs it whenever packages/ui changes), and `pnpm --filter @project-ax/ui gen` regenerates them. `.claude/skills/ax-ui` is a relative symlink to `../../packages/ui/skill/ax-ui`: symlinked skill directories load (`~/.claude/skills/impeccable` is one, and it is in this session's skill list), the repo already tracks a symlink (`AGENTS.md`), and `guard-ds-writes.mjs` resolves real paths, so writes through the link still need `.ax-ds-task`. **`scripts/render.ts` and `scripts/check.sh` are cut** (YAGNI): Storybook, the PostToolUse lint hook and the gate already do their jobs, and the roadmap row doesn't list them.
13. **DESIGN.md moves to `packages/ui/DESIGN.md`** (Task 15, `git mv`); its legacy token names become `--ax-*` names, from the alias map in `index.css` at `093b3c8bd` (the builder reads it before Task 11 deletes it, or from `git show 093b3c8bd:packages/channel-web/src/index.css`). impeccable will no longer auto-load it from the root: intended, the ax-ui skill overrides impeccable for app UI (§5.6). The dated record `.impeccable/review/figma-design.md` and the generated `.impeccable/design.json` stay as they are (history / a tool's artifact).
14. **The final baseline** (Task 17) is **committed as counts and story results only**: `packages/ui/eval/results/2026-12-final/README.md` records the §6.1 recount (the baseline's own grep method, so the numbers compare) and the story axe/screenshot run from Task 16. **Live-surface captures are not taken in S8-6**: `capture-baseline.ts --kind` needs `kubectl port-forward` and a session row read through kubectl, and no task here runs kubectl. They are an S8-walk row, kept local under `~/ax-ui-eval/2026-12-final/`, with only `axe-summary.json` (rule id, impact, node count per route) and counts committed.
15. **No Stop hook.** S1 dropped it on purpose (yolo-ship runs the gate; a Stop hook would run in every session here); the PreToolUse guard, the PostToolUse lint hook, `(ds)` and `.ax-ds-task` all landed in S1. The spec's §5.5 sentence saying a Stop hook runs `tsc` + lint is the stale line that made item 9 look open; Task 18 corrects it.
16. **`FOCUS_RING` in `internal/focus.ts`** (Task 2) replaces every literal-exact copy of the four-class ring in `packages/ui/src` (CodeBlock's `:55` copy and link.ts's `FOCUS` among them, 15 sites); Nav's inset ring (`Nav.tsx:74`) stays its own. The rendered `className` strings must not change (class order kept), so `ui.css`, the snapshots and the story baselines don't move.
17. **Follow-ups taken in:** BrandMark's ignored `workspace` prop (Task 6); RememberedSitesPanel's revoke notice made a live line, and its comment stops naming the deleted `AgentRailContent` (Task 7); `AppConnectionStatus`' hand-made list → `BulletList` (Task 8); `props-s8-{3,4,5}.test-d.ts` folded (Task 1); the spec's `WorkspacePage` row (Task 18). Everything else: next section.

## Follow-up triage (the S8 row's follow-ups at `093b3c8bd`)

| From | Follow-up | Goes to |
|---|---|---|
| S8-1 | 128-char agent name at 390px and in the sidebar (SidebarMenu) | S8-walk row |
| S8-1 | package avatar-led menu trigger (would retire `SidebarMenu`) | Backlog card B1 |
| S8-1 | decorative `Divider` option (fold rows and verdict groups announce a separator) | Backlog card B2 |
| S8-1 | meta-line touch sizes | S8-walk row (measure) |
| S8-4 | move `FOCUS` to `internal/focus.ts` | **S8-6, Task 2** |
| S8-4 | `AccessNoticeScope`, a test-handle-only composite | Backlog card B3 |
| S8-4 | AddConnector keeps an empty list in its card while a search hides every row | Backlog card B4 |
| S8-4 | fold `props-s8-4` | **S8-6, Task 1** |
| S8-4 | neither `ExternalLink` nor Markdown's links say they open a new tab | Backlog card B5 |
| S8-4 | connection badge at 390px | S8-walk row |
| S8-3 | connector details view says nothing after a revoke; a failed revoke's sentence isn't announced | Backlog card B6 |
| S8-3 | AgentFiles' two-pane desktop branch has no production caller | Backlog card B7 |
| S8-3 | LearnedInChat's root `section` | **S8-6, Task 5** |
| S8-3 | fold `props-s8-3` | **S8-6, Task 1** |
| S8-3 | lucide icons keep legacy classes until the package has an icon tone | **S8-6, Tasks 3–4** (`Icon`) |
| S8-3 | the spec's `WorkspacePage` row still says "rail" | **S8-6, Task 18** |
| S8-3 | package: `NavItem` takes no `title` (long file names clamped, no hover text) | Backlog card B8 |
| S8-3 | package: `Heading` has no wrap (a long artifact title overflows) | Backlog card B9 |
| S8-3 | `AgentLoadingPane` copies the package's landing-ring classes | Backlog card B10 |
| S8-3 | `PinnedReceipt` doesn't register its height like `SaveBar` | Backlog card B11 |
| S8-3 | walk rows (Fix/Forget touch size, panel heading row at 390px, long hostname in "Granted by you" at 390px, PinnedReceipt on a long settings list, Safari mouse clicks don't focus buttons, clipped focus rings on the kept conversation page, AgentInstructions editor filling its pane, SidebarChats' empty live line gap, download-only file empty state, tall image scroll) | S8-walk rows |
| S8-5 | BrandMark's ignored `workspace` prop and WorkspaceSidebar's call | **S8-6, Task 6** |
| S8-5 | one shared Slack token-steps constant for SlackBotRequests and AgentSlackBot | Backlog card B12 |
| S8-5 | `AppConnectionStatus`' list → `BulletList` | **S8-6, Task 8** |
| S8-5 | RememberedSitesPanel's notice → `Text live` (not announced today) | **S8-6, Task 7** |
| S8-5 | fold `props-s8-5` | **S8-6, Task 1** |
| S8-5 | `colors.brand`, `colors['rule-soft']`, `--brand`, `--rule-soft` | **S8-6, Task 11** |
| S8-5 | walk rows (Branding preview in both themes; brand mark with a 128-char name at 390px; error fallback in the conversation pane and settings; account menu header with a long name and email; Awaiting approval row at 390px; approve page tool list with a long tool name at 390px; PersonalUsageLine's two `Text live` lines; Admin › Slack with a whitespace-only bot name) | S8-walk rows |
| S5b-3 | `ListRow` titles that isolate untrusted text in `<bdi>` (so the Apps approve tool list can move onto `List`) | Backlog card B13 |
| S5b-3 | a package `Brand` if a second caller appears | not earned: no card |
| S8-6 (new) | the live-surface baseline (28 routes × light/dark × 1440/390 + per-route axe), `capture-baseline.ts`'s navigation predating S5b, the six `Icon` sites, the "Task permissions" title and landing, LearnedInChat's "New" clearing when the toggle scrolls in, the four TaskPage banners, the remembered-sites revoke announcement (VoiceOver), and any border that turned dark under Preflight's `currentColor` default | S8-walk rows |
| S8-6 (new) | `.claude/skills/chat-qa-sweep`'s error-surface list names five deleted files and class-based DOM signals (`.agent-status`, `.msg-error`) the migration removed | Backlog card B14 |

Recommended Backlog cards (titles and one line each) are at the end of this plan. **None is created by S8-6.**

---

## Global Constraints

**Binding constraints (verbatim from the dispatch):**
- The repo is public. Never commit screenshots or reports made from dev data (the kind cluster, real accounts). Story screenshots from Storybook fixtures are fine. If the final baseline set needs live-surface captures, the plan keeps those local under `~/ax-ui-eval/` and commits only counts or story-based results. Say which is which.
  - *Which is which here:* committed = the §6.1 counts, the story axe result and the story screenshot baselines (`packages/ui/stories-test/__screenshots__/`, Storybook fixtures). Local only = nothing in S8-6 (no live capture is taken); the S8-walk's live PNGs and raw `axe.json` go to `~/ax-ui-eval/2026-12-final/`.
- No task runs kubectl. The default kubectl context is production.
- Memory goes to shards only, never the root `.claude/memory/*.md` archives, and never with a `Memory-Rewrite` trailer.
- Nobody pushes or opens a PR.
- Story baselines: `pnpm --filter @project-ax/ui stories:update` (about 40 minutes, Docker). Docker-backed tests need `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`.
- The gate: build, `pnpm lint`, `node scripts/ui-suppressions-ratchet.mjs origin/main`, `tsc -b`, `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts` (or at least ui, channel-web, eslint-rules and scripts), and `scripts/memory-append-check.sh origin/main`.

**Preflight (before Task 1):**
- `cd /Users/vpulim/dev/ai/ax-next-ui-s8-6`. Check `git log --oneline -3`: the plan commit sits on `093b3c8bd`. `git status --short` is empty.
- `touch .ax-ds-task && git check-ignore .ax-ds-task` prints the path. Tasks 1–3, 10 (the plugin), 13, 15 and 17 write under `packages/ui` or `packages/eslint-plugin-ui`; the PreToolUse guard blocks them without it.
- The worktree has no `node_modules`. Run `pnpm install --frozen-lockfile` (try `--offline` first), then `pnpm --filter "@ax/channel-web^..." run build`. channel-web's tests import built workspace packages, `@project-ax/ui`'s dist and its `tailwind-preset` among them.
- Run the census below. Expected: `{"ax-ui/no-classname":6,"ax-ui/no-raw-elements":6}` and the 12 sites in the table above. Line numbers in this plan are from `093b3c8bd`. If `main` moved, trust the census output and add any new site to Task 4 or Task 5.
- `mkdir -p ~/ax-ui-eval/s8-6` for notes, the security notes and the PR body.

**Census command** (preflight, and as a cross-check after Tasks 4 and 5; after Task 10 `pnpm lint` is the census). It lints channel-web with both rules at full scope through a throwaway config, then deletes it:

```bash
sed -e "s/'ax-ui\/no-classname': \['error', { intrinsicOnly: true }\]/'ax-ui\/no-classname': 'error'/" \
    -e "s/'ax-ui\/no-raw-elements': \['error', { elements: \[[^]]*\] }\]/'ax-ui\/no-raw-elements': 'error'/" \
    eslint.config.mjs > eslint.s8-6-census.config.mjs
grep -c -e "'ax-ui/no-classname': 'error'" -e "'ax-ui/no-raw-elements': 'error'" eslint.s8-6-census.config.mjs   # must print 2
SCRATCH=$(mktemp -d) && echo '{}' > "$SCRATCH/e.json"
pnpm exec eslint -c eslint.s8-6-census.config.mjs --suppressions-location "$SCRATCH/e.json" -f json packages/channel-web/src > "$SCRATCH/census.json"
rm eslint.s8-6-census.config.mjs
node -e 'const r=require(process.argv[1]);const c={};const s=[];for(const f of r)for(const m of f.messages){c[m.ruleId]=(c[m.ruleId]||0)+1;s.push(f.filePath.replace(/.*channel-web\/src\//,"")+":"+m.line+" "+m.ruleId)}console.log(JSON.stringify(c));console.log(s.join("\n"))' "$SCRATCH/census.json"
```

Once Task 10 has switched the real config, `grep -c` would print 0 and the sed is moot: use `pnpm lint`.

**Rules:**
- **Never add suppressions.** Never run `pnpm lint:ui:suppress`. `eslint-suppressions.json` stays `{}`.
- In channel-web pages: no `style`, no arbitrary values, no `className` anywhere, no raw element the rule knows. Package internals and composites use the `ax-` preset only. In `src/composites/`, never name a class in a comment (Tailwind reads comments).
- A `CustomSection` reason is a string literal at each use.
- **No untrusted text in a new attribute.** Agent names, connector names, brand names, model or tool output stay text nodes. `Icon` labels, `Section` titles built from an agent's name (`${agentName} asks`, the claim sentence) are the same strings that named the region before (an `aria-label` or a heading's text), so no new sink; `BulletList` labels are our own words.
- Every existing behaviour test stays green or is re-pinned with a stated reason (Tasks 4, 5, 7, 11 list theirs). `pnpm --filter @ax/channel-web exec tsc -b` (channel-web includes its tests) and `pnpm lint` are clean at the end of each task.
- **Package edits:** after any edit under `packages/ui/src`, run `pnpm --filter @project-ax/ui gen` (ui.css, theme.css and, from Task 13 on, the skill references) and `pnpm --filter @project-ax/ui run build` (channel-web consumes dist).
- Run tests with the filter before the script: `pnpm --filter @ax/channel-web exec vitest run <files>`. Read the `Test Files … failed` line, not only the exit code.
- **Commit trailer on every commit:**
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01EQRs7YDj3dHzHhA8jhhgFa`
- Never run kubectl. Never edit the root `.claude/memory/*.md` archives; append to the S8-6 shard only. No `Memory-Rewrite` trailer. Never push. The controller opens the PR.
- `pnpm test:scripts` includes `memory-cited-paths-exist`: a backticked `dir/file.ext` anywhere in `.claude/memory/` must be a tracked file. Checked at `093b3c8bd`: no memory row cites a file this plan deletes by its full path, and the planner's shard cites none that doesn't exist yet. Keep it that way in any row you append (Task 18).
- **Rebase rule.** Nothing else in the migration runs in parallel now, but `main` may move. If it does: rebase; regenerate with `pnpm --filter @project-ax/ui gen`; re-run the census, `pnpm lint`, the ratchet and channel-web's **full** suite (a composite cascade hazard shows only when both sides are on one tree); if the rebase brought changes under `packages/ui/src`, run Task 16 again.

**Order and lanes.** Commits are serialized (one index), but these lanes touch disjoint files:
- Lane A (packages/ui): Task 1 → Task 2 → Task 3 → Task 13 → Task 16.
- Lane B (channel-web): Tasks 5, 6, 7, 8 in any order; after Task 3's build: Task 4 → Task 11.
- Lane C (lint, skills, docs): Task 9; Task 10 after Tasks 4, 5 and 9; Task 14 after Tasks 9, 10 and 13 (its CLAUDE.md text describes their result); Task 15 after Task 3.
- Then Task 12 → Task 17 → Task 18 → Task 19.

## Review Focus

1. **The directive.** Before/after is judged on function. A different look is fine: icons are 12px where they were 10–14px, the claim sentence is body-strong where it was a subheading, the Routines tab gains a visible "Task permissions" title, borders without a colour class now draw in `currentColor`. A lost control, a lost name, a lost announcement or a lost focus landing is not fine.
2. **Agent-written visuals render the same.** `index.css` declares exactly `VISUAL_TOKEN_NAMES` with the same values (theme-parity), `visual-doc.ts`'s `sanitizeTokens` and `show_visual`'s wording are untouched.
3. **No test lost its subject quietly.** Every deleted theme test block names where its pair is measured now, or says there is no subject left (Task 11's table). A block whose subject survives is re-pointed, not deleted.
4. **Every region keeps its name and every landing still lands:** the six `Section`s; Revoke → the "Task permissions" heading; the verdict marks are `role="img"` with the same names ("Allowed", "Asks you first", "Never").
5. **The lists are full and stay full:** the wiring test pins both rules option-less in the channel-web block; the ratchet passes with `{}`; phrasing tags pass (pinned).
6. **One Tailwind config, composites only, Preflight on**, pinned by `composites-css.test.ts`; `composites.css` compiles byte-for-byte as before; the built app CSS has no unprefixed utility left.
7. **The skill is true and can't drift:** `ax-ui` references regenerate clean, the symlink resolves, SKILL.md's commands exist. CLAUDE.md's invariant #6 matches the code.
8. **The shadcn skill can only read:** `allowed-tools` lists `view`, `docs`, `search` at a pinned version; nothing runs on load; no `components.json` anywhere.
9. **Nothing half-wired:** `Icon` has its seven callers in this PR; `FOCUS_RING` has every caller; `build-skill.ts` runs from `gen` and from the test.

---

## Tasks

### Task 1: fold the S8 prop type tests into `props.test-d.ts` [tier: mechanical]

**Files:**
- Modify: `packages/ui/src/__tests__/props.test-d.ts`
- Delete: `packages/ui/src/__tests__/props-s8-3.test-d.ts`, `props-s8-4.test-d.ts`, `props-s8-5.test-d.ts`

- [ ] **Step 1:** Count the type cases before: `grep -c "^\s*it(" packages/ui/src/__tests__/props*.test-d.ts` (note the four numbers).
- [ ] **Step 2:** Append each file's `describe(...)` block, unchanged, to the end of `props.test-d.ts`. Drop their "fold in at S8-6" header comments. Merge their imports into `props.test-d.ts`'s existing import lines; no name twice (`ReactElement`, `Announcer` and `WorkspacePage` are already imported there).
- [ ] **Step 3:** `git rm` the three files.
- [ ] **Step 4:** `pnpm --filter @project-ax/ui test` and `pnpm --filter @project-ax/ui typecheck`. Expected: green; `grep -c "^\s*it(" packages/ui/src/__tests__/props.test-d.ts` equals the Step 1 sum.
- [ ] **Step 5:** Commit `test(ui): fold the S8-3, S8-4 and S8-5 prop type tests into props.test-d.ts`.

### Task 2: one focus ring, `internal/focus.ts` [tier: integration]

**Files:**
- Create: `packages/ui/src/internal/focus.ts`
- Modify: `packages/ui/src/internal/link.ts:2-3`, `components/Markdown.tsx`, `components/CodeBlock.tsx:55`, and each other literal-exact copy (at `093b3c8bd`): `internal/DialogShell.tsx:228`, `internal/ButtonBase.tsx:37`, `internal/checkable.ts:4`, `internal/landing.ts:3`, `components/Tabs.tsx:31` and `:38`, `components/Popover.tsx:65`, `components/Disclosure.tsx:34`, `components/ToggleGroup.tsx:76`, `components/Combobox.tsx:59`, `components/Timeline.tsx:54`, `components/Select.tsx:31`, `components/TextArea.tsx:32`.

**Interface:**

```ts
// packages/ui/src/internal/focus.ts
// The one keyboard focus ring: 2px, outside the element (offset 2px), in the ring colour. Nav draws its own inset
// ring so a scrolling section can't clip it.
export const FOCUS_RING =
  'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';
```

- [ ] **Step 1:** List the sites: `grep -rn "focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring" packages/ui/src --include=*.ts --include=*.tsx | grep -v -e __tests__ -e '\.stories\.'`. Expected: 15 lines (the 13 copies above, link.ts and CodeBlock).
- [ ] **Step 2:** Create `focus.ts`. `link.ts` imports it, drops its own `FOCUS` and builds `TEXT_LINK` from `FOCUS_RING`; `Markdown.tsx` imports `FOCUS_RING` from `../internal/focus.js` for `SCROLLS`; `CodeBlock.tsx` drops its `:55` constant and imports it.
- [ ] **Step 3:** At every other site, replace only the exact four-class run with `FOCUS_RING`, **keeping the class order of the rendered string**: a literal that is just the run becomes `FOCUS_RING`; a run inside a longer literal splits that literal around it (`cx('a b', FOCUS_RING, 'c')`, or `${FOCUS_RING}` inside a template literal). A literal with a different offset or colour (Nav's `ax-outline-offset-inset`) is not a copy: leave it.
- [ ] **Step 4:** Step 1's grep now prints only `internal/focus.ts`.
- [ ] **Step 5:** `pnpm --filter @project-ax/ui gen && git diff --exit-code packages/ui/ui.css packages/ui/theme.css` (no change: the classes still appear in `src`). `pnpm --filter @project-ax/ui test` (the `__snapshots__` pin rendered class strings, so they must not move), `typecheck`, `build`.
- [ ] **Step 6:** Commit `refactor(ui): one FOCUS_RING in internal/focus.ts`.

### Task 3: package — `Icon` [tier: integration]

**Files:**
- Create: `packages/ui/src/components/Icon.tsx`, `components/Icon.stories.tsx`, `src/__tests__/icon.test.tsx`
- Modify: `packages/ui/src/index.ts` (after the `StatusMark` line), `src/__tests__/props.test-d.ts`

**Interface:**

```tsx
import type { LucideIcon } from 'lucide-react';
import { cx } from '../internal/cx.js';
import { MARK_COLOR, type StatusTone } from '../internal/status.js';

export type IconTone = 'accent' | StatusTone;

export interface IconProps {
  /** The glyph: a lucide-react icon, as IconButton takes one. */
  icon: LucideIcon;
  /** Names the icon for a screen reader (`role="img"`). Our own words. Omitted, the icon is decorative and hidden from one. */
  label?: string | undefined;
  /** Its colour. Omitted: the colour of the words around it. */
  tone?: IconTone | undefined;
}

const TONE: Record<IconTone, string> = { accent: 'ax-text-accent', ...MARK_COLOR };

/** An icon beside or inside words, at the one icon size (12px), aligned to the middle of the line. */
export function Icon({ icon: Glyph, label, tone }: IconProps) {
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const };
  return (
    <Glyph
      focusable="false"
      {...a11y}
      className={cx('ax-inline-block ax-h-md ax-w-md ax-shrink-0 ax-align-middle', tone && TONE[tone])}
    />
  );
}
```

- [ ] **Step 1 (tests first):** `icon.test.tsx`:
  - decorative: the svg has `aria-hidden="true"`, no `role`, and `queryByRole('img')` is null;
  - labelled: `getByRole('img', { name: 'Allowed' })`;
  - `tone="accent"` carries `ax-text-accent`; `tone="warning"` carries `ax-text-status-warning`; no tone carries no `ax-text-` class;
  - it carries `ax-h-md` and `ax-w-md` and `focusable="false"` whatever the glyph's own size default.
  Run it: it fails (no component).
- [ ] **Step 2:** Type tests at the end of `props.test-d.ts` (`describe('S8-6 props')`): `Icon` has no `className`, `style` or `size`; `icon` is required; `tone: 'primary'` is a `@ts-expect-error`; `label` takes a string or `undefined`.
- [ ] **Step 3:** Write `Icon.tsx` as above. Export from `index.ts`: `export { Icon, type IconProps, type IconTone } from './components/Icon.js';`.
- [ ] **Step 4:** Stories, `title: 'Components/Icon'`, shaped like `StatusMark.stories.tsx`: `InText` (a `Text` sentence with a decorative `Zap` before it), `Labelled` (`Check` accent "Allowed", `Hand` warning "Asks you first", `Ban` danger "Never", in an `Inline`), `Tones` (one glyph per tone: accent and the five status tones, labelled).
- [ ] **Step 5:** Contrast: nothing to add. `packages/ui/src/foundation/__tests__/contrast.test.ts` already measures `accent.base on bg.${s}` at 3:1 (non-text) on all five surfaces ("Switch track and thumb; segmented RadioGroup checked option"), and every status tone's base on every surface at 3:1 (`status %s`). Say so in the PR body.
- [ ] **Step 6:** `pnpm --filter @project-ax/ui gen` (ui.css: every class above already exists, so expect no change; if one appears, that's fine), `test`, `typecheck`, `build`.
- [ ] **Step 7:** Commit `feat(ui): Icon — a lucide glyph at the one icon size, decorative or labelled, with a tone`.

### Task 4: channel-web's icons on `Icon`; `cn` and `lib/utils.ts` deleted [tier: integration]

Needs Task 3's build (`pnpm --filter @project-ax/ui run build`).

**Files:**
- Modify: `components/credentials/CredentialSlotDialog.tsx:85`, `components/workspace/HomeComposer.tsx:211`, `components/workspace/TasksPage.tsx:257`, `components/workspace/TodayView.tsx:396`, `components/workspace/bits.tsx:31`, `:105-119`, `:328`, `composites/VerdictLegend.tsx:13-23`
- Delete: `src/lib/utils.ts`
- Tests: the ones each file already has; re-pin only what pinned a deleted class.

| Site | After |
|---|---|
| `CredentialSlotDialog.tsx:85` | `<Icon icon={Check} />` (it was the text colour) |
| `HomeComposer.tsx:211` | `<Icon icon={Zap} tone="accent" />` |
| `TasksPage.tsx:257` | `mark={<Icon icon={Repeat2} />}` |
| `TodayView.tsx:396` | `<Icon icon={CheckCircle2} tone="accent" />` (decorative, as the summary line beside it says it) |
| `bits.tsx` VERDICT | `Record<CapabilityVerdict, { icon: LucideIcon; tone: IconTone; label: string }>`: allow `Check`/`'accent'`/"Allowed", hold `Hand`/`'warning'`/"Asks you first", deny `Ban`/`'danger'`/"Never" |
| `bits.tsx:117` VerdictMark | `<Icon icon={v.icon} tone={v.tone} label={v.label} />` (now `role="img"` with the same name; an `aria-label` on a bare svg without a role was read inconsistently) |
| `bits.tsx:328` | `<Icon icon={AlertTriangle} />` |
| `VerdictLegend.tsx:23` | rename the destructured `Icon` to `glyph`; `<Icon icon={glyph} />` (same 12px, decorative) |

- [ ] **Step 1:** Run the tests of these files first and note the result (they're green at `093b3c8bd`): the `CredentialSlotDialog`, `HomeComposer`, `TasksPage` and `TodayView` tests, `workspace/__tests__/permission-lines.test.tsx` (it finds the verdict marks with `getByLabelText`, `:46` and `:64`), and `composites/__tests__/VerdictLegend.test.tsx`.
- [ ] **Step 2:** Make the swaps. Where a file already binds `Icon` locally, rename the local.
- [ ] **Step 3:** Remove `cn`'s import from `bits.tsx`; `git grep -n "lib/utils" packages/channel-web/src` lists no importer (the wiring test's lint probe string isn't one; Task 10 re-points it); `git rm packages/channel-web/src/lib/utils.ts`. Leave the `clsx`/`tailwind-merge` dependency lines to Task 11.
- [ ] **Step 4:** Re-run Step 1's tests. A test that asserted `aria-label` on the verdict svg still passes (`getByLabelText` and `getByRole('img', { name })` both find it); one that pinned `text-primary`/`inline` on an icon is re-pinned to the role and name, with the reason in the commit message. `svg.lucide-*` queries still work (lucide keeps its own classes).
- [ ] **Step 5:** The census command: no `no-classname` line is left.
- [ ] **Step 6:** `tsc -b` (channel-web), `pnpm lint` (current config), channel-web full suite (`theme-contrast` included: removing these classes must not move it; if a scanner block there goes red, stop and report rather than patch it here).
- [ ] **Step 7:** Commit `refactor(channel-web): icons on the package Icon; cn and lib/utils.ts deleted`.

### Task 5: the last raw `section`s → `Section` [tier: integration]

**Files:**
- Modify: `components/routines/RoutineConsentSection.tsx:56-69`, `components/workspace/LearnedInChat.tsx:100`, `:134-142`, `:211-218`, `components/workspace/TaskPage.tsx:1241`, `:1528`, `:1555-1560`, `:1607`, `:1618-1630`
- Tests: `routines/__tests__/RoutineConsentSection.test.tsx:114-126`, `workspace/__tests__/LearnedInChat.test.tsx:871`, `workspace/__tests__/AgentViewLearned.test.tsx:192`, `:388`, `workspace/__tests__/TaskPage.test.tsx` (re-pins as below); `workspace/__tests__/AgentViewHeadings.test.tsx` must pass unchanged

**Why some text queries break.** A `titleHidden` Section renders its title as a real (screen-reader-only) heading. Where the same words are also visible (LearnedInChat's toggle, ClaimBanner's sentence), `getByText(words)` now finds two elements and throws. Re-pin those to role queries; never give the hidden heading other words to dodge the collision.

**After, per site (call 6):**

```tsx
// RoutineConsentSection: a visible title; Revoke's landing by ref.
const titleRef = useRef<HTMLHeadingElement>(null);
// in revoke(): focusAfterRemoval(() => titleRef.current);
return (
  <Section title="Task permissions" titleRef={titleRef}>
    <Stack gap="sm">{/* unchanged body */}</Stack>
  </Section>
);

// LearnedInChat's main branch: the region named as before, the observer on the summary button.
<Section title={LEARNED_TITLE} titleHidden>
  {receipt.announcer}
  <Disclosure /* unchanged */ summaryRef={titleRef} …>…</Disclosure>
</Section>
// effect: const el = titleRef.current; … io.observe(el);   (rootRef deleted)

// TaskPage ask banner (:1241)
<Section title={`${agentName} asks`} titleHidden><Notice tone="warning" announce={false}>…</Notice></Section>

// TaskPage missed check-in banner (:1555): the inner `<Heading id={headingId} visuallyHidden>` goes;
// headingId (:1528) goes if nothing else reads it.
<Section title={TASK_GROUP_LABELS[group]} titleHidden><Stack gap="xs">…</Stack></Section>

// DoneBanner (:1607)
<Section title="Done" titleHidden><Notice tone="success" announce={false}>…</Notice></Section>

// ClaimBanner (:1622)
const sentence = detail.noRecentUpdate !== null
  ? `${agentName} said it thinks this is done.`
  : `${agentName} thinks this is done.`;
<Section title={sentence} titleHidden>
  <Notice tone="info" announce={false}>
    <Inline gap="sm">
      <Avatar name={agentName} size="sm" />
      <Text role="body-strong" spoken="">{sentence}</Text>
    </Inline>
    <MarkDoneControls … />
  </Notice>
</Section>
```

- [ ] **Step 1:** Run the three test files; note the result.
- [ ] **Step 2:** RoutineConsentSection: import `Section`; the code above; the `aria-label`, `tabIndex` and `data-return-focus` go. Re-pin `RoutineConsentSection.test.tsx:114-126`: "after Revoke is confirmed, focus lands on the Task permissions heading" → `expect(screen.getByRole('heading', { name: 'Task permissions' })).toHaveFocus()`. The region is still there, named by the heading (`getByRole('region', { name: 'Task permissions' })`). Check the test fails if the `focusAfterRemoval` call is removed, then restore it.
- [ ] **Step 3:** LearnedInChat: the code above. The summary's `id="learned-in-chat-title"` goes if nothing else reads it (`git grep learned-in-chat-title`). `receipt.announcer` is the package `Announcer` (`useMemoryReceipt`, `MemoryCorrection.tsx:599`), an `ax-sr-only` span: absolutely positioned, so it adds no gap to Section's `Stack gap="md"` body. The test file's IntersectionObserver stub fires for whatever element was observed, so the "New clears on screen" tests pass with the summary button as the target. Re-pins (each finds the toggle or the region, not the words):
  - `LearnedInChat.test.tsx:871`: `screen.getByText(LEARNED_TITLE).closest('button')` → `screen.getByRole('button', { name: /^Learned in this chat/ })` (the file's other toggle queries are written this way);
  - `AgentViewLearned.test.tsx:192`: `within(panel).findByText(LEARNED_TITLE)` → `within(panel).findByRole('region', { name: LEARNED_TITLE })`;
  - `AgentViewLearned.test.tsx:388-391` (`rail()`): `findByText(LEARNED_TITLE)` + `.closest('section')` → `return await screen.findByRole('region', { name: LEARNED_TITLE })`.
  The `getByRole('region', { name: LEARNED_TITLE })` queries (`LearnedInChat.test.tsx:238`, `:242`, `:473`) stay, as do the `queryByText(LEARNED_TITLE)).toBeNull()` checks (nothing renders in those states).
- [ ] **Step 4:** TaskPage: the four swaps above. The helpers at `TaskPage.test.tsx:170-185` find the banners by region name and stay. `:2190` (`getByRole('heading', { level: 2, name: 'Quill thinks this is done.' })`) stays: Section's heading takes the context level, as the old `Heading` did (Notice doesn't change it), and the visible copy is no longer a heading. Any `getByText` of the claim sentence now finds the hidden heading and the `aria-hidden` copy: re-pin it to the heading by role. A Section's body is one level deeper; no banner body has a heading, so no level moves. Heading-outline tests (`AgentViewHeadings.test.tsx`) must stay green unchanged: if one moves, find out why before touching it.
- [ ] **Step 5:** The census command: no `no-raw-elements` line is left.
- [ ] **Step 6:** `tsc -b`, `pnpm lint`, the three files and channel-web's full suite.
- [ ] **Step 7:** Commit `refactor(channel-web): the last raw sections are Sections — Task permissions gets a visible title and focus lands on it`.

### Task 6: BrandMark's ignored `workspace` prop [tier: mechanical]

**Files:** Modify `packages/channel-web/src/components/BrandMark.tsx:31-35`, `components/workspace/WorkspaceSidebar.tsx:106`.

- [ ] Delete `workspace?: boolean` and its doc line from `BrandMarkProps`; WorkspaceSidebar renders `<BrandMark size="md" />`. `git grep -n "BrandMark[^>]*workspace" packages/channel-web` prints nothing.
- [ ] `tsc -b`, `pnpm lint`, `BrandMark.test.tsx` and the WorkspaceSidebar tests.
- [ ] Commit `refactor(channel-web): BrandMark drops its ignored workspace prop`.

### Task 7: RememberedSitesPanel — the revoke notice is announced [tier: mechanical]

**Files:** Modify `packages/channel-web/src/components/settings/RememberedSitesPanel.tsx:49-57`, `:205-214`; test: its existing test file (find it with `git grep -l RememberedSitesPanel -- '*.test.tsx'`).

Bug fix (Bug Fix Policy: the test first). Today the notice renders only when set, `{notice && <Text role="caption">{notice}</Text>}`, so nothing announces it.

- [ ] **Step 1:** Add a test to `RememberedSitesPanel.test.tsx`: before the revoke, take the panel's status elements (`const before = screen.getAllByRole('status')`; the panel may hold other status regions, so don't use `getByRole`); after a confirmed revoke, the notice's text sits in one of them (`expect(before).toContain(screen.getByText(NOTICE).closest('[role="status"]'))`). Mounted before the words arrive is what makes a screen reader say them. Cover the failure notice too if the file already drives a failed revoke. Run it: it fails.
- [ ] **Step 2:** `<Text role="caption" live="polite">{notice ?? ''}</Text>` at the same place, always mounted (an empty live line takes no space: `empty:ax-sr-only`).
- [ ] **Step 3:** The comments at `:49-56` and `:205-212`: keep the lesson, drop the deleted component's name, e.g. "(#611: a row that owned its revoke notice took the notice with it when it unmounted.)"
- [ ] **Step 4:** The test passes; the file's other tests stay green; `tsc -b`, `pnpm lint`.
- [ ] **Step 5:** Commit `fix(channel-web): the remembered-sites revoke notice is announced`.

### Task 8: `AppConnectionStatus`' list → `BulletList` [tier: mechanical]

**Files:** Modify `packages/channel-web/src/composites/AppConnectionStatus.tsx:22-36`, `components/workspace/TaskAppConnection.tsx:41` (the CustomSection reason); tests `composites/__tests__/AppConnectionStatus.test.tsx`, `components/workspace/__tests__/TaskAppConnection.test.tsx:80-98`.

- [ ] The hand-made `<ul className=…>` / `<li>` become `<BulletList label="Why updates were turned away">` / `<BulletItem>` (our own words); each item stays `<Text role="meta" inline>{i.text}</Text>`. The wrapper keeps the muted colour so the bullets stay muted. Update the composite's doc comment.
- [ ] TaskAppConnection's reason drops "and the package has no bulleted list": `reason="No package part is a live region over several lines."`
- [ ] "the refusal reasons are a list inside the status region" still passes; the list is now also named (assert `getByRole('list', { name: 'Why updates were turned away' })`). `composites-css.test.ts` passes (the composite emits fewer classes).
- [ ] `tsc -b`, `pnpm lint`, channel-web full suite.
- [ ] Commit `refactor(channel-web): AppConnectionStatus lists its refusals with BulletList`.

### Task 9: `components.json` deleted; the `shadcn` skill becomes a porting reference [tier: sensitive]

`security-checklist`: supply chain (third-party CLI, version pinning) and capability (the skill's `allowed-tools` allowlist).

**Files:**
- Delete: `packages/channel-web/components.json`
- Modify: `.claude/skills/shadcn/SKILL.md` (frontmatter `:1-6`, body `:12-22`), and any other file in `.claude/skills/shadcn/` that says `-c packages/channel-web` (`git grep -n "packages/channel-web" .claude/skills/shadcn`)

- [ ] **Step 1:** `git rm packages/channel-web/components.json`.
- [ ] **Step 2:** Check the read-only commands (network; if there is none, record "verified by the planner with 4.24.1 on 2026-12-16" in the security note):
  - `pnpm dlx shadcn@4.24.1 view dialog -c packages/ui` prints the registry item JSON;
  - `pnpm dlx shadcn@4.24.1 docs dialog -b radix -c packages/ui` prints Radix docs and example links;
  - `pnpm dlx shadcn@4.24.1 search --help`, then one search with `-c packages/ui`.
  `git status --short` shows nothing new (none of them writes).
- [ ] **Step 3:** Frontmatter:

  ```yaml
  ---
  name: shadcn
  description: Design-system tasks only (a (ds) card, with the .ax-ds-task marker). A read-only reference for porting a shadcn/ui or Radix pattern into @project-ax/ui (packages/ui/src/internal): upstream source, docs and examples via shadcn view, docs and search with -c packages/ui. Never add, init or apply. App UI uses the ax-ui skill instead.
  user-invocable: false
  allowed-tools: Bash(pnpm dlx shadcn@4.24.1 view *), Bash(pnpm dlx shadcn@4.24.1 docs *), Bash(pnpm dlx shadcn@4.24.1 search *)
  ---
  ```

- [ ] **Step 4:** Replace `:12-22` (the `> **IMPORTANT:**` and `> **Monorepo workspace flag (ax-next):**` notes and the whole `## Current Project Context` section, its auto-run `npx shadcn@latest info --json -c packages/channel-web` line included; keep the `# shadcn/ui` title and its one-line intro) with:

  ```markdown
  ## In ax-next

  - **App UI is not this skill's.** Pages in `packages/channel-web` are built from `@project-ax/ui` with the `ax-ui` skill; channel-web has no shadcn install and no `components.json`.
  - **Here, shadcn is a reference, not an install.** On a design-system task, read how shadcn builds a part, then write it by hand in `packages/ui/src/internal/` (or `components/`) with the package's own rules: `ax-` preset classes only, `cx` (never `cn`), no arbitrary values, no `className` or `style` in public props, a story per state.
  - **Read-only commands**, always with `-c packages/ui` (without it the CLI stops with `monorepo_root`):
    - `pnpm dlx shadcn@4.24.1 view <item> -c packages/ui`: the upstream source;
    - `pnpm dlx shadcn@4.24.1 docs <item> -b radix -c packages/ui`: docs and examples (the package uses Radix; without `-b radix` the links are Base UI's);
    - `pnpm dlx shadcn@4.24.1 search <registry> -q <words> -c packages/ui`.
  - **Never** `add`, `init`, `apply` or `migrate`: `packages/ui` has no `components.json` and builds with `tsc` and relative imports, and generated files would be shadcn-styled and unprefixed. The version is pinned on purpose: bump it deliberately.
  - Everything below is upstream shadcn guidance, kept as background on how shadcn composes a part. Where it disagrees with the package's rules (`cn()`, `bg-primary`, `className` overrides), the package wins.
  ```

- [ ] **Step 5:** Other `-c packages/channel-web` mentions in the skill's files become `-c packages/ui` (or go, where they describe adding to an app).
- [ ] **Step 6:** Run `security-checklist`; write the note to `~/ax-ui-eval/s8-6/security-shadcn.md` (supply chain: a pinned version replaces an unpinned auto-run on load; capability: `allowed-tools` shrinks from any `npx|pnpm dlx|bunx shadcn@latest *` to three read-only subcommands; no new dependency).
- [ ] **Step 7:** Commit `chore: components.json deleted; the shadcn skill is a read-only porting reference for packages/ui`.

### Task 10: the lint lists at full scope [tier: integration]

Needs Tasks 4, 5 and 9.

**Files:**
- Modify: `packages/eslint-plugin-ui/rules/no-raw-elements.js` (table + comment), `rules/no-classname.js` (comment), `packages/eslint-plugin-ui/__tests__/rules.test.js`
- Modify: `eslint.config.mjs` (`:303-371`: the channel-web block's comments, its `ignores`, the two rules)
- Modify: `scripts/__tests__/ui-lint-wiring.test.js` (`:98-99`, `:116-118`, `:244-253`, a new case), `scripts/hooks/lint-ui-file.mjs:29`

- [ ] **Step 1 (rule):** In `no-raw-elements.js` add, after `pre`:

  ```js
  add('a', 'ExternalLink, or Button / IconButton with `href`, or NavItem');
  add('hr', 'Divider');
  add('code', 'Text role="code" / CodeBlock');
  add('details|summary', 'Disclosure');
  add('dialog', 'FormDialog / ConfirmAction');
  add('svg', 'Icon / StatusMark');
  ```

  Rewrite the schema comment: omitted `elements` = every tag in the table, which is channel-web's setting since S8-6; phrasing tags that carry meaning rather than layout (`strong`, `em`, `s`, `q`, `bdi`, `br`) are deliberately absent, and `no-classname` keeps them unstyled. In `no-classname.js`, the comment says `intrinsicOnly` was the migration's narrowing and channel-web runs without it since S8-6.
- [ ] **Step 2 (rule tests):** In `rules.test.js`, invalid cases for `<a href="x" />`, `<hr />`, `<code />`, `<details />`, `<summary />`, `<dialog />`, `<svg />` with no options; valid cases for `<strong>`, `<em>`, `<s>`, `<q>`, `<bdi>`, `<br />` with no options. `pnpm --filter @project-ax/eslint-plugin-ui test`.
- [ ] **Step 3 (config):** In the channel-web block: `ignores: ['**/__tests__/**', '**/*.test.tsx']` (the `components/ui/**` entry goes: no components.json can recreate it, and a file there would now be linted like any page); `'ax-ui/no-classname': 'error'`; `'ax-ui/no-raw-elements': 'error'`; `no-internal-imports` stays `['error', {}]` (zero cost, defense in depth). Replace the history comments (`:304-351`, `:357-371`) with the end state, keeping pointers:

  ```js
  // Project AX UI rules: channel-web pages compose @project-ax/ui and never style anything. Every rule is on at full
  // scope since S8-6: className on any element, every raw element the rule knows (its message names the part to use),
  // style, arbitrary values, Radix / package-internal / shadcn imports, and the composites escape hatch
  // (custom-section, composites-only-preset, define-composite). eslint-suppressions.json is empty and CI's
  // scripts/ui-suppressions-ratchet.mjs keeps it that way. Tests are exempt. The import ban lives in the plugin (not
  // core no-restricted-imports) so it can't replace the invariant-2 entry above. History: the roadmap
  // (docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md) and rulings R12/R15 (2026-11-24).
  ```

- [ ] **Step 4 (wiring tests):**
  - `'shadcn internals are exempt'` (`:247-253`, with its comment at `:244-246`) becomes "a file under src/components/ui is linted like any page": the same probe at `packages/channel-web/src/components/ui/button.tsx` reports `ax-ui/no-arbitrary-values`, `no-classname` and `no-raw-elements`.
  - The comment at `:98-99` stops saying components.json still writes into `src/components/ui/` (it's deleted); `:118`'s probe `'@/lib/utils'` becomes `'@/lib/focus-after-removal'` (a module that exists). The composites-block test (`:336-352`) is unchanged: composites still turn both rules off.
  - The ratchet reads the channel-web block's rule values from source; a plain `'error'` parses as scope `{}`, the widest (`scripts/ui-suppressions-ratchet.mjs`, `ruleScope`), so no ratchet change is needed.
  - New case, "S8-6: the page rules run at full scope": `config.rules['ax-ui/no-classname']` and `['ax-ui/no-raw-elements']` are `'error'` or `['error']` with no options (read them as the existing severity test does); a page probe with `<section />`, `<button />`, `<a href="x" />` and `<Check className="x" />` reports both rules; `<p>` is reported but `<strong>`, `<bdi>`, `<s>`, `<q>` inside a `Text` are not.
- [ ] **Step 5 (hook):** `lint-ui-file.mjs:29`: drop the `components/ui/` exclusion (nothing lives there).
- [ ] **Step 6:** `pnpm lint` (0 `ax-ui/*` messages), `node scripts/ui-suppressions-ratchet.mjs origin/main` (ok: both scopes widen, totals 0), `pnpm test:scripts`, `pnpm --filter @project-ax/eslint-plugin-ui test`, `pnpm test:eslint-rules`.
- [ ] **Step 7:** Commit `feat(lint): channel-web's UI rules at full scope — every raw element the rule knows, className on every element`.

### Task 11: one Tailwind config, the visual token contract, three dependencies gone [tier: sensitive]

Needs Task 4. `security-checklist`: supply chain (dependency removal, lockfile) and the agent-facing token contract (model-written visuals read these names in a sandboxed frame).

**Files:**
- `packages/channel-web/tailwind.config.ts` (replaced), `tailwind.composites.config.ts` (becomes it), `src/composites/composites.css`, `tsconfig.json`, `src/index.css`, `package.json`, `pnpm-lock.yaml`
- Tests: `src/__tests__/theme.test.ts`, `theme-parity.test.ts`, `theme-parity.fixture.json`, `theme-contrast.test.ts`, `composites-css.test.ts:10`, `:578-580`

- [ ] **Step 1 (before):** Save what must not change. `SCRATCH=$(mktemp -d)`.
  - The composites' compiled CSS: compile `src/composites/composites.css` with postcss + tailwindcss and the current composites config (the way `composites-css.test.ts` does) into `$SCRATCH/composites-before.css`.
  - The app's built CSS: `pnpm --filter @ax/channel-web exec vite build --outDir "$SCRATCH/dist-before"`.
  - The alias map, for Task 15: `git show 093b3c8bd:packages/channel-web/src/index.css > ~/ax-ui-eval/s8-6/index-css-093b3c8bd.css`.
- [ ] **Step 2 (config):** `git rm packages/channel-web/tailwind.config.ts && git mv packages/channel-web/tailwind.composites.config.ts packages/channel-web/tailwind.config.ts`. In it: fix the header path; add `corePlugins: { preflight: true }` with the comment "The preset turns Preflight off (the package's CSS doesn't need it); the app keeps it, so index.css's `@tailwind base` is the base layer it always was." `composites.css`: `@config "../../tailwind.config.ts";` and its comment says this is the app's one Tailwind config, scanning `src/composites` only; it stays a separate file after `index.css` (main.tsx's order puts it after ui.css, and the cascade tests compile it on its own). `tsconfig.json` `include`: `["src", "mock", "tailwind.config.ts"]`.
- [ ] **Step 3 (index.css):** Write it as:
  - the two `@import`s, then `@tailwind base;` only, with a comment: Preflight and the `--tw-*` defaults the ring and shadow utilities read; utilities come only from composites.css;
  - the three `@font-face` blocks, unchanged;
  - the token contract, a plain `:root { … }` (no `@layer`), introduced by a comment: "The chat-visuals token contract. A visual (`show_visual`) runs in a sandboxed frame and reads exactly these names from this document (`VISUAL_TOKEN_NAMES`, components/workspace/visual/visual-doc.ts); show_visual tells agents to use them. Nothing else reads them: the app's own rules use `--ax-*`. Bare triplets, like the `--ax-*` values, because agents write `hsl(var(--name))`. theme.test.ts keeps this list equal to VISUAL_TOKEN_NAMES." (never write the text `:root {` inside a comment: the theme tests find blocks by it). The block holds exactly these lines from today's file: `--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`, `--popover-foreground`, `--muted`, `--muted-foreground`, `--border`, `--primary`, `--primary-foreground`, `--accent`, `--accent-foreground`, `--destructive`, `--warning`, `--ring`, `--radius`, and `--chart-1` … `--chart-5` (light);
  - the two dark blocks with `--chart-1` … `--chart-5` only;
  - the document rules, now on package tokens: `body { background: hsl(var(--ax-bg-surface)); color: hsl(var(--ax-fg-default)); … }` (the rest of `body` unchanged), `::selection { background: hsl(var(--ax-accent-soft)); color: hsl(var(--ax-fg-default)); }`, `input, textarea { caret-color: hsl(var(--ax-accent)); }`, `* { scrollbar-width: thin; scrollbar-color: hsl(var(--ax-line-border)) transparent; }`, and the `*` reset, `html`, reduced-motion blocks unchanged.
  - Gone: `@tailwind components`, `@tailwind utilities`, the `--state-quiet` comment, the "Figma: BeeBot-only AX study" comment (it explains `--canvas`), the `@layer base` wrapper and its "Legacy shadcn names…" comment (the opacity-modifier reason is gone with the utilities), every other alias (`--canvas`, `--panel`, `--sidebar-background`, `--secondary*`, `--state-quiet`, `--primary-soft`, `--primary-hover`, `--action*`, `--brand`, `--rule-soft`, `--input`, `--destructive-soft/-hover/-foreground`, `--warning-soft/-foreground`, `--radius-panel`, `--shadow-panel/-popover/-key/-action`), and `.settings-dialog`.
  - Check first that nothing reads a deleted name: `git grep -nE "var\(--(canvas|panel|sidebar-background|secondary|state-quiet|primary-soft|primary-hover|action|brand|rule-soft|input|destructive-soft|destructive-hover|destructive-foreground|warning-soft|warning-foreground|radius-panel|shadow-[a-z]+)\b" -- packages/channel-web/src packages/ui/src packages/tool-artifact-publish/src ':!**/__tests__/**'` prints nothing, and `git grep -n "settings-dialog" packages/channel-web/src` only the rule itself.
- [ ] **Step 4 (dependencies):** Remove `clsx`, `tailwind-merge` and `tailwindcss-animate` from `packages/channel-web/package.json`; `pnpm install --offline` (or without `--offline`). `git diff pnpm-lock.yaml` removes lines and adds none beyond structure. `git grep -n "clsx\|tailwind-merge\|tailwindcss-animate" -- packages/channel-web` prints nothing.
- [ ] **Step 5 (tests):**
  - `theme.test.ts`: one test, "index.css declares exactly the chat-visuals token contract": collect every `--name:` declared in `index.css`; the set equals `new Set(VISUAL_TOKEN_NAMES)` (import it from `@/components/workspace/visual/visual-doc`); both dark selectors are present. Keep the file's `prefers-color-scheme: dark` and `[data-theme='dark']` checks.
  - `theme-parity.fixture.json`: keep only the kept aliases in `light` and `dark` (17 names: the contract minus `--chart-*`; `--radius` included). `theme-parity.test.ts`: its header comment says these are the visual contract's aliases; its three tests run unchanged.
  - `composites-css.test.ts`: `:10` imports `../../tailwind.config`; `:578-580` becomes "the app's one Tailwind config scans src/composites and nothing else, with Preflight on": its `content.files` are exactly the composites globs (no `./src/**`), `corePlugins.preflight === true`, and `tailwind.composites.config.ts` no longer exists.
  - `theme-contrast.test.ts`, block by block (lines at `093b3c8bd`):

  | Block | After S8-6 | Why, and where the pair is measured now |
  |---|---|---|
  | `theme contrast` (`:371`) | **keep, re-pointed**: `ACCENT_PAIRS` (`:188`) → `[['--primary', '--primary-foreground']]`; `ACCENT_SOFT_PAIRS` (`:267`) and its loop go; `PLAIN_SURFACES` (`:288`) → `['--background', '--card']`; `ACCENTS_USED_AS_TEXT` unchanged; `QUIET_TEXT_SURFACES` (`:362`) → `['--background', '--card', '--popover', '--muted']`; "measures known values", "measures the quiet text on every surface…" and "registers one quiet-text case…" stay | The surviving names are the contract agents paint with. The deleted pairs are the package's own now, in `packages/ui/src/foundation/__tests__/contrast.test.ts`: `--action`/`--action-foreground` = "fg.inverse on action.base"; `--destructive`/`--destructive-foreground` and `--warning`/`--warning-foreground` = `status %s` ("danger.fg on danger.base", "warning.fg on warning.base"); `--secondary` = "text on surfaces" (`fg.default` on `bg.muted`); the soft tints = "accent.base on accent.soft" and `status %s` ("<tone>.base on <tone>.soft"); `--canvas` as a surface = "text on surfaces" (`bg.canvas`). Accent-coloured words on `--canvas` were legacy classes, all gone: no subject left |
  | `--state-quiet is a fill, never ink` (`:616`) with `STATE_QUIET*`, `paints`, `walk`, `sourceFiles`, `filesPainting`, `filesMentioning` (`:470-610`) | **delete** | `--state-quiet` is deleted, and no class can paint it. Keep `stripComments` (ApprovalCard's block uses it) and move its two self-tests ("reads code and ignores comments", "does not let a stray slash-star…") onto `stripComments` directly with a neutral class name |
  | `ACCENT_SOFT_PAIRS covers every soft tint…` (`:850`) with `TAILWIND_CONFIG`, `SOFT_FAMILIES`, `softTextSites` | **delete** | It reads the legacy config's colours, which no longer exist; every family was already `[]` |
  | `ApprovalCard's surface` (`:1118`) | **keep**; "composites alpha the way a browser does" samples `--muted` / `--muted-foreground` instead of `--warning-soft`; `parseTint` and "reads the alpha off a class…" go | `approvalCardTint` reads the package Card's surface and never calls `parseTint` (dead since S7b-3) |
  | `words inside a Notice` (`:1311`) | **keep, unchanged** | package Notice + Text paint from ui.css and theme.css |
  | `bgFill` (`:1382`), `filled accent controls clear AA on hover` (`:1491`), `menuItemPaint / classNameOf` (`:1583`), `controlPaint` (`:1621`) with `hoverPair`, `hoverContrast`, `classNameOf`, `menuItemPaint`, `controlPaint` | **delete** | The hover block's subject, `--primary-hover`/`--destructive-hover`, is deleted (its own comment says so); the package measures "filled Button hover". The rest are readers whose only callers are each other |
  | `chart palette (VISUALS-1)` (`:1632`) | **keep**; move `AA_NON_TEXT` beside it | The chart colours are contract tokens |

  The header comment (`:1-34`) says what the file measures now: the chat-visuals contract and the two composed pairs; the package measures its own pairs.
- [ ] **Step 6 (after):** 
  - Compile composites.css again: `diff "$SCRATCH/composites-before.css" <after>` is empty.
  - `pnpm --filter @ax/channel-web exec vite build --outDir "$SCRATCH/dist-after"`, then compare the CSS: every `.ax-…` selector of before is still there; the selectors that went are the legacy utilities (`.inline`, `.align-middle`, `.size-3\.5`, `.shrink-0`, `.text-primary`, …), the components layer and the alias lines; no unprefixed utility selector is left. The base layer differs only in the border colour and the two font lists (call 7). Write the summary to `~/ax-ui-eval/s8-6/css-diff.md` for the PR body.
- [ ] **Step 7:** `tsc -b`, `pnpm lint`, channel-web's full suite (the theme files and `composites-css.test.ts` included), and `pnpm --filter @ax/tool-artifact-publish test` (the show_visual wording is unchanged, so this must stay green).
- [ ] **Step 8:** `security-checklist`; note to `~/ax-ui-eval/s8-6/security-tailwind.md`: removal only (three packages, lockfile shrinks); the contract's names and values are unchanged and pinned (theme.test, theme-parity); `sanitizeTokens` and the frame untouched.
- [ ] **Step 9:** Commit `refactor(channel-web): one Tailwind config over composites; index.css keeps only the chat-visuals tokens; clsx, tailwind-merge and tailwindcss-animate gone`.

### Task 12: census and prune [tier: mechanical]

- [ ] `pnpm lint`: 0 `ax-ui/*` messages. `pnpm lint:ui:prune`: `eslint-suppressions.json` is still `{}` (`git diff --exit-code eslint-suppressions.json`).
- [ ] `node scripts/ui-suppressions-ratchet.mjs origin/main`: ok.
- [ ] No legacy class left outside composites: `git grep -n "className" -- 'packages/channel-web/src/*.tsx' ':!packages/channel-web/src/composites/*' ':!*__tests__*' ':!*.test.tsx'` prints only comments, if anything.
- [ ] Commit only if something changed.

### Task 13: the `ax-ui` skill, its generator and its drift test [tier: integration]

Needs Tasks 2 and 3 (the references describe `Icon`).

**Files:**
- Create: `packages/ui/scripts/build-skill.ts`, `packages/ui/skill/ax-ui/SKILL.md`, `packages/ui/skill/ax-ui/references/{archetypes,patterns,tokens}.md` (generated), `packages/ui/src/__tests__/skill.test.ts`, `.claude/skills/ax-ui` (symlink), `scripts/__tests__/ax-ui-skill-link.test.js`
- Modify: `packages/ui/package.json` (`gen`)

**`build-skill.ts`** exports `renderSkillReferences(): Promise<Record<'archetypes.md' | 'patterns.md' | 'tokens.md', string>>` and, run directly, writes them into `../skill/ax-ui/references/` (the `build-css.ts` shape: `if (process.argv[1] === fileURLToPath(import.meta.url))`). Requirements:
- **Source of the list:** `src/index.ts`, walked in source order (its export declarations), so the references follow the index's grouping and are deterministic. Type-only exports are skipped as entries (they appear inside prop types).
- **Per component** (an exported PascalCase function component): its doc comment (the JSDoc on the declaration; the line comment above it when that's all there is), then a props table (name, required or optional, type, the prop's doc comment) read with the TypeScript compiler API over `packages/ui/tsconfig.json` (`ts.createProgram` + checker; `typeToString` with `NoTruncation`). For a union of prop shapes (Disclosure's controlled/uncontrolled), list every prop and mark one that only some shapes have as "(some forms)". Escape `|` in table cells and collapse newlines.
- **Stories:** for `X.tsx`, the sibling `X.stories.tsx`'s `title` and its exported story names ("Stories (`Components/X`): Basic, Busy, …").
- **Other value exports** (`toast`, `defineComposite`, `formatTimestamp`, `codeRows`, …): a "Functions" section in patterns.md, with their doc comments and signatures.
- **archetypes.md:** the page types, a fixed list in the generator: `ListPage`, `SettingsPage`, `DetailPage`, `WorkspacePage`, `FocusPage`, `BasePage`. **patterns.md:** every other component, in index order (layout, components, patterns), then Functions.
- **tokens.md:** for each group in `src/foundation/tokens.ts` (`bg`, `fg`, `accent`, `action`, `line`, `brand`, `status`, `space`, `radius`, `elevation`, `motion`, `width`, `breakpoint`, `font`, `text`, …): the names a prop takes (the keys, which are the TS unions `SpaceToken`, `TextRole`, `StatusTone`, …), the value(s) (light and dark where themed), the CSS custom property and the composite class family. The CSS names come from the code that writes theme.css (`src/foundation/theme-css.ts`), so they can't drift.
- Each file starts with `<!-- Generated by packages/ui/scripts/build-skill.ts from src/index.ts, the components' types and doc comments, their stories and src/foundation/tokens.ts. Do not edit; run pnpm --filter @project-ax/ui gen. -->`
- `package.json`: `"gen": "tsx scripts/gen-theme.ts && tsx scripts/build-css.ts && tsx scripts/build-skill.ts"`.

**`skill.test.ts`** (timeout 60 s):
- "committed references are current": each rendered file `toBe` the committed one, message `run pnpm --filter @project-ax/ui gen`;
- "every public component is in exactly one reference": each PascalCase value export of `index.ts` appears as an entry heading exactly once across archetypes.md and patterns.md;
- "SKILL.md is the skill": frontmatter `name: ax-ui` and a `description`; it links the three references; it names `impeccable`, `frontend-design` and `shadcn` as overridden for app UI.

**`ax-ui-skill-link.test.js`** (`pnpm test:scripts`): `.claude/skills/ax-ui` is a symlink whose target is `../../packages/ui/skill/ax-ui`, and `.claude/skills/ax-ui/SKILL.md` resolves to a file.

**`SKILL.md`** — write it from this draft. Check each command against `package.json` scripts before keeping it.

```markdown
---
name: ax-ui
description: Use for any user-facing UI work in ax-next — a new or changed page, dialog, form, list, empty or error state in packages/channel-web, or a new @project-ax/ui part. Lists the page types and parts, the layout rules, and what to do when nothing fits. For app UI it overrides general design skills (impeccable, frontend-design, shadcn).
---

# ax-ui: building UI with @project-ax/ui

Every screen in ax-next is built from `@project-ax/ui` (`packages/ui`). The package made the design decisions once (spacing, type, where Save goes, what loading looks like), so a page only picks parts. Good UI is the easy path; bad UI fails lint or the type-check.

**For app UI this skill overrides general design skills**, `impeccable`, `frontend-design` and `shadcn` included. Their advice about classes, colours, spacing or component libraries doesn't apply here: a channel-web page can't style anything. `ux-design` still owns the words and the flow.

## References (generated: never edit them)
- [archetypes.md](references/archetypes.md): the page types. Every page starts with one.
- [patterns.md](references/patterns.md): every other part (layout, components, patterns) and the helper functions, with props and stories.
- [tokens.md](references/tokens.md): the token names props take (`gap="sm"`, `tone="warning"`, `role="meta"`) and the `ax-` classes composites use.

`packages/ui/scripts/build-skill.ts` writes them from the package's types, doc comments and stories (`pnpm --filter @project-ax/ui gen`); a test fails when they drift.

## Building a page
1. **Pick the page type** (archetypes.md). It renders the one `h1`, the back link, the actions and the width. Never build a header, an `h1` or a max width by hand.
2. **Title each block with `Section`.** Heading levels come from nesting; never choose one.
3. **Compose parts** (patterns.md): `Stack`, `Inline`, `Grid` for layout; `Text` by role for words; `List` + `ListRow` for rows; `Notice` for a message; `AsyncState` for loading, empty and error; `Form` and the field parts for input; `ConfirmAction` for a confirm; `FormDialog` for any other small dialog; `Menu` for row actions; `Icon` for an icon in words.
4. **Tokens come only through props** (tokens.md).

## The rules (spec §6.3)
1. One title per page, from the page type; heading levels from `Section` nesting.
2. One primary action, in the page header. Section actions are secondary or quiet; row actions go in the row's menu.
3. One back: the page type's `back`.
4. One way to edit: `FormDialog` for a small object, `DetailPage` (its own route) for a larger one.
5. Destructive = `ConfirmAction`, always. Cancel says "Cancel"; confirm says the verb.
6. One Save model: `FormActions` in a dialog; `SaveBar` on a settings page; busy = `Button busy`; success = a toast.
7. One state language: skeletons shaped like the content; `AsyncState` for errors; `EmptyState` for empty.
8. One status vocabulary: `StatusBadge` / `StatusMark` tones; waiting-on-you is the warning diamond everywhere.
9. Admin scope is `scope="workspace"` on a `Section` or the page.
10. No nested cards: `InsetBlock` for quoted or preview content, one level.
11. One time format: `Timestamp`.

## What lint rejects in a page, and what to use
- `className`, `style`, arbitrary Tailwind values: a page doesn't style.
- Raw elements (`div`, `section`, `span`, `p`, headings, lists, tables, form controls, `img`, `iframe`, `pre`, `a`, `button`, `svg`, …): the lint message names the part. Phrasing tags that carry meaning rather than layout (`strong`, `em`, `s`, `q`, `bdi`, `br`) are allowed; they can't take a class.
- Imports of `@radix-ui/*`, package internals or shadcn modules.
The PostToolUse hook lints each channel-web `.tsx` you edit; `pnpm lint` runs everything.

## When nothing fits
1. Look again: archetypes.md, then patterns.md. Most "nothing fits" is a prop you haven't seen.
2. **Markup unique to AX** goes in a composite, `packages/channel-web/src/composites/<Name>.tsx`, made with `defineComposite({ name, purpose, render })`. Tailwind only through the `ax-` preset; no arbitrary values, no `style`; never name a class in a comment (Tailwind reads comments). On the page, wrap it in `<CustomSection reason="…">` with a plain string saying why no part fits.
3. **A generic part the package lacks** is a design-system change, not a composite. A generic duplicate parked in `src/composites/` is a failed migration. Ask for a `(ds)` card.

## Changing the package (design-system tasks)
- Writes under `packages/ui` and `packages/eslint-plugin-ui` need the `.ax-ds-task` marker in the worktree root; yolo-ship creates it for a `(ds)` card, and a hook blocks the write without it.
- A part: no `className`, `style` or `as` in its props; required labels; token-typed props; a doc comment on the component and on each prop (they become patterns.md); a story per state (screenshotted and axe-checked, light and dark); a test.
- After a change: `pnpm --filter @project-ax/ui gen` (ui.css, theme.css, these references) and `pnpm --filter @project-ax/ui build` (channel-web uses dist). New or changed stories: `pnpm --filter @project-ax/ui stories:update`, with `DOCKER_HOST` set to your Docker socket (CLAUDE.md, "Docker-backed tests"); it takes a while.
- Porting a Radix or shadcn pattern: the `shadcn` skill, read-only.

## Untrusted text
- Parts render text as React text nodes, never markup. Model output, tool output and names people or agents wrote stay children: never put them in an attribute you add.
- Wrap a name someone else wrote, inside a sentence, in `<bdi>`.

## Tests
- Find things by role and name (`getByRole('button', { name: 'Save' })`), never by class or `querySelector`. Parts expose roles and names on purpose.

## Look at it
- `pnpm --filter @project-ax/ui storybook`: every part in every state.
```

- [ ] **Step 1:** Write `build-skill.ts` and `skill.test.ts`; run the test: it fails (no references yet).
- [ ] **Step 2:** `pnpm --filter @project-ax/ui gen`; read the three references once for sense (every component present, readable types, no absolute paths, no timestamps).
- [ ] **Step 3:** Write `SKILL.md`. Create the link: `ln -s ../../packages/ui/skill/ax-ui .claude/skills/ax-ui`; `ls -L .claude/skills/ax-ui/SKILL.md` prints the path. Write `ax-ui-skill-link.test.js`.
- [ ] **Step 4:** `pnpm --filter @project-ax/ui test`, `typecheck`; `pnpm test:scripts`; `pnpm lint`.
- [ ] **Step 5:** A write through the link is still guarded: with `.ax-ds-task` moved aside, `echo '{"tool_input":{"file_path":"'$PWD'/.claude/skills/ax-ui/SKILL.md"}}' | node scripts/hooks/guard-ds-writes.mjs; echo $?` prints 2; put the marker back.
- [ ] **Step 6:** Commit `feat(ui): the ax-ui skill — SKILL.md, generated references, build-skill.ts and its drift test`.

### Task 14: CLAUDE.md and the other places that restate invariant #6 [tier: mechanical]

Needs Task 13 (they point at the skill).

**Files and exact edits:**
- `CLAUDE.md`: replace invariant 6 (`:154`, the paragraph that starts "6. **One UI design language: `@project-ax/ui` + semantic tokens.**") and the three paragraphs after it (`:156` "If a needed primitive isn't installed yet…", `:158` "When building or modifying any UI, invoke the `shadcn` skill…", `:160` "**Migration in progress (2026-11):** …") with:

  > 6. **One UI design language: `@project-ax/ui`.** Every user-facing surface (chat, admin, settings, onboarding wizard, error pages) is built from `@project-ax/ui` (`packages/ui`; its public API is `packages/ui/src/index.ts`) and its tokens — that's the source of truth. **UI work uses the `ax-ui` skill**: it lists the page types and parts, the layout rules, and what to do when nothing fits. A page composes package parts and never styles anything: `pnpm lint` rejects `className`, the `style` prop, arbitrary Tailwind values, raw layout, text, form, media and link elements (each message names the part to use) and imports of `@radix-ui/*`, package internals or shadcn modules. channel-web has no shadcn install, and its only Tailwind classes live in `src/composites/`, where markup no part fits lives as a composite (`defineComposite`, Tailwind only through the restricted `ax-` preset), wrapped on the page in `<CustomSection reason="…">`. A part the package lacks is a design-system change, a `(ds)` card (writes under `packages/ui` need the `.ax-ds-task` marker yolo-ship creates for one), not a one-off; the `shadcn` skill is a read-only reference for porting one. If a new SPA surface needs UI, host it inside `channel-web` rather than spinning up a separate Vite build with its own design system. The whole point is that we stop having three different versions of "what does a button look like."
  >
  >    `eslint-suppressions.json` is empty and stays that way: CI's `scripts/ui-suppressions-ratchet.mjs` fails a PR that raises a rule's total. Design: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`; how it got here: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`.

  (`AGENTS.md` is a symlink to `CLAUDE.md`: nothing else to edit.)
- `.claude/agents/ax-code-reviewer.md:43` → `6. **One UI design language.** \`@project-ax/ui\` parts and tokens only (the \`ax-ui\` skill): no className, style, arbitrary values, raw elements or hand-rolled forms in pages; markup no part fits goes in a \`src/composites/\` composite behind \`CustomSection\`.`
- `.claude/agents/ux-designer.md`: `:3` "recommends concrete shadcn-based changes" → "recommends concrete changes built from `@project-ax/ui` parts"; `:12` "(shadcn + semantic tokens, project voice, product constraints)" → "(`@project-ax/ui` parts and the §6.3 rules, project voice, product constraints)".
- `.claude/skills/ux-design/SKILL.md`: `:3` "shadcn constraints" → "`@project-ax/ui` constraints"; `:29` becomes:
  > - **Invariant #6 — one UI design language.** Recommend specific **`@project-ax/ui` parts and page types** (`Button`, `TextField`, `Form`, `Card`, `Notice`, `Tooltip`, `Disclosure`, `FormDialog`, `ConfirmAction`, `ListPage`, …; the `ax-ui` skill's references list them all), and hold every screen to the unified rules in §6.3 of `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (one title, one primary action in the page header, one back, `ConfirmAction` for anything destructive, one Save model, one state language, one status vocabulary). Never recommend raw colours, className styling, hand-rolled forms or styled `<div>`s. If no part fits, say so: that's a package request (a `(ds)` card), or a composite in `src/composites/` for markup unique to AX.
  
  `:41` "naming the shadcn primitive" → "naming the `@project-ax/ui` part".
- `.claude/skills/chat-qa-sweep/SKILL.md:146-160`: delete the `components/ui/alert.tsx` bullet (`:160`), and put one line above the list: "**Stale since the UI migration (S8, 2026-12):** the files and DOM classes below predate `@project-ax/ui`, and several are gone. Re-derive the surfaces from the running app before trusting this list (Backlog card)."
- `.claude/skills/chat-qa-sweep/references/scenario-catalog.md:279`: "(invariant #6 is the shared shadcn layout)" → "(invariant #6: every surface is the shared `@project-ax/ui` layout)".

- [ ] Make the edits; `git grep -n -i "shadcn" -- CLAUDE.md .claude/agents .claude/skills ':!.claude/skills/shadcn'` lists only the new wording (the `shadcn` skill's own name and the porting pointer).
- [ ] Commit `docs: CLAUDE.md invariant #6 and the agent and skill files that restate it point at @project-ax/ui and the ax-ui skill`.

### Task 15: DESIGN.md moves to `packages/ui` [tier: integration]

Needs Task 3 (it mentions `Icon`). Use `~/ax-ui-eval/s8-6/index-css-093b3c8bd.css` (Task 11, Step 1) or `git show 093b3c8bd:packages/channel-web/src/index.css` for the alias map.

**Files:** `git mv DESIGN.md packages/ui/DESIGN.md`; modify it; modify `packages/channel-web/src/assets/design/README.md:11`.

- [ ] **Step 1:** `git mv DESIGN.md packages/ui/DESIGN.md`.
- [ ] **Step 2:** In it:
  - `:74` (Overview): "The implementation is `@project-ax/ui` (`packages/ui`): token values live in `src/foundation/tokens.ts`, generated into `theme.css` as `--ax-*` custom properties; parts compile to `ui.css`. channel-web keeps only the chat-visuals aliases in its `index.css`. Frontmatter records the effective values, including the accessibility adaptations below. All surfaces compose `@project-ax/ui` components." (keep the sentence's tail if it adds anything).
  - The Colors table's "Role / CSS token" column: each legacy name becomes the `--ax-*` name it aliased (`--canvas` → `--ax-bg-canvas`; `--background`/`--panel` → `--ax-bg-surface`; `--card` → `--ax-bg-surface-raised`; `--popover` → `--ax-bg-overlay`; `--foreground` → `--ax-fg-default`; `--muted-foreground` → `--ax-fg-muted`; `--primary` → `--ax-accent`; `--primary-soft` → `--ax-accent-soft`; `--action` → `--ax-action`; `--action-foreground` → `--ax-fg-inverse`; `--brand` → `--ax-brand`; `--input` → `--ax-line-input`). "Hover, border, rule, and popover tokens are implementation extensions in `index.css`" → "… in `src/foundation/tokens.ts`".
  - Elevation: name the package's tokens (`flat`, `raised`, `overlay`, values from `tokens.ts`); drop "Raised key" and `--shadow-action`/`--shadow-popover` unless a package part draws them (check `ButtonBase.tsx`'s classes and describe what it actually does).
  - Shapes: drop "The standard Tailwind `rounded-sm` and `rounded-lg` remain derived variants…" and "`border-border` or `border-input`"; say corners are the `radius` tokens (`sm` 7px, `md` 9px, `lg` 16px) and borders the `line` tokens.
  - Components: add one sentence where icons fit: "An icon inside words is `Icon` (12px, decorative unless labelled; a tone for meaning)." Anything else naming a deleted class or file goes.
  - Do's and Don'ts: "Do use semantic tokens…" stays; nothing names a legacy class.
- [ ] **Step 3:** `packages/channel-web/src/assets/design/README.md:11`: "documented in the root `DESIGN.md`" → "documented in `packages/ui/DESIGN.md`".
- [ ] **Step 4:** `git grep -n "DESIGN\.md" -- ':!docs/plans' ':!docs/superpowers/plans' ':!.claude/memory' ':!.impeccable'` shows no path that points at the root file (path-agnostic mentions in `Nav.tsx:85` and `preset.test.ts:41` stay; the spec's are updated in Task 18).
- [ ] **Step 5:** Commit `docs: DESIGN.md moves to packages/ui and names the package's tokens`.

### Task 16: story baselines [tier: mechanical]

The new stories are Task 3's (`Components/Icon`: 3 stories × light/dark). Task 2 must not move any baseline. A Docker step of about 40 minutes.

- [ ] Run once, after Tasks 2 and 3 (and again if a rebase brings package changes): `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update`. Expected: every story passes axe.
- [ ] `git status packages/ui/stories-test/__screenshots__` shows only the six new PNGs: `components-icon--{in-text,labelled,tones}-{light,dark}.png`. If an existing baseline moved, find why (Task 2 must not change pixels) and fix it, or state the reason.
- [ ] Keep the run's summary for Task 17: the number of stories (`node -e "const i=require('./packages/ui/storybook-static/index.json');console.log(Object.values(i.entries).filter(e=>e.type==='story').length)"`), the number of tests run and passed, 0 serious/critical axe violations.
- [ ] Commit `test(ui): S8-6 story baselines (Icon)` (the six PNGs only).

### Task 17: the final count, next to the baseline [tier: integration]

After Tasks 4–12 and 16. Counts and story results only; nothing from a live surface.

**Files:** Create `packages/ui/eval/results/2026-12-final/README.md`.

- [ ] **Step 1:** Run the §6.1 sweeps with the baseline's method (same scope: `packages/channel-web/src`, tests excluded), from the repo root:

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
  git grep -n -w -e ProviderRow -e KeyForm -e StatusDot -e AgentStateLabel -e AdminPaneHeader -e AdminNavItem -- packages/channel-web/src | head   # §6.1's dead-code list
  ```

- [ ] **Step 2:** For the qualitative rows of §6.1, say which part carries each now and how many places call it (`git grep -c "<ListRow"` and the like over channel-web, tests excluded), and which composites remain for it: list rows (`ListRow`), navigation active style (`NavItem`), confirm dialogs (`ConfirmAction`), loading (`AsyncState` / skeletons), error surfaces (`AsyncState` error, danger `Notice`), Save placement (`FormActions`, `SaveBar`), time formatting (`Timestamp`, `formatTimestamp`), Card overrides (none: `Card` takes no className), centred-page framings (`FocusPage`, `BasePage`), dialog widths (`FormDialog`'s sizes).
- [ ] **Step 3:** Write the README:
  - a header: "Final, 2026-12 (after S8-6)", the commit it was measured at, and that it sits next to `../2026-11-baseline/`;
  - **Inventory counts (spec §6.1)**, as a before → after table (before = the baseline README's numbers), with the commands of Step 1 in a code block so anyone can re-run them;
  - **Stories (committed):** the story count, light and dark, 1 `stories:update` run at this commit, 0 serious/critical axe violations, baselines in `packages/ui/stories-test/__screenshots__/` (Task 16's numbers);
  - **Live surfaces (not in this commit):** the 28 routes × light/dark × 1440/390 and the per-route axe table are the S8-walk's, captured on kind with `capture-baseline.ts --kind` (its navigation predates S5b and needs updating first); PNGs and raw `axe.json` stay in `~/ax-ui-eval/2026-12-final/`; only `axe-summary.json` and counts get committed here. Name the reason: the capture needs kubectl, which S8-6 doesn't run.
- [ ] **Step 4:** Commit `docs(ui): the final §6.1 count and story results next to the 2026-11 baseline`.

### Task 18: roadmap, spec and the decisions shard [tier: mechanical]

**Files:**
- `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:55` (the S8 row)
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (`:282`, `:303-304`, `:310-312`, `:316-320`, `:452`)
- `.claude/memory/decisions/2026-12-16-S8-6.md` (already committed by the planner)

- [ ] **Roadmap:** before ` | S6b, S7b |` in the S8 row, append (fill the bracketed numbers from Tasks 16 and 17):

  > **S8-6 built** (plan `2026-12-16-project-ax-ui-s8-6-finish.md`): channel-web's `no-raw-elements` and `no-classname` run at full scope (every element the rule knows, which now includes `a`, `hr`, `code`, `details`/`summary`, `dialog` and `svg`; `className` on any element), 0 violations, suppressions `{}`. The package gains `Icon` (the six lucide icons that still carried legacy classes, and VerdictLegend); the last six raw `section`s are `Section`s (RoutineConsentSection gains a visible title and its landing; LearnedInChat's observer watches its toggle). One Tailwind config, the restricted preset over `src/composites/**` with Preflight; `index.css` declares only the chat-visuals tokens (`VISUAL_TOKEN_NAMES`), so `--brand`, `--rule-soft` and the other aliases are gone, with `clsx`, `tailwind-merge` and `tailwindcss-animate`. `components.json` deleted; the `shadcn` skill is a read-only porting reference (`-c packages/ui`, pinned); the `ax-ui` skill lands (`packages/ui/skill/ax-ui`, linked from `.claude/skills/ax-ui`; references generated by `packages/ui/scripts/build-skill.ts`, drift-tested). `FOCUS_RING` is one constant. CLAUDE.md invariant #6, DESIGN.md (now `packages/ui/DESIGN.md`) and the agent and skill files that restated it are current. Final count: `packages/ui/eval/results/2026-12-final/` ([N] stories axe-clean; [counts]). `strong`, `em`, `s`, `q`, `bdi` stay allowed (call 4). **S8-6 → S8-walk rows:** the live-surface baseline into `~/ax-ui-eval/2026-12-final/` (fix `capture-baseline.ts`'s navigation first; commit only `axe-summary.json` and counts), the six `Icon` sites in both themes, the "Task permissions" title and Revoke landing, LearnedInChat's "New" clearing when its toggle scrolls into view, TaskPage's ask, missed, Done and claim banners, the remembered-sites revoke announcement with VoiceOver, any border drawn without a colour class (now `currentColor`). Recommended Backlog cards: B1–B14 in the plan.

- [ ] **Spec:**
  - `:282` `| \`WorkspacePage\` | Agent conversation + rail, Today |` → `| \`WorkspacePage\` | Agent conversation with its details aside (a pinned edge; a sheet below lg), Today |`.
  - `:303-304`: "PostToolUse runs the UI eslint rules on an edited `*.tsx`; Stop runs `tsc --noEmit` + lint on touched packages." → "PostToolUse runs the UI eslint rules on an edited `*.tsx`. (A Stop hook running `tsc` and lint was planned and dropped in S1: yolo-ship runs the gate before every PR, and a Stop hook would run in every session in this repo.)"
  - after `:312` ("DESIGN.md moves to `packages/ui`."): " *(Done in S8-6: `components.json` was deleted rather than moved, since `shadcn view`/`docs`/`search` work with `-c packages/ui` and no components.json, and `add` has no place in a package built with tsc and relative imports.)*"
  - after `:320`: " *(S8-6: `build-skill.ts` lives in `packages/ui/scripts/`; the drift check is the package's \"committed references are current\" test. `scripts/render.ts` and `scripts/check.sh` were not built: Storybook, the PostToolUse lint hook and the gate do their jobs.)*"
  - `:452` ("Final: re-run the §6.1 counts…"): append " S8-6 recorded the counts and the story results in `packages/ui/eval/results/2026-12-final/`; the live-surface set is the S8-walk's."
- [ ] **Shard:** append a row per ruling made while building, marked R in the Decision column (none is fine). Don't edit the planner's rows. `scripts/memory-append-check.sh origin/main`: ok. `scripts/__tests__/memory-cited-paths-exist.test.js` (in `pnpm test:scripts`) fails on any backticked `dir/file.ext` in memory whose folder is tracked but whose file isn't: when a row names a file S8-6 deleted (`tailwind.composites.config.ts`, `components.json`, `lib/utils.ts`, the `props-s8-*` files), write it without its folder path.
- [ ] Commit `docs: S8-6 — roadmap row, spec status lines and the decisions shard`.

### Task 19: the gate and the PR body [tier: integration]

- [ ] With `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` set, run:
  - `pnpm build`;
  - `pnpm lint`;
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`;
  - `pnpm exec tsc -b` (and `pnpm --filter @ax/channel-web exec tsc -b`, which includes its tests);
  - `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`; if the full recursive run starves Docker slots, run at least `@project-ax/ui`, `@ax/channel-web`, `@project-ax/eslint-plugin-ui`, `@ax/tool-artifact-publish`, `test:eslint-rules` and `test:scripts`, and re-run any Docker-backed suite that failed on container start on its own (memory: container-slot starvation);
  - `scripts/memory-append-check.sh origin/main`.
  
  Read each `Test Files … failed` line, not only the exit code.
- [ ] If `main` moved: the rebase rule (Global Constraints), then this gate again.
- [ ] Write the PR body to `~/ax-ui-eval/s8-6/pr-body.md`:
  - the directive, verbatim;
  - a before/after table of **function**: the lint scope (12 → 0 at full scope); each `Section` (name kept, landing); each `Icon` site (name or hidden, colour role); the Tailwind build (one config; composites.css unchanged; the base-layer difference); the token contract (names and values unchanged); the remembered-sites announcement; AppConnectionStatus' named list;
  - the calls above, the follow-up triage and the recommended Backlog cards;
  - the theme-test table (Task 11) and every re-pinned assertion with file:line and reason (Tasks 4, 5, 7, 8);
  - both security notes (`~/ax-ui-eval/s8-6/security-shadcn.md`, `security-tailwind.md`) and the CSS diff summary;
  - **Boundary review:** not needed: no hook, IPC action or hook payload changes;
  - the UX calls for the reviewer to look at: the visible "Task permissions" title, the claim sentence as body text, 12px icons, Preflight's `currentColor` border default;
  - the S8-walk rows.
  
  End it with the PR attribution lines your session's instructions give (the "Generated with Claude Code" line and the session URL).

---

## Recommended Backlog cards (not created by S8-6)

- **B1** `(ds)` package: an avatar-led menu trigger, so `SidebarMenu` can retire (S8-1).
- **B2** `(ds)` package: a decorative `Divider` option; fold rows and verdict groups announce a separator today (S8-1).
- **B3** tests find the access disclosure by role in the eight files that use `AccessNoticeScope`; retire that test-handle composite (S8-4).
- **B4** bug: AddConnector keeps an empty list in its card while a search hides every row (S8-4).
- **B5** `(ds)` a11y: `ExternalLink` and Markdown's links say they open a new tab (S8-4).
- **B6** bug: the connector details view says nothing after a revoke, and a failed revoke's sentence isn't announced (S8-3).
- **B7** cleanup: AgentFiles' two-pane desktop branch has no production caller; delete it (S8-3).
- **B8** `(ds)` package: `NavItem` hover text for a clamped long name (S8-3).
- **B9** `(ds)` package: `Heading` wraps; a long artifact title overflows today (S8-3).
- **B10** `(ds)` package: export the landing ring so `AgentLoadingPane` stops copying its classes (S8-3).
- **B11** bug: `PinnedReceipt` doesn't register its height like `SaveBar` (S8-3).
- **B12** copy: one Slack token-steps constant shared by SlackBotRequests and AgentSlackBot (S8-5).
- **B13** `(ds)` package: `ListRow` titles that isolate untrusted text in `<bdi>`, so the Apps approve tool list can move onto `List` (S5b-3).
- **B14** skills: `chat-qa-sweep`'s error surfaces and DOM signals predate the UI migration (five named files are gone, its class selectors no longer exist); re-derive them against the running app (S8-6).
- **B15** `(ds)` docs: 25 package exports have no doc comment, so the `ax-ui` references print "No doc comment" for them; write one for each (S8-6).
- **B16** cleanup: 18 page sites still size lucide icons by hand (mostly `TaskPage.tsx`); move them to `Icon` (S8-6).
- **B17** tests: test coupling rose 84 → 111 files using `querySelector`/`toHaveClass`; move those tests to role and label queries (S8-6).

Not a card: a package `Brand` (one caller family; wait until a second appears). Conditional: an inherit-size emphasis (`Text inline emphasis`) only if `strong` should be banned after all (call 4).

## Open questions for the human

None that change what gets built. Calls a reviewer may want to overturn, each named in the PR body:
- Call 4: `strong`, `em`, `s`, `q`, `bdi` stay allowed in pages; banning `strong` needs a package emphasis part first.
- Call 6: the Routines tab gains a visible "Task permissions" title, and focus lands on it after a Revoke.
- Call 11: the `shadcn` skill can only read now (pinned version, no auto-run on load).
- Call 13: DESIGN.md leaves the repo root, so impeccable no longer loads it automatically.
