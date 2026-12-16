# S8-3: the agent pages on package parts (206 frozen UI-lint violations → 0)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the seventeen agent-page files in `packages/channel-web/src/components/workspace/` carry no frozen UI-lint violation. Each is rebuilt from package parts first, a package extension only where a caller here needs one, and a composite last. Along the way: `GrantLinesLanding` retires (GrantLine lands focus by ref), "Cancelling…" and "Waiting for sign-in" become one `Text live` each, and revoking the last approved access in a connector's details stops dropping focus to `<body>` (a bug, with its test).

**Census** (`main` at `65e613bad`, S8-1, S8-2 and S8-4 merged). Measured with `eslint` over the seventeen files and an empty suppressions file (command under Global Constraints):

| File (under `packages/channel-web/src/components/workspace/`) | no-classname | no-raw-elements | no-arbitrary-values | total |
|---|---|---|---|---|
| `bits.tsx` | 11 | 18 | 9 | 38 |
| `AgentFiles.tsx` | 11 | 12 | 5 | 28 |
| `HomeComposer.tsx` | 12 | 10 | 3 | 25 |
| `AgentActivity.tsx` | 7 | 8 | 6 | 21 |
| `ArtifactViewer.tsx` | 9 | 9 | 2 | 20 |
| `FactsMemory.tsx` | 8 | 10 | 1 | 19 |
| `LearnedInChat.tsx` | 5 | 9 | 0 | 14 |
| `AgentView.tsx` | 3 | 4 | 1 | 8 |
| `MemoryCorrection.tsx` | 3 | 5 | 0 | 8 |
| `AgentRail.tsx` | 3 | 3 | 0 | 6 |
| `AgentArtifacts.tsx` | 2 | 3 | 0 | 5 |
| `AgentApps.tsx` | 1 | 2 | 0 | 3 |
| `AgentInstructions.tsx` | 2 | 1 | 0 | 3 |
| `SidebarChats.tsx` | 1 | 1 | 1 | 3 |
| `AgentSwitcher.tsx` | 1 | 1 | 0 | 2 |
| `ArtifactPreview.tsx` | 1 | 1 | 0 | 2 |
| `MemoryUsedChip.tsx` | 0 | 1 | 0 | 1 |
| **total** | **80** | **98** | **28** | **206** |

Sites by line (R raw element, C className, A arbitrary value), from `65e613bad`:

- bits 98R 115A 271RCA 273RC 274RC 275R 278R 290R 292R 325RCA 326A 327R 341RCA 375RCA 377RC 378RC 380R 382RCA 389RCA 435RCA
- AgentFiles 248RC 250R 251C 257A 291RC 380R 381C 503R 504RC 505RCA 511RC 524RCA 543R 545CA 550RC 568RCA
- HomeComposer 205RC 210RC 212RCA 215C 216RC 220RC 222C 226RC 267RC 286RCA 288RC 318RCA
- AgentActivity 68RCA 72RCA 74RCA 75R 158RC 159RCA 160RCA 167RCA
- ArtifactViewer 127RC 128RC 161RC 164RC 166RCA 197RCA 198RC 199RC 210RC
- FactsMemory 119RC 205RC 223RC 260R 323RC 324RCA 325RCR 346C 382RC 383R
- LearnedInChat 205C 206RC 238RC 396R 398C 519R 535R 537R 542R 588RC 589R
- AgentView 1767R 1775CA 1785RC 2142R 2253RC
- MemoryCorrection 613RC 615R 648R 686R 689C 694RC
- AgentRail 79RC 81RC 89RC · AgentArtifacts 117R 118RC 127RC · AgentApps 164RC 172R · AgentInstructions 68RC 137C · SidebarChats 191RCA · AgentSwitcher 89RC · ArtifactPreview 68RC · MemoryUsedChip 107R

Raw elements not banned yet (S8-6 widens the list), in scope at `65e613bad`: `section` ×7 (FactsMemory `:346`, LearnedInChat `:205` and `:220`, MemoryCorrection `:646`, `:659`, `:678`, AgentInstructions `:137`) and `strong` ×2 (HomeComposer `:215`, `:222`). After this plan one is left: LearnedInChat's root `section` (`:220`, the IntersectionObserver's target; follow-up for S8-6). FactsMemory gains one `<s>` (C6), which is not on any ban list.

**Architecture:** two small package extensions, each with real callers here: `WorkspacePage`'s aside gains `title` and `meta` (the panel's heading row, padding and scroller move into the package, replacing channel-web's `AgentRailContent`), and `Announcer` gains `sequence` (say the same words again). Every focus landing that was found by a `data-*` selector is now found by a ref on a package part (`Section titleRef`, `ListRow titleRef`, `Text landing ref`, `Notice ref`, `Button ref`). Three new composites hold what no package part can: a focusable loading region carrying the agent id, a page kept mounted under `hidden`, and a sticky receipt.

