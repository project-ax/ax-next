# `@project-ax/ui` S7 — Chat + media Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the roadmap's S7 components in `@project-ax/ui` and move every channel-web caller onto them in place, in four PRs:

- **S7-1:** `Markdown`.
- **S7-2:** `Frame`, `Image`, `Progress`.
- **S7-3:** `FilePicker`, `Composer`.
- **S7-4:** `Thread`, `Message`.

Lint then keeps the raw `<img>`, `<iframe>` and `<progress>` tags, and the shadcn `progress` module, out of channel-web. The two frozen composers lose their last shadcn `input-group` and `field` imports.

**User directive (verbatim). Every reviewer and every walk reads it first, and every PR body quotes it:**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Architecture:**

- **The package owns the rendering of untrusted content.** `Markdown` keeps today's URL policy, alt-text images and inert raw HTML. `Frame` keeps the sandbox, permissions policy, referrer policy and the message gate. AX's own vocabulary stays in channel-web and reaches the package as data:
  - which links are file downloads is a `hideLink` predicate;
  - the visual document and its CSP stay in `visual-doc.ts`;
  - turn ids live in a `TurnAnchor` composite.
- **channel-web callers swap in place.** The conversation keeps its rows, order, focus targets and announcements. Approvals, grants, decision blocks, the activity steps and the memory chip stay as they are: S7b moves them (see "Not in S7").
- **No new npm tarball.** `react-markdown` and `remark-gfm` move from channel-web into the package at the versions the lockfile already resolves. `@radix-ui/react-progress` and `@radix-ui/react-label` leave the tree.

**Tech Stack:**

- React 19.
- TypeScript, with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax` on.
- `react-markdown` 10.1.0 and `remark-gfm` 4.0.1.
- Tailwind 3.4, with the restricted `ax-` preset.
- Vitest and Testing Library.
- Storybook, axe, and Playwright screenshots run in Docker.
- ESLint bulk suppressions and the CI ratchet.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§4, §5.4 "Generic chat and media patterns", §5.5, §6.4 item 7).

- Roadmap: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`, its rules and the S7 and S7b rows.
- Decisions: `.claude/memory/decisions/2026-12-07-S7-1.md`. S7-2, S7-3 and S7-4 log their own rows under `S7-2`, `S7-3` and `S7-4`.
- Template: the S6a plan, `docs/superpowers/plans/2026-12-03-project-ax-ui-s6a-fields-controls.md`.

