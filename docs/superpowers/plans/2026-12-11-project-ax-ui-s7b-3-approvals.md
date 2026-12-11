# `@project-ax/ui` S7b-3 — Approvals and decisions — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship focus landings, a `ref` on an agent `Message` and a package live region (`Announcer`). Move `ApprovalCard`, `DecisionRow`, `ConsentAnnouncement`, the decision blocks and the in-thread approval row onto them and onto shared decision parts. Focus, announcements, text order, button order and keyboard stay exactly as they are.

**User directive (verbatim). Every reviewer and every walk reads it first, and the PR body quotes it:**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Architecture:**

- **A focus landing comes in three shapes, so the package gets three small changes, not one component.**
  - `Text landing` (with a `ref`) covers a line of words: the card's question and receipt line.
  - A `Notice` with `tabIndex={-1}` now draws the focus ring. It covers a danger box: every stale reason and every notice, on both surfaces.
  - A plain `ListRow` title with a `titleRef` becomes a landing. It covers the Today row's receipt, which lands on its own words instead of an icon named by `aria-label`.
  - All three use one ring, the package's outline ring (`internal/landing.ts`), shown on keyboard focus only, like the `RESOLUTION_FOCUS_RING` they replace here.
- **`Announcer` is a plain region.** It is an always-mounted `ax-sr-only` span: `role=status` (polite), or `role=alert` (assertive) with `interrupt`, and its words are one text node. Silence on mount and the receipt/open routing stay in `ConsentAnnouncement`. S7b-4's composer announcer speaks at mount, so the package must not enforce silence.
- **Rule 8 (spec §6.3): one pattern in Today and in chat.**
  - `DecisionParts.tsx` holds what both surfaces draw the same way: the stale notice, the body (preview, task, request, provenance, expiry, notice), the answers row and Undo.
  - Each surface keeps its own head and its own text order. The card reads question, detail, stale. The row reads title, stale, detail.
- **Test handles stay on two small composites.** `DecisionScope` keeps the scope test ids and `data-status`. `TaskProseBox` is the task brief's bounded prose box.
  - The landings' own test ids (`approval-outcome-*`, `approval-question-*`, `decision-outcome-*`) and the regions' `data-consent-said` can't ride on package parts, because no package part passes `data-*` through.
  - Task 1 re-pins every test that used them, onto queries that hold on the old DOM and the new one. Those tests are green before any product code moves.
- **Untrusted text stays text nodes.** This PR removes one attribute sink: the Today receipt's `aria-label={outcome.line}`. The outcome line can carry a third-party tool name.

**Tech Stack:** as in the S7b plan.

- React 19, where `ref` is a prop.
- TypeScript, with `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax` on.
- Tailwind 3.4, with the restricted `ax-` preset.
- Vitest and Testing Library.
- Storybook, axe, and Playwright screenshots run in Docker.
- ESLint 10 bulk suppressions and the CI ratchet.

**Spec:**

- The S7b plan, `docs/superpowers/plans/2026-12-09-project-ax-ui-s7b-consent-activity.md`: its "S7b-3" scope (`:750-768`), its Global Constraints (`:148-256`), Appendix A and Appendix B.
- `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`: §5.4 (`:233-236`), §6.3 rules 8 and 10, and §6.4 item 7 (`:421-424`).
- Decisions:
  - `.claude/memory/decisions/2026-12-11-S7b-3.md` (this card);
  - `2026-12-10-S7b-2.md`;
  - `2026-12-09-S7b-1.md`;
  - `2026-12-08-S7-4.md` (Task 25 `THREAD_ATTR`).
- Mistakes `2026-12-10-S7b-2.md`: Tailwind scans composite comments, so never name a class in one.