**Tech Stack:** React 19 (callback refs may return a cleanup), TypeScript with `exactOptionalPropertyTypes`, `@project-ax/ui` (Radix inside, the restricted `ax-` Tailwind preset), Vitest + jsdom, Storybook 10 + Playwright/axe baselines in Docker.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`. **Roadmap:** `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md` (S8 row, `:55`). **Design system notes:** `DESIGN.md:149`.

**The user's directive (binding, verbatim):**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

---

## Package changes owned by S8-3

All under `packages/ui/`. S8-5 runs in parallel and owns none of these.

| Path | Change | Task |
|---|---|---|
| `src/internal/page.tsx` | `AsideBase` gains `title?: string` and `meta?: string`. A new internal `AsideBody` draws, in both presentations, a padded content box that is the panel's one scroller; with `title`, a heading row first (the title at the page's level 2, `meta` beside it, room for the sheet's Close at its right end) and the content one heading level down. | 1 |
| `src/components/WorkspacePage.tsx` | The `aside` doc comment says the above. | 1 |
| `src/components/WorkspacePage.stories.tsx` | "Agent view" passes `title: 'Files', meta: '3 files'`; "Aside sheet" passes `title: 'Memory'`; "Wide aside" stays untitled. | 1 |
| `src/__tests__/workspace-aside.test.tsx` (new) | The titled and untitled aside, both presentations. Replaces the `AgentRailContent` tests. | 1 |
| `src/components/Announcer.tsx` | `sequence?: number \| string`: a new value replaces the words' text node, so the same words are said again. Markup unchanged. | 2 |
| `src/components/Announcer.stories.tsx` | New "Said again" story. | 2 |
| `src/__tests__/announcer-sequence.test.tsx` (new) | `sequence` behaviour, unchanged SSR markup, words stay text. | 2 |
| `src/__tests__/props-s8-3.test-d.ts` (new) | `title`/`meta` are strings only; `sequence` is a number or a string. | 1, 2 |
| `ui.css` | Regenerated by `gen`; never hand-merged. | 1 |
| `stories-test/__screenshots__/` | Six changed (`components-workspacepage--{agent-view,wide-aside,aside-sheet}-{light,dark}.png`) and two new (`components-announcer--said-again-{light,dark}.png`). | 14 |

No `src/index.ts` change: nothing new is exported. Not touched: `props.test-d.ts`, `button.test.tsx`, `ssr.test.tsx`, `touch-floor.test.tsx`, `page.test.tsx` (new files instead), the S8-2/S8-4 parts (`Text`, `ToggleGroup`, `IconButton`, `Timeline`, `Button`, `EmptyState`, `Switch`, `ExternalLink`), `List`, `Section`, `Notice`.

**Composites** (`packages/channel-web/src/composites/`, each with a test in `composites/__tests__/`, each alone in its own `<CustomSection reason="…">` with a string-literal reason):

| Composite | Status | CustomSection reason (verbatim) | Task |
|---|---|---|---|
| `AgentLoadingPane` | new | "The new-agent focus restore finds this pane by the agent's id (TASK-539), and no package part is a focusable region that carries a data attribute." | 3 |
| `KeptMountedPage` | new | "The conversation stays mounted, hidden, under the settings page so a half-typed message, an upload and a streaming reply survive, and no package part takes the hidden attribute." | 3 |
| `PinnedReceipt` | new | "The memory Undo receipt stays in view at the bottom of the scrolling list, and no package part is sticky." | 8 |
| `MemoryUsedScope` | kept, now only a test handle (`scopeRef` dropped) | "The memory chip's tests find its announcer, disclosure and receipt inside one box by a test id, and no package part carries a test id." | 7 |
| `GrantLinesLanding` | retired, with its test | — | 6 |

**Files edited outside the seventeen:**

- `components/workspace/ConnectorDetails.tsx` and `ConnectorsTab.tsx`: GrantLine's landing only (Task 6). The brief allows this.
- `components/workspace/AddConnector.tsx`: "Waiting for sign-in" → one `Text live` (Task 13). The brief allows this.
- `components/workspace/AgentSlackBot.tsx`: "Cancelling…" → one `Text live` (Task 13). The brief put "Cancelling…" in AddConnector; it lives here (S8-4 plan `:622`). It is in `workspace/`, S8-3's lane, and has 0 frozen violations; only `Cancelling` changes.
- `lib/consent-focus.ts`: delete `RESOLUTION_FOCUS_RING` (its only user goes in Task 7) and fix the header comment that names it. Not in S8-5's lanes.
- `scripts/check-agent-memory-layout.mjs`: retire the stale rail-tab half (Task 8).
- Tests named per task; `eslint-suppressions.json` (prune only); docs (Task 15).

**Shared lines S8-5 may also edit** (re-apply by hand on a rebase): `DESIGN.md:149`, the roadmap's S8 row (`:55`), the spec's composites paragraph (`:235`) and its package-parts line (`:424`), plus the generated `ui.css` and `eslint-suppressions.json`.

---

## Calls this plan makes (the spec leaves them to the plan)

Each is a ruling. The builder implements it; a reviewer checks function, not look.

- **C1. The panel's heading row moves into the package.** `AgentRailContent` (the band with the panel's h2 and its "3 files", the padded scroller, `CompactSurfaceContext`) is deleted. AgentView passes `title` and `meta` on the aside and wraps the panel body in `CompactSurfaceContext.Provider value={true}` itself. When an artifact is open (`wide`), the aside is untitled, as `bare` was. *Rejected:* a channel-web `PanelColumn` composite (a second panel header beside the package's page frame); headings inside each panel body (four copies, and the sheet's Close clearance in each).
- **C2. `Announcer sequence`.** Two callers need "say the same words again": LearnedAnnouncer ("Learned …" twice) and the memory receipt's announcer ("Remembered again." after a second Undo). Today each is a raw keyed `<span>`. *Rejected:* remounting the `Announcer` with a `key` (a new region that mounts holding words often isn't read); `Text live` (visible).
- **C3. Memory landings by ref.** `useMemoryReceipt` drops its `scope` option and every `data-memory-*` selector. It owns two refs (`landings.receipt` on the receipt's `Notice`, `landings.outcomeLine` on the "Forgotten"/"Updated." line) and a row registry (`rowRef(id)`, a stable callback ref per row id). The landing order is unchanged (TASK-651): the row, then the retry button, then the heading, then wait up to 5 s for the re-read row while focus is still on the heading. The dialogs' `outcomeScope` becomes `outcomeLine`. Full code in Task 7.
- **C4. A row's landing is the row's own words.** `ListRow titleRef` (LearnedInChat, MemoryUsedChip, FactsMemory compact) or `Text landing ref` (FactsMemory's table cell) replaces the `role="group" aria-label={statement}` span. Focus reads the statement, as the group's name did; the model-written statement leaves an attribute.
- **C5. FactsMemory's heading landing is a visible "Memories" heading.** `MemoriesManager` becomes `<Section title="Memories" titleRef={…}>`: the same region name, now with an h3 that the hook's `heading` lands on. The old landing was the whole region box. *Rejected:* a hidden heading (focus nobody can see; `Text` refuses hidden landings); the settings page's "Memory" h2 (prop plumbing through AgentSettings, outside scope).
- **C6. FactsMemory rows.** Desktop table cell: one `Text` (the landing) holding a muted `Text inline` "You — lives in:" and the value in its own element: `<s>` when retracted (allowed by lint, and "no longer accurate" is what it means), else `Text inline`. No `wrap` on it: the grow column's `ax-break-anywhere` is inherited. Compact: `List label="Memories"` of `ListRow`s titled with the whole statement string; `RowBadges` and the closure note go in `below`; the strike is lost in compact (the Retracted badge says it).
- **C7. FactsMemory's frame.** Root `Stack gap="xl"`; the receipt in `PinnedReceipt`; `NotedDate`'s unknown case returns the string.
- **C8. GrantLine takes `landOn: () => HTMLElement | null`** (required). ConnectorsTab lands on the outcome sentence ("Revoked. …") under the lines, else the "Granted by you" toggle; ConnectorDetails on the "Access you approved" heading, else the connector's own title. This also fixes the unnamed revoke landing the roadmap names: the old landing was the `GrantLinesLanding` box, a focusable `div` with no name; every new landing reads its own words. *Rejected:* `ConsentRegion` (it marks answered consent cards).
- **C9. `VerdictMark` stays a lucide glyph in its tone**, now inline in the sentence. *Rejected:* `StatusMark` (a dot loses the check/hand/ban shapes that carry the verdict without color).
- **C10. Third-party words never sit in an `Inline` child.** `Inline` gives its children no `min-width: 0`, so a long hostname or tool name in one cannot shrink and runs off the panel, where an `overflow-hidden` ancestor clips it. A clipped hostname is a spoofing aid. So `PermissionLine` and `GrantLine` are `Stack`s of `Text` blocks with `wrap="words"`: the verdict glyph is inline at the start of the sentence, the warning glyph inline at the start of the trust caption, the provenance id (`row.source`) its own caption. Every former `<span>` becomes a `Text inline` with the same words, so each text run keeps its own element. GrantLine's Revoke moves under its sentence (`Inline justify="end"`). A structural test pins this. The same rule shapes FileViewer (C12) and ArtifactViewer (C13).
- **C11. `SectionLabel` → `Section`.** The level comes from the aside (content opens at 3), so "Right now", "This week" and "Files" stay h3. `SectionLabel` is deleted once its two callers have moved.
- **C12. AgentFiles.** The root is a `Stack`; the list pane is `<Section title="Files">`; the viewer pane is a `Stack` (the aside now pads and scrolls). FileViewer: the agent-written filename is a block `Text role="code"` on its own line (it wraps anywhere); the "written by" badge and Download share an `Inline`; the path is `Text role="meta" wrap="words"`; the download note is `Text live`; the file body sits in a `Card`. Both `title` attributes go: nothing is truncated now, and agent-written text leaves an attribute. The two-pane desktop branch is kept (now stacked); it has no production caller (follow-up).
- **C13. ArtifactViewer.** Not ready: a `Stack` of `[Back … Close]` and the `AsyncState`. Ready: a fragment, so its parts are the aside's flex children and the preview's `Frame` (`flex-1`) fills: a toolbar `Inline justify="between"` (Back; Download, Copy link, the owner menu, Close), then the title `Heading` and its type line in a `Stack`, then the version strip, then `ArtifactPreview`, then `ShareLinkDialog`. The agent-written title is never in an `Inline` child. DownloadOnly is the `EmptyState` alone. AgentArtifacts is a `Stack`. No guard changes; the strings `allow-same-origin` and `<iframe` never appear in `ArtifactPreview.tsx`, not even in a comment (`scripts/__tests__/artifact-frame-strings-drift.test.js`).
- **C14. HomeComposer.** Root `Stack gap="sm"`. The route proposal is a `Card` around a `Stack`: one `Text wrap="words"` sentence (the Zap glyph inline, the agent name `Text inline role="body-strong"`, the router's reason `Text inline role="meta"`), then the three buttons in an `Inline wrap`. Attachments are an `Inline wrap`. The held-send reason is one always-mounted `Text role="meta" live="polite"`: the line people see is the region a screen reader hears. The lone-agent label is `Inline` [`Avatar`, `Text inline role="body-strong"`].
- **C15. AgentView.** The loading pane is `AgentLoadingPane`. Its skeleton still waits 300 ms (the comment there says why: a placeholder that flashes past on every agent switch reads as a broken chat), now by a timer, because the preset has no fade or delay utility. The kept-mounted column is `KeptMountedPage`. The turn error's sentence is `Text wrap="words"`. *Rejected:* React `<Activity>` for the kept-mounted page (it cleans up effects while hidden and could stop a stream); dropping the 300 ms wait (it would undo a deliberate fix).
- **C16. `MemoryUsedScope` stays, as a test handle only.** Three test files find the chip by its test id, and the box holds the announcer, the disclosure and the receipt, which no single package part contains (the `AccessNoticeScope` precedent).
- **C17. `Text live` adoption.** AddConnector's row meta is always one `Text inline role="meta" live="polite"`: it shows "Waiting for sign-in" and says "Waiting for sign-in to {name}" (`spoken`). The `Announcer` in `below` goes. AgentSlackBot's `Cancelling` is one `Text role="meta" live="polite" working={active}`. Both stay mounted and empty when idle, as their Announcers did.
- **C18. The small files.**
  - AgentApps: root `Stack gap="xl"`; the `data-return-focus` span goes; `Link an app` gets a ref; the landing is `focusAfterRemoval(() => linkButton.current, () => linkedTitle.current)`.
  - AgentInstructions: return the child directly; `RulesWithoutEditor` returns its `Notice`.
  - SidebarChats: the no-match line is an always-mounted `Text role="meta" live="polite"` before the list, with words only while a search matches nothing.
  - AgentSwitcher: `Stack gap="none" align={collapsed ? 'center' : 'stretch'}` around an `Inline gap="xs"`, so the rail's lone avatar stays centred and the tree never changes shape.
- **C19. AgentActivity.** Root `Stack gap="xl"`: `Section title="Right now"` around RightNow, then ThisWeek (`Section title="This week"` around its `Card`, or nothing). RightNow: state `Inline` [`StatusMark`, `Text inline role="body-strong"`]; the phrase `Text wrap="words"` only when there is one; the counter row `Inline justify="between"` of two `Text role="meta" inline`. `Elapsed` returns a fragment.
- **C20. LearnedInChat, the rest.** The empty panel is `<Section title={LEARNED_TITLE}>`. The Disclosure `note` is always one `Text role="meta" live="polite"` (empty when there is no status). "Reading this chat…" is `Text role="meta" working` (the pulsing dot goes; the shimmer says working). LearnedAnnouncer is `<Announcer sequence={…}>`. The root `<section ref={rootRef}>` stays: it is the IntersectionObserver's target and the region (S8-6 bans `section`; follow-up). Fix and Forget are package Buttons, so the touch floor already applies; one test pins it, and S8-walk measures it.
- **C21. Test re-pins** (DOM shape gone, behaviour kept):
  - `VISIBLE = { ignore: 'script, style, [data-memory-said] *' }` → `{ ignore: 'script, style, .ax-sr-only' }`.
  - `[data-memory-said]`, `[data-learned-announcer]` → the `status` region whose class list contains `ax-sr-only`, captured before the action.
  - `.closest('[data-memory-row]')` → `.closest('[tabindex="-1"]')`.
  - `getByRole('group', { name: statement })` → `getByText(statement)`.
  - The keyed-span test → the region's `firstChild` is a different node after the same words are said again.
  - FactsMemory's region focus → the "Memories" heading.
- **C22. `scripts/check-agent-memory-layout.mjs`** keeps its Memory-settings half and drops the rail-tab half (tabs "Chats/Files/Activity" no longer exist). Running it stays optional.

---

## Global Constraints

**Preflight (before Task 1):**
- The worktree is on `origin/main` at `65e613bad` or later (S8-1, S8-2, S8-4 merged). Check: `grep -q "live?: 'polite'" packages/ui/src/components/Text.tsx && test -f packages/channel-web/src/composites/GrantLinesLanding.tsx`. If it fails, stop.
- Re-run the census below. Expected: `{"ax-ui/no-classname":80,"ax-ui/no-raw-elements":98,"ax-ui/no-arbitrary-values":28} 206`. Line numbers here are from `65e613bad`; if `main` moved, trust the census output.

**Census command.** After each area task and in Task 14. First: `echo '{}' > "$SCRATCH/s83-empty-supp.json"` (any scratch dir outside the repo).

```bash
W=packages/channel-web/src/components/workspace
pnpm exec eslint --suppressions-location "$SCRATCH/s83-empty-supp.json" -f json \
  $W/bits.tsx $W/AgentFiles.tsx $W/HomeComposer.tsx $W/AgentActivity.tsx $W/ArtifactViewer.tsx \
  $W/FactsMemory.tsx $W/LearnedInChat.tsx $W/AgentView.tsx $W/MemoryCorrection.tsx $W/AgentRail.tsx \
  $W/AgentArtifacts.tsx $W/AgentApps.tsx $W/AgentInstructions.tsx $W/SidebarChats.tsx $W/AgentSwitcher.tsx \
  $W/ArtifactPreview.tsx $W/MemoryUsedChip.tsx \
  $W/ConnectorDetails.tsx $W/ConnectorsTab.tsx $W/AddConnector.tsx $W/AgentSlackBot.tsx \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const c={};for(const f of JSON.parse(s))for(const m of f.messages)c[m.ruleId]=(c[m.ruleId]||0)+1;console.log(JSON.stringify(c),Object.values(c).reduce((a,b)=>a+b,0))})'