- **Each export ships with:**
  - a story per state, axe-clean at serious and critical;
  - screenshots from `pnpm --filter @project-ax/ui stories:update` (Docker, about 13 minutes; run it once per PR, at the end of that PR's last package task);
  - type tests in `props.test-d.ts`;
  - an `ssr.test.tsx` entry;
  - an export in `src/index.ts`.
- **New dependencies** (S7-1 only):
  - Exact pins (no `^`) in `packages/ui/package.json` `dependencies`.
  - `git diff pnpm-lock.yaml` may only add and remove importer entries. No new tarball may appear under `packages:`.
  - Walk the `security-checklist` supply-chain items and put the note in the PR body.

## Four PRs, not stacked

Each PR is cut from `origin/main` only after the previous one has merged. Each one is reviewable alone, lands its components with their callers, and passes its own before/after walk.

| PR | Tasks | Ships | Callers | Lint |
|---|---|---|---|---|
| **S7-1 Markdown** | 1–4 | `Markdown` (+ internal `remarkHideLinks`, `safeUrl`); deps move | AgentConversation (reply text), ArtifactPreview, AgentFiles | No widening. The removed channel-web dependency is the lock |
| **S7-2 Media** | 5–13 | `Frame`, `Image`, `Progress`; `Card` gains `ref` | VisualFrame, ArtifactPreview, AxDesignMark, the welcome orb, AgentSlackBotChanges, BrandMark, BrandingTab, StorageTab, FileTile | `no-raw-elements` adds `img`, `iframe`, `progress`; `uiModules` adds `progress`. Zero new frozen entries |
| **S7-3 Composer** | 14–21 | `FilePicker`, `Composer` | AgentConversation, HomeComposer, TaskReplyBox (compact), BrandingTab, AgentSlackBotChanges | No widening. The deleted modules were already banned |
| **S7-4 Thread** | 22–28 | `Thread`, `Message`; preset `highlight` variant; `TurnAnchor` composite | AgentConversation | No widening |

## What exists today, and what replaces it

| Today (channel-web) | After |
|---|---|
| `components/Markdown.tsx` (react-markdown, `safeUrlTransform`, `ExternalAnchor`, `AltTextOnly`) + `lib/remark-file-downloads.ts` + `.ax-md` CSS in `index.css` | Package `Markdown`. channel-web keeps only `lib/file-download-links.ts` (`isFileDownloadLink`), which it passes as `hideLink` |
| `visual/VisualFrame.tsx`: raw `iframe` with `style={{ height }}`, a wrapper `div` for the visibility observer, `postMessage(…, '*')`, the source/origin gate in `frame-messages.ts` | `VisualFrame` on `Card` (with `ref`) and `Frame srcdoc`. `parseFrameMessage(data, pendingExports)` keeps the data checks; the gate is in `Frame` |
| `ArtifactPreview.tsx`: raw `iframe` (`IFRAME_SANDBOX`) and raw `img` | `Frame url` and `Image size="fit"` |
| Raw `img` in AxDesignMark, BrandMark ×2, BrandingTab ×2, the welcome orb (`.ax-pearl`), AgentSlackBotChanges | `Image` |
| shadcn `ui/progress.tsx` (Radix) in StorageTab; FileTile's private native `<progress>` | `Progress` (native) in both |
| Three raw file inputs (BrandingTab, AgentSlackBotChanges, ChatComposer) | `FilePicker` (`Composer` uses it for Attach) |
| `ChatComposer` (shadcn `InputGroup`, a single-line `input`, the gradient well) and TaskReplyBox's compact form (shadcn `Field` + `InputGroup`) | `Composer`: one textarea that grows, Enter sends, Shift+Enter adds a line |
| AgentConversation's viewport, content column and `useStickToBottom` | `Thread` (the hook moves into the package) |
| The user bubble and agent row markup, `data-memory-source` and `MEMORY_SOURCE_CLASS` | `Message`, plus a `TurnAnchor` composite that carries `data-turn-id` and the jump highlight (`data-highlight` + preset `highlight:` variant) |

### Not in S7

- **S7b "Consent + activity"** (a new roadmap card; it depends on S7 only, see `2026-12-09-project-ax-ui-s7b-consent-activity.md`). The AX chat composites that the spec lists for S7:
  - `ApprovalCard`, `GrantRow`, the decision blocks, `MemoryUsedChip`, the activity steps and the in-thread approval row.

  Moving them needs package `Disclosure` and `CodeBlock` (`Popover`'s callers are settings popovers), none of which exists. S2b-2 is editing ApprovalCard and GrantRow right now. Their rows stay frozen inside `Message` children.
- **`Chart`**: there is no caller. Chat visuals draw their charts inside the sandboxed frame with the vendored chart.js. The roadmap rule is "a component lands in the same PR as its first channel-web callers".
- **The welcome hero** (follow-ups line 13) stays open.
- **The workspace page frame** around chat belongs to S5b. `Thread` is the conversation column inside AgentView's page body.

## Lint: what widens

Only S7-2 widens anything, and only after every occurrence is gone. **No PR runs `pnpm lint:ui:suppress`.** Each one runs `pnpm lint:ui:prune` only. Totals on `origin/main` `33377441d`:

| Rule | Now | S7-1 | S7-2 | S7-3 | S7-4 |
|---|---|---|---|---|---|
| `composites-only-preset` | 7 | 6 (`.ax-md`) | 5 (`.ax-pearl`) | 1 (the four `.ax-composer*`; `.ax-brand` stays, for S8) | 1 |
| `no-style-prop` | 7 | 7 | **0** (VisualFrame 2, BrandMark 3, BrandingTab 2) | 0 | 0 |
| `no-internal-imports` | 3 | 3 | 3 | **0** (ChatComposer 1, TaskReplyBox 2) | 0 |
| `no-classname`, `no-raw-elements`, `no-arbitrary-values` | 773 / 820 / 306 | about −2 / −2 / −1 | falls (measure) | falls (measure) | falls most (AgentConversation holds 54 / 55 / 28) |

- "Measure" means: run the Appendix A census before the first task and after the last one, and record the actual numbers in the PR body.
- The S7-2 widening must add **zero** entries. `pnpm lint` fails if any raw `img`, `iframe` or `progress` is left, and that is the signal to migrate it, never to freeze it.

## Security guarantees: today's, and where each is pinned

Every guarantee below holds today. It must still hold after its PR, with a test that fails if it breaks. The tasks that move them are `[tier: sensitive]`. `security-checklist` runs in S7-1 (Task 2, Step 7) and S7-2 (Task 11, Step 6). S7-3 and S7-4 record "not required" with the reason in their PR bodies.

| Guarantee | Where it lives after S7 | Pinned by |
|---|---|---|
| Raw HTML in markdown renders as text | `Markdown` (no `rehype-raw`, no `allowDangerousHtml`) | `markdown.test.tsx` "renders raw HTML as text"; `AgentConversationMarkdown.test.tsx` |
| Links are allowed only for `http(s)`, `irc(s)`, `mailto`, `xmpp` and relative URLs; every other href is blank | `internal/markdown-url.ts` `safeUrl` | "blanks every link…", "keeps relative…" |
| Every markdown link opens a new tab with `noopener noreferrer` | `Markdown`'s `a` | "opens every link in a new tab…" |
| Markdown images never load: alt text only, so no tracking pixels | `Markdown`'s `img` | "shows an image as its alt text…" |
| File-download links are hidden in chat replies; the raw URL is checked before the allowlist blanks it | `remarkHideLinks` + channel-web `isFileDownloadLink` | "hideLink removes…", "hideLink sees the raw URL…", `file-download-links.test.ts` |
| Visual frames: `sandbox="allow-scripts"`, never `allow-same-origin` | `Frame` `SRCDOC_SANDBOX` | `frame.test.tsx`; drift guard checks 3, 5 and 6 |
| Artifact frames: `allow-scripts allow-downloads`, identical to the content-origin wrapper's | `Frame` `URL_SANDBOX` | `frame.test.tsx`; drift guard checks 1, 5 and 6 |
| Permissions policy: no camera, microphone, display capture or geolocation | `Frame` `FRAME_ALLOW` | drift guard check 2 |
| No referrer from frames or images | `Frame`, `Image` | `frame.test.tsx`, `image.test.tsx` |
| An artifact frame loads only a content-origin `/v/` address | `checkContentOriginUrl` (unchanged), then `Frame`'s absolute-http(s) check | ArtifactPreview tests; "renders nothing for a url that is not absolute http(s)" |
| The CSP: the visual's own CSP inside its srcdoc; the app's `frame-src 'none'`, widened only to `<content origin>/v/` | `visual-doc.ts`, `@ax/static-files` (both unchanged) | `visual-doc.test.ts`, the static-files tests |
| The WebRTC and child-frame guard inside visuals and the artifact wrapper | `@ax/frame-guard`'s runtime, inlined by `visual-doc.ts`; the content-origin wrapper (both unchanged) | `frame-guard-drift.test.ts`, `frame-runtime.test.ts`, the hostile browser suite |
| Messages are taken only from this frame's own window, with origin `'null'`, and never after it unmounts | `Frame`'s gate (moved from `frame-messages.ts`) | `frame.test.tsx` (the two gate cases move there) |
| Message payloads: a type allowlist, height clamped to 48–1200, PNG exports ≤ 15 MB | `parseFrameMessage`, `clampHeight` (unchanged), plus `Frame`'s clamp | `frame-messages.test.ts`; drift guard check 4 |
| A person's message text is never markup | `Message` (a text node) | `message.test.tsx`; "the user bubble gets no markup" in `AgentConversationMarkdown.test.tsx` |

## Global Constraints

### Process (every task)

- **Worktree.**
  - S7-1 is built in `/Users/vpulim/dev/ai/ax-next-ui-s7` (branch `design/project-ax-ui-s7`). Rebase it onto `origin/main` before Task 1.
  - S7-2, S7-3 and S7-4 each get their own worktree: `~/dev/ai/ax-next-ui-s7-<n>`, branch `design/project-ax-ui-s7-<n>`, cut from `origin/main` after the previous PR merges.
  - Every Bash call starts with `cd` into that worktree. `.ax-ds-task` must exist in the worktree root (copy it), and `pnpm install` runs once.
- **Before channel-web tests:**
  - Build the package: `pnpm --filter @project-ax/ui build`.
  - Run with `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`.
  - Put `--filter` before the script name.
- **After any `ax-` class change in `packages/ui`,** run `pnpm --filter @project-ax/ui gen`. `classes.test.ts` fails otherwise.
- **Suppressions (verbatim rule for this card):** never hand-merge: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`; never use `lint:ui:suppress`; the ratchet `scripts/ui-suppressions-ratchet.mjs` must stay `ok`.
  - Check the ratchet with `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` (or `BASE_SHA=<sha> node scripts/ui-suppressions-ratchet.mjs`). Run it after committing: it reads `eslint-suppressions.json` and the sources at `HEAD`, not the working tree.
  - After `pnpm lint:ui:prune`, `git diff eslint-suppressions.json` may only lower counts or delete entries.
- **`kubectl` always takes `--context kind-ax-next-dev`.** The default context is GKE production.
- **Parallel cards:**
  - **S2b-2** (`design/project-ax-ui-s2b-2`, in flight) touches BrandingTab, AgentFiles, AgentView, ApprovalCard, GrantRow and `eslint-suppressions.json`. S7-1 edits AgentFiles' `@project-ax/ui` import line and its `Markdown` call. S7-2 and S7-3 edit BrandingTab's logo images and file input.
  - **S5b** (design in progress) wraps AgentView, TodayView and HomeComposer's placement in page archetypes. S7-3 edits HomeComposer's internals and moves `CHAT_CONTENT_CLASS`.
  - If one of those merges first, rebase onto it.
    - Keep both sides' edits in source files. S2b-2's `Text`/`Stack`/`Inline` and S5b's page frame stay; S7's component swap goes in beside them.
    - Union the import lists.
    - Apply the suppressions rule above. Never hand-merge `eslint-suppressions.json`.
- **Rebase check.** Do this before each PR's first channel-web task, before S7-2's lint lock (Task 11), and before each PR task:
  1. Run `git fetch origin main && git log --oneline HEAD..origin/main`.
  2. If anything landed, rebase.
  3. Regenerate `ui.css` (`gen`) and the suppressions (the rule above).
- **Pre-PR gate:**
  - `pnpm build`
  - `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
  - `pnpm lint`
  - `pnpm --filter @project-ax/ui typecheck`
  - `pnpm --filter @ax/channel-web exec tsc --build`

### Package rules (every new or changed export)

- **Props:** no `className`, `style` or `as`; type tests prove it. Enums have at most 4 members. Prefer data and slot props over styling knobs.
- **SSR and CSP safety:** nothing reads `window` or `document` at module scope or during render. `renderToString` of every export, in every state the tests render, contains no `style=`. Add each one to `src/__tests__/ssr.test.tsx`.
- **Strings the package renders** (labels, names, message text):
  - Each one is bidi-isolated: inside `<bdi>`, or on a block with `dir="auto"` when that block is also the box that wraps it (the `Message` bubble).
  - Each one wraps (`ax-min-w-0 ax-break-words`).
  - Only `Markdown` turns text into markup, and only through react-markdown with no raw HTML, `safeUrl` on every URL, and images shown as alt text. No other export builds a URL, markup or an attribute from a string, except an accessible name.
- **Dev-only guards** copy `useNestingGuard` (`internal/nesting.ts`): one `console.error` per mount, from an effect, never a throw.
- **`ref` is a prop** (React 19). The precedents are `Nav`, `Tooltip` and `IconButton`.

### Migration rules (every channel-web task)

- **Swap in place.**
  - Same rows, in the same order, with the same accessible names, focus targets, announcements and gating (what is disabled when).
  - Look may change (the directive).
- **Tests move to role, label and attribute queries.**
  - Re-pin `sr-only` asserts to `ax-sr-only`.
  - Drop look-only class asserts: the well, widths, sizes, colours.
  - Keep behavioural asserts, re-pinned to the package's class or attribute: hidden while loading, wraps, scrolls, the `height` attribute.
- **Names that tests and scripts use stay the same:**
  - group "Message {agent}";
  - region "Conversation with {agent}";
  - buttons "Send", "Stop" and "Attach a file";
  - `data-testid="workspace-user-message"`, `composer-announcer` and `thread-grants`.
- **`scripts/check-*-layout.mjs`:** update the selectors a task changes, in that task. The composer script is Task 19.

### Walk (every PR)

Each PR's done-when includes a before/after walk on kind (light/dark, 1440/390): streaming, approvals in chat, visuals, artifacts, attachments, stop, error, focus. Walk constraints: every kubectl call `--context kind-ax-next-dev` (default context is GKE PROD); walk output (screenshots/results) is never committed (dev data, public repo) — keep it under `~/ax-ui-eval/s7-before-after/`; delete any minted login session row afterwards. Compare function, not look.

**Harness** (the same for each PR; `<n>` is 1–4):
1. Port-forward the backend: `kubectl --context kind-ax-next-dev port-forward svc/ax-next-host 19090:9090`.
2. Create the "before" worktree at the merge base: `git worktree add --detach ~/dev/ai/ax-next-ui-s7-<n>-before $(git merge-base HEAD origin/main)`, then `pnpm install` in it.
3. In each worktree, run `pnpm --filter @ax/channel-web build`, then `AX_BACKEND_URL=http://localhost:19090 pnpm --filter @ax/channel-web exec vite preview --port <port>`. Use a different port for each.
4. Log in with a minted `ax_auth_session` cookie. The recipe is the auto-memory note `reference_headless_authed_chat_kind.md`: a throwaway session row, `signCookieValue`, hex key. Write down the row id.
5. Capture light and dark, at 1440 and at 390, into `~/ax-ui-eval/s7-before-after/s7-<n>/`.
6. When the walk ends:
   - delete the minted session row (through `kubectl --context kind-ax-next-dev exec` into the database pod);
   - remove the "before" worktree.

**Verdicts:** read the user directive first. Each check gets one verdict:
- **same;**
- **look-only:** at most Minor, never a blocker;
- **lost:** a finding. Fix it before the PR, in its own commit, with a test.

**The base checklist** (every PR; each PR task adds its own lines):

- **Streaming:** a long reply streams in, and the thread follows it.
- **Approvals in chat:** an approval card appears in the thread. Approve and Deny both work, and focus returns to the thread region.
- **Visuals:** a `show_visual` chart renders and sizes itself. Download PNG works.
- **Artifacts:** an HTML artifact previews, an image artifact previews, and Download works.
- **Attachments:** attach two files; the chips show; send. The bubble shows them.
- **Stop:** Stop mid-reply. "You stopped this reply" shows, and focus stays on the action button.
- **Error:** a turn that failed shows its notice, live and after a reload. Use an existing failed conversation, or the provider-error recipe in the `chat-qa-sweep` skill.
- **Focus:** Tab order through the composer; Escape and focus restore on any dialog you open.

## Review Focus

1. **Hostile markdown in a reply or a file.** Inputs:
   - `[x](javascript:alert(1))` and its mixed-case and entity-encoded forms;
   - `<javascript:alert(1)>`;
   - `data:` and `vbscript:` links;
   - `<img src=x onerror=…>` and `<script>`;
   - `![t](https://tracker.example/p.png)`;
   - a 300-character URL;
   - a 12-column table.

   Expected: links are blank or safe and open in a new tab with no opener or referrer; images show their alt text; HTML shows as text; long words wrap and tables scroll inside the bubble at 390px. Tested in Task 1.
2. **A message that isn't from the frame.** It comes from another window, from a non-`null` origin, or arrives after the frame unmounted. It is ignored. A hostile frame asking for a 50,000px height gets 1200. Tested in Task 5.
3. **Typing with an input method editor** (Japanese, Chinese). Enter that commits a composition never sends. Shift+Enter adds a line, and a sent message keeps its line breaks in the bubble. Tested in Tasks 15 and 24.
4. **Reading back while a reply streams.** If you scroll up, the thread stays where you are. At the bottom, it follows the new text. Switching conversations opens at the newest line. Tested in Task 23.
5. **Focus survives the swaps.**
   - Send turns into Stop on the same button, so focus stays.
   - After an approval, focus returns to the thread region.
   - After creating an agent, focus lands in its conversation.
   - A memory's "jump to source" highlights the right turn.

   Tested in Tasks 15, 22 and 25.

## Accessibility contract

| Export | DOM / role | Name | Keyboard | State |
|---|---|---|---|---|
| `Markdown` | Flow content. Links are `a[target=_blank][rel="noopener noreferrer"]`; headings start at the surrounding heading level | — | Native | Task-list checkboxes are `disabled` |
| `Frame` | `iframe` in a relative box; a loading overlay `AsyncState` | `title`; `description` through `aria-describedby` | Native (the frame is focusable) | While `loading`, the overlay's status is announced, and the frame is transparent but keeps its size |
| `Image` | `img` | `alt`; `alt=""` makes it decorative (`aria-hidden`) | — | — |
| `Progress` | Native `progress` (role `progressbar`) | `label` | — | `value`/`max` are clamped; `aria-valuetext` comes from `valueText` |
| `FilePicker` | `button`; a hidden `input[type=file]` (`aria-hidden`, `tabIndex=-1`) | `label` (or `aria-label`) | Enter/Space opens the picker | `disabled` disables the button and the input. No `busy` or `disabledReason`: no caller needs them yet |
| `Composer` | `div[role=group]` holding a labelled `textarea`, Attach and the action button | `label` names the group and the textarea | Enter sends (not with Shift, not while composing); Shift+Enter adds a line | `busy`: the textarea is read-only and the action is `aria-busy`. The error is `role=alert`, plus `aria-invalid` when `invalid` |
| `Thread` | `div[role=region][tabIndex=-1][data-thread]` that scrolls; a footer below it | `label` | Focusable for screen-reader and keyboard scrolling | — |
| `Message` | `person`: a bubble `div[dir=auto]`. `agent`: `Avatar` plus the body, plus a clock `Timestamp` | — | — | — |

---

# S7-1 — Markdown (Tasks 1–4)

> **As built (differs from the steps below).** `size` was dropped, with its Compact story and the activity-note call site: that branch had been unreachable since #1159 (only `intent: true` notes are produced), so the prop had no live caller. A code block or table is a Tab stop only while it scrolls sideways (`internal/scroll-stop.ts`). Text blocks are `dir="auto"` and `pre` is `dir="ltr"`. Footnote links stay on the page; every other link opens a new tab. `Anchor` re-applies `safeUrl`, and `Markdown` is `memo`. See the S7-1 decisions shard.

### Task 1: Package `Markdown`, and its dependencies [tier: sensitive]

This task moves the renderer for model output. Every guarantee the old one had gets a test here before any caller moves.

**Files:**
- Modify: `packages/ui/package.json`. In `dependencies`, add `"react-markdown": "10.1.0"` and `"remark-gfm": "4.0.1"`.
- Modify: `pnpm-lock.yaml` (regenerated)
- Create: `packages/ui/src/components/Markdown.tsx`, `packages/ui/src/components/Markdown.stories.tsx`
- Create: `packages/ui/src/internal/markdown-url.ts`, `packages/ui/src/internal/remark-hide-links.ts`
- Create: `packages/ui/src/__tests__/markdown.test.tsx`
- Modify: `packages/ui/src/index.ts`, `packages/ui/src/__tests__/props.test-d.ts`, `packages/ui/src/__tests__/ssr.test.tsx`

**Interfaces:**
- Produces:

```ts
export interface MarkdownProps {
  /** Markdown source. Untrusted: raw HTML stays text, every URL passes safeUrl, images show their alt text. */
  text: string;
  /** Links whose RAW url returns true are removed with their text, before the URL policy runs. So are
   *  reference definitions pointing at them, and paragraphs left holding only emoji/punctuation decoration. */
  hideLink?: (url: string) => boolean;
}
export function Markdown(props: MarkdownProps): ReactElement;
```

- Internal:
  - `safeUrl(url: string): string` in `internal/markdown-url.ts`;
  - `remarkHideLinks(hide: (url: string) => boolean)` in `internal/remark-hide-links.ts`, which returns a unified plugin.

- [ ] **Step 1: Add the dependencies.**
  - Edit `packages/ui/package.json` and run `pnpm install`.
  - `git diff pnpm-lock.yaml` adds only the `packages/ui` importer lines for those two names. There is no new `packages:` or `snapshots:` entry.
  - Both versions already ship in channel-web's bundle and are far older than the 7-day `minimumReleaseAge` (TASK-1281), so no exemption is needed. Confirm with `npm view react-markdown@10.1.0 time --json` and `npm view remark-gfm@4.0.1 time --json`, and quote the dates in the security note.
- [ ] **Step 2: Write the failing tests** in `markdown.test.tsx`. Each `it` below pins one of today's guarantees.
  - `it('renders raw HTML as text')`:
    - input `'<script>alert(1)</script> <img src=x onerror=alert(2)>'`;
    - `container.querySelector('script, img')` is null;
    - `container.textContent` contains `alert(1)`.
  - `it('blanks every link whose scheme is not on the safe list')`. Each of these yields an anchor with `getAttribute('href') === ''`:
    - `[a](javascript:alert(1))`
    - `[a](JaVaScRiPt:alert(1))`
    - `[a](java&#x73;cript:alert(1))`
    - `<javascript:alert(1)>`
    - `[a](vbscript:x)`
    - `[a](data:text/html,x)`
    - `[a](ax://artifact/1)` (no `hideLink`)
  - `it('keeps relative, fragment, mailto and https links')`:
    - `/docs`, `#part`, `mailto:a@b.test`, `https://x.test/a?b#c` and `docs/a:b` keep their href exactly.
  - `it('opens every link in a new tab with no opener or referrer')`:
    - every `a` has `target="_blank"` and `rel="noopener noreferrer"`;
    - including a link with a title, `[a](https://x.test "t")`.
  - `it('shows an image as its alt text and fetches nothing')`:
    - `![a cat](https://tracker.example/p.png)` gives no `img` and the text `a cat`;
    - `![](https://tracker.example/p.png)` gives the text `image`.
  - `it('hideLink removes matching links, their definitions and leftover decoration')`:
    - with `hideLink={(u) => u.startsWith('ax://')}`, the input `'Here: [report](ax://artifact/1)\n\n📎 [file](ax://artifact/2)\n\n[r]\n\n[r]: ax://artifact/3\n\n[keep](https://x.test)'`;
    - renders no text `report`, `file` or `r`;
    - renders no paragraph that holds only `📎`;
    - keeps `Here:` and one link named `keep`.
  - `it('hideLink sees the raw URL, before the URL policy')`:
    - a recording predicate receives `'ax://artifact/1'`, not `''`.
  - `it('renders GFM')`:
    - a table has `role="table"` with `columnheader`s;
    - `~~gone~~` renders `del`;
    - `- [x] done` renders a checkbox that is `disabled` and checked;
    - `a[^1]\n\n[^1]: note` renders a link to `#user-content-fn-1`, and the footnote section's label has class `ax-sr-only`.
  - `it('puts no style attribute on aligned table cells')`:
    - `'| a |\n|:-:|\n| b |'` gives `container.querySelector('[style]')` null;
    - the `th` has class `ax-text-center`.
  - `it('starts headings at the surrounding level')`:
    - by default, `#` is an `h2`, `##` an `h3`, and `#####` and `######` are `h6`;
    - inside `HeadingLevelContext.Provider value={3}`, `#` is an `h3`.
  - `it('wraps long words and scrolls wide blocks')`:
    - the root has `ax-break-anywhere`;
    - the `pre` and the table's wrapper have `ax-overflow-x-auto`.
  - `it('uses flow layout so a caller can clamp lines across paragraphs')`:
    - the root is not `ax-flex`;
    - its block children carry the bottom margin.

  Then:
  - `props.test-d.ts`: `className`, `style` and `as` are errors; `size` accepts only `'md'` and `'sm'`.
  - `ssr.test.tsx`: `renderToString` of a document with an aligned table, a footnote, code and a link contains no `style=`.

  Run `pnpm --filter @project-ax/ui exec vitest run src/__tests__/markdown.test.tsx` and watch it FAIL (no module).
- [ ] **Step 3: Implement.**
  - **`safeUrl`** is today's `safeUrlTransform`, moved verbatim, with the same `SAFE_PROTOCOL = /^(https?|ircs?|mailto|xmpp)$/i`.
  - **`remarkHideLinks`** is today's `remarkFileDownloads`, with `isFileDownload` replaced by the `hide` argument:
    - definitions are collected first, and the first one wins;
    - `link` and `linkReference` nodes whose URL `hide` accepts are dropped;
    - paragraphs left holding only `[\s\p{Extended_Pictographic}️‍]` text, or emphasis/strong of it, are dropped;
    - it uses a local structural node interface, as today: the package doesn't depend on `@types/mdast`.
  - **`Markdown`** calls `ReactMarkdown` with:
    - `remarkPlugins`: `[remarkGfm]`, plus `remarkHideLinks(hideLink)` when given;
    - `urlTransform={safeUrl}`;
    - `remarkRehypeOptions={{ footnoteLabelProperties: { className: ['ax-sr-only'] } }}`. It never sets `allowDangerousHtml` and never adds `rehype-raw`.
  - **The `components` map:**
    - `a`: spread the rest first, then set `href`, `target="_blank"` and `rel="noopener noreferrer"`.
    - `img`: the alt text (or `image`) in a muted, italic span.
    - `h1`–`h6`: level = `HeadingLevelContext` + (markdown depth − 1), capped at 6.
    - `th` and `td`: drop `style`, and map `style.textAlign` to `ax-text-left`, `ax-text-center` or `ax-text-right`.
    - `table`: inside an `ax-overflow-x-auto` wrapper.
    - `pre`: `ax-overflow-x-auto`. A context flag tells `code` it sits inside a `pre`, so inline-code styling stays off block code.
    - `blockquote`: `ax-border-line-soft`, muted.
    - `ul` and `ol`: markers on.
  - **The root** is a flow `div` with the text role for `size`, plus `ax-break-anywhere`. Block children get a bottom margin and `last:ax-mb-none`, never a flex gap.
  - Classes come from the preset only. Run `gen`.
- [ ] **Step 4: Run the tests and verify they pass.** Run `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck`. Expected: PASS.
- [ ] **Step 5: Add the stories** `Markdown.stories.tsx`: Prose (headings, lists, code, quote), Table (aligned, 12 columns), Hostile (the Step 2 inputs), Compact (`size="sm"`). Each is axe-clean. Then run `pnpm --filter @project-ax/ui stories:update` (Docker) and commit the screenshots. This is S7-1's only package task.
- [ ] **Step 6: Commit:** `feat(ui): Markdown — the safe renderer for agent text, with react-markdown moved into the package`.

### Task 2: channel-web on the package `Markdown` [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/lib/file-download-links.ts`, `packages/channel-web/src/lib/__tests__/file-download-links.test.ts`
- Modify: `packages/channel-web/src/components/workspace/AgentConversation.tsx`. Two call sites: the reply text, about line 1514, and the activity notes, about line 1913.
- Modify: `packages/channel-web/src/components/workspace/ArtifactPreview.tsx:29,141`, `packages/channel-web/src/components/workspace/AgentFiles.tsx:52,109`
- Delete: `packages/channel-web/src/components/Markdown.tsx`, `packages/channel-web/src/lib/remark-file-downloads.ts`
- Modify: `packages/channel-web/src/index.css`. Delete the `.ax-md` block and its header comment (lines 153–207). `--rule-soft` stays: ModelConfigTab and RoleCard use it.
- Modify: `packages/channel-web/package.json`. Drop the `react-markdown` and `remark-gfm` devDependencies.
- Modify: `pnpm-lock.yaml`
- Modify: `packages/channel-web/src/__tests__/theme-contrast.test.ts:849-850`. The comment calls `rule-soft` "the hairline behind `.ax-md`'s blockquote bar"; it should name its real users, ModelConfigTab and RoleCard.
- Test: `packages/channel-web/src/components/workspace/__tests__/AgentConversationMarkdown.test.tsx` and the ArtifactPreview and AgentFiles tests

**Interfaces:**
- Consumes: `Markdown` (Task 1).
- Produces: `isFileDownloadLink(url: string): boolean`. It is true for `/^ax:\/\/artifact\//i` and `/^\/api\/files(?:[?#]|$)/`, today's `isFileDownload`.

- [ ] **Step 1: Rebase check** (Global Constraints).
- [ ] **Step 2: Write the failing test** `file-download-links.test.ts`:
  - true for `ax://artifact/abc`, `AX://ARTIFACT/abc`, `/api/files`, `/api/files?x=1` and `/api/files#a`;
  - false for `/api/filesystem`, `https://x.test/api/files` and `ax://other/1`.

  Run it and watch it FAIL.
- [ ] **Step 3: Implement `isFileDownloadLink`,** then swap the callers:
  - **AgentConversation, reply text:** `<Markdown text={part.text} hideLink={isFileDownloadLink} />`. The frozen wrapper `div` around it stays until S7-4.
  - **AgentConversation, activity notes:** `<Markdown text={row.text} hideLink={isFileDownloadLink} size="sm" />`. Its `className` goes. The `li`'s `[&_p]:inline` clamp still works, because the root is flow layout.
  - **ArtifactPreview and AgentFiles:** `<Markdown text={…} />` from `@project-ax/ui`, with no `hideLink`, as today.
- [ ] **Step 4: Delete the old renderer and the dependencies.**
  - First, `grep -rn "components/Markdown\|remark-file-downloads\|react-markdown\|remark-gfm" packages/channel-web --include='*.ts' --include='*.tsx' --exclude-dir=node_modules` prints nothing outside the two deleted files.
  - Delete the two files and the `.ax-md` CSS. Drop the two devDependencies. Run `pnpm install`.
  - `git diff pnpm-lock.yaml` only removes channel-web importer lines.
- [ ] **Step 5: Re-pin `AgentConversationMarkdown.test.tsx`.** The heading assert `container.querySelector('h2')` becomes `getByRole('heading', { name: … })`: headings now start at the surrounding level. Every other assert stays and must pass unchanged:
  - download links hidden;
  - bold, table and list render;
  - images become alt text;
  - raw HTML is inert;
  - `javascript:` gives href `''`;
  - `_blank` with `noopener noreferrer`;
  - the user bubble gets no markup.
- [ ] **Step 6: Verify.**
  - Build the package.
  - Run the channel-web suite: `DOCKER_HOST=… pnpm --filter @ax/channel-web test`. PASS.
  - Run `pnpm lint:ui:prune` and then `pnpm lint`. PASS, with `composites-only-preset` at 6.
- [ ] **Step 7: Walk the `security-checklist`** (supply chain for the two moved dependencies; prompt injection for model output reaching the DOM).
  - Save the note to `~/ax-ui-eval/s7-before-after/s7-1/security-note.md`. It is local only; Task 4 pastes it into the PR body.
  - The note must cover:
    - the 7-day release age;
    - importer-only lockfile entries;
    - no install scripts;
    - each Task 1 guarantee and the test that pins it;
    - that nothing in channel-web can import react-markdown any more (pnpm doesn't hoist it into reach).
- [ ] **Step 8: Commit:** `refactor(channel-web): agent text, file bodies and artifact text render through the package Markdown`.

### Task 3: S7-1 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7-before-after/s7-1/REPORT.md` and its screenshots. These are local only and never committed.

- [ ] **Step 1: Run the Walk (Global Constraints) with the base checklist, plus:**
  - A reply with headings, a list, a table, inline and block code, a quote and a link. Everything renders, and the link opens in a new tab.
  - A reply that mentions a file it made. The `ax://artifact` link is hidden, and its chip shows instead.
  - Paste the Review Focus 1 inputs into a message, and ask the agent to echo them in a code block and as plain text. Everything is inert.
  - The Files tab opens a `.md` file, and the artifact preview opens a markdown artifact. Both render.
- [ ] **Step 2: Write the report:** a table per surface with the behaviour, the verdict and notes.
- [ ] **Step 3: Fix any "lost" finding** in its own commit with a test, then re-walk that surface.
- [ ] **Step 4: Clean up:** delete the minted session row and remove the "before" worktree.

### Task 4: S7-1 docs, gate and PR [tier: mechanical]

**Files:** all modify.
- `CLAUDE.md:154`: add `Markdown` to the list of what already comes from the package.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md:226-227`: the `Markdown` clause becomes "`Markdown` (the safe renderer: no raw HTML, a URL allowlist, images as alt text; callers hide links with a `hideLink` predicate)".
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:
  - line 56: markdown's frozen lists are gone, and chat's stay until S7-4 and S7b;
  - line 84: `.ax-md` is deleted.
- The roadmap S7 row: append "**S7-1 built**".

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Run the pre-PR gate.** Everything PASSes.
- [ ] **Step 3: Open the PR** with the Appendix B body:
  - title `(ds) @project-ax/ui S7-1: Markdown — the safe renderer moves into the package`;
  - the security note from Task 2;
  - the census numbers.

---

# S7-2 — Frame, Image, Progress (Tasks 5–13)

**Before starting:**
1. S7-1 is merged.
2. Run `git fetch origin main`.
3. Create the worktree: `git worktree add -b design/project-ax-ui-s7-2 ~/dev/ai/ax-next-ui-s7-2 origin/main`.
4. Copy `.ax-ds-task` into it and run `pnpm install`.
5. Run the Appendix A census and keep the output.

### Task 5: Package `Frame`, and `Card` `ref` [tier: sensitive]

**Files:**
- Create: `packages/ui/src/components/Frame.tsx`, `Frame.stories.tsx`, `packages/ui/src/__tests__/frame.test.tsx`
- Modify: `packages/ui/src/components/Card.tsx` (add `ref?: Ref<HTMLElement>`, on the root), `packages/ui/src/__tests__/surfaces.test.tsx`
- Modify: `packages/ui/src/tailwind/preset.ts`. Add `minHeight: { frame: '480px' }`.
- Modify: `packages/ui/src/index.ts`, `props.test-d.ts`, `ssr.test.tsx`

**Interfaces:**
- Produces:

```ts
type SrcdocSource = { srcdoc: string; url?: never; height?: number }; // height clamped 48–1200, default 280
type UrlSource = { url: string; srcdoc?: never; height?: never };    // absolute http(s) only; fills its container
export type FrameProps = (SrcdocSource | UrlSource) & {
  title: string;
  description?: string;
  loading?: boolean;          // transparent but in flow, with an AsyncState overlay
  loadingLabel?: string;      // default 'Loading'
  onLoad?: () => void;
  onMessage?: (data: unknown) => void; // only messages from THIS frame's window, origin 'null'
  ref?: Ref<FrameHandle>;
};
export interface FrameHandle { post(message: unknown): void }
```

- Module constants. These are plain literals: the drift guard (Task 8) reads them from the source.
  - `const SRCDOC_SANDBOX = 'allow-scripts';`
  - `const URL_SANDBOX = 'allow-scripts allow-downloads';`
  - `const FRAME_ALLOW = "camera 'none'; microphone 'none'; display-capture 'none'; geolocation 'none'";`
  - `const MIN_HEIGHT = 48;`, `const MAX_HEIGHT = 1200;`, `const DEFAULT_HEIGHT = 280;`

- [ ] **Step 1: Write the failing tests** in `frame.test.tsx`:
  - `it('sandboxes a srcdoc frame with scripts only')`:
    - `sandbox` is `allow-scripts`;
    - `allow` equals the `FRAME_ALLOW` string;
    - `referrerpolicy` is `no-referrer`;
    - it has `title`;
    - there is no `src`.
  - `it('sandboxes a url frame with scripts and downloads, never same-origin')`:
    - `sandbox` is `allow-scripts allow-downloads`;
    - the iframe HTML doesn't contain `allow-same-origin`.
  - `it('renders nothing for a url that is not absolute http(s)')`:
    - `javascript:alert(1)`, `/v/x`, `data:text/html,x` and `ftp://x.test/a` render no `iframe`;
    - there is one dev `console.error`.
  - `it('clamps the height and sets it as an attribute, never a style')`:
    - `height={10}` gives `'48'`, `50000` gives `'1200'`, and no height gives `'280'`;
    - `iframe.getAttribute('style')` is null.
  - `it('hides the frame while loading but keeps its size')`:
    - the iframe has `ax-opacity-0` and is still in the document;
    - `getByRole('status')` names `loadingLabel`.
  - `it('describes the frame')`:
    - `aria-describedby` points at an `ax-sr-only` element holding `description`.
  - `it('passes on only messages from its own window with origin null')`. Dispatch `new MessageEvent('message', { source, origin, data })` on `window`:
    - it passes for `source: iframe.contentWindow, origin: 'null'`;
    - it ignores `source: window`;
    - it ignores the right source with `origin: 'https://x.test'`.
  - `it('accepts nothing once the frame is gone, even a null source')`:
    - unmount the frame, or render it with `loading` and no window: a message with `source: null` is ignored.
  - `it('adds no message listener without onMessage')`:
    - spy on `window.addEventListener`; no `'message'` registration.
  - `it('post() sends to the frame window')`:
    - `ref.current.post({ t: 1 })` calls `iframe.contentWindow.postMessage` with `({ t: 1 }, '*')`.
  - `surfaces.test.tsx`: `it('Card forwards ref to its root')`.

  Then:
  - `props.test-d.ts`: `srcdoc` and `url` together are an error; `height` with `url` is an error; `className` is an error.
  - `ssr.test.tsx`: both modes, loading and not loading, with no `style=`.

  Run them and watch them FAIL.
- [ ] **Step 2: Implement.**
  - **The message listener** is registered in an effect only when `onMessage` is given. Read the latest callback from a ref.
  - **The gate:**
    1. `const win = iframeRef.current?.contentWindow ?? null;`
    2. Return when `win === null`, when `event.source !== win`, or when `event.origin !== 'null'`.
  - **`post`** calls `win?.postMessage(message, '*')`. Keep the `nosemgrep` justification today's VisualFrame carries: a sandboxed frame has an opaque origin, so there is no target origin to name.
  - **The url check:** `new URL(url)` in a try, and protocol `http:` or `https:`.
  - **Layout:**
    - srcdoc mode: `ax-relative` box; the iframe is `ax-block ax-w-full ax-border-0`.
    - url mode: `ax-relative ax-flex ax-flex-1 ax-flex-col ax-min-h-frame`; the iframe is `ax-flex-1 ax-w-full ax-rounded-md ax-border ax-border-line-border`.
  - Run `gen`.
- [ ] **Step 3: Run the package tests and typecheck.** PASS.
- [ ] **Step 4: Add the stories.**
  - Srcdoc: a small HTML doc that posts its height.
  - Loading.
  - Url: a story that points at `about:blank` is refused, so render the "nothing" state with a note in the story text.
  - Each is axe-clean.
- [ ] **Step 5: Commit:** `feat(ui): Frame — sandboxed srcdoc and content-origin frames, with the message gate in the package`.

### Task 6: Package `Image`; AxDesignMark, the welcome orb, the Slack picture [tier: integration]

**Files:**
- Create: `packages/ui/src/components/Image.tsx`, `Image.stories.tsx`, `packages/ui/src/__tests__/image.test.tsx`
- Modify: `packages/ui/src/tailwind/preset.ts`. Add `'image-lg': '128px'` to `height` and `width`.
- Modify: `index.ts`, `props.test-d.ts`, `ssr.test.tsx`
- Modify: `packages/channel-web/src/components/AxDesignMark.tsx`, `packages/channel-web/src/components/workspace/AgentConversation.tsx` (the welcome orb, about line 736), `packages/channel-web/src/components/workspace/AgentSlackBotChanges.tsx:350`
- Modify: `packages/channel-web/src/index.css`. Delete `.ax-pearl` and `.ax-pearl img` (lines 215–216).
- Test: the AxDesignMark, AgentSlackBotChanges and welcome tests that touch these images

**Interfaces:**
- Produces:

```ts
export interface ImageProps {
  src: string;               // chosen by code (an asset, a data: preview, a content-origin URL); never model output
  alt: string;               // '' = decorative: aria-hidden
  size: 'sm' | 'md' | 'lg' | 'fit'; // 20px / 26px / 128px tall, or natural size capped at its container
  shape?: 'square' | 'wide'; // default square; wide = fixed height, natural width (logos)
  invert?: boolean;          // a light logo on a dark theme
  framed?: boolean;          // hairline border and rounded corners
}
```

- [ ] **Step 1: Write the failing tests** in `image.test.tsx`:
  - `it('always sends no referrer')`;
  - `it('is decorative when alt is empty')`: `aria-hidden="true"` and `alt=""`;
  - `it('is named by alt')`: `getByRole('img', { name: 'Logo' })`;
  - `it('sizes from tokens only')`:
    - `sm` has `ax-h-avatar-sm`;
    - `lg` has `ax-h-image-lg`;
    - `fit` has `ax-max-w-full` and `ax-h-auto`;
    - `wide` has `ax-w-auto`;
    - there is no `width` or `height` attribute and no `style`;
  - `it('inverts with classes, not a style filter')`: `invert` gives `ax-invert` and `ax-hue-rotate-180`.

  Plus the SSR and type tests. Run them and watch them FAIL.
- [ ] **Step 2: Implement,** with the stories (Sizes, Wide logo, Inverted on dark, Framed, Fit), each axe-clean. Run `gen`, then run the tests. PASS.
- [ ] **Step 3: Swap the callers.**
  - **AxDesignMark:** `<Image src={…} alt="" size={small ? 'sm' : 'md'} />`. The 18px and 27px marks become 20px and 26px (look-only).
  - **The welcome orb:** `<Image src={pearlOrb} alt="" size="lg" />`, without the `.ax-pearl` box and overflow (look-only). Delete the CSS.
  - **The Slack picture preview:** `<Image src={dataUrl} alt="The new picture" size="lg" framed />`.
- [ ] **Step 4: Verify.**
  - Build the package. The affected channel-web tests PASS.
  - Run `pnpm lint:ui:prune && pnpm lint`. PASS, with `composites-only-preset` at 5.
- [ ] **Step 5: Commit:** `feat(ui): Image — token-sized images with no referrer; design mark, welcome orb and Slack picture on it`.

### Task 7: VisualFrame on `Frame` [tier: sensitive]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/visual/VisualFrame.tsx`, `visual/frame-messages.ts`
- Test: `visual/__tests__/frame-messages.test.ts`, the VisualFrame tests (`components/workspace/visual/__tests__/`)

**Interfaces:**
- Consumes: `Frame` and `FrameHandle` (Task 5); `Card`'s `ref`.
- Produces: `parseFrameMessage(data: unknown, pendingExports: …): FrameMessage | null`. The pending-exports type is unchanged. The `event` and `frame` parameters go: the gate is in `Frame`.

- [ ] **Step 1: Move the gate tests.** In `frame-messages.test.ts`, delete:
  - "ignores other windows, other origins and unknown types" (keep its unknown-type half as a data case);
  - "accepts nothing when no frame is mounted, even a null source".

  Task 5 pins both in the package. Change the remaining calls to `parseFrameMessage(data, pending)`. Run the tests and watch them FAIL to compile.
- [ ] **Step 2: Re-pin the VisualFrame tests.**
  - `iframe.style.height` `'280px'` and `'400px'` become `iframe.getAttribute('height')` `'280'` and `'400'`.
  - The `opacity-0` class assert becomes `ax-opacity-0`.
  - Keep every behavioural test, unchanged:
    - sandbox `allow-scripts` and the allow string;
    - the describedby text with `ax-sr-only`;
    - the IntersectionObserver-stub visibility tests;
    - BUG-2 and BUG-3, RF3–RF5;
    - downloads and PNG export.
- [ ] **Step 3: Implement.**
  - `<Card ref={cardRef} …>` replaces the wrapper `div`. `useWatched(cardRef)` is unchanged.
  - `<Frame ref={frameRef} srcdoc={doc} title={…} description={…} height={height} loading={!ready} loadingLabel="Loading visual" onLoad={…} onMessage={(data) => handle(parseFrameMessage(data, pendingExports))} />` replaces the raw iframe, the `style` box and the AsyncState overlay.
  - `frameRef.current?.post(…)` replaces `contentWindow.postMessage(…, '*')` and its `nosemgrep` comment.
  - `clampHeight` and `VISUAL_MIN_HEIGHT`/`VISUAL_MAX_HEIGHT` stay. The guard in Task 8 pins them equal to `Frame`'s.
  - `visual-doc.ts` doesn't change: the hostile browser suite needs it import-free.
- [ ] **Step 4: Verify.** The VisualFrame, frame-messages and `visual-doc` tests PASS. `grep -n "<iframe\|style=" visual/VisualFrame.tsx` prints nothing.
- [ ] **Step 5: Commit:** `refactor(channel-web): chat visuals render in the package Frame; the frame message gate moves with it`.

### Task 8: ArtifactPreview on `Frame` and `Image`; the drift guard [tier: sensitive]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/ArtifactPreview.tsx`
- Modify: `scripts/__tests__/artifact-frame-strings-drift.test.js`
- Test: the ArtifactPreview tests

- [ ] **Step 1: Rewrite the drift guard first, so it fails.**
  - Add `frame: 'packages/ui/src/components/Frame.tsx'` and `visualFrame: 'packages/channel-web/src/components/workspace/visual/VisualFrame.tsx'` to `FILES`.
  - `checkDrift` now asserts:
    1. `literalOf(frame, 'URL_SANDBOX') === literalOf(origin, 'WRAPPER_FRAME_SANDBOX')`.
    2. `literalOf(frame, 'FRAME_ALLOW')`, `literalOf(origin, 'WRAPPER_FRAME_ALLOW')` and `literalOf(visualDoc, 'UNTRUSTED_FRAME_ALLOW')` are all equal.
    3. `literalOf(frame, 'SRCDOC_SANDBOX') === literalOf(visualDoc, 'VISUAL_IFRAME_SANDBOX')`.
    4. `Frame`'s `MIN_HEIGHT` and `MAX_HEIGHT` equal `visual-doc`'s `VISUAL_MIN_HEIGHT` and `VISUAL_MAX_HEIGHT`.
    5. `Frame.tsx` has exactly two `<iframe` tags. Each has `sandbox={SRCDOC_SANDBOX}` or `sandbox={URL_SANDBOX}`, plus `allow={FRAME_ALLOW}` and `referrerPolicy="no-referrer"`.
    6. `allow-same-origin` appears in none of `Frame.tsx`, `visual-doc.ts` and `ArtifactPreview.tsx`.
    7. `ArtifactPreview.tsx` and `VisualFrame.tsx` contain no `<iframe`. ArtifactPreview renders `<Frame` with `url=`, and VisualFrame renders `<Frame` with `srcdoc=`.
    8. Kept from today: `topLevelWrapper` and `downloadPage` use the wrapper strings; `WRAPPER_CSS` equals `STANDALONE_PAGE_CSS`; `MAX_HTML_TRANSFORM_BYTES` equals `HTML_COPY_MAX_PAGE_BYTES`.
  - Drop today's `IFRAME_SANDBOX` check and the ArtifactPreview import-from-visual-doc check (replaced by 1, 2 and 7).
  - Add drifted-copy self-tests: a changed `URL_SANDBOX`, a changed `FRAME_ALLOW`, and an `allow-same-origin` added to `Frame.tsx`. Each makes `checkDrift` report.
  - Run `pnpm test:scripts`. Expected: FAIL on 7, because ArtifactPreview still has its own iframe.
- [ ] **Step 2: Implement ArtifactPreview.**
  - `<Frame url={token.value.url} title={title} />` replaces the raw iframe and `IFRAME_SANDBOX`. Drop the `UNTRUSTED_FRAME_ALLOW` import.
  - `checkContentOriginUrl` still runs first and is unchanged. `Frame`'s absolute-URL check is a second, generic layer.
  - The image preview becomes `<Stack align="center"><Image src={token.value.url} alt={title} size="fit" /></Stack>`. `Inline`'s `justify` has no `center`.
  - The `pre` text preview stays frozen (`CodeBlock` is S7b).
  - Update the file's header comment: the sandbox, allow and referrer strings now live in the package `Frame`, and the drift guard pins them to the content origin's.
- [ ] **Step 3: Re-pin the ArtifactPreview tests.** Attribute asserts stay as they are: sandbox, allow, `referrerpolicy` and title. Drop any `min-h-[480px]` class assert.
- [ ] **Step 4: Verify.** `pnpm test:scripts` and the ArtifactPreview tests PASS.
- [ ] **Step 5: Commit:** `refactor(channel-web): artifact previews render in the package Frame and Image; the drift guard reads Frame`.

### Task 9: BrandMark and BrandingTab logos on `Image` [tier: integration]

**Files:**
- Modify: `packages/channel-web/src/components/BrandMark.tsx`, `packages/channel-web/src/components/admin/BrandingTab.tsx` (its `PreviewTile`)
- Test: the BrandMark and BrandingTab tests

- [ ] **Step 1: Write the failing tests.**
  - BrandMark: with a light-only custom logo in dark mode, the logo `img` has `ax-invert`; in light mode it doesn't. The full logo is named by the product name, and the icon logo is decorative.
  - BrandingTab's preview tile: the same `invert` assert on the dark tile.

  Today's code inverts through `style={{ filter }}`. These asserts replace any `style.filter` asserts. Run them and watch them FAIL.
- [ ] **Step 2: Implement.**
  - BrandMark:
    - the icon logo is `<Image src alt="" size={…} invert={dark && !branding.dark} />`;
    - the full logo is `<Image src alt={name} size={…} shape="wide" invert={…} />`;
    - sizes: `logoHeight` 20 becomes `sm` and 30 becomes `md` (look-only).
  - PreviewTile: the same, with `sm` and `md`. The tile backgrounds stay frozen.
  - `iconStyle`, `fullStyle`, `imgStyle` and `INVERT_FILTER` are deleted.
- [ ] **Step 3: Verify.**
  - Tests PASS.
  - `pnpm lint:ui:prune && pnpm lint`. PASS.
  - `no-style-prop` is now 0: run Appendix A.
- [ ] **Step 4: Commit:** `refactor(channel-web): brand logos render through Image; inversion is a class, not an inline style`.

### Task 10: Package `Progress`; FileTile and StorageTab [tier: integration]

**Files:**
- Create: `packages/ui/src/components/Progress.tsx`, `Progress.stories.tsx`, `packages/ui/src/__tests__/progress.test.tsx`
- Modify: `packages/ui/src/components/FileTile.tsx`. Its `PROGRESS` classes and the `<progress>` move into `Progress`, and FileTile renders `<Progress label={name} value={percent(progress)} />`.
- Modify: `index.ts`, `props.test-d.ts`, `ssr.test.tsx`
- Modify: `packages/channel-web/src/components/admin/StorageTab.tsx:155-161` and its test
- Delete: `packages/channel-web/src/components/ui/progress.tsx`, `packages/channel-web/src/components/ui/__tests__/progress-value.test.tsx`
- Modify: `packages/channel-web/package.json` (drop `@radix-ui/react-progress`), `pnpm-lock.yaml`
- Modify: `packages/channel-web/src/__tests__/theme-contrast.test.ts:658-660`

**Interfaces:**
- Produces: `export interface ProgressProps { label: string; value: number; max?: number; valueText?: string }`.
  - `max` defaults to 100. A non-finite `max` or one ≤ 0 becomes 100.
  - `value` is clamped to `[0, max]`; `NaN` becomes 0.

- [ ] **Step 1: Write the failing tests** in `progress.test.tsx`:
  - `it('is a native progressbar named by label')`;
  - `it('clamps')`:
    - value −5 gives `'0'`; value 150 with max 100 gives `'100'`;
    - `NaN` gives `'0'`; `Infinity` gives `'100'`;
    - `max={0}` gives `max` `'100'`;
  - `it('sets aria-valuetext from valueText')`.

  The FileTile tests stay as they are and must still pass. Re-pin the StorageTab tests:
  - `getByRole('progressbar', { name: 'Storage used' })`, then the `value` and `max` attributes and `aria-valuetext`;
  - the over-limit case shows `value === max`.

  Run them and watch them FAIL.
- [ ] **Step 2: Implement.**
  - `Progress`, and FileTile on top of it.
  - StorageTab: `<Progress label="Storage used" value={limit > 0 ? used : 0} max={limit > 0 ? limit : 1} valueText={line} />`. The `h-1` height goes (look-only).
- [ ] **Step 3: Delete the shadcn module, its test and the dependency.**
  - First, `grep -rn "components/ui/progress\|react-progress" packages/channel-web --include='*.ts' --include='*.tsx' --exclude-dir=node_modules` prints only the files being deleted.
  - Run `pnpm install`. The lockfile only loses channel-web importer lines, plus the `@radix-ui/react-progress` package entries if nothing else uses them.
- [ ] **Step 4: Re-pin the theme-contrast anti-vacuity check** at lines 658–660 to a file that still paints `bg-primary`. Find it with `grep -rln "bg-primary" packages/channel-web/src --include='*.tsx'`; `components/BrandMark.tsx` today.
- [ ] **Step 5: Verify.** The package tests, StorageTab, FileTile and theme-contrast PASS.
- [ ] **Step 6: Add the `Progress` stories** (Empty, Half, Full, Over max). Run `stories:update` (Docker) once for S7-2's three new exports, and commit the screenshots. This is S7-2's last package task.
- [ ] **Step 7: Commit:** `feat(ui): Progress — one native progress bar for uploads and storage; shadcn progress deleted`.

### Task 11: S7-2 lint lock, and the security-checklist [tier: sensitive]

This task writes one-way ratchet state.

**Files:**
- Modify: `eslint.config.mjs`. In the channel-web block:
  - `no-raw-elements` `elements` appends `'img', 'iframe', 'progress'`;
  - `uiModules` appends `'progress'`;
  - the block comment names S7-2 (Image, Frame, Progress).
- Modify: `packages/eslint-plugin-ui/rules/no-raw-elements.js`. Add `add('img', 'Image')`, `add('iframe', 'Frame')` and `add('progress', 'Progress')`.
- Modify: `packages/eslint-plugin-ui/__tests__/rules.test.js`:
  - the default-options valid case `<img src="x" />` becomes `<video src="x" />`;
  - add invalid cases for `<img>`, `<iframe>` and `<progress>`, with their messages.
- Modify: `scripts/__tests__/ui-lint-wiring.test.js`
- Modify: `eslint-suppressions.json` (pruned only)

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Write the failing wiring tests:**
  - a new channel-web file that renders `<img>`, `<iframe>` or `<progress>` errors with `ax-ui/no-raw-elements`;
  - one that imports `@/components/ui/progress` errors with `ax-ui/no-internal-imports`.

  Run `pnpm test:scripts && pnpm test:eslint-rules` and watch them FAIL.
- [ ] **Step 3: Widen the lists** and add the replacements.
- [ ] **Step 4: Prove nothing is frozen.**
  - Run the raw-tag census in Appendix A. It prints nothing.
  - Run `pnpm lint:ui:prune`, then `pnpm lint`. PASS.
  - `git diff eslint-suppressions.json` adds no entry. Never run `lint:ui:suppress`.
- [ ] **Step 5: Check the ratchet.** After committing (it reads `HEAD`, not the working tree), `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ui-suppressions-ratchet: ok`.
- [ ] **Step 6: Walk the `security-checklist`** for frames and images. Save the note to `~/ax-ui-eval/s7-before-after/s7-2/security-note.md`, local only. It covers:
  - **Sandbox escape:**
    - both sandbox strings, and no `allow-same-origin`;
    - the permissions policy and `no-referrer`;
    - the absolute-http(s) url check, after `checkContentOriginUrl`;
    - the message gate (source plus `'null'` origin; no listener without `onMessage`);
    - the visual CSP still lives inside the srcdoc document (`visual-doc.ts`);
    - the WebRTC and child-frame guard is unchanged: `visual-doc.ts` still inlines `@ax/frame-guard`'s runtime into every visual, and the content-origin wrapper still guards artifacts. `frame-guard-drift.test.ts` and `frame-runtime.test.ts` still pass;
    - every row of the "Security guarantees" table has a passing test.
  - **Prompt injection:**
    - model-authored HTML runs only in the opaque-origin sandbox;
    - frame messages still pass `parseFrameMessage`'s type allowlist, `clampHeight` and the 15 MB PNG bound;
    - model output never becomes an `Image` `src`, because markdown images stay alt text.
  - **Supply chain:** no dependency added; `@radix-ui/react-progress` removed.
- [ ] **Step 7: Commit:** `chore(lint): ban raw img, iframe and progress and the shadcn progress module in channel-web`.

### Task 12: S7-2 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7-before-after/s7-2/REPORT.md`. Local only, never committed.

- [ ] **Step 1: Run the Walk with the base checklist, plus:**
  - A visual that resizes after load: the height follows, with no flash. A visual scrolled off-screen still finishes loading. Download PNG and the HTML download both work.
  - HTML, image and PDF artifact previews. A broken artifact shows the error state and Try again.
  - A custom logo: upload a light-only logo, switch to dark, and the logo inverts. Check the Branding preview tiles too.
  - Admin, Storage: the bar, its numbers and the over-limit state.
  - Uploading an attachment shows progress.
  - The welcome orb, and the Slack bot picture preview.
- [ ] **Step 2: Write the report; fix any "lost" finding** with a test; re-walk.
- [ ] **Step 3: Clean up:** the session row and the "before" worktree.

### Task 13: S7-2 docs, gate and PR [tier: mechanical]

**Files:** all modify.
- `CLAUDE.md:154`: add `Frame`, `Image` and `Progress`; lint also rejects raw `<img>`, `<iframe>` and `<progress>`.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md:227-228`:
  - the `Frame` clause becomes "sandboxed iframe: an already-prepared `srcdoc` with auto-height, or an absolute content-origin `url`; it owns the sandbox, permissions and referrer policy and the message gate";
  - the `Chart` clause becomes "(deferred: no caller yet; chat visuals draw charts inside the sandboxed frame)".
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md:233-235`: "the visual-frame wiring" is no longer a composite candidate. VisualFrame renders the package `Frame`.
- `DESIGN.md`: if it describes logo inversion or the progress bar, say they are `Image invert` and `Progress`.
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md:84`: `.ax-pearl` is deleted.
- The roadmap S7 row: "**S7-2 built**".

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Run the pre-PR gate.**
- [ ] **Step 3: Open the PR:**
  - title `(ds) @project-ax/ui S7-2: Frame, Image, Progress — and lint bans raw img, iframe and progress`;
  - the Appendix B body with the security note and the census.
- [ ] **Step 4: Watch code scanning.**
  - The frame's `postMessage(…, '*')` and its message listener now live in a new file, `packages/ui/src/components/Frame.tsx`. VisualFrame had three `nosemgrep`-justified send sites; Frame has one.
  - If the CodeQL rollup fails while every Analyze job is green, a new alert was raised. Look it up with `gh api repos/{owner}/{repo}/code-scanning/alerts?ref=<branch>`.
  - Fix the code. Never dismiss the alert.

---

# S7-3 — Composer (Tasks 14–21)

**Before starting:**
1. S7-2 is merged.
2. Create the worktree: `git worktree add -b design/project-ax-ui-s7-3 ~/dev/ai/ax-next-ui-s7-3 origin/main`.
3. Copy `.ax-ds-task`, run `pnpm install`, and run the census.

### Task 14: Package `FilePicker`; the Branding and Slack picture inputs [tier: integration]

**Files:**
- Create: `packages/ui/src/components/FilePicker.tsx`, `FilePicker.stories.tsx`, `packages/ui/src/__tests__/file-picker.test.tsx`
- Modify: `index.ts`, `props.test-d.ts`, `ssr.test.tsx`
- Create: `packages/channel-web/src/test-utils/file-input.ts`. It exports `fileInputFor(button: HTMLElement): HTMLInputElement`, which returns the `input[type=file]` in the button's parent and throws when there is none.
- Modify: `packages/channel-web/src/components/admin/BrandingTab.tsx` (the raw file input and its Upload/Replace button), `packages/channel-web/src/components/workspace/AgentSlackBotChanges.tsx` (the "Image file" input and its button)
- Test:
  - `components/admin/__tests__/BrandingTab.test.tsx` (3 uses of `getByLabelText('Light logo file')`);
  - `AgentSlackBotChanges.test.tsx:139,256`;
  - `AgentSlackBot.test.tsx:1030,1283` (`getByLabelText('Image file')`).

**Interfaces:**
- Produces:

```ts
export interface FilePickerProps {
  label: string;                         // the button's visible label; with hideLabel, its accessible name
  accept: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;      // only when at least one file was chosen
  disabled?: boolean;                    // the button and the input
  intent?: ButtonIntent;
  size?: ButtonSize;
  icon?: LucideIcon;                     // required when hideLabel
  hideLabel?: boolean;                   // icon-only (IconButton)
  'aria-label'?: string;                 // a fuller name for the visible label (must contain it)
}
```

- DOM contract, pinned by a test: one inline wrapper holds the button and then the input.

- [ ] **Step 1: Write the failing tests** in `file-picker.test.tsx`:
  - `it('opens the hidden input from the button')`: a spy on the input's `click` fires when the button is clicked.
  - `it('hands over the chosen files and resets the input')`:
    - `fireEvent.change(input, { target: { files: [a, b] } })` calls `onFiles([a, b])`;
    - `input.value` is `''` afterwards.
  - `it('ignores a change with no files')`.
  - `it('keeps the input out of reach')`:
    - the input has `aria-hidden="true"`, `tabIndex -1`, class `ax-sr-only`, `accept` and `multiple`;
    - `getAllByRole('button')` finds only the button.
  - `it('the input sits beside its button')`: `button.parentElement.querySelector('input[type=file]')` is the input.
  - `it('is icon-only with hideLabel')`: `getByRole('button', { name: label })`.
  - `it('disabled disables both')`.

  Plus the SSR and type tests. Run them and watch them FAIL.
- [ ] **Step 2: Implement** on `Button` or `IconButton` (`IconButton` when `hideLabel`). Add the stories (Default, Icon-only, Disabled), each axe-clean; Task 15 runs `stories:update`. Then run the package tests. PASS.
- [ ] **Step 3: Swap the callers.**
  - **BrandingTab:** `<FilePicker label={present ? 'Replace' : 'Upload'} aria-label={`${present ? 'Replace' : 'Upload'} ${subject}`} accept={ACCEPT} size="sm" onFiles={(files) => onFile(files[0])} />`. The `onFile` body is the old `onChange` body: type and size checks, unchanged.
  - **AgentSlackBotChanges:** `<FilePicker label={…the button's current text…} accept={ALLOWED_LOGO_TYPES.join(',')} intent="secondary" disabled={busy} onFiles={…} />`.
- [ ] **Step 4: Re-pin the 7 test call sites** to `fileInputFor(screen.getByRole('button', { name: … }))`. Keep the file and the assertions as they are.
- [ ] **Step 5: Verify.** The tests PASS. `pnpm lint:ui:prune && pnpm lint` PASS; two raw `input`s are gone from the census.
- [ ] **Step 6: Commit:** `feat(ui): FilePicker — one button-driven file picker; Branding and Slack picture inputs on it`.

### Task 15: Package `Composer` [tier: integration]

**Files:**
- Create: `packages/ui/src/components/Composer.tsx`, `Composer.stories.tsx`, `packages/ui/src/__tests__/composer.test.tsx`
- Modify: `packages/ui/src/tailwind/preset.ts`:
  - a `fieldSizingUtilities` plugin: `.field-sizing-content { field-sizing: content }`;
  - `maxHeight.composer: 'min(40vh, 320px)'`;
  - `minHeight['composer-roomy']: '164px'`.
- Modify: `index.ts`, `props.test-d.ts`, `ssr.test.tsx`

**Interfaces:**
- Consumes: `FieldBaseProps` and the internal `FieldFrame` (S6a-2); `FilePicker` (Task 14); `IconButton`.
- Produces:

```ts
export interface ComposerProps extends FieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onSend: () => void;
  sendDisabled?: boolean;
  sendDisabledReason?: string;       // aria-disabled and focusable, with this as its description
  busy?: boolean;                    // a send is in flight: textarea readOnly, Send aria-busy
  disabled?: boolean;                // textarea and Attach disabled
  onStop?: () => void;               // given: the action is Stop instead of Send
  stopping?: boolean;                // Stop is busy
  attach?: { accept: string; multiple?: boolean; onFiles: (files: File[]) => void; disabled?: boolean };
  tools?: ReactNode;                 // after Attach in the action row (Today's agent picker)
  leading?: ReactNode;               // a decorative mark before the textarea
  spacious?: boolean;                // the welcome composer: taller
  fieldRef?: Ref<HTMLTextAreaElement>;
  actionRef?: Ref<HTMLButtonElement>;
}
```

- [ ] **Step 1: Write the failing tests** in `composer.test.tsx`:
  - `it('names the group and the textarea by label')`: `getByRole('group', { name: 'Message Quill' })` contains `getByRole('textbox', { name: 'Message Quill' })`.
  - `it('Enter sends and Shift+Enter does not')`:
    - `keyDown(textarea, { key: 'Enter' })` calls `onSend` once and prevents default;
    - with `shiftKey` it doesn't call `onSend`.
  - `it('Enter that commits an IME composition never sends')`:
    - `{ key: 'Enter', isComposing: true }` doesn't send;
    - `{ key: 'Enter', keyCode: 229 }` doesn't send.

    This is the bug fix: ChatComposer sent on any Enter. Required by the bug-fix policy.
  - `it('Enter does nothing while Send is disabled or busy, or while Stop is shown')`.
  - `it('Send becomes Stop on the same button, so focus stays')`:
    - focus Send, then rerender with `onStop`;
    - `document.activeElement` is the same node, now named "Stop".
  - `it('stopping makes Stop busy, not a new label')`: `aria-busy="true"`, with the name still "Stop".
  - `it('sendDisabledReason keeps Send focusable and described')`.
  - `it('busy makes the textarea read-only and Send busy')`.
  - `it('attach opens a FilePicker named "Attach a file", after the textarea in DOM order')`.
  - `it('puts the only action inline when there is no attach, tools or leading')`: the action shares the textarea's row.
  - `it('error is announced and invalid is separate')`:
    - `error` gives `role=alert` and is part of the description;
    - `invalid={false}` with an error gives no `aria-invalid`.
  - `it('merges a caller aria-describedby after its own')`.
  - `it('forwards fieldRef and actionRef')`.

  Plus `ssr.test.tsx` (default, spacious, busy, with an error; no `style=`) and the type tests (`className` is an error; `onSend` is required). Run them and watch them FAIL.
- [ ] **Step 2: Implement.**
  - **The frame:** `role="group"`, `aria-label={label}`, a border on `ax-border-line-input`, `focus-within:` ring, `ax-rounded-lg`, the surface background.
  - **The textarea:** rendered through `FieldFrame`, so it gets the label (use `hideLabel` as given), the description, the error and `aria-describedby`. Its classes: `rows={1}`, `ax-field-sizing-content ax-max-h-composer ax-resize-none ax-w-full`, borderless.
  - **The action:** one `IconButton` at a fixed position.
    - Send: `ArrowUp`, label "Send", `intent="primary"`.
    - Stop: `Square`, label "Stop", same intent, `busy={stopping}`.
  - **Attach:** `FilePicker` with `hideLabel`, `icon={Paperclip}` and label "Attach a file".
  - **Enter:** `e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229`. On a match, call `preventDefault`, then `onSend()` only if the action is Send and it is enabled and not busy.
  - Run `gen`, then the package tests. PASS.
- [ ] **Step 3: Add the stories:** Default, With attach and tools, Spacious, Busy, Stop, Stopping, Send disabled with a reason, Error. Each is axe-clean. Run `stories:update` (Docker) once for `FilePicker` and `Composer`, and commit the screenshots.
- [ ] **Step 4: Commit:** `feat(ui): Composer — a growing textarea with Attach, tools and Send/Stop; IME-safe Enter`.

### Task 16: AgentConversation and HomeComposer on `Composer` [tier: integration]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentConversation.tsx`. The composer slot is about lines 960–1020; the user bubble is about line 1224.
- Modify: `packages/channel-web/src/components/workspace/HomeComposer.tsx`
- Create: `packages/channel-web/src/lib/chat-layout.ts`. `CHAT_CONTENT_CLASS` moves here, unchanged.
- Modify: `packages/channel-web/src/components/workspace/TodayView.tsx` (the `CHAT_CONTENT_CLASS` import path)
- Delete: `packages/channel-web/src/components/workspace/ChatComposer.tsx`
- Test:
  - `HomeComposer.test.tsx:92-107`;
  - `AgentConversationStop.test.tsx:145-161`;
  - `AgentConversationWrap.test.tsx`;
  - `workspace-attachment-seam.test.tsx`;
  - the AgentConversation composer and attach tests.

- [ ] **Step 1: Rebase check.** If S5b has merged, take its TodayView and HomeComposer page frame and re-apply this task inside it.
- [ ] **Step 2: Write the failing tests.**
  - `AgentConversationWrap.test.tsx`: add `it('keeps the line breaks of a sent message')`. A user message `'a\nb'` renders its bubble with `whitespace-pre-wrap`; S7-4 re-pins this to `Message`.
  - `AgentConversationStop.test.tsx`: replace the `size-9` / `max-md:size-11` loop with `expect(stop).toBe(sendBefore)` (same node). Where it reads "Stopping", the name is "Stop" with `aria-busy="true"`.
  - `HomeComposer.test.tsx:92-107`:
    - drop `toHaveClass('ax-composer')`, `ax-composer-well`, `max-w-[900px]`/`mx-auto`/`px-6`, and the region `firstElementChild` class assert (all look-only);
    - keep the group names, `agentInput.className === todayInput.className`, Attach after the textbox, and Scheduler shown only in Today's frame.

  Run them and watch them FAIL.
- [ ] **Step 3: Implement.**
  - **AgentConversation:**
    - `<Composer label={`Message ${agent.name}`} hideLabel value={draft} onChange={setDraft} placeholder={`Message ${agent.name}`} onSend={send} sendDisabled={busy || held || attachBlock !== null} disabled={busy || held} attach={{ accept: ATTACHMENT_ACCEPT, multiple: true, onFiles: add, disabled: busy || held }} leading={<AxDesignMark small />} spacious={welcome} fieldRef={fieldRef} actionRef={actionRef} aria-describedby={composerNote !== undefined ? composerNoteId : undefined} onStop={showStop ? <today's handler> : undefined} stopping={stopping} />`. These are today's `ChatComposer` props one for one: the `input` object's fields become the top-level props.
    - Check what `add` takes today; if it takes a `FileList`, adapt it to `File[]`. The existing comment "Attachment holds must leave the field available to fix the message" stays beside `disabled`.
    - the announcer, the attachment-chip row, the attach-block note and the composer note stay as they are (frozen until S7-4);
    - add `whitespace-pre-wrap` to the frozen user bubble.
  - **HomeComposer:** the same `Composer`, with `tools={agentSelector}`. Keep the chips row, the blocked reason and the status as they are.
  - **`CHAT_CONTENT_CLASS`:** move it to `lib/chat-layout.ts` and update its imports in AgentConversation, HomeComposer and TodayView.
  - **Delete `ChatComposer.tsx`.** First, `grep -rn "ChatComposer" packages/channel-web/src` lists only comments, which you reword.
- [ ] **Step 4: Verify.** The channel-web suite PASSes. `pnpm lint:ui:prune && pnpm lint` PASS, with `composites-only-preset` at 1.
- [ ] **Step 5: Commit:** `refactor(channel-web): chat and Today composers are the package Composer; ChatComposer deleted`.

### Task 17: TaskReplyBox's compact reply on `Composer` [tier: integration]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/TaskReplyBox.tsx` (compact branch, lines 272–311; imports at lines 58–61)
- Test: the TaskReplyBox tests

- [ ] **Step 1: Re-pin the tests first.**
  - Name the textbox by its label.
  - The description order becomes: helper (when it is visible), then the error, then the hidden helper. Use `toHaveAccessibleDescription` with a regex where the order changed.
  - `aria-invalid` appears only for a rule failure.

  Run them and watch them FAIL where they read shadcn structure.
- [ ] **Step 2: Implement.** Inside the kept `<Form hidden={formHidden} onSubmit={() => void send()}>`:

  ```tsx
  <Composer
    label={label}
    hideLabel
    id={`${ids}-text`}
    fieldRef={setTextarea}
    actionRef={sendButton}
    value={text}
    onChange={onChange}
    placeholder="Reply…"
    onSend={() => void send()}
    busy={sending}
    sendDisabled={sending || text.trim() === ''}
    sendDisabledReason={sending ? undefined : 'Write a reply first.'}
    description={enabled ? undefined : helper}
    aria-describedby={enabled ? helperId : undefined}
    error={failure?.line}
    invalid={failure?.rule === true}
  />
  ```

  - When `enabled`, render `<Text visuallyHidden id={helperId}>{helper}</Text>`, followed by the receipt.
  - The Composer's Enter replaces `onKeyDown`'s compact branch. The full (non-compact) form doesn't change.
  - Drop the shadcn `field` and `input-group` imports and the `cn` import if it is unused.
- [ ] **Step 3: Verify.** The tests PASS, and `pnpm lint:ui:prune && pnpm lint` PASS with `no-internal-imports` at 0.
- [ ] **Step 4: Commit:** `refactor(channel-web): the compact task reply is the package Composer`.

### Task 18: S7-3 cleanup — shadcn field parts, composer CSS and tokens [tier: integration]

**Files:**
- Delete: `packages/channel-web/src/components/ui/input-group.tsx`, `input.tsx`, `textarea.tsx`, `field.tsx` and `label.tsx`, plus the shadcn tests that only exercise them.
- Modify: `packages/channel-web/src/components/ui/__tests__/invalid-outline.test.tsx`. Move its scan "no source file uses the bare aria-invalid: variant" (lines 71–81) into `packages/channel-web/src/__tests__/aria-invalid-variant.test.ts`, and delete the rest with the modules.
- Modify: `packages/channel-web/package.json` (drop `@radix-ui/react-label`), `pnpm-lock.yaml`
- Modify: `packages/channel-web/src/index.css`:
  - delete `.ax-composer-well`, `.ax-composer`, `.ax-composer-welcome` and `.ax-composer-input`, plus their `@media (max-width: 767px)` rules (drop the block if it ends up empty);
  - delete the tokens `--composer-start`, `--composer-end`, `--shadow-composer`, `--radius-well`, `--send`, `--send-foreground` and `--send-hover` from all three theme blocks.
- Modify: `packages/channel-web/tailwind.config.ts` (the `send` colour, line 33; `well` radius, line 83), `packages/channel-web/src/components/ui/button.tsx` (the `send` variant)
- Modify: `packages/channel-web/src/__tests__/theme-contrast.test.ts`. Remove `['--send','--send-foreground']` from `ACCENT_PAIRS` (line 188) and `['components/ui/button.tsx','send']` from `HOVER_SITES` (line 1272).
- Modify: `eslint.config.mjs`. The channel-web block comment no longer says the composers' imports "stay frozen until S7".
- Modify: `packages/eslint-plugin-ui/rules/no-raw-elements.js`. `add('input', 'TextField / Checkbox / Switch / RadioGroup / FilePicker')`.

- [ ] **Step 1: Prove each deletion is unreferenced.**
  - `grep -rnE "components/ui/(input-group|input|textarea|field|label)['\"]" packages/channel-web/src` lists only `ui/` files being deleted.
  - `grep -rnE "variant=\"send\"|bg-send|text-send|rounded-well|--send|--composer|--shadow-composer|--radius-well|ax-composer" packages/channel-web/src DESIGN.md` lists only the lines this task edits, and DESIGN.md (Task 21).
- [ ] **Step 2: Move the aria-invalid scan, then delete.** Run `pnpm install`. The lockfile only loses lines.
- [ ] **Step 3: Verify.**
  - channel-web suite and theme-contrast PASS.
  - `pnpm test:eslint-rules` PASSes.
  - `pnpm lint:ui:prune && pnpm lint` PASS.
  - The ratchet prints `ok`.
- [ ] **Step 4: Commit:** `chore(channel-web): delete shadcn input-group, input, textarea, field and label, and the composer well's CSS and tokens`.

### Task 19: The composer layout script [tier: mechanical]

**Files:**
- Modify: `scripts/check-workspace-composer-layout.mjs`

- [ ] **Step 1: Update the locators.**
  - Replace the stale `.group\/thread` locator (line 51) with `page.getByRole('region', { name: 'Conversation with Quill' })`.
  - The `textbox`, the "Send" button and the "Message Quill" group already match.
  - Change any assert on the well or the input height into an assert on behaviour: the composer is fully visible, with no sideways scroll at 320 and 390.
- [ ] **Step 2: Run it** against `pnpm --filter @ax/channel-web dev` (port 5173), per its header. All 8 viewports pass.
- [ ] **Step 3: Commit:** `test(scripts): the composer layout check follows the package Composer`.

### Task 20: S7-3 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7-before-after/s7-3/REPORT.md`. Local only.

- [ ] **Step 1: Run the Walk with the base checklist, plus:**
  - Enter sends. Shift+Enter adds a line, and the bubble shows it. With a Japanese IME, Enter commits the text and doesn't send.
  - Stop: focus stays on the button while it is busy. After the reply stops, the button is Send again and focus moves to the field (the TASK-688/790 restore, as before).
  - Attach: Enter or Space on the button opens the picker. Picking the same file twice works.
  - Today's composer:
    - the agent picker (one agent, and several);
    - sending opens the agent's conversation;
    - a blocked reason shows.
  - A task's compact reply:
    - the helper while paused;
    - a send failure shows the error, and a rule failure marks the field invalid;
    - the receipt.
  - Branding: upload and replace a logo; a wrong type shows the error. The Slack bot picture: choose, preview, save.
  - The spacious welcome composer at 390.
- [ ] **Step 2: Write the report; fix "lost" findings** with tests; re-walk.
- [ ] **Step 3: Clean up.**

### Task 21: S7-3 docs, gate and PR [tier: mechanical]

**Files:** all modify.
- `CLAUDE.md:154`: add `Composer` and `FilePicker`.
- `DESIGN.md`:
  - delete the front-matter `composer-well` (line 51) and `composer-inset` (line 56);
  - lines 125, 133, 137 and 141 drop the well and `--shadow-composer`;
  - line 151 becomes "**Composer.** The package `Composer`: a bordered, growing field with Attach, any tools and Send/Stop; Enter sends and Shift+Enter adds a line".
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md:226`: the `Composer` clause becomes "`Composer` (a growing field, attachments through `FilePicker`, Send/Stop)". Add `FilePicker` to the §5.4 list with "(not in the first list: three raw file inputs needed it)".
- `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:26`: the last sentence "The two composers' `input-group` and `field` imports and three file inputs stay frozen until S7." becomes "S7-3 replaced the two composers and the three file inputs (`Composer`, `FilePicker`), so nothing is frozen under `no-internal-imports` any more."
- The roadmap S7 row: "**S7-3 built**".
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:
  - tick lines 150, 151 and 152;
  - line 84: the composer classes are deleted, and only `.ax-brand` remains (S8).

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Run the pre-PR gate.**
- [ ] **Step 3: Open the PR:**
  - title `(ds) @project-ax/ui S7-3: Composer and FilePicker — the last shadcn field imports leave channel-web`;
  - the Appendix B body;
  - "security-checklist: not required". `FilePicker` passes the same `File` objects to the same caller validation, and the composer's text is sent exactly as before. No new boundary.

---

# S7-4 — Thread + Message (Tasks 22–28)

**Before starting:**
1. S7-3 is merged.
2. Create the worktree: `git worktree add -b design/project-ax-ui-s7-4 ~/dev/ai/ax-next-ui-s7-4 origin/main`.
3. Copy `.ax-ds-task`, run `pnpm install`, and run the census.

AgentConversation has a local component named `Message` (the row renderer that switches on `m.kind`). Task 25 renames it `ThreadRow` before importing the package `Message`.

### Task 22: The `highlight` variant, the `TurnAnchor` composite, and the thread-jump rename [tier: integration]

**Files:**
- Modify: `packages/ui/src/tailwind/preset.ts`. Add a `highlightVariant` plugin: `addVariant('highlight', '&[data-highlight]')`. Run `gen`.
- Create: `packages/channel-web/src/composites/TurnAnchor.tsx`, `packages/channel-web/src/composites/__tests__/TurnAnchor.test.tsx`
- Modify: `packages/channel-web/src/lib/thread-jump.ts`:
  - `MEMORY_SOURCE_ATTR` becomes `HIGHLIGHT_ATTR = 'data-highlight'`;
  - delete `MEMORY_SOURCE_CLASS`;
  - `previewSource` and `jumpToSource` keep their `'preview'`/`'flash'` values.
- Modify: the 4 importers: `AgentConversation.tsx`, `AgentConversationSourceTurn.test.tsx`, `AgentViewLearned.test.tsx` and `LearnedInChat.test.tsx`

**Interfaces:**
- Produces:

```ts
export interface TurnAnchorProps { turnId: string; turnIds?: string; testId?: string; children: ReactNode }
export const TurnAnchor: CompositeComponent<TurnAnchorProps>;
```

- It renders `data-turn-id`, `data-turn-ids` (when given) and `data-testid`.
- Its classes come from the `ax-` preset only: the highlight bleeds `sm` past the row on each side, as `-mx-2 px-2` does today, with `highlight:ax-bg-status-warning-soft highlight:ax-ring-1 highlight:ax-ring-status-warning` and `ax-transition-colors`.

- [ ] **Step 1: Write the failing tests** in `TurnAnchor.test.tsx`:
  - it renders the three attributes;
  - with `data-highlight="flash"` set on it, its class list contains the `highlight:` classes;
  - `previewSource` and `jumpToSource` set and clear `data-highlight` on the anchor that `findTurn` returns.

  Then rename the constant in the three tests. Run them and watch them FAIL.
- [ ] **Step 2: Implement** the variant, `gen`, the composite and the rename. AgentConversation's two row `div`s keep their markup in this task; only `MEMORY_SOURCE_CLASS` and the attribute name change. Task 25 swaps the rows.
- [ ] **Step 3: Verify.** The package tests and `classes.test.ts` PASS. The three tests and `composites/__tests__` PASS. `pnpm lint` PASSes, including `define-composite` and `composites-only-preset`.
- [ ] **Step 4: Commit:** `feat(channel-web): TurnAnchor marks a turn for memory jumps; the highlight is a preset variant`.

### Task 23: Package `Thread`, with stick-to-bottom [tier: sensitive]

The scroll-following logic races streaming growth against the reader's own scrolling. It moves without changing behaviour.

**Files:**
- Create: `packages/ui/src/internal/stick-to-bottom.ts`. This is `packages/channel-web/src/lib/use-stick-to-bottom.ts` moved verbatim, including its comments and the `useLayoutEffect` choice.
- Create: `packages/ui/src/components/Thread.tsx`, `Thread.stories.tsx`, `packages/ui/src/__tests__/thread.test.tsx`
- Modify: `index.ts`, `props.test-d.ts`, `ssr.test.tsx`

**Interfaces:**
- Produces:

```ts
export interface ThreadProps {
  label: string;             // names the scroll region
  id?: string;               // on the scroll region (focus targets)
  conversationKey: string;   // a new key opens at the newest line
  contentKey: string;        // changes whenever the content grows
  centered?: boolean;        // welcome: the column, footer included, centres vertically
  footer?: ReactNode;        // below the scroll region, in the same column
  children: ReactNode;
}
```

- The DOM:
  - **root:** `ax-relative ax-flex ax-min-h-0 ax-flex-1 ax-flex-col`, plus `ax-overflow-y-auto` when centered.
  - **scroll region:** `div[role=region][aria-label][tabIndex=-1][data-thread]`, with `ax-overflow-y-auto ax-py-xl` and an inset focus ring.
    - Not centered: `ax-flex-1`.
    - Centered: `ax-shrink-0 ax-mt-auto`.
  - **content column:** `ax-mx-auto ax-flex ax-w-full ax-max-w-wide ax-flex-col ax-gap-xl ax-px-xl`.
  - **footer:** the same column, plus `ax-shrink-0 ax-pb-lg`, and `ax-mb-auto` when centered.
- Auto margins give "safe" centring: when the content overflows, it starts at the top.

- [ ] **Step 1: Port the tests.** Copy every scroll case from `packages/channel-web/src/components/workspace/__tests__/AgentConversationAutoscroll.test.tsx` into `thread.test.tsx`, rendered against `<Thread>` with growing children. Use the same `viewport()` harness, with the region found by `getByRole('region', { name })`.
  - `it('opens at the newest line')`;
  - `it('follows growth while stuck to the bottom')`;
  - `it('stays put when the reader has scrolled up, while content streams')`;
  - `it('re-sticks when the reader scrolls back to the bottom')`;
  - `it('a new conversationKey opens at the newest line again')`;
  - plus every other case the channel-web file has.

  Then:
  - `it('is a focusable named region carrying data-thread and id')`;
  - `it('renders the footer after the region, inside the column')`;
  - SSR (centered and not): no `style=`;
  - types.

  Run them and watch them FAIL.
- [ ] **Step 2: Implement.** `Thread` owns the scroll and content refs and calls `useStickToBottom({ viewportRef, contentRef, contentKey, conversationKey })`. Its `onScroll` goes on the region. Run `gen`, then the tests. PASS.
- [ ] **Step 3: Add the stories:** Long thread, Streaming (a timer appends), Centered (welcome), With footer. Each is axe-clean.
- [ ] **Step 4: Commit:** `feat(ui): Thread — the conversation scroll region, with stick-to-bottom moved into the package`.

### Task 24: Package `Message` [tier: integration]

**Files:**
- Create: `packages/ui/src/components/Message.tsx`, `Message.stories.tsx`, `packages/ui/src/__tests__/message.test.tsx`
- Modify: `packages/ui/src/tailwind/preset.ts`. Add `maxWidth.bubble: '80%'`.
- Modify: `index.ts`, `props.test-d.ts`, `ssr.test.tsx`

**Interfaces:**
- Produces:

```ts
export type MessageProps =
  | { from: 'person'; text: string; attachments?: ReactNode }
  | { from: 'agent'; author: string; time?: string; children: ReactNode };
```

- **person:** a column aligned to the end.
  - Attachments come first, at `ax-max-w-bubble`.
  - Then the bubble, when `text` is not empty: `div[dir=auto]` with `ax-max-w-bubble ax-break-words ax-whitespace-pre-wrap ax-rounded-md ax-bg-accent-soft ax-px-md ax-py-sm`. Its only child is the text node.
- **agent:** `Avatar name={author} size="md"`, then a body (`ax-min-w-0 ax-flex-1`, column, `ax-gap-md`) holding `children`.
  - After the body: a clock row, `Timestamp value={time} format="clock"` in caption, muted. It renders only when `formatTimestamp(time, { format: 'clock' })` is not null.

- [ ] **Step 1: Write the failing tests** in `message.test.tsx`:
  - `it('renders person text as a text node, never markup')`: `'**b** <img src=x>'` shows those characters, with no `strong` or `img`.
  - `it('keeps line breaks')`: `whitespace-pre-wrap` is on the box that holds the text.
  - `it('puts the width cap and the wrap on the box that holds the text')`: one element whose `textContent` equals the text carries `ax-max-w-bubble` and `ax-break-words`.
  - `it('draws no bubble for empty text')`.
  - `it('shows the agent clock only for a parseable time')`: `''` and `'nope'` give no clock row.
  - `it('isolates bidi text')`: the bubble has `dir="auto"`.

  Plus SSR and types. Run them and watch them FAIL.
- [ ] **Step 2: Implement; `gen`; run the tests.** PASS.
- [ ] **Step 3: Add the stories:** Person, Person with attachments, a long unbroken word at 390, RTL text, Agent with clock, Agent streaming (no time). Each is axe-clean.
- [ ] **Step 4: Run `stories:update`** (Docker) for Tasks 23 and 24 together. Commit the screenshots.
- [ ] **Step 5: Commit:** `feat(ui): Message — person bubbles and agent turns`.

### Task 25: AgentConversation on `Thread`, `Message` and `TurnAnchor` [tier: sensitive]

This task moves the focus targets that approvals and new-agent creation rely on.

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentConversation.tsx`:
  - the root and viewport (lines 607–640);
  - the user row (about lines 1100–1129 and 1224);
  - `AgentReply` (lines 1436–1580);
  - the error row (lines 1290–1320);
  - the grants and footer (lines 847–1030);
  - the stale comment at line 349, which talks about `closeFind`.
- Modify: `packages/channel-web/src/lib/consent-focus.ts`. The lookup becomes `from?.closest('[data-consent-region], [data-thread]')`. Add `THREAD_ATTR = 'data-thread'` with the comment "the package Thread renders this on its scroll region; keep the two strings in step", following the `NAV_TRIGGER_ATTR` precedent.
- Modify: `packages/channel-web/src/lib/new-agent-return-focus.ts`:
  - delete `AGENT_CONVERSATION_ATTR`;
  - add `agentConversationId(agentId: string): string`, which returns `` `agent-conversation-${agentId}` ``;
  - `agentConversationTarget(agentId)` becomes `(root) => Array.from(root.querySelectorAll<HTMLElement>('[data-thread]')).find((el) => el.id === agentConversationId(agentId)) ?? null`. It is still a value comparison, with no selector built from the id.
- Test:
  - `lib/__tests__/new-agent-view-focus.test.ts` (it set `AGENT_CONVERSATION_ATTR`; it now sets `id` and `data-thread`);
  - a new `lib/__tests__/consent-focus.test.tsx`;
  - `AgentConversationAutoscroll.test.tsx`, `AgentConversationWrap.test.tsx`, `AgentViewLearned.test.tsx`, `workspace-attachment-seam.test.tsx` and the approval-focus tests.

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Write the failing tests.**
  - `consent-focus.test.tsx`: render a package `<Thread label="Conversation with Quill">` holding a button. `returnFocusToConsentRegion(button)` focuses the region. A `data-consent-region` element closer to the button wins. This test pins the `data-thread` string across the package boundary.
  - `new-agent-view-focus.test.ts`: the conversation target is found by `id`, and another agent's mounted thread is not picked.
  - `AgentConversationWrap.test.tsx`: the regexes become `/(^|\s)ax-max-w-/` and `ax-break-words`, plus the Task 16 `whitespace-pre-wrap` case on the package bubble.

  Run them and watch them FAIL.
- [ ] **Step 3: Implement.**
  - **Rename** the local `Message` to `ThreadRow`.
  - **The root:**

    ```tsx
    <Thread
      label={`Conversation with ${agent.name}`}
      id={agentConversationId(agent.id)}
      conversationKey={conversationKey}
      contentKey={contentKey}
      centered={welcome}
      footer={footer}
    >
    ```

    `footer` is a fragment: the grants consent region (unchanged, still raw and frozen for S7b), then the read-only note or the composer slot (unchanged since S7-3).
  - **Drop** `scrollRef`, `contentRef` and the `useStickToBottom` call.
  - **User row:**

    ```tsx
    <CustomSection reason="No pattern marks a conversation turn as a jump target that flashes when a memory points at it.">
      <TurnAnchor turnId={m.turnId} testId="workspace-user-message">
        <Message from="person" text={text} attachments={…} />
      </TurnAnchor>
    </CustomSection>
    ```

  - **Agent row:** the same wrapper with `turnId` and `turnIds`, holding `<Message from="agent" author={agent.name} time={r.at}>`. Its children:
    - the cards (`Stack gap="sm"` of ArtifactCard);
    - the parts, where each text part is a bare `<Markdown … />` (delete the frozen width wrapper);
    - StillWorking;
    - visuals in a `Stack gap="md"`;
    - file chips in an `Inline gap="sm" wrap`;
    - MemoryUsedChip.

    The clock row goes, because `Message` draws it.
  - **Error row:** `<Message from="agent" author={agent.name} time={m.at}>` holding the `Notice`. The `whitespace-pre-line` box stays, because the text node may hold a newline.
  - **The fold row** (shadcn `Separator`, the Layers icon and its text) stays as it is. `Separator` is still allowed until S8, and a horizontal `Divider` has no width inside a row.
  - **The status shimmer row** stays frozen. Activity and its steps stay frozen (S7b).
  - **Fix the stale `closeFind` comment** at line 349: it names a function that no longer exists. Say what the code accounts for today.
- [ ] **Step 4: Verify.**
  - The whole channel-web suite PASSes, including every AgentConversation* test and the approval tests.
  - `node scripts/check-workspace-composer-layout.mjs` (Task 19) still passes.
  - `pnpm lint:ui:prune && pnpm lint` PASS.
- [ ] **Step 5: Commit:** `refactor(channel-web): the conversation is Thread and Message; turns are TurnAnchors`.

### Task 26: S7-4 cleanup [tier: mechanical]

**Files:**
- Delete: `packages/channel-web/src/lib/use-stick-to-bottom.ts`
- Modify: `packages/channel-web/src/index.css` (`--bubble`, line 59), `packages/channel-web/tailwind.config.ts` (`bubble`, line 76)
- Modify: `packages/channel-web/src/components/workspace/__tests__/no-fixtures.test.ts`. The "mount no assistant-ui runtime, at any depth" sweep also walks `COMPOSITES_DIR` (follow-up T7-a).
- Modify: `packages/channel-web/src/lib/chat-layout.ts`. Delete it if `CHAT_CONTENT_CLASS` has no importer left; otherwise leave it for S5b.

- [ ] **Step 1: Check each deletion.** `grep -rn "use-stick-to-bottom\|bg-bubble\|--bubble\|CHAT_CONTENT_CLASS" packages/channel-web/src` lists only what this task edits.
- [ ] **Step 2: Extend the sweep.** Run it: PASS. Temporarily add an assistant-ui import to `TurnAnchor.tsx` and watch it FAIL; then revert.
- [ ] **Step 3: Verify.** The channel-web suite and theme-contrast PASS. `pnpm lint:ui:prune && pnpm lint` PASS.
- [ ] **Step 4: Commit:** `chore(channel-web): delete the old stick-to-bottom hook and the bubble token; the runtime sweep covers composites`.

### Task 27: S7-4 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7-before-after/s7-4/REPORT.md`. Local only.

- [ ] **Step 1: Run the Walk with the base checklist, plus:**
  - **Streaming:** scroll up mid-reply and stay put; scroll back down and the thread follows again. Switch conversations: each opens at the newest line.
  - **Welcome:** a new conversation is centred. With an empty thread at 390 × 600, the composer is still reachable.
  - **Memory:** "Learned in chat" jumps to the source turn, scrolls to it and flashes it. Hovering a memory preview highlights the turn.
  - **Focus:**
    - creating an agent lands focus in its conversation region;
    - approving in chat returns focus to the region;
    - granting from the grants list returns focus to its region.
  - **Rows:**
    - a multi-line user message keeps its breaks;
    - a 300-character word wraps;
    - a right-to-left message reads correctly;
    - the agent clock shows on finished turns and not on the streaming one;
    - a failed turn shows its notice with a clock.
  - **Screen reader** (VoiceOver quick pass): the region is named "Conversation with …", and turns are read in order.
- [ ] **Step 2: Write the report; fix "lost" findings** with tests; re-walk.
- [ ] **Step 3: Clean up.**

### Task 28: S7-4 docs, gate and PR [tier: mechanical]

**Files:** all modify.
- `CLAUDE.md:154`: add `Thread` and `Message`.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`:
  - **:233-237:** the AX composites list now reads `TurnAnchor` (S7), then `ApprovalCard`, `GrantRow`, decision blocks, `MemoryUsedChip` and the activity steps (S7b). `ArtifactCard` is a `FileTile` wrapper and needs no composite.
  - **:420-421 (§6.4 item 7):** "S7 shipped `Thread`, `Message`, `Composer`, `FilePicker`, `Markdown`, `Frame`, `Image`, `Progress` (`Chart` waits for a caller); the AX chat composites move in S7b."
- `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`: the S7 row becomes "**Built (S7-1…S7-4)**".
- `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`:
  - tick line 96 (T7-a);
  - line 56: chat's frozen lists now sit only in Activity and the consent blocks (S7b);
  - add an "S7 follow-ups" section listing:
    - the status shimmer row;
    - Activity;
    - the grants region;
    - the composer announcers and notes, still raw;
    - `.ax-brand`;
    - the welcome hero (line 13);
    - `Chart`.

- [ ] **Step 1: Make the edits.**
- [ ] **Step 2: Run the pre-PR gate.**
- [ ] **Step 3: Open the PR:**
  - title `(ds) @project-ax/ui S7-4: Thread and Message — the conversation on package components`;
  - the Appendix B body;
  - "security-checklist: not required". `Message` renders text nodes only, `Markdown` doesn't change, and no frame, URL or dependency changes.

---

## Appendix A: census

Run it before a PR's first task and after its last one, from the worktree root. Paste both outputs into the PR body.

```bash
node -e '
const s = require("./eslint-suppressions.json");
const tot = {};
for (const rules of Object.values(s)) for (const [r, v] of Object.entries(rules)) tot[r] = (tot[r] || 0) + v.count;
console.log("TOTAL", JSON.stringify(tot));
for (const f of process.argv.slice(1)) {
  const r = s["packages/channel-web/src/" + f];
  console.log(f, r ? Object.entries(r).map(([n, v]) => n.replace("ax-ui/", "") + "=" + v.count).join(" ") : "clean");
}' components/workspace/AgentConversation.tsx components/workspace/ArtifactPreview.tsx components/workspace/AgentFiles.tsx \
   components/workspace/visual/VisualFrame.tsx components/AxDesignMark.tsx components/BrandMark.tsx components/admin/BrandingTab.tsx \
   components/admin/StorageTab.tsx components/workspace/AgentSlackBotChanges.tsx components/workspace/HomeComposer.tsx \
   components/workspace/TaskReplyBox.tsx components/workspace/TodayView.tsx

# Raw media tags left in channel-web source (comments excluded). S7-2's lock needs this empty.
grep -rnE "<(img|iframe|progress)[ >/]" packages/channel-web/src --include='*.tsx' \
  | grep -vE "__tests__|\.test\.|/components/ui/" | grep -vE "^[^:]+:[0-9]+:\s*(\*|//)"
```

Baseline on `origin/main` `33377441d`:

| File | Suppressed counts |
|---|---|
| AgentConversation | composites-only-preset 1, no-arbitrary-values 28, no-classname 54, no-raw-elements 55 |
| VisualFrame | no-classname 2, no-raw-elements 2, no-style-prop 2 |
| BrandMark | composites-only-preset 1, no-arbitrary-values 2, no-classname 8, no-raw-elements 6, no-style-prop 3 |
| BrandingTab | no-arbitrary-values 4, no-classname 13, no-raw-elements 11, no-style-prop 2 |
| ChatComposer | composites-only-preset 4, no-classname 2, no-internal-imports 1, no-raw-elements 2 |
| TaskReplyBox | no-arbitrary-values 4, no-classname 1, no-internal-imports 2, no-raw-elements 1 |
| Markdown | composites-only-preset 1, no-classname 2, no-raw-elements 2 |

## Appendix B: PR body

```markdown
> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

Reviewers: compare function, not look. A look-only difference is at most Minor.

## What ships
<components, and the channel-web callers moved onto them>

## Lint
<widening (S7-2 only) and the census before/after, from Appendix A>

## Security
<the security-checklist note (S7-1, S7-2), or "not required" with the reason (S7-3, S7-4)>

Boundary review: none — no hook changes.

## Walk
Local report: ~/ax-ui-eval/s7-before-after/s7-<n>/REPORT.md (not committed: dev data). Same: N, look-only: N, lost: 0.

## Follow-ups
<anything deferred, with where it goes>

🤖 Generated with [Claude Code](https://claude.com/claude-code)
```