**Base:** branch `design/project-ax-ui-s7b-3`, worktree `/Users/vpulim/dev/ai/ax-next-ui-s7b-3`, cut from `origin/main` `f3ba80d28` (S7b-2 merged as #1312).

## The S7b plan's questions, answered from the code

| Question | Answer, on `f3ba80d28` |
|---|---|
| What are the `answerRef` targets? | **ApprovalCard** has five, all text (line numbers are the `ref=` lines):<br>- the receipt `div` holding the line and Undo (`ApprovalCard.tsx:188`);<br>- the refused-undo `span` (`:219`);<br>- the question `div` (`:246`);<br>- the stale `p` (`:290`);<br>- the notice `p` (`:334`).<br>**DecisionRow** has four kinds:<br>- an icon `span` named by `aria-label={outcome.line}` (`DecisionRow.tsx:194`);<br>- the receipt notice `p` (`:235`);<br>- the `ListRow` title button, through `titleRef` (`:268`);<br>- `AnswerNotice`: a focusable `div` around a danger `Notice`, for the stale reason (`:286`) and the notice (`:342`).<br>The last holder in document order wins the ref (`consent-focus.ts:160-165`). |
| Can `Message from="agent"` carry the ref? | No. `MessageProps` has no `ref` (`Message.tsx:7-35`), and its doc sends ids to a wrapper the caller owns. This PR adds `ref` to the agent arm only. |
| Can a package part carry `data-testid` or `data-consent-said`? | No. Only `Button` spreads the rest of its props onto the DOM. So:<br>- the 24 test sites that query landing ids re-pin to `cardLanding` and `rowLanding`;<br>- the 3 helpers that query `data-consent-said` re-pin to `aria-live`;<br>- scope ids stay on the `DecisionScope` composite.<br>All of this is in Task 1. |
| Rule 8: what can the card and the row share without changing text order? | Everything from the preview down: preview, task, request, provenance, expiry, notice, then the answers. Also the stale notice, the receipts' notice and Undo.<br>Not the head: the card reads question, detail, stale lead; the row reads title, stale lead, detail.<br>The card shows provenance and expiry only when unattended (`:315-325`); the row always computes them (`:319-326`). Both stay as they are. |
| Does `CodeBlock` grow the scroll note (S7b-1 follow-up)? | No. It would add words to the request block, which is a change in function. It becomes a follow-up. |
| MemoryUsedChip's landing `span` ("for S7b-3" in the S7b-2 census)? | It can't move. `MemoryCorrection` finds memory landings by `data-memory-row` across MemoryUsedChip, LearnedInChat and FactsMemory. A ref-based lookup has to come first, so this is a follow-up. |
| TodayView's "Your queue" region (`TodayView.tsx:553-559`)? | No PR owned it. It has the same shape as the thread grants region, so the S7b plan now gives it to S7b-4. |
| Does the provenance line need wrapping? | Yes. `checkIn.taskName` can be 128 characters (`ROUTINE_NAME_MAX_CHARS`), and today `break-words` wraps it. The package `Text` gets `wrap` from S5b-2b (#1314). Task 2 covers it either way. |
| Is TaskProse's 12-line box expressible in preset tokens? | No. The preset's only bounded height is `ax-max-h-code` (20rem), the same box `CodeBlock` uses. In `ax-text-meta` (13px on an 18px line) it shows 17 lines, so `DECISION_TASK_VISIBLE_LINES` becomes 17. Task 6 rewrites the boundary tests in terms of the constants. |

> **Built differently (Task 6, see the decisions shard):** the cascade guard rejected `ax-max-h-code` and `ax-text-meta` here. `TaskProseBox` uses the composer's cap (`ax-max-h-composer`, `min(40vh, 320px)`) with `Text wrap="lines"` body text, so `DECISION_TASK_VISIBLE_LINES` is 14, not 17. The rows above and Task 6's steps describe the plan as written.

## What exists today, and what replaces it

| Today (`f3ba80d28`) | After S7b-3 |
|---|---|
| ApprovalCard receipt (`:170-228`): a styled `div` holding a landing `div` (line plus a shadcn ghost Undo), a note `span` and a red notice `span` | `DecisionScope` › `Stack`. Inside: an `Inline` of [`Text landing` line, `DecisionUndo`], a `Text caption` note, and `AnswerNotice` |
| ApprovalCard open (`:231-379`): `Card` holding a badge, question `div`, detail `p`, red stale `p`, `Stack` of preview/task/request, provenance `p`, expiry `p`, red notice `p`, a button `div` of shadcn `Button`s, and a hidden hint | `DecisionScope` › `Card` › `Stack`. Inside: badge, `Text landing` question, `Text meta` detail, `DecisionStale`, `DecisionBody`, `DecisionAnswers` (with "Edit first" in `middle`), and the hidden hint |
| DecisionRow receipt (`:180-245`): an icon `span` landing named by `aria-label`, a shadcn Undo, and a red notice `p` | `ListRow`. Its plain title is the landing (`titleRef`). `leading` is `DecisionScope` › `StatusMark`, `trailing` is `DecisionUndo`, and `below` is `AnswerNotice` |
| DecisionRow open (`:248-430`): a `div.px-3.pb-4` holding `AnswerNotice`, detail, preview, blocks with `className`, provenance, expiry, notice, and a button `div` with the links on the right | A `Stack`. Inside: `DecisionStale`, `Text meta` detail, `DecisionBody`, then an `Inline justify="between"` holding [`DecisionAnswers` (the secondary in `middle`, the status words in `after`), and an `Inline` of "Open task" (the shadcn link stays) and an "Open {agent}" package `Button`] |
| `AnswerNotice` (`:434-451`): a focusable `div` with the shadcn ring, around `Notice announce={false}` | `AnswerNotice` in `DecisionParts.tsx` is the `Notice` itself (`tabIndex={-1}`, `ref`, `announce={false}`), and the `Notice` draws the ring |
| `ConsentAnnouncement` (`:183-197`): two `span.sr-only` with `data-consent-said` | `<Announcer interrupt>{receipt}</Announcer>` and `<Announcer>{open}</Announcer>` |
| `DecisionTaskBlock`: a raw `div` root with `className`, and `TaskProse`'s raw `div` (`max-h-64`, 13px) | `DecisionScope testId="decision-task"`, and `TaskProseBox` (`ax-max-h-code`, `ax-text-meta`). No `className` prop |
| `DecisionRequestBlock`: a raw `div` root with `className` | `DecisionScope testId="decision-request"`. No `className` prop |
| `ThreadApproval` (`AgentConversation.tsx:1027-1042`): `div.flex.gap-3` holding `Avatar` and the card | `<Message from="agent" author={agentName} ref={row}>`, with the same layout-effect cleanup |

### Not in S7b-3

- GrantRow, the thread grants region, TodayView's "Your queue" region, the composer notes and `NoteBox` (S7b-4).
- The "Edit first" `Dialog` (S6b).
- MemoryUsedChip's landing, and the request block's scroll note (follow-ups).
- `RESOLUTION_FOCUS_RING` stays: six other files use it (TaskNotes, MemoryCorrection, GrantRow, AgentConversation's grants region, TodayView and TaskPage).
- Any lint widening. Nothing S7b-3 empties is a rule's last caller: `strong` is not banned, and the shadcn `button` stays for "Open task" and the `Dialog`.

### YAGNI pass: every new API, and its caller in this PR

| API | Caller | Without it |
|---|---|---|
| `Text landing`, `Text ref` | the card's question and receipt line | a composite per landing |
| `Notice` ring at `tabIndex={-1}` | `AnswerNotice` and `DecisionStale` (both surfaces) | a focusable `div` around each `Notice`, as today |
| plain `ListRow` title landing | DecisionRow's receipt | the icon landing named by `aria-label` (an attribute sink) |
| `Message` agent `ref` | `ThreadApproval` | a composite row |
| `Announcer` | `ConsentAnnouncement`; later S7b-4's composer announcer and read-only note | two hand-written live regions. channel-web has 8 more hand-written `aria-live` attributes outside tests (10 on `f3ba80d28`, 2 of them ConsentAnnouncement's) |
| `DecisionScope` | the card, the row's mark, the task and request blocks | 6 raw `div`/`span` test handles |
| `TaskProseBox` | `TaskProse` | a raw `div` with arbitrary values |
| `DecisionParts` (5 functions) | the card and the row | two copies of the consent controls, which is how they drifted before (ApprovalCard.test.tsx's header) |
| `Text wrap` (from S5b-2b, or copied byte-for-byte) | the provenance line (a 128-character task name) and the card's question, detail and receipt | provenance overflowing the card at 390px |

## Global Constraints

The S7b plan's Global Constraints apply as written: Process, Package rules, Composite rules, Migration rules and Walk. This section repeats the ones this PR depends on most and adds S7b-3's own.

- **Process.**
  - Every `file:line` in this plan is on `f3ba80d28`. Once an earlier task has edited a file, find the code by its name.
  - `.ax-ds-task` exists in the worktree root. `pnpm install` is done; run it again after any merge that changes `pnpm-lock.yaml`.
  - Run `pnpm --filter @project-ax/ui build` before channel-web tests. Put `--filter` before the script name.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc --build`, because channel-web's tsc covers its tests.
  - After any `ax-` class change in `packages/ui`:
    - run `pnpm --filter @project-ax/ui gen`;
    - then run channel-web's cascade guard, `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts`.
  - **Docker.** Set `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock` for `stories:update` and for the full suite (auth-better's testcontainers).
  - **Lint one file without its frozen suppressions.** Use this to check that a moved file is clean:

    ```bash
    empty=$(mktemp -t s7b3-supp).json && echo '{}' > "$empty"
    npx eslint --suppressions-location "$empty" <files> | grep -c "ax-ui/"
    ```

    It prints the number of `ax-ui/*` violations. Composites are exempt from the raw-element and `className` rules. In planning, this check gave 0 for `MemoryUsedScope.tsx` and 4 for `ConsentAnnouncement.tsx`.
- **Suppressions.**
  - Never hand-merge them: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - Never run `lint:ui:suppress`.
  - After committing: `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ok`.
- **Rebase check.** Run it before Task 2, before Task 5 (the first channel-web product task), before Task 9 and before the PR.

  ```bash
  git fetch origin
  gh pr view 1313 --json state -q .state   # S5b-3, branch design/project-ax-ui-s5b-3
  gh pr view 1314 --json state -q .state   # S5b-2b, branch design/project-ax-ui-s5b-2b
  git log --oneline HEAD..origin/main
  ```

  If `origin/main` moved, `git merge origin/main` once, keep both sides of every hunk, and then:
  - regenerate `packages/ui/ui.css` with `gen` (take either side first);
  - regenerate the suppressions from origin/main and prune;
  - rerun the suites of the tasks already done.

  **What the two PRs share with this one:**
  - **Both:** `packages/ui/src/index.ts` (union the exports), the one-line imports at `props.test-d.ts:4` and `ssr.test.tsx:4` (union them), the roadmap (they edit rows in `:42-50`; S7b-3 edits `:54`), and `eslint-suppressions.json`. Neither touches `CLAUDE.md`, the spec or the S7b plan.
  - **#1313:** the follow-ups doc. It changes one line near `:77`, far from S7b-3's edits at `:202`, `:221` and the end of the file.
  - **#1314:** `Text.tsx` (its `wrap` sits next to S7b-3's `landing` and `ref`, so keep all three), `text.test.tsx`, `Text.stories.tsx` and `ui.css`.

  Don't touch roadmap `:47`: both PRs already fix it.
- **Package rules:**
  - no `className`, `style` or `as` prop;
  - `renderToString` output has no `style=`;
  - untrusted text is a text node, never a `title` or `aria-label`;
  - every new export or state joins `ssr.test.tsx`, and every new prop joins `props.test-d.ts`;
  - each export ships with its channel-web caller in this PR.
- **Composite rules:**
  - Wrap every composite where it's used in `<CustomSection reason="…">`, which takes exactly one composite.
  - If the cascade guard flags a class, pick another. Never silence the guard. Never name a class in a composite's comment.
  - Composites draw focus with the package outline classes, never `ax-ring-*`.
- **Migration rules:**
  - Swap in place: the same text, order, accessible names, focus targets, announcements and gating.
  - Buttons become the package `Button` with `disabled={busy}`, exactly as the shadcn ones were. Don't use `busy`: it keeps the button focusable and adds `aria-disabled` and a spinner, which is a change in behaviour that S7b-4 decides for grants.
- **Names that stay:**
  - the `data-testid` values `approval-<id>`, `decision-<id>` (each with `data-status`), `decision-task`, `decision-task-instructions`, `decision-task-good-when` and `decision-request`;
  - the attributes `data-consent-region` and `data-thread`;
  - every exported constant in `decision-copy.ts`, `DecisionTaskBlock.tsx` and `DecisionRequestBlock.tsx`. The value of `DECISION_TASK_VISIBLE_LINES` changes (Task 6); its name stays.
- **Names that go:**
  - the `data-testid` values `approval-outcome-<id>`, `approval-question-<id>` and `decision-outcome-<id>`;
  - the attribute `data-consent-said`.

  Task 1 moves every reader of these first.
- **Security.**
  - Tasks 2–8 move consent UI, untrusted text, focus and announcements: `[tier: sensitive]`.
  - Task 9 walks the `security-checklist` over the whole diff.
  - No new dependency. No regex lookbehind (`no-lookbehind.test.ts`).

## Review Focus

1. **A long unbroken token on a 390px phone.** Cases: a 128-character task name in a check-in's provenance, and a 120-character tool name in the question, the detail and the receipt line.
   - Expected: it wraps inside the card or row. Nothing is cut, and the page never scrolls sideways.
   - Tested in Task 7 (provenance in both renderers) and Task 8 (the card's question, detail and receipt line). The walk checks 390px.
2. **Hostile text in every field:** `<img src=x onerror=alert(1)>`, `[x](javascript:alert(1))`, `**b**`. Fields: summary, detail, stale reason, preview meta and body, notice, and the approved/dismissed lines.
   - Expected: it shows literally. No element is built from it, and no `aria-label` either.
   - The only `title` is the one `ListRow` already gives an actionable title (unchanged since S5a).
   - Tested in Task 7 (both renderers, open and answered).
3. **An answer that doesn't land:** a failed resolve, a refused undo, or an approve that comes back stale.
   - Expected: focus goes to the visible danger box, which is the one `[tabindex="-1"]` holding the sentence. It has no live role, so the region is the only voice.
   - Tested by the existing consent-focus and consent-announce cases (`visibleAlert`, `voicesSaying`), re-pinned in Task 1 so they hold on both DOMs.
4. **Keyboard.**
   - The controls keep their order.
   - A landing is never a Tab stop.
   - Undo is one Tab from the receipt, and `DECOY_COUNT + 1` Tabs from `<body>` (the "measures what the bug cost" case).
   - The task prose box adds no Tab stop.
   - Tested in Task 1 (the control-order pins), by the existing `tabsToReach` cases, and in Tasks 2 and 3 (`tabindex="-1"`).
5. **Two decisions on one page** (Today lists several; a thread can hold two cards).
   - Expected: each answer focuses its own row, and each region speaks only for its own decision.
   - Tested by the existing TASK-933 cases ("Today keeps an answered approval where it was", `consent-focus.test.tsx:1091`). `rowLanding` takes the row's id. The walk answers two rows.

## Accessibility contract

| Export | DOM / role | Name | Keyboard | State |
|---|---|---|---|---|
| `Text landing` | The same element (`p`, `span` with `inline`, or `code`), with `tabindex="-1"` | Its own text | Never a Tab stop. Focusable by code, with the package outline ring on keyboard focus (`focus-visible`). Ignored with `visuallyHidden` | — |
| `Notice` with `tabIndex={-1}` | Unchanged, plus the outline ring | Unchanged | As `Text landing` | Use `announce={false}` when something else speaks its words |
| `ListRow`, plain title with `titleRef` | The title `span`, with `tabindex="-1"` | Its text | As `Text landing` | — |
| `Message from="agent"`, `ref` | The turn's root `div` (avatar and content) | — | — | — |
| `Announcer` | `span.ax-sr-only`: `role="status" aria-live="polite"`, or `role="alert" aria-live="assertive"` with `interrupt` | — | Not focusable | Its words, as one text node. Only a change is announced, so mount it empty and keep it mounted |

---

**Before starting:**

1. Confirm `.ax-ds-task` exists in the worktree root.
2. Run the rebase check.
3. Run the Appendix A census, and save the output for the PR body.

### Task 1: Pin today's behaviour on queries both DOMs satisfy [tier: sensitive]

Test-only. Every test in this task passes on `f3ba80d28`, before any product code moves. That's the point: the refactor in Tasks 5–8 must keep them green.

**Files:**
- Create: `packages/channel-web/src/components/workspace/__tests__/decision-landing.ts`
- Modify, in `packages/channel-web/src/components/workspace/__tests__/`:
  - `consent-focus.test.tsx`
  - `consent-announce.test.tsx`
  - `AgentConversationHold.test.tsx`
  - `WorkspaceShellApproveContinuation.test.tsx`
  - `decision-renderers.test.tsx`
- Modify, in `packages/channel-web/src/__tests__/`:
  - `workspace-decision-queue.test.tsx`
  - `workspace-thread-receipt-retention.test.tsx`
  - `workspace-thread-reread-receipt.test.tsx`

**Interfaces:**
- Produces (`decision-landing.ts`):

  ```ts
  /** The approval card's first focus landing: the receipt line once answered, the question while open. Throws when absent. */
  export function cardLanding(id: string): HTMLElement;
  /** Same query, or null when the card (or its landing) is gone. */
  export function queryCardLanding(id: string): HTMLElement | null;
  /** The Today row's first focus landing, inside the `li` holding `decision-<id>`: the receipt. Throws when absent. */
  export function rowLanding(id: string): HTMLElement;
  ```

  - `queryCardLanding` is `document.querySelector('[data-testid="approval-<id>"] [tabindex="-1"]')`.
  - `rowLanding` is the first `[tabindex="-1"]` under `screen.getByTestId('decision-<id>').closest('li')`.
  - Both hold on the old DOM and the new one:
    - The old card's first landing is the outcome `div` or the question `div`; the new one's is the `Text landing`.
    - The old row's first landing is the icon `span` in `leading`; the new row's is the title `span`.

- [ ] **Step 1: Baseline.** Run the eight files and `tsc`, and see them pass.

  ```bash
  pnpm --filter @project-ax/ui build
  pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/consent-focus.test.tsx \
    src/components/workspace/__tests__/consent-announce.test.tsx src/components/workspace/__tests__/AgentConversationHold.test.tsx \
    src/components/workspace/__tests__/WorkspaceShellApproveContinuation.test.tsx src/components/workspace/__tests__/decision-renderers.test.tsx \
    src/__tests__/workspace-decision-queue.test.tsx src/__tests__/workspace-thread-receipt-retention.test.tsx \
    src/__tests__/workspace-thread-reread-receipt.test.tsx
  pnpm --filter @ax/channel-web exec tsc --build
  ```

- [ ] **Step 2: Write `decision-landing.ts`** with the three functions above.
- [ ] **Step 3: Re-pin the 24 landing-id sites.**
  - `getByTestId(`approval-outcome-…`)` and `getByTestId(`approval-question-…`)` become `cardLanding(…)`:
    - `consent-focus.test.tsx:263, 279, 313, 358`;
    - `WorkspaceShellApproveContinuation.test.tsx:173, 196, 232, 243`;
    - `workspace-thread-receipt-retention.test.tsx:161, 172`;
    - `workspace-thread-reread-receipt.test.tsx:146, 180, 201, 252, 255, 284, 295`.
  - `queryByTestId(`approval-outcome-…`)` becomes `queryCardLanding(…)`, still `.toBeNull()`: `workspace-thread-reread-receipt.test.tsx:215, 236`.
  - `getByTestId('decision-outcome-…')` becomes `rowLanding(…)`: `consent-focus.test.tsx:547, 747, 1168, 1187, 1198`.
  - Each receipt case in `consent-focus.test.tsx` (`:263`, `:279`, `:313`) also gets a text pin, because the id used to say which node it was:

    ```ts
    expect(cardLanding('d-marcus').textContent).toContain(decisionOutcome(resolved, Date.now())!.line);
    ```

    Use the test's own resolved fixture. On today's DOM the node also holds "Undo · 10s", which is why the pin uses `toContain`.
- [ ] **Step 4: Re-pin `visibleAlert`'s danger-box filter** (`consent-focus.test.tsx:222-245`). The landing will be the danger `Notice` itself, so count a landing that IS the box or holds one:

  ```ts
  const DANGER_BOX = '[class*="ax-bg-status-danger"]';
  expect(
    Array.from(document.querySelectorAll<HTMLElement>('[tabindex="-1"]')).filter(
      (el) => el.matches(DANGER_BOX) || el.querySelector(DANGER_BOX) !== null,
    ),
  ).toHaveLength(1);
  ```

  Rewrite the comment to match: "the focus destination is, or holds, the one danger box".
- [ ] **Step 5: Re-pin `region(voice)`** (`consent-announce.test.tsx:81-87`). The card has exactly one assertive region and one polite one, so find each by its politeness and insist there is one:

  ```ts
  function region(voice: Voice): HTMLElement {
    const live = voice === 'receipt' ? 'assertive' : 'polite';
    const found = Array.from(document.querySelectorAll<HTMLElement>(`[aria-live="${live}"]`));
    if (found.length !== 1) throw new Error(`expected one ${live} region on this card, found ${found.length}`);
    return found[0]!;
  }
  ```

  Rewrite the comment above it (`:62-78`): the package `Announcer` carries no AX attribute, and politeness is the region's identity. `politeness()` still pins role and `aria-live` together.
- [ ] **Step 6: Re-pin `holdAnnouncer()`** (`AgentConversationHold.test.tsx:72-84`). Approval cards render inside the transcript; the composer's announcer renders in `Thread`'s footer, outside `[data-thread]`.

  ```ts
  const own = screen.getAllByRole('status').filter((el) => el.closest('[data-thread]') === null);
  expect(own).toHaveLength(1);
  expect(own[0]).toBe(screen.getByTestId('composer-announcer'));
  return own[0]!;
  ```

  Update its comment.
- [ ] **Step 7: Re-pin the visible-explanation filter** (`workspace-decision-queue.test.tsx:409-411`): `.filter((el) => !el.hasAttribute('aria-live'))`. Update its comment.
- [ ] **Step 8: Add the order pins** to `decision-renderers.test.tsx`, in a new `describe('S7b-3 — each renderer keeps its order')`.
  - Hoist `expectInOrder` (`:492-496`) to file scope. It finds each part by its FIRST occurrence (`indexOf`), so every part below must appear only once before its own place. The fixture strings are chosen for that; don't swap them for the file's other fixtures.
  - Render both surfaces with the agent named `Scheduler`: `agentName="Scheduler"` on the card, the file's `agent` on the row.
  - Take the text from the decision's own scope (`getByTestId('approval-d-marcus')`, or `getByTestId('decision-d-marcus').closest('li')`), so the live regions can't interfere. They are empty at mount anyway.

  The shared decision (the task's shape is the TASK-906 fixture's, `:576-584`):

  ```ts
  const STALE = 'Thursday 9:30 was booked.';
  const NOTICE = 'We could not reach the server.';
  const TASK = { action: 'start', kind: 'stay-on-top', name: 'Zero open tickets',
    instructions: { text: 'Check the queue.', truncated: false }, goodWhen: { text: 'Inbox empty.', truncated: false },
    checksIn: 'Runs every hour' } as const;
  const REQUEST = { tool: 'calendar.move', input: '{"to":"Thu 9:30"}', truncated: false };
  const d = decisionFixture({ status: 'stale', staleReason: STALE, approvalScopes: ['once', 'agent-routines'],
    preview: { meta: 'To: Marcus', body: 'Moving our 1:1 to Thursday 9:30.' }, task: TASK, request: REQUEST,
    checkIn: { routineId: 'rtn_walk', taskName: 'Walk brief' } });
  ```

  - `it('the card reads question, detail, stale lead, preview, task, request, provenance, expiry and notice, then its answers and the hint')`
    - Render the `ApprovalCard` with `notice={NOTICE}`.
    - Pin `expectInOrder(scope.textContent, [d.summary, d.detail, DECISION_STALE_LEAD, STALE, DECISION_STALE_ADVICE, 'To: Marcus', 'Moving our 1:1 to Thursday 9:30.', DECISION_TASK_HEADING_START, DECISION_REQUEST_HEADING, decisionProvenance(d, 'Scheduler'), 'If nobody answers', NOTICE, 'Move it anyway', 'Always Allow', 'Leave it', `${DECISION_NOTHING_YET}.`])`.
  - `it('the Today row reads its title, stale lead, detail, preview, task, request, provenance, expiry and notice, then its controls')`
    - Render the `DecisionRow` expanded, with `notice={NOTICE}` and `onNavigate={vi.fn()}`.
    - Pin `expectInOrder(li.textContent, [DECISION_STALE_SUMMARY, 'Scheduler', DECISION_STALE_LEAD, STALE, d.detail, 'To: Marcus', 'Moving our 1:1 to Thursday 9:30.', DECISION_TASK_HEADING_START, DECISION_REQUEST_HEADING, decisionProvenance(d, 'Scheduler'), 'If nobody answers', NOTICE, 'Move it anyway', 'Always Allow', 'Pick another time', 'Leave it', DECISION_NOTHING_YET, 'Open task', 'Open Scheduler'])`.
  - `it('the card's controls, in order: the primary (or "… anyway"), Always Allow, Edit first, the ghost')`
    - Use a fresh attended decision, `decisionFixture({ attendance: 'attended', approvalScopes: ['once', 'agent-routines'], preview: { meta: '', body: 'b' } })`, with `onEdit={vi.fn()}`.
    - `getAllByRole('button').map((b) => b.textContent)` equals `['Move it', 'Always Allow', 'Edit first', 'Leave it']`.
    - The same decision with `status: 'stale', staleReason: STALE` gives `['Move it anyway', 'Always Allow', 'Leave it']`.
  - `it('the row's controls, in order: title, primary, Always Allow, secondary, ghost, Open task, Open agent')`
    - Use the fresh variant with `checkIn` and `onNavigate`.
    - `Array.from(li.querySelectorAll('button, a[href]'), (e) => e.textContent)` equals `[d.summary, 'Move it', 'Always Allow', 'Pick another time', 'Leave it', 'Open task', 'Open Scheduler']`.
- [ ] **Step 9: Add the Always Allow focus pins** to `consent-focus.test.tsx`.
  - Give `ThreadHarness` and `QueueHarness` an optional `start` prop (default `decisionFixture()`), so a test can start from `decisionFixture({ approvalScopes: ['once', 'agent-routines'] })`.
  - `it('Always Allow lands on the receipt, like the primary answer')` for the card: click "Always Allow", then `document.activeElement` is `cardLanding('d-marcus')`.
  - The same for the row, with `rowLanding('d-marcus')`.
- [ ] **Step 10: Prove the new pins bite.** Make each mutation below in the product file, run `decision-renderers.test.tsx` or `consent-focus.test.tsx`, see at least one new pin FAIL, then `git checkout -- <file>`.
  1. In ApprovalCard, move the detail `p` below the stale `p`.
  2. In DecisionRow, swap the "Always Allow" button and the ghost.
  3. In ApprovalCard, drop `anyway`.
  4. In DecisionRow, remove `armForResolution()` from the "Always Allow" click.

  `git status` must be clean of product files afterwards.
- [ ] **Step 11: Run Step 1's command again.** Everything passes, still on the old DOM.
- [ ] **Step 12: Commit.**

  ```bash
  git add packages/channel-web/src
  git commit -m "test(channel-web): pin the decision surfaces' order, focus and voices on DOM-neutral queries (S7b-3)"
  ```

### Task 2: `Text landing` and the `Notice` landing ring [tier: sensitive]

**Files:**
- Create: `packages/ui/src/internal/landing.ts`
- Modify:
  - `packages/ui/src/components/Text.tsx` (props `:6-20`, render `:47-70`);
  - `packages/ui/src/internal/NoticeView.tsx:24-33`;
  - `packages/ui/src/components/Notice.tsx:16-17` (the `tabIndex` doc);
  - `packages/ui/src/components/Text.stories.tsx`.
- Test:
  - `packages/ui/src/__tests__/text.test.tsx`;
  - `states.test.tsx` (its `describe('Notice as a focus target')` at `:87`);
  - `props.test-d.ts`;
  - `ssr.test.tsx`.

**Interfaces:**
- Produces:
  - `internal/landing.ts`: `export const LANDING_RING = 'focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';`. This is the same literal `ButtonBase` uses.
  - `TextProps` gains:
    - `landing?: boolean`: when set, `tabIndex={-1}`, `ax-rounded-sm` and `LANDING_RING`; ignored with `visuallyHidden`;
    - `ref?: Ref<HTMLElement>`: reaches the element in every shape.
  - `Notice`: `tabIndex={-1}` adds `LANDING_RING` to the root. Nothing else changes. Its two callers today (`TaskForm.tsx:245`, `TaskFinishDate.tsx:295`) gain the ring on keyboard focus: look-only, and the PR body says so.
  - `TextProps.wrap?: 'words' | 'lines' | undefined`, from S5b-2b (see Step 1).

- [ ] **Step 1: Rebase check, and the `wrap` path.**
  - If #1314 is MERGED: merge origin/main; `Text` has `wrap`.
  - If it is still OPEN: add `wrap` to `Text.tsx` byte-for-byte as it is in `git show origin/design/project-ax-ui-s5b-2b:packages/ui/src/components/Text.tsx`:
    - the prop and its doc line;
    - `const WRAP = { words: 'ax-break-words', lines: 'ax-whitespace-pre-wrap ax-break-words' } as const;`
    - the destructure;
    - `wrap && WRAP[wrap]` in the `cx`.

    Add no `wrap` tests: they come with #1314. Tasks 7 and 8 pin the class where it's used. Note in the PR body which path you took.
- [ ] **Step 2: Write the failing tests.**
  - `text.test.tsx`, a new `describe('landing')`:
    - `it('is focusable by code only: tabIndex -1, the outline ring, and the ref reaches it')`:
      - render `<Text landing ref={ref}>Answer</Text>`;
      - `tabindex` is `"-1"`;
      - the classes include `ax-rounded-sm` and all four `LANDING_RING` classes;
      - `ref.current!.focus()` makes it `document.activeElement`.
    - `it('the ref reaches p, span (inline) and code alike')`.
    - `it('without landing there is no tabindex and no ring')`.
    - In `describe('visuallyHidden')`, `it('a visually hidden Text ignores landing')`: no `tabindex`, and its only class is `ax-sr-only`.
  - `states.test.tsx`: `it('tabIndex={-1} draws the outline focus ring; without it, a Notice draws none')`. Check `focus-visible:ax-outline-line-ring` on the root.
  - `props.test-d.ts`:
    - `<Text landing ref={createRef<HTMLElement>()}>x</Text>` is accepted;
    - `// @ts-expect-error landing is a flag` on `<Text landing="yes">x</Text>`.
  - `ssr.test.tsx`:
    - `renderToString(<Text landing>x</Text>)` contains `tabindex="-1"` and no `style=`;
    - `renderToString(<Notice tone="danger" tabIndex={-1}>x</Notice>)` contains `focus-visible:ax-outline-line-ring` and no `style=`.
- [ ] **Step 3: Run them, and see them fail.** `pnpm --filter @project-ax/ui exec vitest run src/__tests__/text.test.tsx src/__tests__/states.test.tsx src/__tests__/ssr.test.tsx`, then `pnpm --filter @project-ax/ui typecheck`.
- [ ] **Step 4: Implement.**
  - Write `landing.ts`, with a one-line comment: a place code moves focus to; the ring shows on keyboard focus only.
  - `Text`: add `ref` and `tabIndex={-1}` to each element when `landing && !visuallyHidden`. Cast the ref per element, the way `List.tsx` casts `titleRef`.
  - `Text`'s doc for `landing`: "A place code moves focus to when it has an answer to show (a receipt, a refusal): `tabIndex=-1`, so it is focusable by code and never a Tab stop, with the focus ring on keyboard focus. Ignored with `visuallyHidden`."
  - `NoticeView`: `cx(…, TONE[tone], tabIndex === -1 && LANDING_RING)`.
  - `Notice.tsx`'s doc for `tabIndex`: "… The Notice then draws the focus ring. Pair it with `announce={false}` when something else speaks its words."
  - `Text.stories.tsx`: add a `Landing` story, a `Text landing` followed by a `Button` "Move focus to the answer" that focuses it.
- [ ] **Step 5: Verify.**
  - `pnpm --filter @project-ax/ui gen`; `git diff --stat packages/ui/ui.css` (likely empty, since `ButtonBase` already emits these classes);
  - `pnpm --filter @project-ax/ui test`; `pnpm --filter @project-ax/ui typecheck`; `pnpm --filter @project-ax/ui build`;
  - the cascade guard.

  All pass.
- [ ] **Step 6: Commit:** `feat(ui): Text landing, and a focus ring on a focusable Notice (S7b-3)`.

### Task 3: A plain `ListRow` title as a landing, and `Message`'s agent `ref` [tier: sensitive]

**Files:**
- Modify:
  - `packages/ui/src/components/List.tsx`: the `titleRef` doc (`:49-51`), the component doc bullet "`titleRef` reaches the title control" (`:86`), and the plain title (`:175-180`);
  - `packages/ui/src/components/Message.tsx`: the agent arm (`:22-36`), the render (`:81-97`), and the doc (`:62-63`).
- Test: `packages/ui/src/__tests__/list.test.tsx`, `message.test.tsx`, `props.test-d.ts`, `ssr.test.tsx`.

**Interfaces:**
- Consumes: `LANDING_RING` (Task 2).
- Produces:
  - **`ListRow`:** given `titleRef`, a plain-text title (no `onOpen`, `href` or `expandable`) renders `<span ref tabIndex={-1}>` with `ax-rounded-sm` and `LANDING_RING`. Without `titleRef`, nothing changes.
  - **`MessageProps`:** the agent arm gains `ref?: Ref<HTMLDivElement> | undefined`, on the turn's root. The person arm does not.

- [ ] **Step 1: Write the failing tests.**
  - `list.test.tsx:150`: rename the test to `'titleRef reaches the button, the link, the expand toggle and a plain title'`.
    - Add `<ListRow title="D" titleRef={refs[3]!} />`.
    - `refs[3]!.current` is `screen.getByText('D')`.
  - `it('titleRef on a plain title makes it a landing: tabIndex -1 and the ring; without titleRef it has neither')`.
  - `message.test.tsx`, in `describe('Message from the agent')`: `it('ref reaches the turn root, which holds the avatar and the content')`.
    - `ref.current` is `container.firstElementChild`.
    - It contains the child `p`.
  - `props.test-d.ts`:
    - `<Message from="agent" author="Q" ref={createRef<HTMLDivElement>()}>x</Message>` is accepted;
    - `// @ts-expect-error a person's turn takes no ref` on `<Message from="person" text="x" ref={createRef<HTMLDivElement>()} />`.
  - `ssr.test.tsx`: `<List label="L"><ListRow title="t" titleRef={createRef<HTMLElement>()} /></List>` renders `tabindex="-1"` and no `style=`.
- [ ] **Step 2: Run them, and see them fail** (vitest on the two files, then `typecheck`).
- [ ] **Step 3: Implement.** Pass the ref with `titleRef as Ref<HTMLSpanElement> | undefined`, and `{...(titleRef ? { tabIndex: -1 } : {})}`.
  - The `titleRef` doc: "Forwarded to the title control (the button, the link or the expand toggle), so a caller can focus it. On a plain-text title it makes the title a focus landing: `tabIndex=-1`, focusable by code and never a Tab stop, with the focus ring. That's for a caller that moves focus to the row's words (an answer)."
  - Update the component doc bullet to match.
  - `Message`: destructure `ref` in the agent branch, and put it on the `AGENT` div.
  - The doc: "Ids a caller needs on a turn (a jump target) go on a wrapper the caller owns. An agent turn's `ref` reaches its root."
- [ ] **Step 4: Verify.** `pnpm --filter @project-ax/ui test`, `typecheck` and `build` pass, and so does the cascade guard.
- [ ] **Step 5: Commit:** `feat(ui): a plain ListRow title can be a focus landing; an agent Message takes a ref (S7b-3)`.

### Task 4: `Announcer`, and the story snapshots [tier: sensitive]

**Files:**
- Create: `packages/ui/src/components/Announcer.tsx`, `packages/ui/src/components/Announcer.stories.tsx` and `packages/ui/src/__tests__/announcer.test.tsx`.
- Modify: `packages/ui/src/index.ts`, `props.test-d.ts` and `ssr.test.tsx`.
- Generated: the new stories' screenshots under `packages/ui/stories-test/`.

**Interfaces:**
- Produces:

  ```ts
  export interface AnnouncerProps {
    /** Interrupt the reader (role=alert, aria-live=assertive): only for the answer to something the person just did. Default: wait for a pause (role=status, aria-live=polite). */
    interrupt?: boolean;
    /** The words, as one text node. Only a change is announced: mount it empty, keep it mounted, and change its words. */
    children?: string;
  }
  export function Announcer({ interrupt, children }: AnnouncerProps): ReactElement;
  ```

  It renders `<span role={interrupt ? 'alert' : 'status'} aria-live={interrupt ? 'assertive' : 'polite'} className="ax-sr-only">{children}</span>`.
  - Its doc comment says why the caller owns silence on mount: a region that mounts already holding words isn't reliably announced, and some callers (S7b-4's composer announcer) speak at mount on purpose.
  - Export it from `index.ts` as `Announcer` and `type AnnouncerProps`, in the file's existing style.

- [ ] **Step 1: Write the failing tests** in `announcer.test.tsx`:
  - `it('is polite by default: one span with role=status, aria-live=polite and ax-sr-only, its words one text node')`;
  - `it('interrupt makes it role=alert and aria-live=assertive')`;
  - `it('a change of words keeps the same node')`: rerender with new words; the element is the same, and its `textContent` is the new words;
  - `it('mounted with no words it is still in the document, and empty')`.

  In `props.test-d.ts`:
  - `<Announcer interrupt>w</Announcer>` is accepted;
  - `// @ts-expect-error live words are a string, never markup` on `<Announcer><b>x</b></Announcer>`;
  - `// @ts-expect-error no className` on `<Announcer className="x">w</Announcer>`.

  In `ssr.test.tsx`, `<Announcer>x</Announcer>` and `<Announcer interrupt>x</Announcer>` each render exactly one `span`, with no `style=`. Pin the exact strings that `renderToString` gives.
- [ ] **Step 2: Run them, and see them fail.**
- [ ] **Step 3: Implement** `Announcer.tsx` and the export.
  - Write `Announcer.stories.tsx` with one story, `Default`: a `Stack` holding `Text role="meta"` saying "A screen reader hears the region below. It draws nothing on the page." and `<Announcer>Your agent is waiting for your answer.</Announcer>`.
- [ ] **Step 4: Verify.** `gen`, `pnpm --filter @project-ax/ui test`, `typecheck` and `build` pass, and so does the cascade guard.
- [ ] **Step 5: Story snapshots, once.** This is the PR's last package change.

  ```bash
  DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update
  ```

  It takes about 30 minutes; run it in the background.
  - Afterwards `git status packages/ui/stories-test` shows only the new `Announcer` and `Text` `Landing` screenshots, in light and dark.
  - If any other screenshot changed, stop and find out why. The ring only appears on focus, so nothing unfocused should move.
  - If a later task changes the package again, run this step again.
- [ ] **Step 6: Commit:** `feat(ui): Announcer, a live region that speaks only when its words change (S7b-3)`.

### Task 5: `ConsentAnnouncement` on two `Announcer`s [tier: sensitive]

**Files:**
- Modify `packages/channel-web/src/components/workspace/ConsentAnnouncement.tsx`:
  - the render, `:183-197`;
  - the comment `:96-97` that still describes `Alert`s with `role={undefined}`;
  - rule 4's comment ("sr-only rather than hidden"), which now names `Announcer` and `ax-sr-only`.

**Interfaces:**
- Consumes: `Announcer` (Task 4).
- Produces: the same component and props (`outcome`, `notice`, `openNote`), and the same two regions, in the same order and with the same politeness. Only `data-consent-said` goes.

- [ ] **Step 1: Rebase check.** Then `npx eslint --suppressions-location "$empty" packages/channel-web/src/components/workspace/ConsentAnnouncement.tsx | grep -c "ax-ui/"` prints 4.
- [ ] **Step 2: Implement.** Replace the two `span`s with `<Announcer interrupt>{receipt}</Announcer>` and `<Announcer>{open}</Announcer>`. Keep `seen`, `receipt`, `open` and the routing exactly as they are.
- [ ] **Step 3: Verify.**
  - The same lint check prints 0.
  - `grep -rn "data-consent-said" packages/channel-web/src` prints nothing. Task 1 rewrote the test comments; rewrite any left in source comments.
  - These pass: consent-announce, consent-focus, AgentConversationHold, workspace-decision-queue, ApprovalCard, DecisionRow, TaskCheckinPage, and `tsc`.
- [ ] **Step 4: Commit:** `refactor(channel-web): ConsentAnnouncement speaks through two package Announcers (S7b-3)`.

### Task 6: The decision blocks on `DecisionScope` and `TaskProseBox` [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/composites/DecisionScope.tsx` and `packages/channel-web/src/composites/TaskProseBox.tsx`.
- Modify:
  - `DecisionTaskBlock.tsx`: the constants and their docs (`:40-56`), `TaskProse` (`:125-139`), and the root and props (`:141-180`);
  - `DecisionRequestBlock.tsx:27-50`;
  - `DecisionRow.tsx:309, 314` (drop `className`; Task 7 restores the spacing);
  - `decision-renderers.test.tsx` (the box tests, `:682-727`).

**Interfaces:**
- Produces:

  ```ts
  // composites/DecisionScope.tsx: no classes; draws nothing
  export interface DecisionScopeProps { testId: string; status?: Decision['status'] | undefined; children: ReactNode }
  export const DecisionScope; // defineComposite → <div data-testid={testId} data-status={status}>{children}</div>
  // composites/TaskProseBox.tsx
  export interface TaskProseBoxProps { boxRef: Ref<HTMLDivElement>; testId: string; children: string }
  export const TaskProseBox; // defineComposite → <div ref={boxRef} data-testid={testId} className="ax-max-h-code ax-overflow-y-auto ax-whitespace-pre-wrap ax-break-words ax-text-meta ax-text-fg ax-font-sans">{children}</div>
  export function DecisionTaskBlock({ task, agentName }: { task: DecisionTask; agentName: string }): ReactElement;
  export function DecisionRequestBlock({ request }: { request: DecisionRequest }): ReactElement;
  export const DECISION_TASK_VISIBLE_LINES = 17;
  ```

  Use the type names the two files already use for the props. `Decision` comes from `@/lib/workspace-api`, as in `DecisionRow.tsx:43`.
  - Each composite is `defineComposite({ name, purpose, render })`, the way `MemoryUsedScope` is: `name` is the export name, and `purpose` says what the box is for, in the words of the reason below.
  - Wrap each use in `CustomSection`. The reasons:
    - `DecisionScope`: "No package part carries data attributes: tests find this decision part, and read its status, by them."
    - `TaskProseBox`: "No package block bounds a run of prose and leaves its overflow note to the caller."
  - `useOverflows`, `estimatedTallerThanBox` and both notes stay in `TaskProse`. Each note stays the box's `nextElementSibling`, because `CustomSection` renders its child as it is.

- [ ] **Step 1: Re-derive the box tests from the constants.** Let `V = DECISION_TASK_VISIBLE_LINES` and `C = DECISION_TASK_LINE_COLUMNS`.
  - `:682`: `'pins the box: seventeen lines of 28 columns'`, `toEqual([17, 28])`.
  - `:686`: `lines(13)` becomes `lines(V + 1)`.
  - `:701`: the instructions are `Array(Math.ceil((V + 1) / 2)).fill('y'.repeat(C + 1))`, and the going-well text is `Array(Math.floor(V / 2)).fill('y'.repeat(C + 1))`. Still exactly one note.
  - `:706`:
    - `ideographs(V * C / 2 + 1)` against `'z'.repeat(V * C / 2 + 1)`;
    - `V * C / 2 + 1` emoji;
    - the 700-ideograph case stays as it is;
    - the comment becomes "239 ideographs are 478 columns, eighteen lines; 239 narrow characters are nine."
  - `:718`: `lines(V + 1, '\r')` and `lines(V + 1, '\r\n')`.
  - `:723`: `lines(V)` and `'z'.repeat(V * C)` fit, and `V * C + 1` doesn't. Rename the test to "not for a field that fits: V lines, or one line of V × C columns".
  - Grep the file for any other literal 12 or 13 tied to the box, and derive it the same way.
  - Add to `:686`: `expect(screen.getByTestId('decision-task-instructions')).not.toHaveAttribute('tabindex')`. The box is never a Tab stop (Review Focus 4); making it one is a follow-up.
- [ ] **Step 2: Run, and see only `pins the box` fail.** The rest are now relative to the constant, which is still 12.
- [ ] **Step 3: Implement.**
  - Write the two composites. Their header comments say what they hold and why. They name no class.
  - Rewire `TaskProse` and both roots, and drop `className` from both blocks and from DecisionRow's two call sites.
  - Set `DECISION_TASK_VISIBLE_LINES = 17`, with this doc: "How many lines the prose box shows before it scrolls: `ax-max-h-code` is 20rem (320px) and a line of `ax-text-meta` is 18px, so seventeen fit and the eighteenth doesn't."
  - `DECISION_TASK_LINE_COLUMNS`: keep 28. Rewrite its doc without the deleted padding names (`pl-[46px] pr-5`, `p-3.5`): in a browser the note follows the measured overflow (`useOverflows`), and the estimate only has to err toward "taller" where nothing is laid out. The walk measures the narrowest box (Task 10).
- [ ] **Step 4: Verify.**
  - These pass: decision-renderers (including the `ResizeObserver`-disconnect case at `:789`, and `hidingParts` at `:517` and `:534`), DecisionRow, ApprovalCard, the cascade guard, and `tsc`.
  - The empty-suppressions lint prints 0 for `DecisionTaskBlock.tsx`, `DecisionRequestBlock.tsx` and both composites.
  - If the cascade guard flags a `TaskProseBox` class, swap it for another class that does the same job, and run the guard again.
- [ ] **Step 5: Commit:** `refactor(channel-web): the decision blocks on DecisionScope and TaskProseBox, with no className (S7b-3)`.

### Task 7: Shared decision parts, and `DecisionRow` on package components [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/components/workspace/DecisionParts.tsx`.
- Modify `DecisionRow.tsx`:
  - the imports (`:1-35`);
  - the receipt (`:180-245`);
  - the open row (`:248-430`);
  - delete the local `AnswerNotice` (`:428-451`);
  - rewrite the `role={undefined}` comment at `:163-168`.
- Test: `consent-focus.test.tsx`, `DecisionRow.test.tsx` and `decision-renderers.test.tsx`.

**Interfaces:**
- Consumes: `Text landing` and `wrap`, the `Notice` ring (Task 2), the `ListRow` plain-title landing (Task 3), `DecisionScope`, and the className-free blocks (Task 6).
- Produces (`DecisionParts.tsx`; `Landing = (node: HTMLElement | null) => void`, the type of `useResolutionFocus().answerRef`):

  ```ts
  export function AnswerNotice(p: { landingRef: Landing; children: ReactNode }): ReactElement;
  export function DecisionStale(p: { reason: string; landingRef: Landing }): ReactElement;
  export function DecisionBody(p: { decision: Decision; agentName: string; showProvenance: boolean;
    expiry: string | null; notice: string | null; landingRef: Landing }): ReactElement;
  export function DecisionAnswers(p: { decision: Decision; agentName: string; busy: boolean;
    onApprove: (scope?: 'once' | 'agent-routines') => void; onDismiss: () => void; armForResolution: () => void;
    middle?: ReactNode; after?: ReactNode }): ReactElement;
  export function DecisionUndo(p: { secondsLeft: number; busy: boolean; onUndo: () => void;
    armForResolution: () => void }): ReactElement;
  ```

  What each one renders:
  - **`AnswerNotice`:** `<Notice tone="danger" announce={false} tabIndex={-1} ref={landingRef}>`.
  - **`DecisionStale`:** an `AnswerNotice` holding `<strong>{DECISION_STALE_LEAD}</strong>{' '}{reason} {DECISION_STALE_ADVICE}`. The `strong` gets no `className`. The text joins exactly as `openNote` does.
  - **`DecisionBody`:** a fragment, in this order:
    - the preview, if any: `InsetBlock` › `Stack gap="xs"` › `Text role="caption"` meta (only when it isn't empty), then the `Text` body;
    - `DecisionTaskBlock`;
    - `DecisionRequestBlock`;
    - `showProvenance &&` `<Text role="caption" wrap="words">{decisionProvenance(d, agentName)}</Text>`;
    - `expiry !== null &&` `<Text role="caption">`;
    - `notice !== null &&` `AnswerNotice`.
  - **`DecisionAnswers`:** `<Inline gap="sm" align="center" wrap>` holding:
    - the primary `Button intent="primary" size="sm"`, labelled `stale ? `${primaryLabel} anyway` : primaryLabel` (where `stale = d.status === 'stale'`), which arms, then calls `onApprove()`;
    - when `d.approvalScopes?.includes('agent-routines')`: a `Button size="sm"` "Always Allow", which arms, then calls `onApprove('agent-routines')`, followed by `<Text role="meta">{alwaysAllowRoutinesLine(agentName)}</Text>`;
    - `middle`;
    - the ghost `Button intent="quiet" size="sm"`, which arms, then calls `onDismiss()`;
    - `after`.

    Every button gets `disabled={busy}`.
  - **`DecisionUndo`:** `<Button intent="quiet" size="sm" icon={RotateCcw} disabled={busy}>`, which arms, then calls `onUndo()`. Its label is `Undo · {secondsLeft}s`.

- [ ] **Step 1: Write the failing tests.**
  - `consent-focus.test.tsx`, QueueHarness: `it('the row’s receipt lands on its own words')`. After approving, `rowLanding('d-marcus').textContent` is `decisionOutcome(resolved, Date.now())!.line`. Today the landing is an icon with no text, so this fails.
  - `DecisionRow.test.tsx`: `it('builds no aria-label from the outcome line')`. Render `resolvedFixture('executed', { approvedText: HOSTILE })`: an executed answer with no `pendingUntil` draws `approvedText` as its line (`decision-copy.ts:421-424`). No element's `aria-label` contains `onerror`.
  - `decision-renderers.test.tsx`:
    - `it('wraps a long task name in the provenance line, in both renderers')`: use `checkIn.taskName = 'n'.repeat(128)`. In both renderers, the element whose text is `decisionProvenance(…)` has the class `ax-break-words`. Today it is Tailwind's `break-words`, so this fails.
    - `it('draws every field it was handed as text, in both renderers, open and answered')`:
      - put `HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **b**'` in the summary, detail, stale reason, preview meta and body, `approvedText` and `dismissedText`, and pass it as `notice` too;
      - `container.querySelector('img, [src], [style], a[href^="javascript"]')` is null;
      - every copy shows in `textContent`;
      - no `aria-label` contains `onerror`;
      - the only `title` is the row title button's own (ListRow's contract).
- [ ] **Step 2: Run them, and see the first three fail.**
- [ ] **Step 3: Write `DecisionParts.tsx`,** with each function's doc saying which surfaces use it and why (rule 8).
- [ ] **Step 4: Rewrite `DecisionRow`.** In the snippets, every `reason="…"` is Task 6's `DecisionScope` reason, word for word.
  - **Receipt:**

    ```tsx
    <ListRow title={outcome.line} titleRef={answerRef}
      leading={<CustomSection reason="…"><DecisionScope testId={`decision-${d.id}`} status={d.status}><StatusMark tone={STATE_TONE[TONE_DOT[outcome.tone]]} /></DecisionScope></CustomSection>}
      {...(outcome.note !== null ? { description: outcome.note } : {})}
      {...(undoLeft > 0 ? { trailing: <DecisionUndo secondsLeft={undoLeft} busy={busy} onUndo={onUndo} armForResolution={armForResolution} /> } : {})}
      below={<>{announcement}{notice !== null && <AnswerNotice landingRef={answerRef}>{notice}</AnswerNotice>}</>} />
    ```

  - **Open:**
    - Keep `title`, `meta`, `onOpen={onToggle}` and `titleRef={answerRef}`.
    - `leading` is the same `DecisionScope` around `StatusMark tone={STATE_TONE[stale ? 'stopped' : 'held']}`.
    - `below` is `{announcement}`, then, when `expanded`, a `<Stack gap="md">` holding:
      - `{stale && d.staleReason && <DecisionStale …/>}`;
      - `{d.detail.length > 0 && <Text role="meta" wrap="words">{d.detail}</Text>}`;
      - `<DecisionBody … showProvenance expiry={expiry} notice={notice} />`;
      - `<Inline justify="between" align="center" wrap gap="sm">` holding:
        - `<DecisionAnswers … middle={<AxButton size="sm" disabled={busy} onClick={onOpenAgent}>{d.secondaryLabel}</AxButton>} after={<Text role="caption" inline>{busy ? 'Working on it…' : DECISION_NOTHING_YET}</Text>} />`;
        - `<Inline gap="xs" align="center">` holding the "Open task" link (unchanged: the shadcn `Button asChild` with `<a {...routeLinkProps(…)}>`, rendered only when `checkIn !== null && onNavigate !== undefined`) and `<AxButton intent="quiet" size="sm" onClick={onOpenAgent}>{`Open ${agent.name}`}</AxButton>`.
  - Imports: the shadcn `Button` (`:37`) stays for "Open task" only. Import the package one as `Button as AxButton`, the precedent in `SharedArtifactPage.tsx:17` and `SkillsAppStore.tsx:39`.
  - Drop `RESOLUTION_FOCUS_RING`.
  - Keep `answerKey` and `openNote` as they are.
  - The `answerRef` holders still follow `answerKey`'s precedence in document order: title, then stale, then notice.
- [ ] **Step 5: Verify.**
  - These pass:
    - `DecisionRow.test.tsx`, `decision-renderers.test.tsx`, `consent-focus.test.tsx`, `consent-announce.test.tsx`;
    - `TodayView.test.tsx`, `WaitingOnYouDiamond.test.tsx`;
    - `src/__tests__/workspace-decision-queue.test.tsx`;
    - `tsc`.
  - The empty-suppressions lint prints 0 for `DecisionRow.tsx` and `DecisionParts.tsx`.
- [ ] **Step 6: Commit:** `refactor(channel-web): DecisionRow on package parts; the decision body, answers and Undo shared for the card (S7b-3)`.

### Task 8: `ApprovalCard` and the in-thread row on the shared parts and `Message` [tier: sensitive]

**Files:**
- Modify `packages/channel-web/src/components/workspace/ApprovalCard.tsx`:
  - the imports (`:1-58`);
  - the receipt (`:170-228`);
  - the open card (`:231-379`).

  The `Dialog` (`:381-397`) stays as it is.
- Modify `AgentConversation.tsx`:
  - the import (`:29`): drop `Avatar`, its only use;
  - `ThreadApproval` and its doc (`:1012-1042`);
  - the call site (`:1326-1338`).
- Test: `decision-renderers.test.tsx` or `ApprovalCard.test.tsx`; `packages/channel-web/src/__tests__/theme-contrast.test.ts` (Step 6).

**Interfaces:**
- Consumes: `DecisionParts` (Task 7), `DecisionScope` (Task 6), `Text landing` and `wrap` (Task 2), and `Message`'s `ref` (Task 3).

- [ ] **Step 1: Write the failing test.** `it('the card wraps a long token in its question, detail and receipt line')`.
  - Use a 120-character `mcp.` tool name in `summary`, `detail` and `approvedText`.
  - The open card's `cardLanding(id)` (the question) and the detail element have `ax-break-words`.
  - So does the answered card's `cardLanding(id)`: `resolvedFixture('executed', { approvedText: <the token> })`, whose line is `approvedText`. The receipt's note is always our own copy (`DECISION_GOING_OUT_NOTE` and friends), so it needs no pin.
- [ ] **Step 2: Run it, and see it fail.**
- [ ] **Step 3: Rewrite the receipt.** As in Task 7, `reason="…"` is Task 6's `DecisionScope` reason.

  ```tsx
  <>{announcement}<CustomSection reason="…"><DecisionScope testId={`approval-${d.id}`} status={d.status}><Stack gap="xs">
    <Inline gap="sm" align="center" wrap><Text landing wrap="words" ref={answerRef}>{outcome.line}</Text>{undoLeft > 0 && <DecisionUndo …/>}</Inline>
    {outcome.note !== null && <Text role="caption">{outcome.note}</Text>}
    {notice !== null && <AnswerNotice landingRef={answerRef}>{notice}</AnswerNotice>}
  </Stack></DecisionScope></CustomSection></>
  ```

  Rewrite the comment about Undo: Undo now sits right after the line, with nothing tabbable between them, so it is still one Tab away.
- [ ] **Step 4: Rewrite the open card:** `{announcement}`, then `CustomSection` › `DecisionScope testId={`approval-${d.id}`} status={d.status}` › `<Card>` › `<Stack gap="sm">` holding, in order:
  - `<StatusBadge tone="warning" dot>Waiting on you</StatusBadge>`;
  - `<Text role="body-strong" landing wrap="words" ref={answerRef}>{d.summary}</Text>`;
  - `{d.detail.length > 0 && <Text role="meta" wrap="words">{d.detail}</Text>}`;
  - `{stale && d.staleReason && <DecisionStale reason={d.staleReason} landingRef={answerRef} />}`;
  - `<DecisionBody decision={d} agentName={agentName} showProvenance={unattended} expiry={expiry} notice={notice} landingRef={answerRef} />`;
  - `<DecisionAnswers …>`. Its `middle` is "Edit first" when `onEdit && d.preview && !stale`: `<Button size="sm" disabled={busy} onClick={() => { setDraft(d.preview?.body ?? ''); setEditError(null); setEditing(true); }}>Edit first</Button>`;
  - the `Text visuallyHidden` hint, unchanged.

  Then the `Dialog`, unchanged.
  - Keep `import { Card, … } from '@project-ax/ui'` and the `<Card>` JSX in this file: `theme-contrast.test.ts:963` and `:1032-1041` parse it.
  - Drop `RESOLUTION_FOCUS_RING` and the shadcn `Button` import. "Edit first" is the package `Button`: add it to the `@project-ax/ui` import (no alias needed once the shadcn one is gone).
- [ ] **Step 5: Rewrite `ThreadApproval`** as `function ThreadApproval({ agentName, children }: { agentName: string; children: ReactNode })`, returning `<Message from="agent" author={agentName} ref={row}>{children}</Message>`.
  - Keep the `useRef<HTMLDivElement>` and the layout-effect cleanup exactly as they are.
  - Update its doc: the row is the agent turn's root, which `Message`'s `ref` reaches.
  - At the call site, pass `agentName={agent.name}` and drop `<Avatar …/>`.
- [ ] **Step 6: Keep the contrast test's claim true.** `theme-contrast.test.ts:1055-1056` says `TINTED_TEXT` is "every token the card paints as readable text" on its surface: `--muted-foreground` and `--destructive`. After this task the card paints neither. Its words are package `Text` (`--ax-fg-default`, `--ax-fg-muted`), and the danger words sit on the `Notice`'s own fill, which the package's contrast test measures (`status <tone>.base on <tone>.soft`).
  - Set `TINTED_TEXT = ['--ax-fg-default', '--ax-fg-muted'] as const`.
  - Look `--ax-*` text up the way the tint already is (`:1081`): `const textV = text.startsWith('--ax-') ? themeToken(selector, text) : tokens.get(text);` (`:1083`).
  - Leave the section's older prose about the retired `bg-warning-soft/40` tint alone (it was stale before this PR). Add it to the follow-ups.
- [ ] **Step 7: Verify.**
  - These pass:
    - in `src/components/workspace/__tests__/`: ApprovalCard, decision-renderers, consent-focus, consent-announce, AgentConversationHold, WorkspaceShellApproveContinuation, TaskCheckinPage, WaitingOnYouDiamond;
    - in `src/__tests__/`: workspace-thread-receipt-retention, workspace-thread-reread-receipt (`:236-240` pins `ThreadApproval`'s cleanup), and `theme-contrast.test.ts`;
    - `tsc`.
  - The empty-suppressions lint prints 0 for `ApprovalCard.tsx`.
  - For `AgentConversation.tsx` it prints the violations S7b-4 owns: `no-arbitrary-values` 7, `no-classname` 13 and `no-raw-elements` 15 (before: 7, 14 and 16).
- [ ] **Step 8: Commit:** `refactor(channel-web): ApprovalCard on the shared decision parts; the in-thread approval is an agent Message (S7b-3)`.

### Task 9: Prune, census, and the `security-checklist` [tier: sensitive]

This task writes one-way ratchet state.

**Files:** `eslint-suppressions.json` (pruned only).

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Prune.** `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git diff eslint-suppressions.json` only lowers counts or deletes entries.
  - `pnpm lint` passes.
- [ ] **Step 3: Run the census** (Appendix A). Expected:
  - the five moved files and `DecisionParts.tsx` are `clean`;
  - AgentConversation is `no-arbitrary-values=7 no-classname=13 no-raw-elements=15`;
  - TodayView is unchanged, at `no-classname=1 no-raw-elements=3`;
  - on an unmoved base, TOTAL is `{"ax-ui/no-classname":458,"ax-ui/no-raw-elements":536,"ax-ui/no-arbitrary-values":200,"ax-ui/composites-only-preset":1}`. If main moved, subtract 34, 36 and 24 from the new base's totals instead;
  - 6 source files still use `RESOLUTION_FOCUS_RING` (8 before);
  - `data-consent-said` appears nowhere.

  Any other number needs a line in the PR body saying why.
- [ ] **Step 4: Commit:** `chore(channel-web): suppressions pruned after the approvals move (S7b-3)`. Then check the ratchet prints `ui-suppressions-ratchet: ok`.
- [ ] **Step 5: Walk the `security-checklist`.** Invoke the skill. Save the note to `~/ax-ui-eval/s7b-before-after/s7b-3/security-note.md` (local only). It goes into the PR body.
  - **Sandbox escape:** N/A. No frame, IPC, URL, process, file path or sandbox code changes.
  - **Prompt injection:**
    - The consent surface shows server-fenced third-party and model text:
      - summary, detail, stale reason;
      - preview meta and body;
      - the task fields;
      - the request tool and input;
      - provenance (a task name, a freshness label);
      - the outcome lines (a tool name);
      - the notice.
    - All of it renders as React text nodes in `Text`, `Notice`, `InsetBlock`, `CodeBlock`, a `ListRow` title and `Announcer`. Task 7's hostile test pins this.
    - **One attribute sink is removed:** the Today receipt's `aria-label={outcome.line}`.
    - Unchanged: ListRow's actionable title keeps its full text in `title` (since S5a).
    - **Consent integrity:**
      - The words, the order and the gating are unchanged: "… anyway" when stale; Always Allow only from server scopes; Edit first never when stale.
      - The controls are disabled, not removed, while busy.
      - The focus landings and both regions are unchanged.
      - These are pinned before the move (Task 1).
    - **Nothing is hidden:**
      - long names wrap (Tasks 7 and 8);
      - the request input stays in a bounded `CodeBlock`;
      - the prose box keeps its scroll note.
  - **Supply chain:** `git diff origin/main -- pnpm-lock.yaml '**/package.json'` is empty.

### Task 10: S7b-3 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7b-before-after/s7b-3/REPORT.md`, plus screenshots and JSON. Local only, never committed.

The walk compares function, not look. Quote this at the top of the report and judge by it:

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Safety, for every step:**
- Every `kubectl` call carries `--context kind-ax-next-dev`. The default context is GKE prod.
- Bound every node or Playwright run with `timeout` (for example `timeout 600 node walk.mjs`).
- Write down the PID of everything you start: the port-forward and the two `vite preview`s. Kill only those PIDs.

- [ ] **Step 1: Harness.** Use the S7b plan's harness (`:225-238`) with `<n>` = 3.
  - Port-forward `svc/ax-next-host` 9090 to local port 19097.
  - Create the "before" worktree at `~/dev/ai/ax-next-ui-s7b-3-before` from `git merge-base HEAD origin/main`.
  - Serve before on :5197 and after on :5198.
  - Log in as the bootstrap admin, the owner of Default Agent `agt_l4Zng-wsTGj9BD9kZeCqKw`.
    - Mint a session row with id `sess_s7b_3_walk_<hex>`, and sign its token the way S7b-2 did: `cookie()` in `~/ax-ui-eval/s7b-before-after/s7b-2/probe.mjs` signs it with `ax-next-secrets`' `http-cookie-key`.
    - The recipe is in the auto-memory note `reference_headless_authed_chat_kind.md`. `/Users/vpulim/dev/ai/ax-next/scripts/kind-login.sh` also exists; it is untracked, in the main checkout only.
    - Write down the session row id.
  - Run SQL with the s7b-1 helpers, `source ~/ax-ui-eval/s7b-before-after/s7b-1/kube.sh`, then `psq "<sql>"`. They use namespace `ax-next`, pod `ax-next-postgresql-0` and database `ax_next`, and read the password from the secret.
  - API calls need the header `X-Requested-With: ax-admin`.
  - Don't wait for `networkidle`: the title-events stream keeps the network busy. Add `?_cb=` to bust the cache.
  - Capture light and dark, at 1440 and 390.
- [ ] **Step 2: Produce each consent state on kind,** in both builds, and check the base checklist (S7b plan `:243-256`) plus these lines.
  - **W1. A fresh in-thread card (attended).** There's no connector to hold: routine tools hold without one.
    - Ask the agent to create a throwaway routine named 'walk hold s7b3' (daily at 9am, says hello). If the create holds, it's a sample too: answer it as below.
    - Then: "Please delete the routine named 'walk hold s7b3' using your routine tools, then confirm in one sentence." The delete holds in the thread.
    - Write down the labels the card draws (they come from the server), then check, against "before":
      - the text order;
      - the button order;
      - the hidden hint (read the `ax-sr-only` text);
      - Tab order through the card;
      - the focus ring on keyboard focus.
  - **W2. Approve,** while the agent is still running: an attended approval parks once its runner is gone.
    - An attended answer has no Undo. The deferral is `!attended && hasExecutor && irreversible` (`consent-focus.test.tsx:295-300`), so W7 and W8 cover Undo.
    - The receipt line appears, and focus is on it.
    - The assertive region holds the line.
    - Let the turn finish.
  - **W3. Decline** a second hold (repeat W1 with a new routine).
    - The declined line appears, with focus on it.
  - **W4. Stale, in the thread.** On a fresh pending card, run `psq "UPDATE decisions_v1_decisions SET status='stale', stale_reason='Walk: the routine changed since it asked.' WHERE decision_id='<dec_id>' AND status='pending'"`.
    - Within about 10 seconds (the queue poll; reload if not), the card shows the stale notice and "Allow once anyway".
    - "Edit first" is gone.
    - The polite region says the stale sentence.
    - Decline. Approving "anyway" would replay.
  - **W5. Preview and "Edit first",** on a fresh pending attended card: run `psq "UPDATE decisions_v1_decisions SET preview_json='{\"meta\":\"To: walk@example.com\",\"body\":\"Walk preview body.\"}' WHERE decision_id='<dec_id>' AND status='pending'"`.
    - The preview shows, and "Edit first" appears between Always Allow (if shown) and the ghost.
    - Open the dialog and press Escape. Never submit: "Ask for this version" really dismisses and sends a message.
    - Decline.
  - **W6. A Today row with a task, and long input.**
    - Ask: "Create a stay-on-top task named 'Walk brief s7b3', every 30 minutes. What to do: …. Going well when: one line. Start it now." Use 20 or more numbered lines of what to do. A task create holds, and offers Always Allow.
    - In the card and in Today's row:
      - the task block shows the name, the instructions with `DECISION_TASK_SCROLL_NOTE` ("Scroll to read all of it."), going-well-when, and the schedule;
      - the request input is long and bounded.
    - At 390px, measure the prose box's `clientWidth` in both renderers. If it's under 210px (28 columns × 7.5px of 15px body text), note it: `DECISION_TASK_LINE_COLUMNS` may need lowering in a follow-up.
    - Don't click Always Allow: it writes a lasting permission.
    - Decline at the end.
  - **W7. Today's row and keyboard.**
    - Enter and Space each expand the row.
    - The controls run title, primary, Always Allow (when offered), secondary, ghost, Open task (check-in rows), Open agent.
    - Answer a row. Focus lands on the receipt's words (before: the mark).
    - With two pending rows, answering one leaves the other alone.
  - **W8. An unattended card, the check-in page, and Undo.**
    - The task "Ping relay" (`rtn_ec7a823485ee4bc59c2488075262ec01`) is paused. Resume it, press Check now, then pause it again.
    - Today groups the hold under "Held during a check-in on “Ping relay”".
    - The check-in page `/workspace/tasks/<agent>/<routine>/checkins/<conv>` shows provenance and expiry, with no "I am holding here" and no "Edit first".
    - Approve it, on the check-in page in one build and from Today in the other. If the receipt draws "Undo · Ns":
      - one Tab from the receipt reaches Undo;
      - Undo inside the window re-opens it, with focus on the question (card) or the title button (row);
      - approve again, and let it run.
    - If no live hold draws Undo, fake it in the browser with W9's pattern:
      - rewrite the resolved row to `undoable: true` and a fresh `resolvedAt`;
      - stub the undo POST twice: once refused, where the too-late notice takes focus; once accepted, with the next GET pending again, where the question takes focus.
    - If the task is gone, mark the live half "not exercised" and point to the TASK-911 tests.
  - **W9. Long tokens and hostile text,** faked in the browser. Use the `fx.mjs` pattern in `~/ax-ui-eval/s7b-before-after/s7b-1/`: rewrite the decisions GET so a row carries:
    - a 128-character unbroken `checkIn.taskName`;
    - a 120-character tool name in the summary;
    - the Review Focus 2 hostile strings in every text field.
    - At 390px, nothing scrolls sideways (`document.documentElement.scrollWidth === innerWidth`).
    - Every string shows literally.
    - There's no `img`, `[src]` or `[style]` in the card or the row.
- [ ] **Step 3: Write the report.**
  - A table per surface, with the behaviour, the verdict (same / look-only / better / lost) and the evidence.
  - Fix any "lost" finding in its own commit, with a test, and walk that surface again.
  - Expected look-only items:
    - a red line becomes a danger box (the card's stale reason and notices);
    - outline focus rings instead of box-shadow rings;
    - package button looks;
    - the task prose box is 320px tall, or 40% of a short screen, in body text (was 16rem in 13px text);
    - the Today body has no 660px width cap.
- [ ] **Step 4: Clean up.**
  - Decline or Undo every walk hold.
  - Delete the 'walk hold s7b3' routines and the 'Walk brief s7b3' task in the UI.
  - Re-pause "Ping relay" if you resumed it.
  - Delete the minted session row: `psq "DELETE FROM auth_better_v1_sessions WHERE id='<id>'"`.
  - Kill only your own PIDs, and check that nothing still listens on 5197, 5198 or 19097.
  - Remove the "before" worktree with `git worktree remove`.

### Task 11: Docs, stale lines, gate and PR [tier: mechanical]

**Files:** all modify.

- **`CLAUDE.md:154`:** "`CodeBlock` and `Disclosure` — and lint rejects the shadcn ones" becomes "`CodeBlock`, `Disclosure` and `Announcer` — and lint rejects the shadcn ones".
- **The roadmap's S7b row** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:54`): in the scope cell, after "`.shimmer` deleted)" and before " | S7 (S7b-3 after S5b-2a;…", add " **S7b-3 built** (`Announcer`; focus landings on `Text`, a focusable `Notice` and a plain `ListRow` title; `Message` takes a `ref`; `ApprovalCard`, `DecisionRow`, the decision blocks, `ConsentAnnouncement` and the in-thread approval moved)." Leave `:47` alone.
- **The spec** (`docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`):
  - **§5.4 `:235`:**
    - Before: "then `ApprovalCard`, `GrantRow` and the decision blocks (S7b-3 and S7b-4)".
    - After: "`DecisionScope` (the decision parts' test handles) and `TaskProseBox` (S7b-3; `ApprovalCard`, `DecisionRow` and the decision blocks are package parts around those two); then GrantRow's (S7b-4)".
  - **§6.4 item 7, its last line (`:424`):** after "S7b-2 shipped `Disclosure` and `Text working`.", append "S7b-3 shipped `Announcer` and focus landings (`Text landing`, a focusable `Notice`, a plain `ListRow` title)."
- **The follow-ups** (`docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`):
  - **`:202`:** append "**S7b-3: not yet.** The note would add words to the request block, which is a change in function. It waits for a card of its own."
  - **`:221`:** append "(S7b-3 shipped `Text landing` but left this landing. `MemoryCorrection` finds memory landings by `data-memory-row` across MemoryUsedChip, LearnedInChat and FactsMemory, so moving one needs a ref-based lookup first.)"
  - **Add an "S7b-3 follow-ups" section** at the end. If #1313 also appended a section, keep both.
    - The request block's scroll note (above).
    - The task prose box is not a Tab stop when it overflows. The package's `useTabStopWhileScrolling` (`packages/ui/src/internal/scroll-stop.ts`, used by `CodeBlock` and `Markdown`) is the pattern. Promote a bounded prose block to the package when a second caller appears.
    - `Button` has no link form, so DecisionRow's "Open task" stays a shadcn `Button asChild` with an `a`.
    - `Announcer` carries no `data-*`. S7b-4's `composer-announcer` test id needs the same re-pin `data-consent-said` got here, or a wrapper.
    - `DecisionScope` and `TaskProseBox` have no composite tests of their own, like `MemoryUsedScope`; the decision tests cover them.
    - The Today row's body lost its 660px reading width. If the walk finds it too wide, the preset's `width.content` (680px) is the token to reach for.
    - `theme-contrast.test.ts` still narrates `ApprovalCard`'s retired `bg-warning-soft/40` tint (`:342-346`, `:908-930`). The package's contrast test now measures every pair the card paints, so a hygiene card can cut that section down to its guard.
    - Any "lost" or "look-only" items from the walk, and the W6 column measurement.
- **`packages/channel-web/src/lib/consent-focus.ts:161-162`:**
  - Before: "a `div` for the receipt, a `p` for a stale reason, an `Alert` for a notice".
  - After: "a `Text` landing for the receipt line or the question, a `Notice` for a stale reason or a notice, a `ListRow` title".
- **`DESIGN.md`:** `grep -n -i "live region\|announc\|landing" DESIGN.md` finds nothing today, so change nothing unless it finds a line. The Buttons line (`:141`, "Preserve visible focus rings") stays true.

- [ ] **Step 1: Make the edits.** Then `grep -rn -E "approval-outcome-|decision-outcome-|approval-question-|data-consent-said|an \`Alert\` for a notice" docs packages/channel-web/src CLAUDE.md` prints only this plan and the S7b plan's history.
- [ ] **Step 2: Rebase check,** then run the pre-PR gate:

  ```bash
  pnpm build
  DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts
  pnpm lint
  pnpm --filter @project-ax/ui typecheck
  pnpm --filter @ax/channel-web exec tsc --build
  node scripts/ui-suppressions-ratchet.mjs origin/main
  ```

  Everything passes. Run the Appendix A census again for the PR body.
- [ ] **Step 3: Open the PR.**
  - **Title:** `(ds) @project-ax/ui S7b-3: Announcer and focus landings — approvals, the Today decision row and the in-thread approval on package parts`.
  - **Body:** the S7b plan's Appendix B (`:842-867`), with:
    - the directive quoted verbatim at the top;
    - "What ships": the five package changes and the moved callers;
    - the `wrap` path Task 2 took;
    - both censuses;
    - the security note;
    - the walk's counts;
    - the follow-ups;
    - "Boundary review: none — no hook changes".
- [ ] **Step 4: Watch code scanning.** If the CodeQL rollup fails while every Analyze job is green, a new alert was raised. Look it up with `gh api repos/{owner}/{repo}/code-scanning/alerts?ref=<branch>` and fix the code. Never dismiss the alert.

---

## Appendix A: S7b-3 census

Run it before Task 1 and after Task 9, from the worktree root. Paste both outputs into the PR body.

```bash
node -e '
const s = require("./eslint-suppressions.json");
const tot = {};
for (const rules of Object.values(s)) for (const [r, v] of Object.entries(rules)) tot[r] = (tot[r] || 0) + v.count;
console.log("TOTAL", JSON.stringify(tot));
for (const f of process.argv.slice(1)) {
  const r = s["packages/channel-web/src/" + f];
  console.log(f, r ? Object.entries(r).map(([n, v]) => n.replace("ax-ui/", "") + "=" + v.count).join(" ") : "clean");
}' components/workspace/ApprovalCard.tsx components/workspace/DecisionRow.tsx components/workspace/ConsentAnnouncement.tsx \
   components/workspace/DecisionTaskBlock.tsx components/workspace/DecisionRequestBlock.tsx components/workspace/DecisionParts.tsx \
   components/workspace/AgentConversation.tsx components/workspace/TodayView.tsx

# Files still on the shadcn ring for landings: 8 before, 6 after.
grep -rl "RESOLUTION_FOCUS_RING" packages/channel-web/src --include='*.tsx' | grep -v __tests__ | wc -l
# The old region attribute: 4 files before (ConsentAnnouncement and 3 tests), none after.
grep -rl "data-consent-said" packages/channel-web/src | wc -l
```

The baseline on `origin/main` `f3ba80d28` (measured in planning), and what's expected after Task 9:

| File | arbitrary / classname / raw, before | after |
|---|---|---|
| ApprovalCard | 12 / 14 / 15 | clean |
| DecisionRow | 12 / 14 / 15 | clean |
| ConsentAnnouncement | 0 / 2 / 2 | clean |
| DecisionTaskBlock | 0 / 2 / 2 | clean |
| DecisionRequestBlock | 0 / 1 / 1 | clean |
| DecisionParts (new) | — | clean |
| AgentConversation | 7 / 14 / 16 | 7 / 13 / 15 (the rest is S7b-4's) |
| TodayView | 0 / 1 / 3 | 0 / 1 / 3 (its consent region is S7b-4's) |
| **TOTAL** | `{"ax-ui/no-classname":492,"ax-ui/no-raw-elements":572,"ax-ui/no-arbitrary-values":224,"ax-ui/composites-only-preset":1}` | `{"ax-ui/no-classname":458,"ax-ui/no-raw-elements":536,"ax-ui/no-arbitrary-values":200,"ax-ui/composites-only-preset":1}` |

## Appendix B: for S7b-4

- **GrantRow's stalled line** (`GrantRow.tsx:533`, `data-testid="grant-not-resumed"`) can be a `Text landing`. Re-pin its test id the way Task 1 did.
- **Its failure landing** is a ring-less `section` around a `Notice` (`:408`). It can be the `Notice` with `tabIndex={-1}` and a `ref`. Keep its live role, or move its voice to an `Announcer`: today it is both the landing and an alert (a danger `Notice` announces by default). The decision surfaces avoid that: the region is the only voice (TASK-473).
- **The composer announcer and `NoteBox`'s status can be `Announcer`s.** The package doesn't silence a region on mount, because the composer speaks at mount. `composer-announcer` is a name that stays, so S7b-4 decides between a wrapper and a re-pin.
- **The thread grants region and Today's "Your queue" region** share one shape (`data-consent-region`, `role=group`, the ring), so one composite fits both.