```

The last four files are already at 0 and must stay there.

**Rules:**
- **Never add suppressions.** Never run `pnpm lint:ui:suppress`. After removing violations run `pnpm lint:ui:prune` and stage `eslint-suppressions.json` (never hand-merge it). Totals only fall (`scripts/ui-suppressions-ratchet.mjs`).
- In channel-web: no `style` prop, no arbitrary Tailwind values, no `className` on raw elements, no new raw `section`/`button`. A lucide icon component may keep a legacy class (`inline`, a tone): `no-classname` covers intrinsic elements only; `no-arbitrary-values` still applies to it.
- Composites: `defineComposite`, the `ax-` preset only, one per `CustomSection`, a string-literal reason. Never use `ax-m-none`, `ax-text-meta`, a bare `ax-opacity-*` or `ax-sr-only` in a composite (cascade hazards). Run `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts` after adding one.
- **A lone `Button`, `IconButton` or `StatusBadge` directly in a `Stack` with the default `align="stretch"` stretches to the full width.** Put it in an `Inline` (with `justify` as needed).
- **No untrusted text in an attribute, and none added.** Memory statements, file names and paths, artifact titles, tool and host names, server names and the router's reason stay text nodes. Attributes removed in this PR: LearnedLine's and MemoryUsedChip's `aria-label={statement}`, AgentFiles' two `title`s.
- **C10:** third-party or agent-written words are never in an `Inline` child; they sit in a block `Text` with `wrap="words"` (or block `Text role="code"`, which wraps anywhere).
- Only the files listed in this plan. Never S8-5's (`components/admin/*`, `components/settings/*`, the top-level `components/*.tsx`).
- Every behaviour assertion stays. A test is rewritten in place only when the DOM shape it keyed on is gone; each rewrite is named in its task and in the PR body. Bug Fix Policy: a bug found gets a test first.
- `tsc -b` (channel-web includes its tests) and `pnpm lint` are clean at the end of each task. Remove imports a task leaves unused.
- **Package edits:**
  - Need the gitignored marker: `touch .ax-ds-task && git check-ignore .ax-ds-task` prints the path.
  - After a package edit run `pnpm --filter @project-ax/ui gen` (ui.css) and `pnpm --filter @project-ax/ui run build`: channel-web tests consume the built dist.
- **Commit trailer on every commit:**
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01EQRs7YDj3dHzHhA8jhhgFa`
- Never run kubectl. Never edit the root `.claude/memory/*.md` archives; write the shard only. No `Memory-Rewrite` trailer. Never push.

---

## Review Focus

Give every reviewer the directive above. The page does not have to look the same; it has to work the same.

1. **Function parity per surface:** the panel (memory, files, activity, artifacts) in both presentations, the agent loading pane, settings over a kept conversation, the memory settings list, the memory chip, "Learned in this chat", the permissions and "Granted by you" lines, a connector's approved access, the Today composer and its proposal, the sidebar chats search, the agent switcher, add-connector sign-in and the Slack card's cancel.
2. **Focus landings:** each old selector landing has a ref landing with the same fallback order: C3 (row, retry, heading, wait), C8 (outcome line or toggle; section heading or connector title), C18 (Link an app, then the heading). Nothing moves focus that did not before; nothing steals focus from where a person went.
3. **Live regions:** each one is mounted empty with its surface, stays mounted, and changes its words; one node per message (no visible line plus a twin `sr-only` region); `sequence` re-says the same words (C2, C14, C17, C18, C20).
4. **Untrusted text:** no new attribute carries it; the C10 rule holds (the structural test); the wrap is kept (`wrap="words"`, block code, the table's inherited break-anywhere); `ArtifactPreview`'s guards are untouched.
5. **Heading outline unchanged:** the outline tests in `AgentViewHeadings.test.tsx` pass as they are (`h1 Quill`, `h2 Conversation`, `h2 Files`, `h3 Files`); the loading-pane test is the one rewrite in that file (Task 3).
6. **Composites:** only the three new ones plus the kept test handle; each is justified, alone in its CustomSection, cascade-safe.
7. **Tests:** every rewrite is a DOM-shape rewrite named in the task; no behaviour assertion is deleted. Look-only assertions deleted are listed with file:line in the PR body.
8. **Package:** the aside and `Announcer` changes are backwards compatible (an untitled aside's content box adds only padding and the scroller; `Announcer` without `sequence` renders the same markup).

---

### Task 1: package — a titled aside (`title`, `meta`) [tier: integration]

security-checklist: no (layout of caller-provided strings; our own panel labels).

**Files:**
- Modify: `packages/ui/src/internal/page.tsx`, `packages/ui/src/components/WorkspacePage.tsx`, `packages/ui/src/components/WorkspacePage.stories.tsx`.
- Create: `packages/ui/src/__tests__/workspace-aside.test.tsx`, `packages/ui/src/__tests__/props-s8-3.test-d.ts`.
- Regenerate: `packages/ui/ui.css` (`gen`).

**Interfaces:**

```ts
interface AsideBase {
  label: string;
  /** A heading row at the panel's top: this title as the page's level-2 heading, `meta` beside it. The content then
   *  opens at level 3. Without it the panel draws its content only, which opens at level 2. */
  title?: string | undefined;
  /** A short fact beside `title` ("3 files"). Ignored without `title`. */
  meta?: string | undefined;
  size?: 'default' | 'wide' | undefined;
  content: ReactNode;
}
```

- [ ] **Step 0:** `touch .ax-ds-task && git check-ignore .ax-ds-task`. Expected: the path is printed.
- [ ] **Step 1: Write the failing tests** in `workspace-aside.test.tsx` (render `WorkspacePage title="Quill" body="fill"` with an `aside`; import `Section` for content headings):
  - A titled column (`label: 'Files', title: 'Files', meta: '3 files'`, content a `<Section title="Reports"><p>r</p></Section>`): inside `getByRole('complementary', { name: 'Files' })` there is a level-2 heading "Files"; `getByText('3 files').parentElement` is the heading's `parentElement`; the content heading "Reports" is level 3.
  - Titled, no `meta`: the heading's `parentElement` has exactly one child.
  - Untitled (`label: 'Files'`, content a `<Section title="report.md">…`): the only heading in the aside is "report.md", at level 2.
  - The column adds no control of its own: with text-only content, `within(aside).queryAllByRole('button')` is empty.
  - The content box is the panel's scroller (jsdom can't measure, so the class is pinned, as `page.test.tsx` pins `min-w-none`): `getByText('r').closest('.ax-overflow-y-auto')` is inside the aside.
  - A titled sheet (`label: 'Memory'`, `presentation: 'sheet'`, `onClose: vi.fn()`, `title: 'Memory'`, content `<button type="button">Fix</button>`; copy the opener harness from `page.test.tsx`'s `describe('sheet aside')`): the dialog is named "Memory panel"; it holds a level-2 heading "Memory"; focus lands on "Fix", never on Close.
  - A titled sheet whose content has no control: focus lands on the dialog itself (the heading row holds nothing focusable).
  - A titled sheet with `ownClose: true`: no Close button, and the heading row (`heading.parentElement.parentElement`) has one child; without `ownClose` it has two (the heading's row and the room left for Close).
  
  Run `pnpm --filter @project-ax/ui exec vitest run src/__tests__/workspace-aside.test.tsx`. Expected: the titled cases fail.
- [ ] **Step 2: Implement in `page.tsx`:**
  - Imports: `Heading` from `../components/Heading.js`, `Text` from `../components/Text.js`, `Inline` from `../layout/Inline.js` (no cycle: they import only `cx`, `heading-level` and their maps).
  - Add `title` and `meta` to `AsideBase` (interface above).
  - Constants:

    ```ts
    // The panel's content box, in both presentations: padded, and the panel's one scroller (the aside only clips).
    const ASIDE_CONTENT =
      'ax-flex ax-min-h-none ax-flex-1 ax-flex-col ax-gap-sm ax-overflow-y-auto ax-box-border ax-px-md ax-pb-xl';
    // A titled panel's heading row: never shrinks or scrolls, at least a touch target tall, so the sheet's Close
    // (over its right end) sits inside it.
    const ASIDE_BAND =
      'ax-flex ax-shrink-0 ax-items-center ax-justify-between ax-gap-sm ax-box-border ax-min-h-touch ax-px-lg ax-py-sm';
    // The room the sheet's Close takes at the end of a titled panel's heading row.
    const CLOSE_ROOM = 'ax-h-touch ax-w-touch ax-shrink-0';
    ```

  - The body, used by both presentations:

    ```tsx
    /** The panel's inside: an optional heading row, then the padded content box that scrolls. */
    function AsideBody({ aside, clearClose }: { aside: WorkspaceAside; clearClose: boolean }) {
      if (!aside.title) {
        return (
          <div className={cx(ASIDE_CONTENT, 'ax-pt-sm')}>
            <PageBody>{aside.content}</PageBody>
          </div>
        );
      }
      return (
        <>
          <div className={ASIDE_BAND}>
            <PageBody>
              <Inline gap="sm" align="baseline">
                <Heading>{aside.title}</Heading>
                {aside.meta ? <Text role="meta" inline>{aside.meta}</Text> : null}
              </Inline>
            </PageBody>
            {clearClose ? <span aria-hidden="true" className={CLOSE_ROOM} /> : null}
          </div>
          <div className={ASIDE_CONTENT}>
            <HeadingLevelContext.Provider value={3}>{aside.content}</HeadingLevelContext.Provider>
          </div>
        </>
      );
    }
    ```

  - Column: `<aside …><AsideBody aside={aside} clearClose={false} /></aside>` in place of `<PageBody>{aside.content}</PageBody>`.
  - Sheet: `<AsideBody aside={aside} clearClose={!aside.ownClose} />` in place of `<PageBody>{aside.content}</PageBody>`; the Title and Close stay where they are.
  - Update the `SHEET_CLOSE` comment: "A titled aside's heading row leaves that corner free; an untitled one's content must."
- [ ] **Step 3:** `WorkspacePage.tsx`: extend the `aside` doc comment: "The panel pads its content and scrolls it. With `title` it draws a heading row (the title at level 2, `meta` beside it, clear of the sheet's Close) and its content opens at level 3; without one, the content opens at level 2."
- [ ] **Step 4: Stories.** "Agent view": `aside={{ label: 'Files', title: 'Files', meta: '3 files', content: <List label="Files"><ListRow title="report.md" /><ListRow title="notes.md" /><ListRow title="plan.md" /></List> }}`. "Aside sheet": add `title: 'Memory'` and make the content `<Text role="body">Revenue is reported against the plan, not last year.</Text>`. "Wide aside" stays as it is (untitled; its `Panel` heading shows the level-2 case). Keep the `Panel` helper while "Wide aside" uses it.
- [ ] **Step 5: `props-s8-3.test-d.ts`** (follow `props-s8-4.test-d.ts`'s form, `type P<T> = Parameters<T>[0]`): a titled aside with `title`/`meta` strings compiles; `// @ts-expect-error` on `title: {} as ReactElement` and on `meta: 3`.
- [ ] **Step 6:** `pnpm --filter @project-ax/ui gen && pnpm --filter @project-ax/ui run build && pnpm --filter @project-ax/ui test`. Expected: green, including the untouched `page.test.tsx` aside tests (an untitled column's `textContent` is still exactly its content).
- [ ] **Step 7:** Commit `feat(ui): WorkspacePage aside title and meta — the panel's heading row, padding and scroller`.

### Task 2: package — `Announcer sequence` [tier: mechanical]

security-checklist: no (our own words; the test pins that words stay text).

**Files:**
- Modify: `packages/ui/src/components/Announcer.tsx`, `packages/ui/src/components/Announcer.stories.tsx`.
- Create: `packages/ui/src/__tests__/announcer-sequence.test.tsx`. Append to `packages/ui/src/__tests__/props-s8-3.test-d.ts` (create it if Task 1 hasn't).

- [ ] **Step 1: Write the failing tests** (`render`, `rerender`, `renderToStaticMarkup` from `react-dom/server`; `region = container.querySelector('[role="status"]')`):
  - Same words, new `sequence` (1 → 2): `region.firstChild` is a different node; `region.textContent` is still the words; `container.querySelector('[role="status"]')` is still `region` (the live region itself persists).
  - Same `sequence`, new words: `region.firstChild` is the same node, with the new text.
  - No `sequence`: the words change in place, as before.
  - `renderToStaticMarkup(<Announcer sequence={3}>Saved.</Announcer>)` equals the markup without `sequence`.
  - Words stay text: `<Announcer sequence={1}>{'<img src=x onerror=alert(1)>'}</Announcer>` has no `img`, and its `textContent` is the string.
- [ ] **Step 2: Implement:**

  ```tsx
  import { Fragment, type ReactElement } from 'react';
  // in AnnouncerProps:
    /**
     * Say the same words again. A new value replaces the words' text node, so a screen reader hears them again even
     * when they did not change ("Remembered again." after a second Undo). Pass the event's own counter or time, never
     * something that changes on every render. Without it, new words replace the old ones in place.
     */
    sequence?: number | string | undefined;
  // the render:
    <span role={…} aria-live={…} className="ax-sr-only">
      <Fragment key={sequence}>{children}</Fragment>
    </span>
  ```

  Add one bullet to the component's doc comment about `sequence`. The markup is unchanged (`ssr.test.tsx` must pass untouched).
- [ ] **Step 3: Story** "Said again" (`SaidAgain`): a small `SaidAgainDemo` component in the stories file (hooks live in a component, not in `render`) holding a counter, a `Text role="meta"` explaining that the region below says the same words each time the button is pressed, a secondary `Button` "Say it again", and `<Announcer sequence={count}>{count > 0 ? 'Remembered again.' : ''}</Announcer>`. The Default story is unchanged (its baselines must not move).
- [ ] **Step 4: Type test:** `sequence: 1` and `sequence: 'a'` compile; `// @ts-expect-error` on `sequence: {}`.
- [ ] **Step 5:** `pnpm --filter @project-ax/ui run build && pnpm --filter @project-ax/ui test`. Expected: green.
- [ ] **Step 6:** Commit `feat(ui): Announcer sequence — say the same words again`.

### Task 3: AgentView and AgentRail — the titled aside, the loading pane, the kept page [tier: sensitive]

security-checklist: yes (the turn error renders a provider's refusal, untrusted text; the loading region is the new-agent focus restore's target, TASK-539). Multi-file wiring too; sensitive is the higher of the two tiers.

**Depends on:** Task 1.

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentView.tsx` (`:88` import, loading pane `:1764-1792`, panel wiring `:2027-2054`, turn error `~:2142`, kept column `:2253`), `AgentRail.tsx`.
- Create: `packages/channel-web/src/composites/AgentLoadingPane.tsx`, `KeptMountedPage.tsx`, and `composites/__tests__/AgentLoadingPane.test.tsx`, `KeptMountedPage.test.tsx`.
- Tests: `components/workspace/__tests__/AgentRail.test.tsx` (`:13` import, `:950-1002`), `AgentViewHeadings.test.tsx` (`:316-345`), `AgentViewTabs.test.tsx` (one new assertion).

- [ ] **Step 1: `AgentLoadingPane`** (composite):

  ```tsx
  import { useEffect, useState } from 'react';
  import { AsyncState, defineComposite } from '@project-ax/ui';
  import { AGENT_LOADING_ATTR } from '@/lib/new-agent-return-focus';

  /** Blank this long before the skeleton shows: an agent switch remounts the view, and a placeholder that flashes
   *  past on every switch reads as a broken chat. */
  const SKELETON_AFTER_MS = 300;
  const PANE =
    'ax-flex ax-flex-1 ax-flex-col ax-items-center ax-justify-center ax-box-border ax-p-lg ' +
    'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-inset focus-visible:ax-outline-line-ring';
  const SKELETON = 'ax-w-full ax-max-w-narrow';

  export interface AgentLoadingPaneProps {
    /** The agent being loaded: the new-agent focus restore finds this pane by it (TASK-539). */
    agentId: string;
    /** Focus reached the pane. */
    onFocus: () => void;
  }

  export const AgentLoadingPane = defineComposite({
    name: 'AgentLoadingPane',
    purpose:
      "The agent view while an agent loads: a focusable region named 'Loading agent', marked with the agent's id for the new-agent focus restore, blank for 300 ms, then a skeleton.",
    render: ({ agentId, onFocus }: AgentLoadingPaneProps) => {
      const [shown, setShown] = useState(false);
      useEffect(() => {
        const t = setTimeout(() => setShown(true), SKELETON_AFTER_MS);
        return () => clearTimeout(t);
      }, []);
      return (
        <div tabIndex={-1} role="region" aria-label="Loading agent" {...{ [AGENT_LOADING_ATTR]: agentId }} onFocus={onFocus} className={PANE}>
          {shown ? (
            <div className={SKELETON}>
              <AsyncState status="loading" skeleton="lines" loadingLabel="Loading agent" />
            </div>
          ) : null}
        </div>
      );
    },
  });
  ```

  Test (fake timers): the region is named "Loading agent", `tabindex="-1"`, `data-agent-loading` is the id; focusing it calls `onFocus`; no `status` before 300 ms; after, a `status` named "Loading agent" with `aria-busy="true"`; unmounting before 300 ms leaves no pending timer (`vi.getTimerCount()` is 0).
- [ ] **Step 2: `KeptMountedPage`** (composite):

  ```tsx
  const SHOWN = 'ax-flex ax-min-h-none ax-min-w-none ax-flex-1 ax-flex-col';
  export interface KeptMountedPageProps { hidden: boolean; children: ReactNode; }
  export const KeptMountedPage = defineComposite({
    name: 'KeptMountedPage',
    purpose:
      'A page kept mounted while another page covers it: hidden from sight and from the accessibility tree, so a half-typed message, an upload and a streaming reply survive.',
    // No class while hidden: a display class would beat the hidden attribute.
    render: ({ hidden, children }: KeptMountedPageProps) => (
      <div hidden={hidden} className={hidden ? undefined : SHOWN}>{children}</div>
    ),
  });
  ```

  Test: hidden → `hidden` attribute, no `class`, the child is still in the DOM but not in the accessibility tree (`queryByRole` finds nothing); shown → the classes, no `hidden`; toggling hidden → shown keeps the same child node (kept mounted).
- [ ] **Step 3: AgentView.**
  - Loading pane: `<CustomSection reason="The new-agent focus restore finds this pane by the agent's id (TASK-539), and no package part is a focusable region that carries a data attribute."><AgentLoadingPane agentId={agentId} onFocus={() => { loadingPaneHeldFocus.current = true; }} /></CustomSection>`. Keep the comment above it, reworded: the wait is now a timer in the composite.
  - Panel wiring (`:2027-2054`):

    ```tsx
    const panelColumn: WorkspaceAside | undefined =
      shownPanel === null
        ? undefined
        : {
            label: RAIL_PANELS[shownPanel].label,
            size: wide ? 'wide' : 'default',
            // An open artifact draws its own title and close, as `bare` did.
            ...(wide ? {} : { title: RAIL_PANELS[shownPanel].label, ...(panelMeta !== null ? { meta: panelMeta } : {}) }),
            content: <CompactSurfaceContext.Provider value={true}>{panelBody}</CompactSurfaceContext.Provider>,
          };
    ```

    `panelAside` (the sheet form, `ownClose: wide`) is unchanged. The memory panel's body is `learnedBlock`: LearnedInChat's empty panel heading now takes its level from the aside (3, as its hard-coded `h3` was).

    `CompactSurfaceContext` comes from `@/lib/use-compact`. Drop `AgentRailContent` from the `./AgentRail` import. Update comments in AgentView that name `AgentRailContent`. (`settings/RememberedSitesPanel.tsx:54` names it as history, the #611 lesson; that file is S8-5's, leave it.)
  - Turn error (`~:2142`): the `<span>` around the sentence becomes `<Text wrap="words">`.
  - Kept column (`:2253`): `<CustomSection reason="The conversation stays mounted, hidden, under the settings page so a half-typed message, an upload and a streaming reply survive, and no package part takes the hidden attribute."><KeptMountedPage hidden={settingsPage !== null}>…</KeptMountedPage></CustomSection>`.
- [ ] **Step 4: AgentRail.tsx:** delete `AgentRailContent` and the imports only it used (`cn`, `CompactSurfaceContext`, `Heading`, `Inline`, `Text`, as applicable). Keep `RAIL_PANELS`, `RAIL_PANEL_IDS`, `isRailPanel`, `useGrantRevoke`.
- [ ] **Step 5: Tests.**
  - `AgentRail.test.tsx`: delete the `AgentRailContent` block (`:950-1002`) and its import (`:13`). Its assertions now live in Task 1's package test (level 2 with meta beside it, no meta, untitled, no control) and the AgentViewTabs assertion below. The "level 3 inside a Section" case has no equivalent: the aside is always inside a page.
  - `AgentViewHeadings.test.tsx:316-345` (rewrite in place; the wait moved from CSS to a timer): the region is still found synchronously; assert `within(pane).queryByRole('status')` is null at first (the first beat is blank); then `await within(pane).findByRole('status')` and keep the `aria-busy`, "Loading agent" and no-spinner assertions. If the file uses fake timers, advance 300 ms inside `act` first.
  - `AgentViewTabs.test.tsx`, in the "opens the panel as the page aside" test: after the h2 "Files" assertion, add `await within(aside).findByText(/^\d+ files?$/)` and that it shares the heading's `parentElement` (that test's root read is a 404, which AgentFiles counts as an empty list: "0 files"). This keeps the deleted AgentRailContent test's "meta beside the heading" for the real wiring.
- [ ] **Step 6:** Census: AgentView and AgentRail at 0. `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts src/composites src/components/workspace/__tests__/AgentView* src/components/workspace/__tests__/AgentRail.test.tsx src/components/workspace/__tests__/new-agent-return-focus.test.tsx`, `tsc -b`, `pnpm lint`. Expected: green.
- [ ] **Step 7:** Commit `refactor(channel-web): S8-3 agent view on the titled aside — AgentLoadingPane, KeptMountedPage`.

### Task 4: AgentActivity and `Elapsed` [tier: mechanical]

security-checklist: no.

**Depends on:** Task 3 (content opens at level 3 in the titled aside).

**Files:** `components/workspace/AgentActivity.tsx` (21 sites), `bits.tsx` (`Elapsed`, `:95-102`).

- [ ] **Step 1:** C19, exactly:
  - `AgentActivity` returns `<Stack gap="xl"><Section title="Right now"><RightNow …/></Section><ThisWeek …/></Stack>`.
  - RightNow inside its `InsetBlock` > `Stack gap="xs"`: `<Inline gap="sm"><StatusMark tone={STATE_TONE[word]} /><Text inline role="body-strong">{stateWord(word)}</Text></Inline>`; `{line?.phrase ? <Text wrap="words">{line.phrase}</Text> : null}`; when `line !== null`, `<Inline justify="between" gap="sm"><Text role="meta" inline>{counter text or ''}</Text><Text role="meta" inline><Elapsed since={line.startedAt} /></Text></Inline>`; the failure caption unchanged. Drop the empty fragment around the `InsetBlock`.
  - ThisWeek returns null as today, else `<Section title="This week"><Card><Stack gap="sm">{rows: <Stack key gap="xs"><Inline justify="between" align="baseline" gap="sm"><Text inline>{row.label}</Text><Text inline>{row.value}</Text></Inline><Text role="caption">{row.definition}</Text></Stack>}</Stack></Card></Section>`.
  - `Elapsed` returns `<>started <Timestamp value={since} /></>` (null for a bad time, as today).
  - Keep every comment, moved to the element it describes.
- [ ] **Step 2:** `SectionLabel` stays in bits.tsx until Task 6 (AgentFiles still uses it); drop it from AgentActivity's import.
- [ ] **Step 3:** Run `AgentViewHeadings`, `AgentViewTabs`, `time-everywhere.test.tsx` (Elapsed: "started 5 min ago", empty for a bad time) and any `AgentActivity` test; census; `tsc -b`; `pnpm lint`. Expected: green, AgentActivity at 0.
- [ ] **Step 4:** Commit `refactor(channel-web): S8-3 AgentActivity on Section, Inline and Text`.

### Task 5: AgentFiles [tier: sensitive]

security-checklist: yes (renders agent-written file names, paths and bodies).

**Depends on:** Task 3.

**Files:** `components/workspace/AgentFiles.tsx` (28 sites). Tests: `__tests__/AgentFiles.test.tsx` (`:614-640`, `:908`, `:989-1011`), `AgentFilesCompact.test.tsx` (header comment, `:127-129`, `:387-420`).

- [ ] **Step 1:** C12, exactly:
  - Root `<div className="flex min-h-0 flex-1">` → `<Stack gap="xl">`.
  - List pane: the `div` (with `w-[260px]`) plus its inner `Stack gap="none"` and `<SectionLabel>Files</SectionLabel>` → `<Section title="Files">` whose children are the crumbs and the error/empty/loading/list branch, unchanged and in the same order. Keep the comments (drop the 260px one; note in its place that the panel decides the width).
  - Error: drop the `<div className="px-1.5">` around the `Notice`; keep the comment above the Notice.
  - Viewer pane: the `div` with padding and `overflow-y-auto` → `<Stack gap="md">`. The compact Back `Button` goes in an `<Inline>` (a lone button in a stretch Stack stretches). Keep "THE ONLY WAY OUT" and the key comment; reword the truncation sentence (the filename now wraps on its own line, so it no longer competes with Download for width).
  - FileViewer root `<div>` → `<Stack gap="md">`, holding in order:
    1. `<Text role="code">{basename(label)}</Text>` (block code: wraps anywhere);
    2. `<Inline justify="between" gap="sm" wrap><StatusBadge tone="neutral">written by {agentName}</StatusBadge><Button …Download…/></Inline>`;
    3. `<Text role="meta" wrap="words">{label}</Text>`;
    4. `<Text role="meta" live="polite">{download.started ? DOWNLOAD_STARTED_NOTE : ''}</Text>` (replaces the always-mounted `<p role="status">`; same contract: empty and out of the way until the download starts);
    5. `{download.error !== null && <Notice tone="danger">{download.error}</Notice>}`;
    6. the `AsyncState` branches unchanged;
    7. `<Card><FileBodyView file={file} /></Card>` in place of the `max-w-[680px]` box.
  - No `title` attribute anywhere. Remove `SectionLabel` and `cn` from the imports if unused.
- [ ] **Step 2: Tests.**
  - `AgentFiles.test.tsx:614-640` (the download note): keep both assertions (a single `status`; empty after the timer). If it asserted `sr-only` while empty, assert `toBeEmptyDOMElement()` instead (the `Text live` class is `empty:ax-sr-only`).
  - `:908` (a crumb is not truncated): unchanged.
  - `:989-1011` (rewrite in place: the truncation and its `title` fallback are gone): the full filename and the full path are in the DOM as text, neither element has a `title` attribute, the filename element is `code` with `ax-break-anywhere`, the path has `ax-break-words`, and nothing carries `ax-truncate`.
  - `AgentFilesCompact.test.tsx`: fix the header comment (`w-[260px]`, two columns); `:127-129` (no "Files" heading while the viewer is open) and `:387-420` (both panes above md, now stacked) stay as they are.
- [ ] **Step 3:** Census (AgentFiles 0); the AgentFiles tests, `AgentViewHeadings` (outline unchanged), `AgentViewTabs`; `tsc -b`; `pnpm lint`.
- [ ] **Step 4:** Commit `refactor(channel-web): S8-3 AgentFiles on Section, Stack, Text and Card`.

### Task 6: the permission and grant lines; GrantLine lands by ref [tier: sensitive]

security-checklist: yes (third-party tool names, hostnames, server names and descriptions; a focus landing moves; a bug fix).

**Depends on:** Tasks 4 and 5 (`SectionLabel` has no caller left).

**Files:**
- Modify: `components/workspace/bits.tsx` (`:1-8` header, `VerdictMark :112-117`, the EffectMark comment `:216-219`, `PermissionLine :262-347`, `GrantLine :359-415`, `SectionLabel :418-438`), `ConnectorsTab.tsx` (`:186-210`, `Grants :396-499`), `ConnectorDetails.tsx` (`:183-240`).
- Delete: `composites/GrantLinesLanding.tsx`, `composites/__tests__/GrantLinesLanding.test.tsx`.
- Create: `components/workspace/__tests__/permission-lines.test.tsx`.
- Tests: `ConnectorsTab.test.tsx:151-162`, `ConnectorDetails.test.tsx:728-740` (rewrites), plus the new bug-fix test.

**Interfaces:**

```ts
export function GrantLine(props: {
  row: GrantRow;
  busy: boolean;
  onRevoke: (row: GrantRow) => void | Promise<void>;
  /** Where focus goes once a revoke has taken this line away. Read after the line is gone, so return what is on
   *  screen then: the caller's outcome sentence, its heading. */
  landOn: () => HTMLElement | null;
}): ReactElement;
```

- [ ] **Step 1: Write the failing tests.**
  - `permission-lines.test.tsx` (C10): render a mechanical `PermissionRow` (with `theirDescription` set) whose `mechanicalLabel` and `source` are long unbroken strings (e.g. `'mcp.' + 'x'.repeat(120)`) and whose `theirName` is 60 unbroken characters (the server's fence), and a `GrantLine` (`landOn={() => null}`) with a long hostname `label` and a long `grantedFor.id`. For each of those strings, take `getAllByText(new RegExp(s))` and drop matches inside a `button` (`TheirDescription`'s Popover trigger repeats the name; it is a package part). Every remaining element has no ancestor matching `.ax-flex-row` below the line's root, and its nearest `p` has `ax-break-words`. The verdict glyph is still labelled (`getByLabelText` with the verdict's label from `VERDICT`).
  - **Bug-fix test** (`ConnectorDetails.test.tsx`, beside `:728`, same harness: `toolsMock`, `vi.mocked(workspaceApi.rail)` with `[LINEAR_GRANT]`, `renderTab()`, `openDetails()`): `vi.mocked(workspaceApi.revokeGrant).mockResolvedValue({ revoked: true })` (cast like the file's other mocks); click the line's `Revoke`, then switch the rail mock to a rail with no grants, then click the dialog's `Revoke`. Expected: `await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Linear' })), { timeout: 3000 })`. Today the "Access you approved" section and its landing box unmount together and focus falls to `<body>`, so this fails before the fix. (The rail hook keeps the old rail while it re-reads, so the row leaves only when the new read lands; `focusAfterRemoval` waits for that.)
  - Run them: the bug-fix test and the structural test fail.
- [ ] **Step 2: bits.tsx.**
  - Header (`:4-7`), the stale line: "Everything here composes shadcn primitives and semantic tokens. No raw colours: …" becomes "Everything here composes `@project-ax/ui` parts. The verdict glyphs keep the legacy tone classes (`text-primary`, `text-warning`, `text-destructive`) until the package has an icon tone: "held for you" is the `warning` tone, because waiting on a human is a real third state, neither an error nor business as usual."
  - `VerdictMark`: `className={cn('inline align-middle', v.tone)}` (inline in the sentence: preflight makes an `svg` a block; `mt-[3px]` and `shrink-0` go).
  - `PermissionLine` returns:

    ```tsx
    <Stack gap="xs">
      <Text wrap="words">
        <VerdictMark verdict={row.verdict} />{' '}
        <Text inline>{frame.prefix}</Text>{' '}
        {row.described && <Text inline>{frame.clause}</Text>}
        {!row.described && row.mechanicalLabel !== null && (
          <>
            <Text inline>use </Text>
            <Text role="code" inline>{row.mechanicalLabel}</Text>
          </>
        )}
        {!row.described && row.mechanicalLabel === null && <Text inline>do something we can&apos;t put a name to</Text>}
        {frame.suffix !== null && <Text inline> — {frame.suffix}</Text>}
        {disclosedEffects(row.verdict, row.effect).map((effect) => <EffectMark key={effect} effect={effect} />)}
      </Text>
      {!row.described && (
        <Text role="caption" wrap="words">
          <AlertTriangle size={10} aria-hidden="true" className="inline align-middle" />{' '}
          <Text inline>
            {row.theirName === null
              ? "We haven't described this one."
              : `We can't tell you what this does — it comes from ${row.theirName}.`}{' '}
            {row.theirDescription !== null && (
              <TheirDescription who={row.theirName ?? 'somewhere else'} description={row.theirDescription} hold={row.verdict === 'hold'} />
            )}
          </Text>
        </Text>
      )}
      <Text role="caption" wrap="words">{row.source}</Text>
    </Stack>
    ```

    Keep every comment (the H4, effects and trust-line ones) at its element. `row.source` is not `code` (a test pins that the no-name row has no `code`).
  - The EffectMark comment: "valid inside the `<span>` that `PermissionLine`'s content sits in" becomes "valid inside the sentence's `<p>`".
  - `GrantLine` returns:

    ```tsx
    <Stack gap="xs">
      <Text wrap="words">
        <VerdictMark verdict={row.verdict} />{' '}
        <Text inline>{frame.prefix}</Text> {row.action}{' '}
        <Text role="code" inline>{row.label}</Text>
        {frame.suffix !== null && <Text inline> — {frame.suffix}</Text>}
        {row.grantedFor !== null && (
          <Text role="caption" inline>
            {' '}· for the {row.grantedFor.id}{' '}
            {row.grantedFor.kind === 'skill' ? 'skill' : 'connection'}
          </Text>
        )}
        {row.grantedAt !== null && (
          <>
            {' '}
            <Text role="caption" inline><Timestamp value={row.grantedAt} /></Text>
          </>
        )}
      </Text>
      {row.revocable && (
        <Inline justify="end">
          <AxButton intent="quiet" size="sm" disabled={busy} onClick={() => setAsking(true)}>Revoke</AxButton>
          <ConfirmAction
            open={asking}
            onOpenChange={setAsking}
            title="Revoke this permission?"
            description="New conversations won’t have it. Anything already running may still have it until it finishes."
            confirmLabel="Revoke"
            onConfirm={async () => {
              await onRevoke(row);
              focusAfterRemoval(landOn);
            }}
          />
        </Inline>
      )}
    </Stack>
    ```

  - Delete `SectionLabel`. Add `Inline` to the package import if missing.
- [ ] **Step 3: ConnectorsTab.**
  - In the component that renders the "Granted by you" `Disclosure`: `const grantsToggle = useRef<HTMLButtonElement>(null);`, pass `summaryRef={grantsToggle}` and `fallback={grantsToggle}` to `Grants`.
  - `Grants` gains `fallback: RefObject<HTMLElement | null>`. At its top, before the early returns: `const noticeLine = useRef<HTMLElement>(null); const landOn = () => noticeLine.current ?? fallback.current;`.
  - Its final return: drop `CustomSection` and `GrantLinesLanding`; return the `Stack gap="xs"` directly; each `GrantLine` gets `landOn={landOn}`; the notice becomes `<Text role="meta" landing ref={noticeLine}>{notice}</Text>`.
- [ ] **Step 4: ConnectorDetails.**
  - `const detailsTitle = useRef<HTMLHeadingElement>(null); const grantsTitle = useRef<HTMLHeadingElement>(null); const grantLanding = () => grantsTitle.current ?? detailsTitle.current;` (if the details `Section` already has a `titleRef`, reuse it).
  - `<Section title={row.name} action={menu} titleRef={detailsTitle}>`; `<Section title="Access you approved" titleRef={grantsTitle}>` whose child is the `Stack gap="xs"` (no `CustomSection`, no `GrantLinesLanding`); each `GrantLine` gets `landOn={grantLanding}`.
- [ ] **Step 5: Tests.**
  - `ConnectorsTab.test.tsx:151-162` (rewrite in place: the box is gone, the landing is the outcome sentence). Same setup (`[siteGrant()]`, open "Granted by you"); `vi.mocked(workspaceApi.revokeGrant).mockResolvedValue({ revoked: true })`; click `Revoke`, switch `railMock` to a rail with no grants, click the dialog's `Revoke`; then `await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^Revoked\./), { timeout: 3000 })`. Rename it "a revoke lands on what happened". Follow `AgentApps.test.tsx:494-519` for the shape.
  - `ConnectorDetails.test.tsx:728-740` (rewrite in place): keep the region and h4 assertions and that `Revoke` is inside the region; drop the `[data-return-focus]` lookup. Then, with two grants (`LINEAR_GRANT` and a copy with its own `source`, `label` and `ref`), revoke one the same way (the rail mock switched to the other alone): focus lands on the h4 "Access you approved".
  - The bug-fix test from Step 1 now passes.
  - Delete `GrantLinesLanding.tsx` and its test; `grep -rn GrantLinesLanding packages/` is empty except docs (Task 15).
  - Every `AgentRail.test.tsx` permission and grant test passes unchanged (`/Can never delete anything — on its own/`, `/Can use.*mcp\.linear\.create_issue/s`, `/Can do something we can't put a name to/`, `/We haven't described this one/`, `findByText('mcp.linear.create_issue')`, `findByText(/rule:mystery/)`, no `code` on the no-name row, the marks' order at `:818-824`, "Granted by you" `:1004-1100`).
- [ ] **Step 6:** Census (bits, ConnectorsTab, ConnectorDetails at 0); `tsc -b`; `pnpm lint`.
- [ ] **Step 7:** Commit `fix(channel-web): S8-3 grant and permission lines on Text — revoking the last approved access lands on the connector's title, not <body>; GrantLinesLanding retired`.

