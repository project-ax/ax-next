# `@project-ax/ui` S7b-2 — `Disclosure` and the activity steps — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the package `Disclosure` and a `working` treatment on `Text`. Move the chat's activity steps, its status row, "Thinking…" and `MemoryUsedChip` onto them, and delete channel-web's `.shimmer`.

**User directive (verbatim). Every reviewer and every walk reads it first, and the PR body quotes it:**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Architecture:**

- **`Disclosure` wraps Radix Collapsible inside the package,** the way `ListRow`'s expandable row and `Nav`'s collapsible group already do.
  - Its summary is a native `button`, and Radix gives it `aria-expanded` and `aria-controls`.
  - Its chevron swaps by state.
  - Its content's children unmount while closed. Radix keeps an empty, `hidden` content box, the one `aria-controls` names.
  - It builds no attribute from its summary.
- **The shimmer becomes `Text working`:** a preset keyframe and a plugin utility that paint the text through `background-clip: text`. They make the glyph fill transparent, not the `color`. Reduced motion and forced colours get plain text.
  - They sit on an inline `span` around the words, not on the `Text` element. The gradient is twice the width of the box it paints, and a block `p` (or a stretched item in `Message`'s body) is far wider than its words.
- **Three small composites hold what no package component fits.** Each is wrapped in `CustomSection` where it is used.
  - `ActivitySteps`: the step rail.
  - `StillWorking`: "Thinking…" after a pause.
  - `MemoryUsedScope`: the memory chip's focus box and test id.
- **Untrusted step text, details and summaries stay text nodes.** This PR removes every `title` and `aria-label` that was built from them.

**Tech Stack:** as in the S7b plan.

- React 19.
- TypeScript, with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax` on.
- Tailwind 3.4, with the restricted `ax-` preset.
- Vitest and Testing Library.
- Storybook, axe, and Playwright screenshots run in Docker.
- ESLint bulk suppressions and the CI ratchet.

**Spec:**

- The S7b plan, `docs/superpowers/plans/2026-12-09-project-ax-ui-s7b-consent-activity.md`: its "S7b-2" scope (`:727-748`), Global Constraints, Appendix A and Appendix B.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`: §5.4, §6.3 rules 8 and 10, and §6.4 item 7.
- Decisions:
  - `.claude/memory/decisions/2026-12-10-S7b-2.md` (this card);
  - `2026-12-09-S7b-1.md`;
  - `2026-12-08-S7-4.md` (Activity's width frozen for S7b);
  - `2026-11-08-quiet-steps.md` (closed by default, no card, a shimmer and no dot).
- Patterns `2026-09-20-TASK-436.md` and `2026-09-20-TASK-503.md`. A `title` is the remedy only when CSS clamps; wrapped text needs none.

**Base:** branch `design/project-ax-ui-s7b-2`, worktree `/Users/vpulim/dev/ai/ax-next-ui-s7b-2`, cut from `origin/main` `0f0e3b6ed` (S7b-1 merged as #1309).

## The S7b plan's questions, answered from the code

| Question | Answer | Why |
|---|---|---|
| Controlled or uncontrolled? | Uncontrolled only, closed at first. No `open`, `onOpenChange` or `defaultOpen` | All three S7b-2 callers (the panel, its rows and the memory chip) start closed and never set it. LearnedInChat (controlled) and TodayTaskGroup are S7b-5's, and the editors are S6b's. Each adds the prop with its caller (the half-wired rule) |
| Unmount while closed, or keep mounted? | Unmount, Radix's default. No `forceMount` | The steps tests read "nothing inside until it opens" (`AgentConversationSteps.test.tsx:113`, `:133`). TodayTaskGroup's kept-mounted case is S7b-5's |
| A slot trigger? | `summary: ReactNode`, drawn inside the `button`, before the chevron. Phrasing content only (`Text inline`, `StatusMark`, an icon), because a `button` can't hold a `p` | The activity title holds a mark, the title and a published-file icon |
| ARIA? | From Radix: `aria-expanded`, `aria-controls` and `data-state`. The name is the summary's text, and the chevron is `aria-hidden` | Same as today: the shadcn `Collapsible` is a plain Radix re-export |
| A root `ref`? | Not needed. The composite `MemoryUsedScope` owns the box the chip's focus stays in | That box also has to hold the receipt's announcer and the Fix dialog's outcome scope. A composite has to carry the test id anyway |
| `data-memory-heading` on the trigger? | For the chip, a ref replaces it: `Disclosure`'s `summaryRef` goes to `useMemoryReceipt(…, { heading })`. The attribute stays for LearnedInChat and FactsMemory | The package carries no AX vocabulary. In the chip, the heading is only a backstop: after a Fix, focus lands on the receipt's outcome line, then on the row (TASK-644, TASK-651), and the chip keeps every row. The S7b plan's "where focus lands after a Fix" (`:734`) is corrected in Task 8 |
| `Detail`'s truncated `code` with a `title` | `Text role="code"`: block, whole, wraps anywhere, `translate="no"`, no `title` | TASK-503: wrapped text clamps nothing. A `title` would only repeat it, and touch can't open one |
| The shimmer | `Text working` (Task 2). `.shimmer` (`index.css:139-167`) is deleted in Task 6 | Vinay, 2026-11-08 (`AgentConversation.tsx:1827-1828`): the shimmer alone says "working", with no dot. It is not a `StatusMark` |
| Margins | The status row's `mb-2.5` and the rail's `mt-2` go. `Message` (`gap-md`) and `Disclosure` (`gap-xs`) space them | Composite rules |

## What exists today, and what replaces it

| Today (`AgentConversation.tsx`, unless named) | After S7b-2 |
|---|---|
| The status row (`:1249-1258`): a `div.mb-2.5` around a `.shimmer` span | `Message from="agent"` holding `Text role="meta" working`. The words sit beside the agent's avatar, where the activity title appears once a step lands |
| `StillWorking` (`:1776-1800`): a `div[data-testid=still-working]` with a fade-in, around a `.shimmer` span | The composite `StillWorking`: the same test id, the same 1200ms wait, and `Text role="meta" working`. The fade-in goes (look-only) |
| `Activity` (`:1811-1866`): a shadcn `Collapsible` with the test id and `max-w-[604px]`. Its trigger holds a `Hand` icon, a keyed, fading `span[title]` with `.shimmer`, `PublishedMark`, and a rotating chevron. Its content is a bordered `ul` | The composite `ActivitySteps`: a `div[data-testid=workspace-steps]` around a `Disclosure`. The summary is a `StatusMark` (for a hold only), `Text inline working={running}`, and `PublishedMark`. The content is the rail. The width cap, the keyed fade and the hover colour go (look-only) |
| `StepRow` (`:1674-1702`): an `li` with a tone class, a lucide mark and a `span.truncate[title]`. With a detail, it sits in a `Collapsible` | An `li` with a `StatusMark` and `Text inline`, which wraps. With a detail, a `Disclosure` that opens onto `Text role="code"` |
| `IntentRow` (`:1710-1745`). A command step inside it is an `li[title]` holding a mark with `aria-label={s.text}`, and a `Detail` | A `Disclosure`. A command step inside it shows its command. A failed or held one also shows its mark and its words, on screen, above the command. Before, the words were hover-only and in the mark's `aria-label` |
| `GroupRow` (`:1747-1774`): "Ran 6 commands", with inner `span.truncate[title]` rows | A `Disclosure`. Its inner rows are `Text role="code"` (the detail) or `Text role="meta"` (the text) |
| `Detail` (`:1661-1672`), `Chevron` (`:1644-1655`), `ROW_TRIGGER` (`:1657-1658`) | `Text role="code"`, the package chevron, and the package summary button |
| `MemoryUsedChip.tsx`: a shadcn `Collapsible` carrying the ref, the test id, a bordered frame, a muted header band and `data-memory-heading`. Fix is a shadcn `Button` (`ghost`, `sm`) | The composite `MemoryUsedScope` (ref, test id) > a `Disclosure`, whose `summaryRef` is the heading backstop > the same `List` and `ListRow`s. Fix becomes the package `Button intent="quiet" size="sm"`, with the same `aria-label`. The frame goes (look-only). The row's landing `span` stays: S7b-3's package landing replaces it |

### Not in S7b-2

- The fold row (`:1211-1222`), the error and stopped rows, the grants region and the composer (S7b-4, or S8).
- `MemoryFixDialog` (S6b).
- Any lint widening. Twelve other files still import the shadcn `collapsible`, and five still use raw `code`.

## Global Constraints

The S7b plan's Global Constraints apply verbatim: Process, Package rules, Composite rules, Migration rules and Walk. This section restates the ones this PR leans on most, and adds S7b-2's own.

- **Process.**
  - Every `file:line` in this plan is on `0f0e3b6ed`. Once an earlier task has edited a file (Task 3 shifts `AgentConversation.tsx` before Task 4), find the code by its name.
  - `.ax-ds-task` exists in the worktree root. Run `pnpm install` once.
  - Run `pnpm --filter @project-ax/ui build` before channel-web tests. Put `--filter` before the script name.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc --build`.
  - After any `ax-` class change in `packages/ui`, run `pnpm --filter @project-ax/ui gen`. Then run channel-web's cascade guard, `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts`. It reads `packages/ui/ui.css` directly, so a package change can turn it red.
  - Set `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` for `stories:update` and for Docker-backed tests.
- **Suppressions.**
  - Never hand-merge: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - Never run `lint:ui:suppress`.
  - Check the ratchet after committing: `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
- **Rebase check** before Task 3 (the first channel-web task), before Task 6, and before the PR. Overlaps:
  - S5b-2a (`design/project-ax-ui-s5b-2`) and S5b-3 (`design/project-ax-ui-s5b-3`) both edit `packages/ui/src/index.ts`, `props.test-d.ts`, `ssr.test.tsx`, `stories-test/stories.spec.ts` and `eslint-suppressions.json`. S5b-2a also edits the roadmap.
  - S5b-2b (not started) may frame `AgentConversation.tsx`.
  - Whoever lands second rebases. Union the exports, tests and imports, and keep both sides of any source hunk. Then regenerate `ui.css` (`gen`) and the suppressions.
- **Package rules:**
  - no `className`, `style` or `as` prop;
  - `renderToString` output contains no `style=`;
  - untrusted text is a text node, never a `title` or `aria-label`;
  - every `ax-transition*` class pairs with an `ax-duration-*` class;
  - reduced motion gets no animation;
  - each export ships with its channel-web caller in this PR.
- **Composite rules:**
  - If the cascade guard (`composites-css.test.ts`) flags a class, pick another one. Never silence the guard.
  - On `0f0e3b6ed` the guard flags these four, measured by running its own code in planning:
    - `ax-m-none` and `ax-border-0`: package literals pair them with later longhands (`ax-mb-md`, `ax-border-b`).
    - `ax-border-l` and `ax-border-line-border`: the `forced-colors:` variants of Checkbox, Switch and RadioGroup set border width and colour later in `ui.css`.

    The rail uses the logical classes, which `ui.css` doesn't have: `ax-ms-xs ax-border-s ax-border-solid ax-border-s-line-border ax-ps-lg`. All of Task 3, 4 and 5's composite classes, plus the existing composites', come back with zero hazards, before and after Task 2.
  - Composites still rely on channel-web's legacy preflight for list and paragraph resets (no margin, no padding, no bullets, `border-style: solid`), as `TaskReadingBlock` does.
  - A summary holds phrasing content only.
- **Names that stay:**
  - the `data-testid` values `workspace-steps`, `workspace-memory-used` and `still-working`;
  - `data-memory-heading`, which LearnedInChat and FactsMemory still use;
  - every copy constant in `memory-copy.ts`;
  - `memoryFixLabel` as Fix's accessible name.
- No lookbehind in any regex (`no-lookbehind.test.ts`).
- No new dependency.

## Review Focus

1. **A 300-character unbroken token** (a path, base64 or a URL) in a step's text, its detail, a summary line and the live title, at 390px.
   - Expected: it wraps inside the turn. Nothing is cut, and the page never scrolls sideways.
   - Tested in Task 1 (the browser test `long-phone`) and Task 4 (`hidingParts` is empty, and there's no `title`). The walk checks it at 390px.
2. **Hostile step text, details and summaries:** `<img src=x onerror=alert(1)>`, `[x](javascript:alert(1))`, `**bold**`, `&lt;b&gt;`.
   - Expected: they show literally. No element, link or attribute is built from them.
   - Tested in Task 1 (a hostile summary) and Task 4 (the whole panel, opened).
3. **Reduced motion and forced colours** on a live title, the status row and "Thinking…".
   - Expected: plain, readable muted text, with nothing moving. With neither setting on, the band sweeps.
   - Tested in Task 2 (three browser tests) and Task 3 (the class pins). The walk checks both.
4. **A failed step and a held step,** read without colour.
   - Expected: a square (failed) or a diamond (held), and words that say which. A shut title raises only the hold.
   - Tested in Task 4: the TASK-419 re-pins, and the command step inside a summary row.
5. **Keyboard and focus.**
   - Tab reaches the title, Enter and Space toggle it, and the ring shows. Nested rows follow in order.
   - The chip's chain is unchanged. Fix leads to "Updated.", and Undo leads to the row. Escape returns focus to Fix. The summary is the backstop.
   - Tested in Task 1 (the browser keyboard test) and Task 5 (the existing TASK-644 and TASK-651 tests, plus the backstop test).

## Accessibility contract

| Export | DOM / role | Name | Keyboard | State |
|---|---|---|---|---|
| `Disclosure` | The Radix root `div`; a `button` (the summary, then a decorative chevron); the content `div`, whose children render only while open (closed, it is an empty `hidden` box) | The summary's text. Nothing is copied into a `title` or `aria-label` | Tab reaches the summary, and Enter and Space toggle it. It has the package outline ring, and is 44px tall below md | `aria-expanded`, `aria-controls` (the content's id), `data-state` |
| `Text working` | The same element and role. The words sit in an inline `span` inside it (no role), which carries the band | Unchanged | — | Visual only: a band in the text's own colours sweeps across it. With reduced motion, nothing moves and the text is plain. In forced colours the treatment is off, and the system text colour draws the words |

---

**Before starting:**

1. Confirm `.ax-ds-task` exists in the worktree root.
2. Run the rebase check.
3. Run the Appendix A census, and save the output for the PR body.

### Task 1: Package `Disclosure` [tier: sensitive]

`security-checklist` applies: its summary carries tool and model text (Task 4).

**Files:**
- Create:
  - `packages/ui/src/components/Disclosure.tsx`
  - `packages/ui/src/components/Disclosure.stories.tsx`
  - `packages/ui/src/__tests__/disclosure.test.tsx`
- Modify:
  - `packages/ui/src/index.ts`: `export { Disclosure, type DisclosureProps } from './components/Disclosure.js';`
  - `packages/ui/src/__tests__/props.test-d.ts`
  - `packages/ui/src/__tests__/ssr.test.tsx`
  - `packages/ui/stories-test/stories.spec.ts`
- Generated: `packages/ui/ui.css` (`gen`). The screenshots come in Task 2.

**Interfaces:**
- Produces:

  ```ts
  export interface DisclosureProps {
    /** What it holds, in words: phrasing content only (Text inline, StatusMark, an icon). It names the button. */
    summary: ReactNode;
    /** Rendered only while open. */
    children: ReactNode;
    /** The summary button, for a caller that lands focus on it. */
    summaryRef?: Ref<HTMLButtonElement>;
  }
  export function Disclosure(props: DisclosureProps): ReactElement;
  ```

- **DOM:**
  - `Collapsible.Root`, controlled by an internal `useState(false)` (the `ListRow` pattern);
  - inside it, `Collapsible.Trigger` with `ref={summaryRef}`, holding `{summary}` and then the chevron;
  - then `Collapsible.Content`, holding `{children}`.
- **The chevron** is `ChevronRight` when closed and `ChevronDown` when open, with `aria-hidden="true"` and `focusable="false"`. It is swapped, not rotated. A rotation needs the `--tw-*` transform variables that only a base layer sets, and the package has none (`Nav` swaps too).
- **Classes** (pin these values):

  | Part | Classes |
  |---|---|
  | Root | `ax-flex ax-min-w-none ax-flex-col ax-items-start ax-gap-xs` |
  | Summary button | `ax-box-border ax-inline-flex ax-max-w-full ax-min-h-touch md:ax-min-h-none ax-items-center ax-gap-xs ax-m-none ax-border-0 ax-rounded-sm ax-bg-transparent ax-p-none ax-text-left ax-cursor-pointer ax-font-sans ax-text-meta ax-text-fg-muted ax-break-anywhere`, plus the outline focus literal `focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring` |
  | Chevron | `ax-h-md ax-w-md ax-shrink-0` |
  | Content | `ax-box-border ax-w-full ax-min-w-none` |

  The summary's text inherits `ax-break-anywhere`. That lets a long word shrink inside the button's flex row, and wrap.

- [ ] **Step 1: Write the failing tests** in `disclosure.test.tsx`:
  - `it('starts closed, with nothing inside rendered')`:
    - render `<Disclosure summary={<Text inline>Ran 2 commands</Text>}><p>ls -la</p></Disclosure>`;
    - `getByRole('button', { name: 'Ran 2 commands' })` has `aria-expanded="false"`;
    - `queryByText('ls -la')` is `null`.
  - `it('opens and closes on click, and aria-controls names what it opened')`:
    - after one click, `aria-expanded="true"`, and `document.getElementById(button.getAttribute('aria-controls')!)` contains `getByText('ls -la')`;
    - after a second click, `queryByText('ls -la')` is `null` again.
  - `it('swaps a decorative chevron: right when closed, down when open')`: the button's last element child is an `svg` with `aria-hidden="true"` and the class `lucide-chevron-right`. After a click, it has `lucide-chevron-down`.
  - `it('draws a hostile summary as text, and builds no attribute from it')`:
    - `HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **bold** &lt;b&gt;'`, passed as `summary={<Text inline>{HOSTILE}</Text>}`;
    - `button.textContent === HOSTILE`;
    - `container.querySelector('img, a, b, strong, script')` is `null`;
    - the button has neither a `title` nor an `aria-label` attribute.
  - `it('wraps a long summary instead of cutting it')`: the button's class list contains `ax-break-anywhere`, and no class matches `/^ax-(truncate|line-clamp|overflow-hidden)/`.
  - `it('hands the summary button to summaryRef')`: with `createRef<HTMLButtonElement>()`, `ref.current` is the button.
  - In `props.test-d.ts`: `@ts-expect-error` for `className`, `style`, `as` and `open`, and for a missing `summary`.
  - In `ssr.test.tsx`: `renderToString(<Disclosure summary={<Text inline>s</Text>}><p>inside</p></Disclosure>)` contains `aria-expanded="false"`, and contains neither `style=` nor `inside`.

  Run `pnpm --filter @project-ax/ui test`, and watch them FAIL: the module doesn't exist yet.
- [ ] **Step 2: Implement** `Disclosure` and its export. Copy the Radix import and the controlled-root shape from `ListRow` (`List.tsx`), and the chevron swap from `Nav` (`Nav.tsx:155`).
  - Run `pnpm --filter @project-ax/ui gen`, then `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck`. Both PASS.
  - Every Disclosure class is already in `ui.css`, so expect `gen` to change nothing. Run the cascade guard anyway (Global Constraints).
- [ ] **Step 3: Add the stories** (`title: 'Components/Disclosure'`). Each one is axe-clean.
  - `Closed`: the summary is "Read a file, ran 2 commands". Inside, a `ul` (`role="list"`) of three `Text role="code"` commands.
  - `Open` (`tags: ['expands']`): the same. Its `play` clicks the summary: `async ({ canvas, userEvent }) => { await userEvent.click(canvas.getByRole('button')); }`.
  - `WithMark` (`tags: ['expands']`): the summary is `StatusMark tone="warning"` and "Waiting for you: Send the email".
  - `Nested` (`tags: ['expands']`): open, with three closed `Disclosure` rows inside.
  - `LongPhone` (`tags: ['phone', 'expands']`): a 300-character unbroken summary, with a 300-character `Text role="code"` inside.
- [ ] **Step 4: Add the browser tests** to `stories.spec.ts`:
  - In the screenshot loop, after the `opens` line, add `if (tags?.includes('expands')) await page.locator('#storybook-root [aria-expanded="true"]').first().waitFor();`, with the comment "A story tagged `expands` opens its disclosure in its play function: shoot it open."
  - `test('components-disclosure--closed: Tab reaches the summary, Enter and Space toggle it, and the ring shows')`:
    - after `Tab`, the button is focused, and `(await paint(button)).outline` is not `'none'`;
    - after `Enter`, it has `aria-expanded="true"`;
    - after `Space`, it has `aria-expanded="false"`.
  - `test('components-disclosure--long-phone: a 300-character word wraps inside 390px')`:
    - call `page.setViewportSize({ width: 390, height: 600 })` before `goto`, then wait for `[aria-expanded="true"]`, because the play function opens the story;
    - `document.documentElement.scrollWidth <= 390`;
    - the button's `boundingBox()` ends at or before x = 390.5.
- [ ] **Step 5: Commit:** `feat(ui): Disclosure — a summary button that opens onto its content; nothing in the summary becomes an attribute`.

### Task 2: `Text working` — the shimmer as a package text treatment [tier: sensitive]

`security-checklist` applies. This treatment paints untrusted text with a transparent glyph fill: the live title is the latest step, or the agent's own note. So its fallbacks are part of the contract.

**Files:**
- Modify:
  - `packages/ui/src/tailwind/preset.ts`: `theme.animation.working`, `theme.keyframes.working`, and a `workingUtilities` plugin, listed after `wrapUtilities`
  - `packages/ui/src/components/Text.tsx`
  - `packages/ui/src/components/Text.stories.tsx`
  - `packages/ui/src/__tests__/text.test.tsx`
  - `packages/ui/src/__tests__/ssr.test.tsx`
  - `packages/ui/stories-test/stories.spec.ts`
- Generated: `packages/ui/ui.css` (`gen`), and the screenshots for Tasks 1 and 2 (`stories:update`).

**Interfaces:**
- Produces: `TextProps.working?: boolean`. Its doc comment: "Still going: a band of light sweeps across the words (the shimmer alone says 'working'; Vinay, 2026-11-08). Nothing moves with reduced motion. Ignored with `visuallyHidden`."
- **Classes:** `working` wraps the words in an inline `span` with `motion-safe:ax-text-working motion-safe:ax-animate-working`. The `Text` element keeps only its role classes. `visuallyHidden` still renders `ax-sr-only` alone, with no `span`.
  - Built: the plan first put both classes on the `Text` element. Measured in the `Working` story, the `p` is 768px wide and its words 62px, so the band crossed them for about 200ms of each 2s sweep. On the inline `span` it crosses them for about 1.1s, as the old `.shimmer` span did.
- **Preset values,** copied from `index.css:146-164`:
  - `animation.working`: `'working 2s linear infinite'`.
  - `keyframes.working`: `{ from: { backgroundPosition: '100% 0' }, to: { backgroundPosition: '-100% 0' } }`. Tailwind prefixes the name, so it becomes `@keyframes ax-working`.
  - `workingUtilities` is a plain `{ handler }` object, like `wrapUtilities`. It calls `addUtilities` with `.text-working` (so the class is `ax-text-working`) nested inside `'@media (forced-colors: none)'`, then inside `'@supports ((-webkit-background-clip: text) or (background-clip: text))'`. It sets:
    - `background-image: linear-gradient(90deg, hsl(var(--ax-fg-muted)) 0%, hsl(var(--ax-fg-muted)) 40%, hsl(var(--ax-fg-default)) 50%, hsl(var(--ax-fg-muted)) 60%, hsl(var(--ax-fg-muted)) 100%)`;
    - `background-size: 200% 100%`;
    - `-webkit-background-clip: text` and `background-clip: text`;
    - `-webkit-text-fill-color: transparent`. **Not `color: transparent`**, which is what `index.css:158` uses today. Here's why:
      - `composites.css` loads after `ui.css` and re-emits `ax-text-fg` and `ax-text-fg-muted` (from `TaskReadingBlock`).
      - Its `color` would beat a `color: transparent`, and the glyphs would paint solid over the band, so the shimmer would vanish in the app but not in Storybook.
      - The cascade guard flags exactly that: two hazards on `0f0e3b6ed`.
      - The fill colour is its own property, so nothing re-emitted can reach it. Zero hazards.
  - Checked in planning on Tailwind 3.4: the `motion-safe:` variant wraps the nested at-rules, and the keyframes come out as `@keyframes ax-working`. The output is `@media (prefers-reduced-motion: no-preference) { … @media (forced-colors: none) { @supports (…) { .motion-safe\:ax-text-working { … } } } }`.
  - Write a comment on the plugin:
    - The fill turns transparent only where the clip paints the band through the glyphs, only when motion is allowed (`motion-safe:`), and never in forced colours.
    - Forced colours drop gradient backgrounds (CSS Color Adjust), and the spec doesn't promise to force the fill colour. So the `forced-colors: none` gate keeps the words plain there, whatever the browser.
    - The fill, not `color`, so a later `color` class can't put solid glyphs over the band.

- [ ] **Step 1: Write the failing tests:**
  - In `text.test.tsx`, `it('working sweeps a band across the words, only where motion is allowed')`:
    - `<Text role="meta" working>Thinking…</Text>` is a `p` that keeps `ax-text-fg-muted` and has no `working` class. `getByText('Thinking…')` is a `span` inside it whose class list is exactly `motion-safe:ax-text-working motion-safe:ax-animate-working`;
    - without `working`, it contains neither `working` class.
  - `it('a visually hidden Text ignores working')`: the `className` of `<Text visuallyHidden working>x</Text>` is exactly `ax-sr-only`, and it has no child element.
  - In `ssr.test.tsx`: `renderToString(<Text role="meta" working>Thinking…</Text>)` contains no `style=`.
  - In `stories.spec.ts`, against `components-text--working`. Read `getComputedStyle` with `el.evaluate`. `fill` means `getPropertyValue('-webkit-text-fill-color')`.
    - `test('components-text--working: the band sweeps, and the words are painted through it')`:
      - `animationName` is `ax-working`;
      - `fill` is `rgba(0, 0, 0, 0)`;
      - `backgroundImage` contains `linear-gradient`;
      - `backgroundClip` or `webkitBackgroundClip` is `text`.
    - `test('components-text--working: the band is sized to the words, not to the paragraph around them')`: the one running animation's target is no wider than the paragraph's words (a `Range` over them), and the paragraph is more than four times wider than its words.
    - `test('components-text--working: reduced motion shows plain muted text')`: with `emulateMedia({ reducedMotion: 'reduce' })`, `animationName` is `none`, `backgroundImage` is `none`, and `fill` equals `color` and isn't `rgba(0, 0, 0, 0)`.
    - `test('components-text--working: forced colours show plain text')`:
      - put it in the existing `test.describe('forced colors')` block, which already calls `emulateMedia({ forcedColors: 'active' })`;
      - `fill` is not `rgba(0, 0, 0, 0)`, and `backgroundImage` is `none`.
  - Nothing new is needed to pin the fill-colour choice: two existing channel-web assertions in `composites-css.test.ts` go red with `color: transparent`. One is the `'ax-min-w-none ax-flex ax-text-fg'` fixture, which expects `[]`. The other is the main guard over `TaskReadingBlock`'s `ax-text-fg-muted`.

  Run `pnpm --filter @project-ax/ui test`, and watch the unit tests FAIL.
- [ ] **Step 2: Implement** the preset entries and the `Text` prop. Run `gen`, then `pnpm --filter @project-ax/ui test && pnpm --filter @project-ax/ui typecheck`. Both PASS, including `classes.test.ts`.
  - Then `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts` PASSES.
  - Also check `git diff packages/ui/ui.css`. It shows only the new `@media (prefers-reduced-motion: no-preference)` block, with `@keyframes ax-working`, `.motion-safe\:ax-animate-working` and the nested `.motion-safe\:ax-text-working`.
- [ ] **Step 3: Add the story** `Working`: `args: { role: 'meta', working: true, children: 'Thinking…' }`.
  - Playwright's screenshot assertion stops infinite animations by default, so the PNG is stable.
  - axe reports text that is clipped from a background as "incomplete", not as a violation. If it ever reports a serious one, stop and log it. Never turn the rule off.
- [ ] **Step 4: Run the browser tests.**
  - To iterate without the screenshot loop, run `pnpm --filter @project-ax/ui build-storybook && pnpm --filter @project-ax/ui exec playwright test -g '(disclosure|text)--[a-z-]+:'`.
    - Behaviour-test titles have a colon after the story id. Screenshot titles end in ` (light)` or ` (dark)`.
    - This needs a local Chromium. Without one, use the Docker run.
  - Then run `pnpm --filter @project-ax/ui stories:update` once, in Docker, with `DOCKER_HOST` set. It takes about 30 minutes.
  - Commit the new PNGs:
    - ten for `components-disclosure--*` (five stories, two themes);
    - two for `components-text--working`.

    No other PNG may change. If one does, find out why before you commit.
- [ ] **Step 5: Commit:** `feat(ui): Text working — the shimmer as a package text treatment; plain text with reduced motion or forced colours`.

### Task 3: The status row and `StillWorking` on `Text working` [tier: mechanical]

**Files:**
- Create: `packages/channel-web/src/composites/StillWorking.tsx`
- Modify `packages/channel-web/src/components/workspace/AgentConversation.tsx`:
  - the status row (`:1249-1258`);
  - the `StillWorking` call (`:1496-1504`);
  - delete `STILL_WORKING_AFTER_MS` and `StillWorking` (`:1776-1800`).
- Test: `packages/channel-web/src/components/workspace/__tests__/AgentViewPhase.test.tsx`

**Interfaces:**
- Consumes: `Text working` (Task 2), and `Message`, `CustomSection` and `defineComposite` from the package.
- Produces:

  ```ts
  export interface StillWorkingProps {
    /** The live message's text. The wait starts again whenever it grows. */
    text: string;
  }
  export const StillWorking = defineComposite({ name: 'StillWorking', purpose: '…', render });
  ```

  - `purpose`: "Says 'Thinking…' under a live reply whose words have stopped arriving, until its next step or word."
  - It renders nothing until `text` has been still for 1200ms. Then it renders `div[data-testid="still-working"]` around `<Text role="meta" working>Thinking…</Text>`.
  - `STILL_WORKING_AFTER_MS = 1200` becomes a file-private const. Nothing imports it.

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Write the failing pins** in `AgentViewPhase.test.tsx`. They pin Vinay's rule that the shimmer says "working".
  - In `'shows before any content arrives'` (`:101-106`): after the `waitFor`, `expect(screen.getByText('Getting set up…').className).toContain('motion-safe:ax-text-working')`.
  - In `'says only "Thinking…" when no phase was reported'` (`:108-114`): the same, for `'Thinking…'`.
  - In `'always shows the turn is still going, even after a finished message'` (`:259-279`), after the `waitFor` at `:276`: the `className` of `within(screen.getByTestId('still-working')).getByText('Thinking…')` contains `motion-safe:ax-text-working`.

  Run `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/AgentViewPhase.test.tsx`. The pins FAIL: today the class is `shimmer`.
- [ ] **Step 3: Implement.**
  - **The status row:** `<Message from="agent" author={agent.name}><Text role="meta" working>{m.text}</Text></Message>`.
    - Rewrite its comment: the words sit in the agent's turn, where the activity title lands once a step does, and `Message` spaces them.
    - Delete the note about the frozen bottom margin.
  - **The call site:** `<CustomSection reason="No package pattern says that a live reply has paused between its words and its next step."><StillWorking text={…} /></CustomSection>`.
  - Add `Text` to the package import. Drop `useEffect` if nothing else uses it (tsc will say).
- [ ] **Step 4: Verify.**
  - This passes: `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/AgentViewPhase.test.tsx src/components/workspace/__tests__/AgentView.test.tsx src/components/workspace/__tests__/WorkspaceShellApproveContinuation.test.tsx src/__tests__/workspace-decision-queue.test.tsx src/__tests__/composites-css.test.ts`.
  - `pnpm --filter @ax/channel-web exec tsc --build` passes.
- [ ] **Step 5: Commit:** `refactor(channel-web): the status row and "Thinking…" use Text working; StillWorking is a composite`.

### Task 4: `ActivitySteps` — the step rail as a composite on `Disclosure`, `Text` and `StatusMark` [tier: sensitive]

`security-checklist` applies. Three kinds of untrusted text cross here. `fenceLine` bounds each one upstream and strips its bidi and zero-width characters:
- step `text`, up to 200 characters (MCP tool names);
- `detail`, up to 120 (tool and model input);
- the summaries ("intents"), up to 120 (model text).

**Files:**
- Create: `packages/channel-web/src/composites/ActivitySteps.tsx`
- Modify:
  - `packages/channel-web/src/components/workspace/AgentConversation.tsx`:
    - delete `:1544-1774` and `:1802-1866`;
    - change the call at `:1479-1490`;
    - prune the imports at `:14`, `:27-35`, `:36`, `:38-42`, `:46-51` and `:62`.
  - `packages/channel-web/src/lib/workspace-steps.ts`: the comments at `:278-279` and `:300-302`.
- Test: `packages/channel-web/src/components/workspace/__tests__/AgentConversationSteps.test.tsx`.
- Run these unchanged:
  - `src/__tests__/workspace-steps-seam.test.tsx`;
  - the `AgentViewPhase`, `TaskCheckinPage`, `AgentConversationEmpty` and `AgentConversationMemoryUsed` tests.

**Interfaces:**
- Consumes:
  - `Disclosure` (Task 1) and `Text working` (Task 2);
  - `StatusMark`, `fileIcon` and `defineComposite` from the package;
  - `stepsTitle`, `StepKind`, `WorkspaceStep` and `WorkspaceStepStatus` from `@/lib/workspace-steps`;
  - `liveNote` and `ActivityEntry` from `@/lib/reply-groups`;
  - `ThreadArtifact` from `@/lib/workspace-types`.
- Produces:

  ```ts
  export interface ActivityStepsProps {
    entries: readonly ActivityEntry[];
    live: boolean;
    /** Cards the reply published: the finished title ends with the last one's file icon. */
    published?: readonly ThreadArtifact[];
  }
  export const ActivitySteps = defineComposite({ name: 'ActivitySteps', purpose: '…', render });
  ```

  - `purpose`: "A turn's tool steps: one quiet title that says what the agent did, or is doing, opening onto a rail of steps, each raw input one click further."
- **What moves unchanged:** the same logic, keys and comments for `ActivityRow`, `groupLabel`, `activityRows` and `PublishedMark`, and the title, `running` and `waiting` lines with their comments.
  - That includes Vinay's note (`:1827-1828`) and the header block (`:1544-1569`).
  - In the header block, "keep an icon AND a colour" becomes "keep a mark, with a shape and a colour, and say it in words".
- **The marks.** `STEP_MARK` becomes `STEP_TONE: Record<WorkspaceStepStatus, 'danger' | 'warning' | null>`.
  - `failed` is `'danger'` (a square), and `waiting` is `'warning'` (a diamond). The rest are `null`.
  - A row's text keeps the meta colour, and the mark carries the tone. TASK-419 asks for a shape and a colour, plus the words.
- **DOM.** Every class comes from the preset. There is no `title` and no `aria-label` anywhere.

  | Part | Markup |
  |---|---|
  | Root | `div[data-testid="workspace-steps"]` > `Disclosure` |
  | Title (the summary) | `waiting && <StatusMark tone="warning" />`; then `<Text role="meta" inline working={running}>{title}</Text>`; then, when `!live` and there are published cards, `PublishedMark` (`size={13}`, `aria-hidden="true"`, `className="ax-shrink-0"`) |
  | Rail | `ul role="list"`, with `ax-flex ax-flex-col ax-gap-sm ax-ms-xs ax-border-s ax-border-solid ax-border-s-line-border ax-ps-lg`. These are logical classes: the guard flags `ax-border-l` and `ax-border-line-border` (Global Constraints) |
  | A step's words | `tone !== null && <StatusMark tone={tone} />`, then `<Text role="meta" inline>{step.text}</Text>` |
  | A step without a detail | `li` (`ax-flex ax-min-w-none ax-items-start ax-gap-xs ax-break-anywhere`) > the words |
  | A step with a detail | `li` > `Disclosure summary={words}` > `<Text role="code">{step.detail}</Text>` |
  | A summary row with no steps | `li` > `<Text role="meta">{row.text}</Text>` |
  | A summary row | `li` > `Disclosure` > `ul role="list"` (`ax-flex ax-flex-col ax-gap-xs`). Its summary is the hold mark (if any step waits), then `Text inline` |
  | A command step in a summary row | `li` (`ax-flex ax-min-w-none ax-flex-col ax-gap-xs`). When it is marked, a `span` (`ax-flex ax-min-w-none ax-items-start ax-gap-xs ax-break-anywhere`) holds its words first. Then comes `<Text role="code">{s.detail}</Text>`. Any other step there is a step row |
  | A group row | `li` > `Disclosure summary={<Text role="meta" inline>{groupLabel(…)}</Text>}` > `ul role="list"` (`ax-flex ax-flex-col ax-gap-xs`) > `li` > `Text role="code"` (the detail) or `Text role="meta"` (the text) |

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Write the failing tests** in `AgentConversationSteps.test.tsx`. Import `hidingParts` from `@/test-utils/hides-content`.
  - **Helpers.**
    - `prose()` becomes `container.querySelectorAll('div[dir="auto"].ax-break-anywhere')`: Markdown's root (`Markdown.tsx:234`). Disclosure's summary, `Text role="code"` and the rail's rows carry `ax-break-anywhere` too, so "nothing else in a turn uses it" is no longer true. Fix the doc comment.
    - The TASK-436 block comment (`:82-91`) says the hiding element "carries the WHOLE source string in `title`". Rewrite it: jsdom has no layout, so what's assertable is that nothing in the panel carries a hiding class, and that no `title` holds a second copy (TASK-503).
    - Add `openAll(panel)`. It clicks every `li button[aria-expanded="false"]` until none is left, because nested rows appear after each pass.
    - `toneOf` goes.
  - **`:156-158`:** replace the two class asserts with `expect(title.querySelector('[data-tone]')).toBeNull()`.
  - **`:181-213`** (the published file icon) stays as it is. Disclosure draws `{summary}` and then its chevron, so the chevron is still the button's last `svg` and the published mark is the one before it.
  - **`:237`:** `[...container.querySelectorAll('[data-testid="workspace-steps"]')].map((p) => p.querySelector('button')!.textContent)`.
  - **`:260-261`,** a failed command inside a summary row:
    - `const li = within(panel).getByText('pip install x').closest('li')!`;
    - `within(li).getByText("Ran a command — didn't finish")` exists, and its `className` doesn't contain `sr-only`;
    - `li.querySelector('svg[data-tone="danger"][data-shape="square"]')` is not `null`;
    - `panel.querySelector('[title], [aria-label]')` is `null`.
  - **The TASK-419 tests** (`:280-376`). Delete `toneOf` and every `className` assert. Keep `rowFor` (`:300-307`). Rewrite the comments: the mark carries a shape and a colour, and the row says it in words. `data-tone` and `data-shape` are `StatusMark`'s documented attributes.
    - Failed:
      - `bad.querySelector('svg[data-tone="danger"][data-shape="square"]')` is not `null`;
      - `ok.querySelector('svg')` is `null`;
      - `bad.textContent` contains "didn't finish".
    - Held: `held.querySelector('svg[data-tone="warning"][data-shape="diamond"]')` is not `null`, and `held.querySelector('[data-tone="danger"]')` is `null`.
    - Running: `live.querySelector('svg')` is `null`.
  - **The TASK-436 block** (`:379-412`) becomes `describe('a long step row (TASK-436, then TASK-503)')`:
    - `it('shows the whole row, wrapped, with nothing cut and no title')`:
      - use one long row text, and one command step with a 120-character detail;
      - `getByText(row).textContent === row`;
      - after `openAll`, `hidingParts(panelOf(container))` is `[]`, and `panelOf(container).querySelector('[title]')` is `null`.
    - `it('says in words, on screen, what a failed row did')`: `within(panel).getByText("Sending the email — didn't finish")` exists, and its `.closest('[title]')` is `null`.
  - **New:** `it('draws hostile step text, details and summaries as text, and builds no attribute from them')`:
    - `HOSTILE` is the Task 1 string, used as one step's `text`, a command step's `detail`, and another step's `intent`;
    - open the panel, then `openAll`;
    - `panel.querySelector('img, a, b, strong, script')` is `null`;
    - `panel.querySelector('[title], [aria-label]')` is `null`;
    - `panel.textContent` contains `HOSTILE`.
  - **New:** `it('the title shimmers while the turn runs, and not once it ends')`:
    - with `steps({ text: '', at: '' })` (the live frame), `panelOf(container).querySelector('button')!.querySelector('[class*="ax-text-working"]')` is not `null`;
    - with the default `at`, it is `null`.

  Run `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/AgentConversationSteps.test.tsx`. The tests FAIL: today there are `title`s, tone classes and `.shimmer`.
- [ ] **Step 3: Implement.**
  - Create the composite.
  - Replace the call:

    ```tsx
    <CustomSection reason="No package pattern draws a turn's tool steps: one live title over a rail of nested step disclosures.">
      <ActivitySteps entries={part.entries} live={…} published={…} />
    </CustomSection>
    ```

  - Delete the moved code. Drop the imports that become unused: `ChevronRight`, `AlertTriangle`, `Hand`, `LucideIcon`, the shadcn `Collapsible` trio, `stepsTitle` and its three types, `liveNote` and `ActivityEntry`, `fileIcon`, and `ThreadArtifact`. tsc will name any others. Keep `cn` (`:405`), `groupReplies`, `ReplyGroup` and `isOpenDecision`.
  - In `workspace-steps.ts`:
    - `:278-279` becomes "So the row now wraps instead (TASK-503): every character is on screen, nothing is clamped, and no `title` carries a second copy. This number goes back to being…";
    - `:300-302` becomes "The row wraps now, so this number governs only two things: how much of the input is on screen (and so in a copy-paste), and how much untrusted text is on the surface at all."
- [ ] **Step 4: Verify.**
  - This passes: `pnpm --filter @ax/channel-web exec vitest run src/components/workspace src/__tests__/workspace-steps-seam.test.tsx src/__tests__/composites-css.test.ts`. `composites-css.test.ts` covers the cascade guard, the preset-only check, and the "compiles every ax- class" check.
  - `pnpm --filter @ax/channel-web exec tsc --build` passes.
  - `pnpm exec eslint packages/channel-web/src/composites packages/channel-web/src/components/workspace/AgentConversation.tsx` reports no new error.
- [ ] **Step 5: Commit:** `refactor(channel-web): the activity steps are a composite on Disclosure, Text and StatusMark; no step text in an attribute`.

### Task 5: `MemoryUsedChip` on `Disclosure` and the package `Button` [tier: sensitive]

The statements are untrusted, because they came out of a conversation. They stay on `ListRow`, unchanged. What moves is the box, the summary and Fix. The focus chain must survive the move (TASK-644, TASK-651).

**Files:**
- Create: `packages/channel-web/src/composites/MemoryUsedScope.tsx`
- Modify:
  - `packages/channel-web/src/components/workspace/MemoryUsedChip.tsx`
  - `packages/channel-web/src/components/workspace/MemoryCorrection.tsx`: the options at `:438-448`, the lookup at `:495`, and the deps at `:520`
- Test: `packages/channel-web/src/components/workspace/__tests__/MemoryUsedChip.test.tsx`.
- Run these unchanged: the `AgentConversationMemoryUsed`, `AgentViewLearned`, `LearnedInChat`, `FactsMemory` and `memory-copy` tests.

**Interfaces:**
- Consumes:
  - `Disclosure`, with `summaryRef` (Task 1);
  - `Button` (`intent="quiet" size="sm" aria-label`), `Text`, `CustomSection` and `defineComposite`;
  - `List`, `ListRow` and `StatusBadge`, unchanged.
- Produces:

  ```ts
  export interface MemoryUsedScopeProps { scopeRef: Ref<HTMLDivElement>; children: ReactNode }
  export const MemoryUsedScope = defineComposite({ name: 'MemoryUsedScope', purpose: '…', render });
  // useMemoryReceipt(agentId, onChanged, options?): options gains
  heading?: RefObject<HTMLElement | null>;
  ```

  - `MemoryUsedScope`'s `purpose`: "The box one answer's used-memories disclosure sits in: a Fix's receipt, its Undo and the dialog's outcome land on focus targets inside it, and tests find the chip by it."
  - It renders `<div ref={scopeRef} data-testid="workspace-memory-used">{children}</div>`.
  - `heading`'s doc comment: "The surface's heading, for a surface that can't carry `data-memory-heading` (a package `Disclosure`'s summary). Used before the attribute."
  - The landing reads `options?.heading?.current ?? root.querySelector(…)`, and `heading` joins the layout effect's deps.

- [ ] **Step 1: Write the backstop test first.** It passes on today's code, through the attribute. It must keep passing through the ref.

  ```ts
  it("a receipt that runs out after its row is gone hands focus to the chip's summary", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { rerender } = render(<MemoryUsedChip used={used([boston, tea])} agentId="a1" />);
    open();
    await fixBoston();
    rerender(<MemoryUsedChip used={used([tea])} agentId="a1" />);
    await act(async () => { await vi.advanceTimersByTimeAsync(11_000); });
    await waitFor(() => expect(screen.queryByText(MEMORY_UPDATED)).toBeNull());
    expect(document.activeElement).toBe(trigger());
  });
  ```

  Put it in the TASK-651 `describe` (`:318`). Run it, and watch it PASS.
- [ ] **Step 2: Implement.**
  - **The composite.**
  - **`MemoryUsedChip`:**

    ```tsx
    <CustomSection reason="No package pattern keeps a disclosure's receipt, Undo and dialog outcome landing inside one box.">
      <MemoryUsedScope scopeRef={rootRef}>
        {receipt.announcer}
        <Disclosure
          summaryRef={headingRef}
          summary={<><BookOpen size={12} aria-hidden="true" /><Text role="meta" inline>{memoryUsedLabel(n)}</Text></>}
        >
          {/* the List, then the receipt: unchanged */}
        </Disclosure>
        <MemoryFixDialog … />
      </MemoryUsedScope>
    </CustomSection>
    ```

    - Add `const headingRef = useRef<HTMLButtonElement>(null);` beside `rootRef`. Call `useMemoryReceipt(agentId, noop, { onFixUndone: undoFix, scope: rootRef, heading: headingRef })`.
    - Keep the comment above `useMemoryReceipt` (the trigger is only a backstop). Its "the trigger — the list's heading" becomes "the summary — the list's heading, passed by ref".
    - Fix becomes `<Button intent="quiet" size="sm" aria-label={memoryFixLabel(row.value)} onClick={() => setFixTarget(row)}>{MEMORY_FIX}</Button>`.
    - Drop the shadcn `Button` and `Collapsible` imports, `ChevronRight`, and `MEMORY_HEADING_ATTR`.
    - The landing `span` stays as it is.
    - In the header comment (`:6-7`), "(the same bordered disclosure)" becomes ": the same package `Disclosure`, a quiet line that opens".
  - **`MemoryCorrection`:** add the option and the deps. In `scope`'s doc comment, the heading becomes "`memoryHeadingLanding`, or the `heading` ref".
- [ ] **Step 3: Verify.**
  - This passes, including every TASK-644 and TASK-651 focus test and the new backstop test: `pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/MemoryUsedChip.test.tsx src/components/workspace/__tests__/AgentConversationMemoryUsed.test.tsx src/components/workspace/__tests__/AgentViewLearned.test.tsx src/components/workspace/__tests__/LearnedInChat.test.tsx src/components/workspace/__tests__/FactsMemory.test.tsx src/components/workspace/__tests__/memory-copy.test.tsx src/__tests__/composites-css.test.ts`.
  - `pnpm --filter @ax/channel-web exec tsc --build` passes.
- [ ] **Step 4: Commit:** `refactor(channel-web): the memory chip is a package Disclosure in a focus-scope composite; its summary is the heading backstop, by ref`.

### Task 6: Delete `.shimmer`, prune, census, and the `security-checklist` [tier: sensitive]

This task writes one-way ratchet state.

**Files:**
- Modify `packages/channel-web/src/index.css`:
  - delete `:139-167`: the comment and the three `.shimmer` rules;
  - keep the global reduced-motion rule at `:135-137`.
- Modify `eslint-suppressions.json` (pruned only).

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Delete the block.** Then `grep -rn -E "['\"]shimmer['\"]|\.shimmer|ax-shimmer" packages/channel-web/src` prints nothing.
- [ ] **Step 3: Prune.** Run `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git diff eslint-suppressions.json` only lowers counts or deletes entries.
  - `pnpm lint` passes.
- [ ] **Step 4: Run the census** (Appendix A). Expected:
  - AgentConversation 7 / 14 / 16;
  - MemoryUsedChip 0 / 0 / 1;
  - MemoryCorrection 0 / 3 / 5;
  - TOTAL `no-arbitrary-values` 243, `no-classname` 537, `no-raw-elements` 605 and `composites-only-preset` 1;
  - 12 files still import the shadcn `collapsible`.

  A different number needs a line in the PR body that says why.
- [ ] **Step 5: Commit:** `chore(channel-web): delete .shimmer — Text working replaces it; suppressions pruned`. Then check the ratchet: it prints `ui-suppressions-ratchet: ok`.
- [ ] **Step 6: Walk the `security-checklist`** (invoke the skill). Save the note to `~/ax-ui-eval/s7b-before-after/s7b-2/security-note.md` (local only). It goes into the PR body.
  - **Sandbox escape:** N/A. No frame, IPC, URL, process, file path or sandbox code changes.
  - **Prompt injection:**
    - Step text, details, summaries and memory statements stay text nodes.
    - The PR removes six attribute sinks for step text: the `title`s on StepRow, GroupRow and the Activity title, the summary row's `li[title]` and mark `aria-label`, and `Detail`'s `code[title]`. Task 4's hostile and no-attribute tests pin this.
    - Wrapped rows now show all of what `fenceLine` let through. Its caps (200, 120 and 120) and its bidi and zero-width handling are unchanged, upstream.
    - `Text working` makes the glyph fill transparent only where `background-clip: text` paints the band through it, and never with reduced motion or in forced colours (Task 2's browser tests).
    - Unchanged, and noted as a follow-up: MemoryUsedChip names its row landing and its Fix button from the memory value (`aria-label`).
  - **Supply chain:** `git diff origin/main -- pnpm-lock.yaml '**/package.json'` is empty.

### Task 7: S7b-2 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7b-before-after/s7b-2/REPORT.md`. Local only, never committed.

- [ ] **Step 1: Run the Walk,** as the S7b plan's Global Constraints describe. The "before" worktree is `~/dev/ai/ax-next-ui-s7b-2-before`. Use the base checklist plus these lines, in light and dark, at 1440 and 390.
  - **A 10-step turn.** For example: "list the files in the repo, read three of them, run the tests, and sum up".
    - While it runs, "Getting set up…" or "Thinking…" sits beside the agent's avatar. Then the title takes its place and shimmers.
    - Finished, the title says what it did (for example, "Read 3 files, ran 4 commands"). If the turn published a card, the title ends with its file icon.
    - Opened, it shows the rail. A folded group opens onto its commands, and a summary row opens onto its steps.
    - A long path or command wraps. At 390px, nothing scrolls the page sideways.
  - **Keyboard:**
    - Tab reaches the title, and Enter opens it.
    - Tab moves through the rows in order, and Space opens one.
    - The ring shows on each.
  - **A failed step** (ask the agent to run `not-a-command`):
    - its row shows a red square and "… didn't finish";
    - the shut title doesn't mention it;
    - inside a summary row, the failed command shows its mark and its words above the command.
  - **A step waiting on approval** (a connector tool set to ask first): the shut title shows the diamond, and approving lets the turn carry on.
  - **"Thinking…":** the agent writes a message, then pauses for about a second before its next step. "Thinking…" appears under the message and shimmers.
  - **Reduced motion** (macOS: Accessibility > Display > Reduce motion; or DevTools > Rendering): the live title, the status row and "Thinking…" are plain muted text.
  - **Memory used** (an answer that recalled memories):
    - "Used N memories" opens. Fix opens the dialog, and Escape closes it, with focus back on Fix.
    - Save puts focus on "Updated.". Undo puts focus on the row.
    - The fix shows in the rail's "What I learned in this chat" at once. The fix's source link jumps to the reply and flashes it.
  - **A task check-in page:** the same step panel, read-only, opens.
- [ ] **Step 2: Write the report:** a table per surface, with the behaviour, the verdict and notes. Fix any "lost" finding in its own commit, with a test, and walk that surface again.
- [ ] **Step 3: Clean up:** delete the minted session row, and remove the "before" worktree.

### Task 8: Docs, stale lines, gate and PR [tier: mechanical]

**Files:** all modify.

- **`CLAUDE.md:154`:** "`Thread`, `Message` and `CodeBlock` — and lint rejects the shadcn ones" becomes "`Thread`, `Message`, `CodeBlock` and `Disclosure` — and lint rejects the shadcn ones (all but `Collapsible`, which still has callers)".
- **The roadmap's S7b row** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:54`): append "**S7b-2 built** (`Disclosure`; `Text working`; the activity steps, the status row, "Thinking…" and `MemoryUsedChip` moved; `.shimmer` deleted)".
- **The spec** (`docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`):
  - **§5.4's generic patterns** (`:225-231`): after `CodeBlock`'s entry, add "`Disclosure` (a summary button that opens onto its content; nothing from the summary becomes an attribute)".
  - **The composites paragraph** (`:234-235`), which is stale: `MemoryUsedChip` is built from package parts and needs a composite only for its focus box.
    - Before: "`TurnAnchor` (S7), then `ApprovalCard`, `GrantRow`, decision blocks, `MemoryUsedChip` and the activity steps (S7b)".
    - After: "`TurnAnchor` (S7); `ActivitySteps`, `StillWorking` and `MemoryUsedScope`, the memory chip's focus box (S7b-2); then `ApprovalCard`, `GrantRow` and the decision blocks (S7b-3 and S7b-4)".
  - **§6.4 item 7** (`:424`): append "S7b-2 shipped `Disclosure` and `Text working`".
- **The S7b plan** (`docs/superpowers/plans/2026-12-09-project-ax-ui-s7b-consent-activity.md`), where the stale premise lives:
  - **`:729-731`:** after "Its callers need:", add "(S7b-2 shipped the uncontrolled, unmount-while-closed shape its own callers use, with `summaryRef`. Controlled `open`, `defaultOpen` and kept-mounted content land with S7b-5's or S6b's callers.)".
  - **`:734`:**
    - Before: "It is where `MemoryCorrection`'s resolution focus lands after a Fix (`MemoryCorrection.tsx:495`)".
    - After: "In the chip it is only the backstop: after a Fix, focus lands on the receipt's outcome line, then on the row (TASK-644, TASK-651). S7b-2 passes the summary as a ref (`useMemoryReceipt`'s `heading`), not as an attribute".
  - **`:740`:**
    - "`AgentConversation.tsx:1827`" becomes "`composites/ActivitySteps.tsx` since S7b-2";
    - "`index.css:141-167`" becomes "`index.css:139-167`, deleted in S7b-2".
  - **`:288`:** the `Disclosure` row becomes "`Disclosure`: see `2026-12-10-project-ax-ui-s7b-2-disclosure-activity.md`".
- **The follow-ups** (`docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`):
  - **`:191`:** "the status shimmer row and Activity (the step list) → S7b-2" becomes "… → **done in S7b-2**".
  - **`:206`:** "AgentConversation `Detail` S7b-2" becomes "AgentConversation's `Detail` moved in S7b-2".
  - **Add an "S7b-2 follow-ups" section:**
    - MemoryUsedChip names its row landing (`role="group"`) and its Fix button from the memory value (`aria-label`). S7b-3's package landing could name the row by its text node instead.
    - `Disclosure` has no controlled mode, no `defaultOpen` and no kept-mounted content. LearnedInChat and TodayTaskGroup (S7b-5), and the editors (S6b), add them with their callers.
    - Below md, the summary button is 44px tall (the package's touch target), so an opened activity rail is taller on phones.
    - `hidingParts` can't see `ax-text-working`'s transparent fill. The band paints through the glyphs, so it isn't a hiding class: don't add it.
    - Any "lost" or "look-only" items from the walk.
- **`DESIGN.md`:** `grep -n -i "shimmer\|disclosure\|collapsible" DESIGN.md` finds nothing today. Change nothing unless it finds a line. The Motion line (`:157`) stays true.

- [ ] **Step 1: Make the edits.** Then `grep -rn -E "index.css:141|same bordered disclosure|clamped in CSS" docs packages/channel-web/src CLAUDE.md` prints nothing.
- [ ] **Step 2: Run the pre-PR gate:**
  - `pnpm build`
  - `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
  - `pnpm lint`
  - `pnpm --filter @project-ax/ui typecheck`
  - `pnpm --filter @ax/channel-web exec tsc --build`

  Everything passes. Run the Appendix A census again for the PR body.
- [ ] **Step 3: Open the PR:**
  - title: `(ds) @project-ax/ui S7b-2: Disclosure and Text working — the activity steps, status row and memory chip on package components; .shimmer deleted`;
  - body: the S7b plan's Appendix B, with the security note, both censuses, and the walk's counts;
  - boundary review: none, because no hook changes.
- [ ] **Step 4: Watch code scanning.** If the CodeQL rollup fails while every Analyze job is green, a new alert was raised. Look it up with `gh api repos/{owner}/{repo}/code-scanning/alerts?ref=<branch>`, and fix the code. Never dismiss the alert.

---

## Appendix A: S7b-2 census

Run it before Task 1 and after Task 6, from the worktree root. Paste both outputs into the PR body.

```bash
node -e '
const s = require("./eslint-suppressions.json");
const tot = {};
for (const rules of Object.values(s)) for (const [r, v] of Object.entries(rules)) tot[r] = (tot[r] || 0) + v.count;
console.log("TOTAL", JSON.stringify(tot));
for (const f of process.argv.slice(1)) {
  const r = s["packages/channel-web/src/" + f];
  console.log(f, r ? Object.entries(r).map(([n, v]) => n.replace("ax-ui/", "") + "=" + v.count).join(" ") : "clean");
}' components/workspace/AgentConversation.tsx components/workspace/MemoryUsedChip.tsx components/workspace/MemoryCorrection.tsx

# The shadcn collapsible's remaining importers: 14 before, 12 after.
grep -rln "@/components/ui/collapsible" packages/channel-web/src --include='*.tsx' | grep -v __tests__ | wc -l
```

The baseline on `origin/main` `0f0e3b6ed`, and what's expected after Task 6:

| File | arbitrary / classname / raw, before | after |
|---|---|---|
| AgentConversation | 17 / 35 / 36 | 7 / 14 / 16 |
| MemoryUsedChip | 3 / 0 / 1 | 0 / 0 / 1 (the landing `span`, for S7b-3) |
| MemoryCorrection | 0 / 3 / 5 | 0 / 3 / 5 |
| TOTAL | 256 / 558 / 625, with `composites-only-preset` 1 | 243 / 537 / 605, with `composites-only-preset` 1 |

The AgentConversation drops come from the Node-API probe (`.claude/memory/patterns/2026-12-07-S7-2.md`) on `0f0e3b6ed`:
- the status row (`:1254-1255`);
- the step rows (`:1680-1763`);
- `StillWorking` (`:1793-1797`);
- `Activity` (`:1834-1856`);
- `Chevron` and `Detail` (`:1650`, `:1664`).