### Task 7: memory focus by ref [tier: sensitive]

security-checklist: yes (model-written memory statements; focus landings move).

**Depends on:** Task 2.

**Files:**
- Modify: `components/workspace/MemoryCorrection.tsx`, `MemoryUsedChip.tsx`, `LearnedInChat.tsx` (`LearnedLine`, the hook call, the dialogs), `FactsMemory.tsx` (`statement()`, `RowValue`, `MemoriesManager`'s root, the hook call, the dialogs), `lib/consent-focus.ts`, `composites/MemoryUsedScope.tsx`.
- Create: `composites/__tests__/MemoryUsedScope.test.tsx`.
- Tests: `FactsMemory.test.tsx` (`:541-551`, `:704`, `:717`, `:1002`, `:1044`, `:1096`, `:1107`), `LearnedInChat.test.tsx` (`:58`, `:823`, `:837`, `:890`, `:894-912`), `MemoryUsedChip.test.tsx` (`:32`, `:119`, `:341`, `:355`, `:387-408`), `memory-copy.test.tsx` (`:52`).

**Interfaces:**

```ts
export interface MemoryLandings {
  /** The receipt's Notice: whether the receipt holds focus, and where the retry button is. */
  receipt: RefObject<HTMLDivElement | null>;
  /** The "Forgotten" / "Updated." line a save lands on (TASK-644). */
  outcomeLine: RefObject<HTMLElement | null>;
}
useMemoryReceipt(agentId, onChanged, options?: {
  onFixUndone?: (fix: MemoryFix) => void;
  heading?: RefObject<HTMLElement | null>; // `scope` is gone
}): { receipt; now; forgotten; updated; undo; undoFix; element; announcer;
      landings: MemoryLandings; rowRef: (id: string) => RefCallback<HTMLElement> };
MemoryFixDialog / MemoryForgetDialog: `outcomeScope?` → `outcomeLine?: RefObject<HTMLElement | null>`.
MemoryReceipt: new required prop `landings: MemoryLandings`.
```

- [ ] **Step 1: MemoryCorrection, the hook.** Keep `Landing`, `rowsAfterExpiry`, `isUndoFailed`, `landAfterUndo`, the clock and the expiry effect, and the landing order. Replace only the lookups:

  ```ts
  const receiptBox = useRef<HTMLDivElement | null>(null);
  const outcomeLine = useRef<HTMLElement | null>(null);
  const landings = useMemo<MemoryLandings>(() => ({ receipt: receiptBox, outcomeLine }), []);

  // The rows drawn now, by id: each row's words register through `rowRef(id)`. One id can be drawn twice (the
  // memory chip keys its rows by index for that), so each id holds a set. A re-read row that arrives while focus
  // waits on the heading takes focus as it attaches.
  const rows = useRef(new Map<string, Set<HTMLElement>>());
  const rowRefs = useRef(new Map<string, RefCallback<HTMLElement>>());
  const waiting = useRef<{ ids: readonly string[]; heading: HTMLElement; until: number } | null>(null);
  const rowRef = useCallback((id: string): RefCallback<HTMLElement> => {
    let ref = rowRefs.current.get(id);
    if (ref === undefined) {
      ref = (el: HTMLElement | null) => {
        // React 19 calls the returned cleanup on detach, not the ref with null; `undefined` keeps noImplicitReturns happy.
        if (el === null) return undefined;
        let drawn = rows.current.get(id);
        if (drawn === undefined) rows.current.set(id, (drawn = new Set()));
        drawn.add(el);
        const w = waiting.current;
        if (w !== null && w.ids.includes(id)) {
          waiting.current = null;
          // Only if the person is still waiting on the heading, never from wherever they have gone since.
          if (Date.now() <= w.until && document.activeElement === w.heading) takeResolutionFocus(el);
        }
        return () => {
          drawn.delete(el);
          if (drawn.size === 0 && rows.current.get(id) === drawn) rows.current.delete(id);
        };
      };
      rowRefs.current.set(id, ref);
    }
    return ref;
  }, []);
  // Module level, beside `rowsAfterExpiry`. The first drawn copy in document order, as `querySelector` found it:
  // function firstDrawn(drawn: ReadonlyMap<string, ReadonlySet<HTMLElement>>, ids: readonly string[]): HTMLElement | null {
  //   for (const id of ids) {
  //     const live = [...(drawn.get(id) ?? [])].filter((el) => el.isConnected);
  //     if (live.length > 0)
  //       return live.reduce((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING ? b : a));
  //   }
  //   return null;
  // }
  const holdsFocus = useCallback((): boolean => {
    const active = document.activeElement;
    return active instanceof HTMLElement && (receiptBox.current?.contains(active) ?? false);
  }, []);

  useLayoutEffect(() => {
    const plan = landing.current;
    landing.current = null;
    if (plan === null) return;
    waiting.current = null;
    const row = firstDrawn(rows.current, plan.rows);
    if (row !== null) { takeResolutionFocus(row); return; }
    if (plan.retry) {
      // The failure Notice's one button: its action, "Try again".
      const retry = receiptBox.current?.querySelector<HTMLElement>('button') ?? null;
      if (retry !== null) { takeResolutionFocus(retry); return; }
    }
    const heading = headingRef?.current ?? null;
    takeResolutionFocus(heading);
    if (!plan.wait || heading === null || plan.rows.length === 0) return;
    waiting.current = { ids: plan.rows, heading, until: Date.now() + LAND_WAIT_MS };
  }, [receipt, headingRef]);
  useEffect(() => () => { waiting.current = null; }, []);
  ```

  - Keep the TASK-651 comment block, reworded for refs (no MutationObserver, no scope).
  - `announcer`: `<Announcer sequence={said !== null && receipt !== null && 'since' in receipt ? receipt.since : undefined}>{said ?? ''}</Announcer>` (keep the "WHAT IS SAID OUT LOUD" comment; "keyed by the receipt's clock" becomes "`sequence` is the receipt's clock").
  - `element` passes `landings={landings}`. Return `landings` and `rowRef` too.
  - `useLandOnOutcome(outcomeLine: RefObject<HTMLElement | null> | undefined)`: `landNow` focuses `outcomeLine?.current` when it `isConnected`, and steps aside when it is empty, as before. In its doc comment, "nothing matched in `scope`" becomes "the ref is empty", and the `scope` paragraph becomes "`outcomeLine` is the receipt's outcome line; a surface draws at most one receipt at a time." The two dialogs take `outcomeLine` (doc: "The receipt's outcome line, `useMemoryReceipt().landings.outcomeLine`: focus lands there once a save closes the dialog (TASK-644).").
  - Delete `OUTCOME_ATTR`, `RECEIPT_ATTR`, `RETRY_ATTR`, `MEMORY_ROW_ATTR`, `MEMORY_HEADING_ATTR`, `memoryRowLanding`, `memoryHeadingLanding`, `findRow`, the `scope` option, and the `cn` and `RESOLUTION_FOCUS_RING` imports.
- [ ] **Step 2: `MemoryReceipt`.** No `section` wrappers: each shape is one `Notice ref={landings.receipt}`. The success Notice's child is the plain string. The info shape:

  ```tsx
  <Notice ref={landings.receipt} tone="info" announce={false}>
    <Inline gap="sm" align="center" wrap>
      <Text inline landing ref={landings.outcomeLine}>
        {receipt.kind === 'forgotten' ? MEMORY_FORGOTTEN : MEMORY_UPDATED}
      </Text>
      {offer && <Text inline role="meta" spoken="">·</Text>}
      {offer && (/* the Undo Button, unchanged */)}
    </Inline>
  </Notice>
  ```

  Keep the TASK-644/651 comments.
- [ ] **Step 3: `lib/consent-focus.ts`:** delete `RESOLUTION_FOCUS_RING`; in the header comment, "and `RESOLUTION_FOCUS_RING` below is what makes the landing visible" becomes "and the package's landing ring (`Text landing`) is what makes the landing visible".
- [ ] **Step 4: The callers.**
  - **MemoryUsedChip:** the hook gets `{ onFixUndone: undoFix, heading: headingRef }`; delete `rootRef`; each row's `ListRow` gets `titleRef={receipt.rowRef(row.id)}` and `meta={memoryUsedDetail(row, formatTimestamp(row.when) ?? '')}` (the string, no span); `MemoryReceipt` gets `landings={receipt.landings}`; `MemoryFixDialog` gets `outcomeLine={receipt.landings.outcomeLine}`. `<CustomSection reason="The memory chip's tests find its announcer, disclosure and receipt inside one box by a test id, and no package part carries a test id."><MemoryUsedScope>`.
  - **MemoryUsedScope:** `{ children }` only, `<div data-testid="workspace-memory-used">{children}</div>`; purpose: "The memory chip's test handle: one box around its announcer, disclosure and receipt that tests find by a test id. It draws nothing." Rewrite its header comment to match: the focus chain it described now runs on refs (`useMemoryReceipt`'s landings), and the box stays only so tests can find the chip. Test (AccessNoticeScope's form): the test id, it contains the child, no `class` attribute.
  - **LearnedInChat:** the hook keeps `heading: titleRef` and drops `scope`; `rootRef` stays (IntersectionObserver, region). `LearnedLine` gains `titleRef?: Ref<HTMLElement>` passed to its `ListRow` (move the "where focus lands after an Undo" comment there). Its `meta` drops the `role="group"` landing span and becomes a fragment with every condition kept: the source `Button` unchanged (its callback ref and its existing `aria-label` stay as they are); `<span aria-hidden="true"> · </span>` → `<Text inline role="meta" spoken="">{' · '}</Text>`; `<span><Timestamp … /></span>` → `<Timestamp … />`; `<span> {note}</span>` → `<>{' '}{note}</>`. Rows get `titleRef={receipt.rowRef(row.id)}`; both `MemoryReceipt`s get `landings={receipt.landings}`; both dialogs get `outcomeLine={receipt.landings.outcomeLine}`.
  - **FactsMemory:** `const titleRef = useRef<HTMLHeadingElement>(null);`; the hook gets `{ ...(shared ? { onFixUndone: shared.undoFix } : {}), heading: titleRef }`; delete `rootRef` (the root `div` stays until Task 8, without the ref); both dialogs get `outcomeLine={receipt.landings.outcomeLine}`; pass `titleRef` and `rowRef={receipt.rowRef}` to `MemoriesManager`. In `MemoriesManager`: its root `<section {...memoryHeadingLanding} role="region" aria-label="Memories" …>` → `<Section title="Memories" titleRef={titleRef}>` with the same children; `statement()` (C6):

    ```tsx
    function statement(row: FactMemoryStatement) {
      const current = isCurrent(row);
      return (
        <Stack gap="xs">
          {/* No `wrap`: the table's grow column wraps anywhere, inherited. */}
          <Text {...(current ? { landing: true, ref: rowRef(row.id) } : {})}>
            <Text role="meta" inline>{`${memorySubjectText(row)} — ${memorySlotText(row)}:`}</Text>{' '}
            {row.closure === 'retracted' ? <s>{row.value}</s> : <Text inline>{row.value}</Text>}
          </Text>
          {!current && state.status === 'ready' && <ClosureNote row={row} page={state.data} />}
        </Stack>
      );
    }
    ```

    Delete `RowValue`; move its comment to the `<s>` ("A memory fixed with 'It was never right' reads struck through: it was a mistake, not something that used to be true. The Retracted badge beside it is what a screen reader hears.").
- [ ] **Step 5: Test re-pins** (C21; each is a DOM-shape rewrite):
  - `VISIBLE` at `LearnedInChat.test.tsx:58`, `MemoryUsedChip.test.tsx:32`, `memory-copy.test.tsx:52` → `{ ignore: 'script, style, .ax-sr-only' }`.
  - `[data-memory-said]` (`LearnedInChat.test.tsx:894-912`, `MemoryUsedChip.test.tsx:387-408`): before the action, take the receipt's announcer as the one `status` with the `ax-sr-only` class inside the surface: `within(screen.getByRole('region', { name: LEARNED_TITLE })).getAllByRole('status').filter((el) => el.classList.contains('ax-sr-only'))` for LearnedInChat, `within(screen.getByTestId('workspace-memory-used'))…` for the chip. Expect exactly one. (The Disclosure's `Text live` note carries `empty:ax-sr-only`, a different class token, so it is not matched; `LearnedAnnouncer` sits outside the region.) Run the same assertions on it: '' first, then the words. The "visible copy" filter `n.closest('[data-memory-said]') === null` becomes `!said.contains(n)`; the "outcome is in no live region" assertion (`:901`) stays as it is.
  - `.closest('[data-memory-row]')` at `FactsMemory.test.tsx:704`, `:717`, `:1002` → `.closest('[tabindex="-1"]')` (the same text: "You — lives in: Boston").
  - `getByRole('group', { name: … })` at `LearnedInChat.test.tsx:823`, `:837`, `:890` and `MemoryUsedChip.test.tsx:119`, `:341`, `:355` → `getByText(statement)` (the row's title, which focus now lands on).
  - FactsMemory's region focus at `:1044`, `:1096`, `:1107` → `getByRole('heading', { name: 'Memories' })`; `:246` (the region named "Memories") stays.
  - Line-through at `:541-551` → `expect(seattle.tagName).toBe('S')`; `expect(boston.closest('s')).toBeNull()`; the same for Denver.
- [ ] **Step 6:** Run all memory tests (`FactsMemory`, `LearnedInChat`, `MemoryUsedChip`, `memory-copy`, `AgentViewLearned`, `AgentConversationMemoryUsed`), the composites, census, `tsc -b`, `pnpm lint`. Expected: green; MemoryCorrection and MemoryUsedChip at 0; LearnedInChat's `:519`/`:535`/`:537`/`:542` and FactsMemory's `:119`/`:323-325`/`:346` sites gone.
- [ ] **Step 7:** Commit `refactor(channel-web): S8-3 memory landings by ref — Notice, Text landing, ListRow titleRef; Announcer sequence for the receipt`.

### Task 8: the memory surfaces' markup [tier: sensitive]

security-checklist: yes (model-written memory statements).

**Depends on:** Task 7.

**Files:**
- Modify: `components/workspace/FactsMemory.tsx` (root, receipt, `NotedDate`, the compact list), `LearnedInChat.tsx` (empty panel `:204-217`, `note` `:238`, extracting `:394-400`, `LearnedAnnouncer` `:586-592`), `scripts/check-agent-memory-layout.mjs`.
- Create: `composites/PinnedReceipt.tsx`, `composites/__tests__/PinnedReceipt.test.tsx`.
- Tests: `FactsMemory.test.tsx:1159-1168`; `LearnedInChat.test.tsx:469-488`; `AgentViewLearned.test.tsx:290`; one new touch test.

- [ ] **Step 1: `PinnedReceipt`:** `{ children }` → `<div className="ax-sticky ax-bottom-none">{children}</div>`; purpose: "A receipt pinned to the bottom of a scrolling list while the list is on screen, so its Undo stays in reach." It is the root's last child before the (portalled) dialogs, so it paints over the list without a z-index. Test: the classes, and it contains its child.
- [ ] **Step 2: FactsMemory.**
  - Root `<div …>` → `<Stack gap="xl">`.
  - `{receipt.element !== null && <CustomSection reason="The memory Undo receipt stays in view at the bottom of the scrolling list, and no package part is sticky."><PinnedReceipt>{receipt.element}</PinnedReceipt></CustomSection>}`.
  - `NotedDate`: `return 'Unknown date'` (a string) for the unknown case.
  - Compact (C6): the `<ul aria-label="Memories">` of cards becomes:

    ```tsx
    <List label="Memories">
      {rows.map((row) => (
        <ListRow
          key={row.id}
          title={`${memorySubjectText(row)} — ${memorySlotText(row)}: ${row.value}`}
          {...(isCurrent(row)
            ? { titleRef: rowRef(row.id), trailing: <MemoryActions row={row} onFix={onFix} onForget={onForget} /> }
            : {})}
          meta={<>Noted <NotedDate when={row.when} /></>}
          below={
            <Stack gap="xs">
              <RowBadges row={row} />
              {!isCurrent(row) && state.status === 'ready' && <ClosureNote row={row} page={state.data} />}
            </Stack>
          }
        />
      ))}
    </List>
    ```

  - Test `:1159-1168` (rewrite in place: the value is no longer its own element in compact): rename to "renders mobile memories as a list of rows with the same correction menu"; `findByText('Boston')` → `findByText('You — lives in: Boston')` (adjust to the fixture's subject and slot); the rest unchanged. The compact cases of `:81`, `:93`, `:117-134` and `:197-214` pass unchanged (`RowBadges` keeps its own markup).
- [ ] **Step 3: LearnedInChat.**
  - Empty panel: `<Section title={LEARNED_TITLE}><Text role="meta">{LEARNED_NOTHING_NEW}</Text>{onSeeAll && (<Inline gap="none" justify="end">…See all…</Inline>)}</Section>`.
  - `note={<Text role="meta" live="polite">{summary ?? ''}</Text>}` (always mounted: the package's rule for a live line; empty takes no room).
  - Extracting: `{extracting && <Text role="meta" working>{LEARNED_EXTRACTING}</Text>}` (the dot and its `Inline` go; keep the "No progress bar and no ETA" comment).
  - `LearnedAnnouncer`: `<Announcer sequence={announcement?.seq}>{announcement?.text ?? ''}</Announcer>`; keep its comment, reworded for `sequence`.
  - Tests (rewrites in place; the `data-learned-announcer` attribute and the keyed span are gone):
    - `LearnedInChat.test.tsx:469-480`: `const learned = screen.getByRole('region', { name: LEARNED_TITLE }); const region = screen.getAllByRole('status').filter((el) => el.classList.contains('ax-sr-only') && !learned.contains(el))`, exactly one, captured before the batch; the role, `aria-live="polite"`, the empty start and the announcement assertions stay.
    - `AgentViewLearned.test.tsx:290`: `await waitFor(() => expect(screen.getByText(learnedAnnouncement(2), { selector: '.ax-sr-only[role="status"]' })).toBeTruthy())`.
    - `:483-488` (the same words twice are said twice): render `<LearnedAnnouncer announcement={{ text: 'Learned 1.', seq: 1 }} />`, take `region = screen.getByRole('status')` and `first = region.firstChild`, rerender with `seq: 2`, then `expect(region.firstChild).not.toBe(first)` and `expect(region).toHaveTextContent('Learned 1.')`. (`getByText` now finds the region itself, which persists, so the old `not.toBe` would fail for the wrong reason.)
    - If a test pinned the pulsing dot, delete that look-only assertion and list it for the PR body.
  - Touch test (new, in `LearnedInChat.test.tsx`): Fix, Forget and the source button in a learned row each have `ax-min-h-touch` in their class list (they are package Buttons; S8-walk measures the real size).
- [ ] **Step 4: `scripts/check-agent-memory-layout.mjs`:** delete from `if (width < 768) {` through the `rail-${width}.png` screenshot line; the header comment becomes "Real-browser regression for responsive Memory settings."; the final log "`${width}px: Memory manager passes`".
- [ ] **Step 5:** Run the memory tests and the composites tests; `node --check scripts/check-agent-memory-layout.mjs`; `pnpm test:scripts`; census (FactsMemory and LearnedInChat at 0); `tsc -b`; `pnpm lint`.
- [ ] **Step 6:** Commit `refactor(channel-web): S8-3 memory surfaces on Section, List and Text live — PinnedReceipt`.

### Task 9: HomeComposer [tier: sensitive]

security-checklist: yes (the router's reasoning is model output).

**Files:** `components/workspace/HomeComposer.tsx` (25 sites). Tests: `__tests__/HomeComposer.test.tsx` (`saysOnceVisibly`, `:183-191`).

- [ ] **Step 1:** C14, exactly:
  - The fragment root → `<Stack gap="sm">`; the error `Notice` without its `div`.
  - The proposal:

    ```tsx
    <Card>
      <Stack gap="sm">
        <Text wrap="words">
          <Zap size={13} aria-hidden="true" className="inline align-middle text-primary" />{' '}
          {proposal.confident ? (
            <>
              Auto picked <Text inline role="body-strong">{proposal.agentName}</Text>{' '}
              <Text inline role="meta">— {proposal.why}.</Text>
            </>
          ) : (
            <>
              Auto is not sure — <Text inline role="meta">{proposal.why}.</Text>{' '}
              Best guess is <Text inline role="body-strong">{proposal.agentName}</Text>.
            </>
          )}
        </Text>
        <Inline gap="xs" wrap>
          {/* Send to X, Someone else (Menu), Cancel: unchanged, comments kept */}
        </Inline>
      </Stack>
    </Card>
    ```

  - Attachments: `<Inline gap="sm" wrap>`.
  - The held-send reason: delete the conditional `div` and the `sr-only` span; one `<Text role="meta" live="polite">{blocked ?? ''}</Text>` in their place. Keep the "REAL DOM TEXT" comment and add: "One node: the line people see is the region a screen reader hears."
  - The lone agent: `<Inline gap="xs"><Avatar name={sole.name} size="xs" /><Text inline role="body-strong">{sole.name}</Text></Inline>`; the comment's "A `<span>`" becomes "A label".
- [ ] **Step 2: Test** (rewrite in place; the twin region is gone): `saysOnceVisibly` asserts `getAllByText(sentence)` has length 1, that node has `role="status"`, and its class list does not contain `ax-sr-only`. Update its doc comment. Its three callers (`:539`, `:587`, `:628`) and the `/Auto picked/` and `/Auto is not sure/` tests pass unchanged. `ChatWidth.test.tsx:119-120` (no `max-w-`/`px-` class between the composer and the column) passes.
- [ ] **Step 3:** Census (HomeComposer 0); HomeComposer, ChatWidth and `WorkspaceShell` tests; `tsc -b`; `pnpm lint`.
- [ ] **Step 4:** Commit `refactor(channel-web): S8-3 HomeComposer on Card, Stack, Inline and Text live`.

### Task 10: the artifact viewer, preview and list [tier: sensitive]

security-checklist: yes (agent-made artifacts, the sandboxed preview).

**Depends on:** Task 3 (the aside's content box is the flex column the preview fills).

**Files:** `components/workspace/ArtifactViewer.tsx` (20), `ArtifactPreview.tsx` (2), `AgentArtifacts.tsx` (5).

- [ ] **Step 1:** C13, exactly:
  - Not ready: `<Stack gap="sm"><Inline justify="between" gap="sm">{back}{close}</Inline><AsyncState …unchanged /></Stack>`.
  - Ready, a fragment:

    ```tsx
    <>
      <Inline justify="between" gap="xs">
        {back}
        <Inline gap="xs">
          {/* Download, Copy link, ArtifactOwnerMenu: unchanged */}
          {close}
        </Inline>
      </Inline>
      <Stack gap="none">
        <Heading>{artifact.title}</Heading>
        <Text role="meta" wrap="words">{artifactTypeLine(artifact)}</Text>
      </Stack>
      {picked !== null && shownVersion !== undefined && (
        <InsetBlock>
          <Inline justify="between" gap="sm" wrap>
            <Text role="meta">Viewing {versionLabel(shownVersion)}</Text>
            <Inline gap="xs">{/* Back to latest, Restore this version: unchanged */}</Inline>
          </Inline>
        </InsetBlock>
      )}
      <ArtifactPreview key={version} … />
      <ShareLinkDialog … />
    </>
    ```

  - ArtifactPreview `DownloadOnly` returns the `EmptyState` alone. Touch nothing else in that file; never write the strings `allow-same-origin` or `<iframe` there, even in a comment.
  - AgentArtifacts: `<Stack gap="sm"><Inline justify="between" gap="sm">{count Text}{Download all}</Inline>{note !== null && <Notice …>{note}</Notice>}<List …>…</List></Stack>`.
- [ ] **Step 2:** Run the artifact tests (`AgentViewTabs`: the "Artifacts" h2 and the level-2 "Deal tracker" heading when an artifact is open), `pnpm test:scripts` (the frame-strings drift test), census (all three at 0), `tsc -b`, `pnpm lint`.
- [ ] **Step 3:** Commit `refactor(channel-web): S8-3 artifact viewer, preview and list on package parts`.

### Task 11: AgentApps and AgentInstructions [tier: mechanical]

security-checklist: no.

**Files:** `components/workspace/AgentApps.tsx` (3), `AgentInstructions.tsx` (3).

- [ ] **Step 1:** AgentApps (C18): root `<div className="flex flex-col gap-6">` → `<Stack gap="xl">`; `const linkButton = useRef<HTMLButtonElement>(null);`; the `action` is the `AxButton` itself with `ref={linkButton}` (the `data-return-focus` span goes); `:143` becomes `focusAfterRemoval(() => linkButton.current, () => linkedTitle.current)`.
- [ ] **Step 2:** AgentInstructions: the root `div` returns its one child directly (the `RulesEditor`/`RulesWithoutEditor` ternary); `RulesWithoutEditor` returns its `Notice` (no `section`).
- [ ] **Step 3:** `AgentApps.test.tsx` passes unchanged, including `:494-519` (focus parks on "Link an app", else on the heading); AgentInstructions tests; census; `tsc -b`; `pnpm lint`.
- [ ] **Step 4:** Commit `refactor(channel-web): S8-3 AgentApps and AgentInstructions — the unlink landing by ref`.

### Task 12: SidebarChats and AgentSwitcher [tier: mechanical]

security-checklist: no (chat titles stay text).

**Files:** `components/workspace/SidebarChats.tsx` (3), `AgentSwitcher.tsx` (2).

- [ ] **Step 1:** SidebarChats (C18): before the list, an always-mounted `<Text role="meta" live="polite">{chats !== null && filtering && shown.length === 0 ? `No chat titles match “${query.trim()}”.` : ''}</Text>`; then `{chats !== null && !(filtering && shown.length === 0) && <NavSection …>…</NavSection>}`. Keep the "In the list's place" comment.
- [ ] **Step 2:** AgentSwitcher: `<Stack gap="none" align={collapsed ? 'center' : 'stretch'}><Inline gap="xs">{CustomSection + SidebarMenu}{the ⋯ Menu}</Inline></Stack>` in place of the `div`; drop `cn` if unused.
- [ ] **Step 3:** `SidebarChats.test.tsx:147` (the one `status` reads "No chat titles match “zebra”.") passes; `TaskEditorPage.test.tsx` (filters its `status` nodes by words) passes; the AgentSwitcher tests pass; census; `tsc -b`; `pnpm lint`.
- [ ] **Step 4:** Commit `refactor(channel-web): S8-3 SidebarChats and AgentSwitcher on Text live, Stack and Inline`.

### Task 13: "Waiting for sign-in" and "Cancelling…" as one `Text live` each [tier: mechanical]

security-checklist: no (the connector name is ours; the live words stay one text node).

**Files:** `components/workspace/AddConnector.tsx` (`AvailableRow`, `~:520-531`), `AgentSlackBot.tsx` (`Cancelling`, `:205-224`). Tests: `AddConnector.test.tsx:284-293`.

- [ ] **Step 1:** AddConnector (C17): `meta={<Text inline role="meta" live="polite" {...(pending ? { spoken: `Waiting for sign-in to ${connector.name}` } : {})}>{pending ? 'Waiting for sign-in' : ''}</Text>}` on every row (always mounted); delete the `Announcer` from `below` (keep the import: the empty-search `Announcer` at `:362` still uses it).
- [ ] **Step 2:** AgentSlackBot:

  ```tsx
  /**
   * A cancel on its way: a quiet status line, mounted with the card, empty, and given its words when the cancel
   * starts (a live region that mounts holding words isn't reliably announced). One node: the line people see is the
   * line a screen reader hears.
   */
  function Cancelling({ active }: { active: boolean }) {
    return (
      <Text role="meta" live="polite" working={active}>
        {active ? AGENT_SLACK_CARD_COPY.cancelling : ''}
      </Text>
    );
  }
  ```

  Drop `Announcer` from its import if nothing else there uses it.
- [ ] **Step 3: Tests.** `AddConnector.test.tsx:284-293` (rewrite in place; the spoken words now share the row's one region): `before = within(row('Notion')).getAllByRole('status')` all empty; after Add, `const region = within(row('Notion')).getByRole('status')`, `expect(before).toContain(region)`, `expect(region).toHaveTextContent('Waiting for sign-in to Notion')`. `:275`, `:321`, `:332`, `:337` (`getByText('Waiting for sign-in')`) pass unchanged. `AgentSlackBot.test.tsx` `:649-680`, `:790-874` and `:1110` pass unchanged (one `status` in each state, as before).
- [ ] **Step 4:** Census (both still 0); `tsc -b`; `pnpm lint`.
- [ ] **Step 5:** Commit `refactor(channel-web): S8-3 Waiting for sign-in and Cancelling as one Text live each`.

### Task 14: census, prune, baselines and the layout smoke [tier: mechanical]

security-checklist: no.

**Depends on:** Tasks 1–13.

- [ ] **Step 1:** The census command over all twenty-one files. Expected: `{} 0`.
- [ ] **Step 2:** `pnpm lint:ui:prune`, then:

  ```bash
  node -e "const s=require('./eslint-suppressions.json');const w='packages/channel-web/src/components/workspace/';const want=['bits','AgentFiles','HomeComposer','AgentActivity','ArtifactViewer','FactsMemory','LearnedInChat','AgentView','MemoryCorrection','AgentRail','AgentArtifacts','AgentApps','AgentInstructions','SidebarChats','AgentSwitcher','ArtifactPreview','MemoryUsedChip'].map(f=>w+f+'.tsx');console.log(want.filter(k=>k in s))"
  ```

  Expected: `[]`.
- [ ] **Step 3:** `node scripts/ui-suppressions-ratchet.mjs origin/main` and `pnpm lint`. Expected: ok; each rule's total falls by this PR's count (80/98/28 unless `main` moved).
- [ ] **Step 4: Baselines.** `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update` (about 45 minutes). Expected: every story passes axe; `git status packages/ui/stories-test/__screenshots__` shows exactly the six changed WorkspacePage PNGs and the two new Announcer "said again" PNGs. Any other moved baseline needs a stated reason or a fix; `components-announcer--default-*` must not move.
- [ ] **Step 5: Layout smoke** (optional; needs a local web preview and Chrome): `scripts/check-agent-memory-layout.mjs` (Memory settings at 390/768/1440) and `scripts/check-workspace-composer-layout.mjs` (the draft survives settings: KeptMountedPage), as their headers show. Record "passed" or "not run" for the PR body.
- [ ] **Step 6:** Commit `test(ui): S8-3 story baselines`; if Step 2 pruned anything, commit it separately: `chore(channel-web): S8-3 suppressions pruned`.

### Task 15: docs and the decisions shard [tier: mechanical]

security-checklist: no.

**Files:**
- Modify: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md` (S8 row, `:55`), `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (`:235`, `:424`), `DESIGN.md:149`.
- Create: `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-3-agent-pages.md` (a copy of this plan).
- Create: `.claude/memory/decisions/2026-12-16-S8-3.md` (`mkdir -p .claude/memory/decisions` first; never a root archive). Don't name a shell variable `path`.

These lines are shared with S8-5: edit by exact substring, never by rewriting the line.

- [ ] **Step 1: Roadmap.** Before ` | S6b, S7b |` (after S8-4's "…an S8-walk row for the connection badge at 390px." or after S8-5's text if it landed first), append:

  > **S8-3 built** (plan `2026-12-15-project-ax-ui-s8-3-agent-pages.md`): the agent pages (`bits`, `AgentFiles`, `HomeComposer`, `AgentActivity`, `ArtifactViewer`, `FactsMemory`, `LearnedInChat`, `AgentView`, `MemoryCorrection`, `AgentRail`, `AgentArtifacts`, `AgentApps`, `AgentInstructions`, `SidebarChats`, `AgentSwitcher`, `ArtifactPreview`, `MemoryUsedChip`) are on package parts: 206 frozen violations → 0 (no-classname 80, no-raw-elements 98, no-arbitrary-values 28). The package gains `WorkspacePage`'s aside `title` and `meta` (the panel's heading row, padding and scroller; `AgentRailContent` is gone) and `Announcer sequence` (say the same words again). Every memory, grant and unlink focus landing is a ref on a package part (`Section titleRef`, `ListRow titleRef`, `Text landing`, `Notice ref`, `Button ref`) instead of a `data-*` selector; permission and grant lines keep third-party names out of flex rows, so a long hostname wraps instead of being clipped. Revoking the last approved access in a connector's details now lands on the connector's title, not `<body>`. Three composites: `AgentLoadingPane` (the loading region the new-agent restore finds by agent id), `KeptMountedPage` (the conversation kept mounted under settings) and `PinnedReceipt` (the memory Undo receipt pinned in view); `MemoryUsedScope` is now only a test handle; `GrantLinesLanding` is retired. This closes S8-4's follow-ups for S8-3 (GrantLine by ref; "Cancelling…" and "Waiting for sign-in" as `Text live`) and S8-1's LearnedInChat touch-size item (package Buttons; S8-walk measures). **S8-3 follow-ups:** the connector details view says nothing after a revoke; a failed revoke's sentence is not announced; AgentFiles' two-pane desktop branch has no production caller; LearnedInChat's root `section` (S8-6's `section` ban); fold `props-s8-3.test-d.ts` into `props.test-d.ts` (S8-6); lucide icons still carry legacy classes (`inline`, the verdict tones) until the package has an icon tone; the spec's `WorkspacePage` row still says "rail"; S8-walk rows for Fix/Forget's touch size, the panel's heading row at 390px, and a long hostname in "Granted by you" at 390px.

- [ ] **Step 2: Spec `:235`** (the composites paragraph):
  - "`MemoryUsedScope`, the memory chip's focus box (S7b-2)" → "`MemoryUsedScope`, the memory chip's test handle (S7b-2; its focus box moved to refs in S8-3)".
  - "`VerdictLegend` (the tool-verdict key), `GrantLinesLanding` (where focus lands after a grant line is revoked) and `AccessNoticeScope` (the access disclosure's test handle) (S8-4)." → "`VerdictLegend` (the tool-verdict key) and `AccessNoticeScope` (the access disclosure's test handle) (S8-4; `GrantLinesLanding` retired in S8-3); `AgentLoadingPane` (the agent view's loading region, found by agent id), `KeptMountedPage` (the conversation kept mounted under settings) and `PinnedReceipt` (the memory Undo receipt pinned in view) (S8-3)."
- [ ] **Step 3: Spec `:424`.** After "S7b-5 shipped `Popover` and gave `Disclosure` a controlled `open`, a `heading` and a `note`." append " S8-3 gave `Announcer` a `sequence` and `WorkspacePage`'s aside a `title` and `meta`."
- [ ] **Step 4: `DESIGN.md:149`.**
  - "`WorkspacePage` takes an optional `aside` (`{label, size, content}`)" → "`WorkspacePage` takes an optional `aside` (`{label, size, title, meta, content}`)".
  - "The aside has no inner padding, in either presentation, so its content supplies it." → "The aside pads and scrolls its content in both presentations. With a `title` it draws a heading row (the title at level 2, `meta` beside it, clear of the sheet's Close) and its content opens at level 3; untitled, it draws the padded content only, opening at level 2."
- [ ] **Step 5: Plan copy.** Copy this file to `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-3-agent-pages.md`.
- [ ] **Step 6: Shard.** Write it with this text, adding any ruling made while building, marked R:

  ```markdown
  # S8-3 decisions (`@project-ax/ui` S8-3: the agent pages on package parts)

  Design: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`. Plan: `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-3-agent-pages.md`. Rulings made while building are marked R.

  | Date | Decision | Rationale | Alternatives |
  |---|---|---|---|
  | 2026-12-15 | **`WorkspacePage` aside `title` and `meta`**: the package draws the panel's heading row (level 2, meta beside it, room for the sheet's Close) and pads and scrolls the content, which opens at level 3. `AgentRailContent` deleted; an open artifact's aside stays untitled. | The panel header was channel-web markup (6 violations) re-implementing a page-frame part, with the sheet's Close clearance hand-tuned (`pr-14`). One caller today, the pattern every panel needs. | A channel-web PanelColumn composite; a heading inside each panel body (four copies). |
  | 2026-12-15 | **`Announcer sequence`**: a keyed fragment around the words; a new value replaces the text node, so the same words are said again. Markup unchanged. | LearnedAnnouncer and the memory receipt's announcer said repeats through raw keyed spans. | Remount the Announcer by `key` (a region that mounts holding words often isn't read); `Text live` (visible). |
  | 2026-12-15 | **Memory landings by ref**: `useMemoryReceipt` owns `landings.receipt` (the Notice), `landings.outcomeLine` (Text landing) and `rowRef(id)` (a stable callback ref per row); `scope` and the five `data-memory-*` attributes are gone. Same order (row, retry, heading, wait 5 s); the wait is checked when the re-read row's ref attaches, not by a MutationObserver. | Package parts take refs, not data attributes; a ref is S8-1's pattern. The landing on a row is now the row's own words (`ListRow titleRef`, `Text landing`), so the statement leaves an `aria-label`. | Keep the selectors behind a composite per surface (three composites to hold attributes). |
  | 2026-12-15 | **FactsMemory gets a visible "Memories" heading** (`Section`), the heading landing when no row is left. | The old landing was the whole region box; a hidden heading is a landing nobody can see. | A hidden heading; the settings page's "Memory" h2 (plumbing through AgentSettings). |
  | 2026-12-15 | **Third-party words never sit in an `Inline` child** (C10): permission and grant lines are Stacks of wrapping Text blocks, glyphs inline. | `Inline` gives children no `min-width: 0`; a long hostname would run off the panel and be clipped by an overflow-hidden ancestor, a spoofing aid. A structural test pins it. | Keep flex rows with a min-width composite. |
  | 2026-12-15 | **GrantLine `landOn`** (required finder): ConnectorsTab lands on the outcome sentence, else the toggle; ConnectorDetails on its "Access you approved" heading, else the connector's title. `GrantLinesLanding` retired. Bug fixed: revoking the last approved access dropped focus to `<body>` (the section and its landing unmounted together); test added. | Refs to package parts; the fallback outlives the section. | `ConsentRegion` (it marks answered consent cards). |
  | 2026-12-15 | **Three composites**: `AgentLoadingPane` (focusable region with the agent id for TASK-539's restore; the 300 ms blank start kept, now a timer: the preset has no fade or delay), `KeptMountedPage` (`hidden`, no class while hidden), `PinnedReceipt` (sticky). `MemoryUsedScope` kept as a test handle only. | No package part carries a data attribute, takes `hidden`, or is sticky. | React `<Activity>` (cleans up effects while hidden; could stop a stream); dropping the 300 ms wait (undoes a deliberate fix). |
  | 2026-12-15 | **One live node per message** (`Text live`): HomeComposer's held-send reason, AddConnector's "Waiting for sign-in" (`spoken` adds the connector name), AgentSlackBot's "Cancelling…", SidebarChats' no-match line, LearnedInChat's status note, AgentFiles' download note. All mounted empty with their surface. | The package's rule for a live line; a visible line plus an `sr-only` twin is read twice in browse mode. | Keep the twin regions. |
  | 2026-12-15 | **Look changes accepted** under the directive: Revoke sits under its grant sentence; the provenance id is its own caption line; FileViewer's filename sits on its own line and wraps instead of truncating (both `title` attributes gone); the artifact title sits under its toolbar; compact memory rows are `ListRow`s (no strike in compact; the Retracted badge says it); the pulsing extraction dot becomes the `working` shimmer; the agent loading skeleton appears after its 300 ms wait without a fade. | Function kept; package parts reused. | Composites to keep the old look. |
  | 2026-12-15 | **Tests**: package tests in new files (`workspace-aside`, `announcer-sequence`, `props-s8-3.test-d`) so they don't collide with S8-5; every rewrite is a DOM-shape rewrite named in the PR body; the AgentRailContent tests moved to the package test and one AgentViewTabs assertion. | Behaviour assertions stay. | Edit the shared package test files. |
  ```

- [ ] **Step 7:** `scripts/memory-append-check.sh origin/main`. Expected: ok.
- [ ] **Step 8:** Commit `docs: S8-3 — roadmap, spec, DESIGN.md, plan and decisions shard`.

### Task 16: the gate and the PR body [tier: integration]

security-checklist: run it here for the PR (Tasks 3 and 5–10 render untrusted content).

- [ ] Run, with `DOCKER_HOST` set:
  - `pnpm build`;
  - `pnpm lint`;
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`;
  - `pnpm --filter @project-ax/ui test`;
  - `pnpm --filter @ax/channel-web test`;
  - `pnpm test:eslint-rules`;
  - `pnpm test:scripts`;
  - `scripts/memory-append-check.sh origin/main`.

  If S8-5 merged first: rebase, regenerate `ui.css` (`gen`), re-run `pnpm lint:ui:prune` and the ratchet, re-apply the shared doc lines by substring (Task 15), and re-run this gate.
- [ ] Invoke `security-checklist` and put its note in the PR body. Points to cover: no new attribute carries untrusted text (three removed); C10 and its structural test; wrapping kept for agent-written names and paths; `ArtifactPreview`'s frame guards untouched (drift test green); the memory landings move focus only as before (TASK-644/651) and never from where a person has gone; no dependency, IPC, sandbox or plugin-loading change.
- [ ] Write the PR body to `~/ax-ui-eval/s8-3/pr-body.md`. It covers:
  - the directive, verbatim;
  - a before/after table of **function** per surface (the list in Review Focus 1);
  - the calls (C1–C22);
  - the census (206 → 0, by rule and file);
  - the package changes, and the composites with their reasons;
  - the security note;
  - every test rewrite and every look-only assertion deleted, with file:line;
  - the UX calls for the reviewer to look at: the visible "Memories" heading, Revoke under its sentence, the artifact title under its toolbar, the compact memory rows without the strike, the loading skeleton appearing without a fade;
  - the bug fix and its test;
  - the layout smoke result;
  - the follow-ups (Task 15's list).

  End it with the session's two PR attribution lines (the "Generated with Claude Code" line and the session URL).

---

## Open questions for the human

None. The UX calls above (a visible "Memories" heading, Revoke under its grant sentence, the artifact title under its toolbar, compact memory rows without the strike, the loading skeleton without a fade) are rulings under the directive; the PR body names them so a reviewer can look.
