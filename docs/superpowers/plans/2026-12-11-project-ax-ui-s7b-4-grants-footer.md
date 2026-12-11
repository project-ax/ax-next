# `@project-ax/ui` S7b-4 — Grants and the conversation footer — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move `GrantRow`, the thread's grants region, Today's "Your queue" region and the rest of the conversation footer onto package parts and four small composites. The footer pieces are the composer notes, the composer's announcer, the attachment chips, the read-only Slack note and `NoteBox`. Afterwards `GrantRow.tsx`, `AgentConversation.tsx` and `TodayView.tsx` have no frozen UI-lint entries. Focus, announcements, text order, button order, gating and keyboard stay as they are, with the two deliberate exceptions named below.

**User directive (verbatim). Every reviewer and every walk reads it first, and the PR body quotes it:**

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Architecture:**

- **No package change.** Everything needed already ships: `Button`, `Text` (`landing`, `wrap`, `role="code"`, `id`), `Notice` (`tabIndex={-1}` with `ref`, `action`), `Announcer`, `TextField`, `Stack`, `Inline`, `Card`, `List` and `ListRow`. No stories change, so `stories:update` doesn't run.
- **Four composites in `packages/channel-web/src/composites/`.** Each draws an AX attribute or box that no package part draws:
  - `ConsentRegion` carries `data-consent-region`, `role="group"`, `tabIndex={-1}`, its name and the outline ring. The thread's grants region and Today's "Your queue" both use it.
  - `GrantScope` carries the `grant-<key>` test handle and the scope ref that `returnFocusToConsentRegion` walks up from. It also has the inset `ListRow` gives its own expandable content.
  - `ThreadGrants` puts the thread's grants list in a flush `Card` and carries the `thread-grants` test handle. Past a composer's height, the list scrolls.
  - `NoteBox` is a `role="note"` box, focusable for the read-only note. It also draws the "you stopped this reply" row.
- **Two deliberate behaviour changes**, each pinned test-first:
  1. GrantRow drew host names and the saved account name as `StatusBadge`s, which truncate and copy their text into `title`. They become text: whole, wrapping, and in no attribute.
  2. The read-only Slack note's Stop goes `busy` (its name stays "Stop", it gets `aria-busy`, a second press is ignored, focus stays), as the composer's Stop has since S7-1 and S7-3. The S3 follow-ups doc queues this at `:189`.
- **GrantRow's buttons keep `disabled={busy}` and their "Allowing…" and "Connecting…" labels.** That matches what S7b-3 did for the decision buttons next to them in Today's queue.
- **The `composer-announcer` test id goes.** Tests find the composer's `Announcer` with a `composerAnnouncer()` helper, the way S7b-3 re-pinned `data-consent-said`.

**Tech Stack:** React 19, TypeScript, Vitest with Testing Library and jest-dom (jsdom), `@project-ax/ui`, the restricted `ax-` Tailwind preset (composites only), and Playwright (walk only).

**Spec:**

- `docs/superpowers/plans/2026-12-09-project-ax-ui-s7b-consent-activity.md`, § "S7b-4 — Grants and the conversation footer" (corrected in place while planning), plus its Global Constraints, Review Focus, Accessibility contract and Appendices.
- Design: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` §5.4 and §5.5.
- Template: `docs/superpowers/plans/2026-12-11-project-ax-ui-s7b-3-approvals.md`.

**Base:** `origin/main` `67dc085bb` (S7b-3 merged as #1315). Branch `design/project-ax-ui-s7b-4`, worktree `/Users/vpulim/dev/ai/ax-next-ui-s7b-4`. Decisions: `.claude/memory/decisions/2026-12-11-S7b-4.md`.

## The S7b plan's questions, answered from the code

| Question | Answer |
|---|---|
| Do "Allowing…" and "Connecting…" move to `busy`? | **No.** GrantRow keeps `disabled={busy}` and its label swaps (rule 8): in Today's queue, GrantRows sit beside DecisionRows, which S7b-3 kept on `disabled={busy}`. `busy` keeps the label, so dropping "Allowing…" would need a new live region. A follow-up moves all three consent surfaces at once. Task 1 pins today's behaviour, including its quirk: "Allowing…" shows on "Just this once" whichever host button was pressed (`GrantRow.tsx:435`). |
| What does the stalled line become? | `Text role="meta" wrap="words" landing ref={answerRef}`. Its test id `grant-not-resumed` goes; readers use `grantLanding(key)`. |
| What does the failure `section` become? | `Notice tone="danger" tabIndex={-1} ref={answerRef}`, keeping its default alert role. Today focus goes to a `section` that holds the alert; after the move, the alert itself is the landing. The voice and the destination stay the same. Moving the voice to an `Announcer` would change the one alert the tests pin (`GrantRow.test.tsx:825-843`, `consent-focus.test.tsx:1014`). **Don't reuse `DecisionParts`' `AnswerNotice`**, even though the S7b plan names it as the pattern. It's `announce={false}`, because a decision speaks through its own `ConsentAnnouncement` (`DecisionParts.tsx:41-53`). A grant has no other voice, so reusing it would silence the failure. |
| One composite for both regions? | Yes: `ConsentRegion`. It renders only its children, so an empty region stays empty (`TodayView.test.tsx:332, 921`). |
| What replaces the 50vh scroll box? | `ThreadGrants`: a flush `Card` (the frame Today's list has) around a box that scrolls past `ax-max-h-composer`, which is `min(40vh, 320px)`. The preset has no 50vh height. `TaskProseBox` already emits `ax-max-h-composer` from composites.css, so the cascade guard has passed it before. |
| Does `composer-announcer` get a wrapper, or a re-pin? | **A re-pin.** Only tests read the id, at 7 sites. A wrapper would still break `AgentConversationHold.test.tsx:85`, which compares the status node itself, and it would be a composite whose only job is a test id. |
| What does the read-only note's status become? | An `Announcer`, inside `NoteBox`. |
| What does the read-only note's Stop become? | A package `Button` with `busy={stopping}`. This is the S3 follow-ups doc's queued item (`:189`) and matches the composer's Stop since S7-1 and S7-3. |
| Does GrantRow have TASK-1321's retry bug? | **No.** When an answer clears, GrantRow's key falls back to `null`, and `useResolutionFocus` returns early on a null key without disarming (`consent-focus.ts:194-197`). So a retry's next answer still lands. TASK-1321 needs the `open:` fallback key, which disarms on a null ref. Task 1 pins the retry endings so the move can't introduce the bug. |
| What package API does S7b-4 add? | None. |

## What exists today, and what replaces it

| Today (`67dc085bb`) | After |
|---|---|
| GrantRow's root in each of the 3 arms: `div ref data-testid="grant-<key>" className="px-3 pb-4"` | `GrantScope`: same test id and ref, with `ListRow`'s expandable inset (`ax-px-sm ax-pb-md`) |
| The host, reach and saved-account badges (`StatusBadge` truncates and copies its text into `title`; `:423`, `:582`, `:620`) | `Text role="code"` for each host, and `Text role="body-strong" wrap="words"` for the account: whole, wrapping, in no attribute |
| The description, explanation, reassurance and packages `p`s, and the reject hint `p` | `Text role="meta"` (the description gets `wrap="words"`); the hint is `Text role="caption"` |
| 6 shadcn `Button`s (default, secondary, ghost) | package `Button`s (`primary`, `secondary`, `quiet`; `size="sm"`; `disabled={busy}`) in an `Inline gap="sm" wrap` |
| The failure: a `section tabIndex=-1` around a danger `Notice` (`:406-411`) | The danger `Notice` itself, with `tabIndex={-1}` and `ref` |
| The stalled `p`, with `tabIndex=-1` and `RESOLUTION_FOCUS_RING` (`:528-539`) | `Text landing` |
| The key field inside a `div.max-w-[420px]` | The `TextField` alone, with the same props; the package adds the password-manager opt-outs |
| `ConnectorAccessNotice className="mt-3 max-w-[660px]"` | `ConnectorAccessNotice kind="key"`. The component itself is untouched. |
| The skill arm's margin bookkeeping (`textGap`, `hostsGap`, `mb-3`) | One `Stack gap="md"` |
| The thread's consent `div` with `RESOLUTION_FOCUS_RING`, a `div.pt-4[data-testid=thread-grants]` and a 50vh bordered scroll `div` (`AgentConversation.tsx:634-657`) | `ConsentRegion` and `ThreadGrants` |
| Today's "Your queue" `div` with `RESOLUTION_FOCUS_RING` (`TodayView.tsx:553-559`), plus the two raw `span`s in its tasks-read notice (`:508`, `:510`) | `ConsentRegion`; the spans become two `Text role="meta"` |
| Footer wrappers (2 × `pt-3.5`), the chips `div`, the hold `div`, `span[data-testid=composer-announcer].sr-only`, and the composer note `p` | The footer is a `Stack gap="md"` and the composer block a `Stack gap="sm"`. Inside: an `Inline wrap` for the chips, `Text role="meta"` for the hold line, an `Announcer`, and `Text role="meta" id` for the note |
| The local `NoteBox` (a `role=note` div with `RESOLUTION_FOCUS_RING`), the note's `sr-only` status `span` and text `span`, a shadcn Stop ("Stopping", disabled) and a shadcn New chat | The `NoteBox` composite, an `Announcer`, `Text role="meta"`, a package `Button busy` for Stop and a package `Button` for New chat |
| The stopped row: `NoteBox className="max-w-[600px]"` (`:1227`) | `NoteBox` |
| The expired approvals read: a `span` and a shadcn "Sign in" `Button` in a `Stack` (`:983-1000`) | The `Notice`'s `action`: "Sign in", with the same handler |
| The fold row's `span.flex.shrink-0…text-[11.5px]` (`:1203`) | `Inline gap="xs"` holding the icon and `Text role="caption" inline`. The two shadcn `Separator`s stay. |
| The error row's `div.whitespace-pre-line` around the danger `Notice` (`:1285`) | `Text role="meta" wrap="lines"` inside the `Notice` |

## Premises the code contradicted

1. **"Untrusted text is never a `title`" was already false here.** `StatusBadge` copies string children into `title` and truncates them (`packages/ui/src/components/StatusBadge.tsx:29`, pinned by `packages/ui/src/__tests__/status.test.tsx:64-72`). GrantRow hands it the host (`:423`), each reach host (`:582`) and the saved account (`:620`). So a long host is clipped on the one surface that asks whether to allow it. Tasks 3 and 4 fix this test-first.
2. **The S7b plan's grant labels were stale.** "Allow once" and "Always" are really "Just this once" and "Always for this agent" (`HOST_ALLOW_ONCE_LABEL`, `HOST_ALLOW_ALWAYS_LABEL` in `grant-copy.ts`). Corrected in the S7b plan (`:252`, `:778`).
3. **"These names stay: … `composer-announcer`"** (S7b plan `:213`) no longer holds. Only tests read the id, and S7b-4 re-pins them. Corrected there.
4. **The S7b plan scoped only the footer in AgentConversation.** But S7b-3's census handed S7b-4 every entry left in the file (S7b-3 plan `:747`, `:985`). So the stopped row, the fold row, the error row and the expired read are in scope too, and the file ends clean.
5. **A stale comment:** `AgentConversation.tsx:821-823` says the transcript is "focusable BY CODE (`tabIndex={-1}`) without being a Tab stop". Since S5b-2b the package `Thread` is in the Tab order (`tabIndex={0}`, `Thread.tsx:51`, `:75`). Task 8 fixes it.

## Not in S7b-4

- `ConnectorAccessNotice` itself: 7 callers share it, including S6b's editors. GrantRow only stops passing `className`.
- `SignInAgainButton`. AgentConversation's expired read keeps its own handler, now as the `Notice` action. Follow-up: that handler swallows a failed start, against TASK-288's rule.
- The shadcn `Separator` in the fold row: the package `Divider` can't grow inside a row. S8 decides when it deletes `components/ui/`.
- `RESOLUTION_FOCUS_RING` itself: MemoryCorrection, TaskNotes and TaskPage still use it.
- DecisionRow's flush `below` body (from S7b-3), and a package inset for `ListRow`'s `below`: both are follow-ups.
- Moving every consent button to package `busy`: a follow-up.
- TASK-1318, TASK-1321 and TASK-1322 (from S7b-3). None of them is in GrantRow (see above).

## YAGNI pass

| Piece | Load-bearing? | Why |
|---|---|---|
| `ConsentRegion` | yes | Every grant answer returns focus to it, on two surfaces. Today it's a raw `div` with the shadcn ring. |
| `GrantScope` | yes | 20+ test sites and the presence, resume and shell tests find rows by `grant-<key>`, and its ref is where the walk-up starts. A package `Stack` takes neither. |
| `ThreadGrants` | yes | About 20 test sites read `thread-grants`. The scroll cap keeps the composer on screen. |
| `NoteBox` | yes | `role="note"` is pinned at 9 sites. When there's no New chat, the note is where focus goes after Stop. |
| A package inset for `below`, a 50vh preset token, a `role` on `Notice`, a test-id prop on `Announcer` | no | Each is look or test plumbing. Cut. |
| `ConsentRegion` and `NoteBox` composite tests | yes | They carry focus and semantics. `GrantScope` and `ThreadGrants` are covered by their callers' tests, the S7b-3 precedent for `DecisionScope`. |
| TodayView's two tasks-notice `span`s | small, kept | No other PR owns them. They're two lines in a file this PR already edits, and fixing them leaves TodayView clean. |

## Global Constraints

The S7b plan's Global Constraints apply as written. This section repeats the ones this PR leans on and adds its own.

- **Process.**
  - Every `file:line` here is on `67dc085bb`. Once an earlier task has edited a file, find the code by name.
  - `.ax-ds-task` exists in the worktree root, and `pnpm install` is done. The package has no `dist` yet, so run `pnpm --filter @project-ax/ui build` once before the first channel-web test. Put `--filter` before the script name.
  - Every channel-web test run also runs `pnpm --filter @ax/channel-web exec tsc --build`, because channel-web's tsc covers its tests.
  - After adding or editing a composite, run the cascade guard: `pnpm --filter @ax/channel-web exec vitest run src/__tests__/composites-css.test.ts`.
  - jsdom doesn't move focus on `fireEvent.click`, and it doesn't blur a button it disables. A focus test that needs "the pressed button had focus" calls `button.focus()` before the click.
  - **Lint one file without its frozen suppressions.** On `67dc085bb` this prints 47 for `GrantRow.tsx`, 35 for `AgentConversation.tsx` and 4 for `TodayView.tsx`. After this PR, all three print 0.

    ```bash
    empty=$(mktemp -t s7b4-supp).json && echo '{}' > "$empty"
    npx eslint --suppressions-location "$empty" <files> | grep -c "ax-ui/"
    ```
- **Suppressions.**
  - Never hand-merge `eslint-suppressions.json`. Regenerate it: `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - Never run `lint:ui:suppress`.
  - After committing, `git fetch origin main && node scripts/ui-suppressions-ratchet.mjs origin/main` must print `ok`.
- **Rebase check.** No other ds PR is open. Run this before Task 3, before Task 5, before Task 9 and before the PR:

  ```bash
  git fetch origin
  gh pr list --state open --search "(ds) in:title" --json number,title
  git log --oneline HEAD..origin/main
  ```

  If `origin/main` moved, run `git merge origin/main` once and keep both sides of every hunk. Then regenerate the suppressions (as above) and rerun the suites of the tasks already done.
- **Composite rules.**
  - Wrap every composite where it's used in `<CustomSection reason="…">`, which takes exactly one composite.
  - Use `ax-` classes only. Draw focus with the package outline classes (`focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring`), never `ax-ring-*`.
  - If the cascade guard flags a class, pick another one. Never silence the guard, and never name a class in a composite's comment (Tailwind scans comments).
  - Pass a ref as a named prop (`scopeRef`, `noteRef`), as `MemoryUsedScope` does.
- **Migration rules.**
  - Swap in place: keep the same text, order, accessible names, focus targets, announcements and gating. Only the two deliberate changes above may differ.
  - Drop asserts that only check look (sizes, colours, widths). Keep behavioural asserts, re-pinned to the package's class or attribute, such as `ax-overflow-y-auto`, `ax-break-words` and `ax-break-anywhere`.
- **Names that stay:**
  - the test ids `grant-<key>`, `thread-grants` and `connector-access-notice`;
  - the attributes `data-consent-region` and `data-thread`;
  - every export of `grant-copy.ts` (the `GRANT_*` and `HOST_*` copy, `KEY_SAFETY`, `SLOT_HINT`, `REACH_LEAD_IN`, `PACKAGES_LINE`, `AUTHORED_SKILL_WARNING`, `connectorSetupHint` and the rest), plus `CONVERSATION_IN_SLACK`, `COMPOSER_HOLD_COPY` and `memorySharedWith`;
  - `RESOLUTION_FOCUS_RING`, which three other files still use.
- **Names that go:** the test ids `grant-not-resumed`, `grant-packages` and `composer-announcer`. Tasks 1 and 2 move every reader first.
- **Security.**
  - Tasks 1–8 move consent UI, untrusted text, the secret field, focus or announcements, so they are `[tier: sensitive]`.
  - Task 9 walks the `security-checklist` over the whole diff.
  - No new dependency. No regex lookbehind (`no-lookbehind.test.ts`).
  - Boundary review: none. No hook changes.

## Review Focus

1. **A long unbroken token on a 390px phone.** Cases: a 120-character host (the host arm and the reach list), a 120-character run in a skill description, a 120-character saved-account name, a long slot id and a long connector service.
   - Expected: each wraps inside the grants box. Nothing is cut or ends in an ellipsis, and the page never scrolls sideways.
   - Tested in Tasks 3 and 4: `rowItemsThatWontShrink(el, scope)` is `[]`, and each element carries its break class. The walk checks it at 390px (W1, W4).
2. **Hostile text in every grant field** (host, description, hosts, slot id, account, connector service, skill id), using `<img src=x onerror=alert(1)>`, `[x](javascript:alert(1))` and `**b**`.
   - Expected: it shows literally. No element is built from it, and no attribute holds it, `title` included. Removing the `title` sink is this PR's change.
   - Tested in Task 1 (text, no elements, no `href`/`src`/`alt`/`aria-label`) and in Tasks 3 and 4 (no attribute at all). The walk repeats it (W10).
3. **An answer that doesn't land.** Cases: a failed "Just this once", "Always for this agent", Connect or skill "Not now"; a retry that fails the same way again; and a retry that ends stalled.
   - Expected: focus lands on the danger box or the stalled line, never on `<body>`.
   - Tested in Task 1. These are the TASK-1321-shaped cases, and GrantRow passes them today. The walk repeats them (W3, W6).
4. **Busy and keyboard.**
   - Each arm keeps its button order.
   - While a request runs, every button in the row is disabled, and the first host button reads "Allowing…". A double click sends one request.
   - The note's Stop keeps its name "Stop" and its focus, a second press does nothing, and when the turn ends focus goes to New chat (or to the note).
   - Tested in Task 1 (order and busy) and Task 7 (Stop). The walk covers W2 and W8.
5. **Voices.**
   - The composer has one polite status node. It stays mounted and changes its words in place (hold, attachment, stop).
   - The note's status works the same way.
   - The failure is still the row's one alert, and the move adds no live region.
   - Tested in Task 2 (one node, same node) and by the existing count pins (`AgentConversationStop.test.tsx:185, 297`, `GrantRow.test.tsx:821-828`).

## Accessibility contract

| Part | DOM / role | Name | Keyboard | State |
|---|---|---|---|---|
| `ConsentRegion` | `div[data-consent-region][role=group][tabindex=-1]` | `aria-label` = `label` | Never a Tab stop. Code can focus it, and it shows the outline ring on keyboard focus | Renders only its children, so an empty region has no child elements |
| `GrantScope` | `div[data-testid]` | — | No tabindex | Draws only the inset |
| `ThreadGrants` | flush `Card` > `div[data-testid="thread-grants"]` | — | No tabindex; it scrolls a focused control into view | `ax-max-h-composer ax-overflow-y-auto` |
| `NoteBox` | `div[role=note]`; with `focusable`, also `tabindex=-1` and the outline ring | — | Never a Tab stop | — |
| The failure | danger `Notice`, `role=alert`, `tabindex=-1`, `LANDING_RING` | — | As a landing | Announces on mount, as today |
| The stalled line | `Text landing` (`p[tabindex=-1]`) | Its text | As a landing | — |
| The note's Stop | package `Button busy` | "Stop", unchanged by `busy` | Stays focusable while busy; a press is ignored | `aria-busy` and `aria-disabled` while stopping |

---

**Before starting:**

1. Confirm `.ax-ds-task` exists in the worktree root.
2. Run the rebase check.
3. Run the Appendix A census, and save its output for the PR body.

### Task 1: Pin GrantRow and the consent regions on DOM-neutral queries [tier: sensitive]

Test-only. Every test in this task passes on `67dc085bb`, before any product code moves. Tasks 3–5 must keep them green.

**Files:**
- Create: `packages/channel-web/src/components/workspace/__tests__/grant-landing.ts`
- Create: `packages/channel-web/src/test-utils/document-order.ts`
- Modify: `packages/channel-web/src/components/workspace/__tests__/GrantRow.test.tsx`
- Modify: `packages/channel-web/src/components/workspace/__tests__/consent-focus.test.tsx`

**Interfaces:**
- Produces:

  ```ts
  // grant-landing.ts
  /** The grant row's one focus landing inside `grant-<key>`: the stalled sentence or the failure. Throws unless exactly one. */
  export function grantLanding(key: string): HTMLElement;
  /** The same query, or null when the row or its landing is absent. Throws on more than one. */
  export function queryGrantLanding(key: string): HTMLElement | null;

  // test-utils/document-order.ts
  /** Each element follows the one before it in document order (compareDocumentPosition). */
  export function expectDocumentOrder(elements: readonly Element[]): void;
  ```

  - `queryGrantLanding` collects the `[tabindex="-1"]` elements under `document.querySelector('[data-testid="grant-<key>"]')`, mirroring S7b-3's `decision-landing.ts` in the same folder.
  - It holds on both DOMs. Before the move, the landing is the stalled `p` or the failure `section`. After it, the landing is the `Text landing` or the danger `Notice`.
  - `expectDocumentOrder` replaces the inline `follows` at `GrantRow.test.tsx:775-776`.
  - It compares elements, unlike S7b-3's text-based `expectInOrder` (local to `decision-renderers.test.tsx:141`, left there). The skill arm repeats words: "Linear" is in the title, the saved account and the connector hint. So only the element says which one is meant.

- [ ] **Step 1: Baseline.** Run the files below and tsc, and see them pass.

  ```bash
  pnpm --filter @project-ax/ui build
  pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/GrantRow.test.tsx \
    src/components/workspace/__tests__/consent-focus.test.tsx src/components/workspace/__tests__/TodayView.test.tsx \
    src/components/workspace/__tests__/WorkspaceGrantPresence.test.tsx src/components/workspace/__tests__/WorkspaceGrantResume.test.tsx \
    src/__tests__/connector-access-coverage.test.ts
  pnpm --filter @ax/channel-web exec tsc --build
  ```

- [ ] **Step 2: Write the two helper files** to the Interfaces above.
- [ ] **Step 3: Re-pin the names that go.**
  - Re-pin `grant-packages`:
    - `GrantRow.test.tsx:201` becomes `screen.getByText(PACKAGES_LINE)`.
    - `:224` and `:274` become `expect(screen.queryByText(PACKAGES_LINE)).toBeNull()`. That gives `:274`'s test a real assertion again.
  - Re-pin `grant-not-resumed`:
    - `GrantRow.test.tsx:817` and `consent-focus.test.tsx:1049` become `grantLanding(grantKey(<that test's request>))`.
    - Each also pins `textContent` to the exact sentence.
  - Re-pin the observer at `consent-focus.test.tsx:1107`: it finds the `[tabindex="-1"]` element whose `textContent === GRANT_NOT_RESUMED`. Re-pin `:1120` to the same element.
  - `consent-focus.test.tsx:906` is vacuous: `.rounded-lg.border.bg-card` has matched nothing since TodayView moved to the package `Card`. Its comment says "the list card really did come down". Replace it with both of these:
    - `expect(screen.queryByRole('list', { name: 'Waiting on you' })).toBeNull()`;
    - `expect(region).toBeEmptyDOMElement()`, after the `region` lookup two lines down.
- [ ] **Step 4: Add the order and gating pins** to `GrantRow.test.tsx`, in a new `describe('S7b-4: each arm keeps its order, gating and busy state')`.
  - **The full skill fixture.** Use it here and in Task 4:

    ```ts
    const fullSkillReq: PermissionRequest = {
      kind: 'skill', skillId: 'linear-issues', description: 'File and read Linear issues', authored: true,
      hosts: ['api.linear.app', 'uploads.linear.app'],
      slots: [
        { slot: 'api_key', kind: 'api-key' },
        { slot: 'webhook_secret', kind: 'api-key', haveExisting: true, account: 'linear' },
        { slot: 'linear_token', kind: 'api-key', service: 'linear' },
      ],
      packages: { npm: ['left-pad'], pypi: [] },
    };
    ```
  - **The host arm** follows `expectDocumentOrder` over these elements:
    - the title (`grantTitle(hostReq)`);
    - `HOST_WALL_EXPLANATION`;
    - the host (`within(scope).getByText('example.org')`);
    - the three buttons;
    - `GRANT_REJECT_HINT`.

    With a failure (fetch 500), the alert sits between the host and the first button.
  - **The skill arm**, with `fullSkillReq`, follows this order:
    - title, description, `AUTHORED_SKILL_WARNING`, `REACH_LEAD_IN`, `api.linear.app`, `uploads.linear.app`;
    - the `API key` field;
    - `/you already saved/`;
    - the connector hint (`connectorSetupHint`'s sentence for `linear`);
    - `getByTestId('connector-access-notice')`, `PACKAGES_LINE`, `GRANT_REASSURANCE`;
    - Connect, then Not now;
    - `SLOT_HINT`, then `GRANT_REJECT_HINT`.

    With a failure, the alert sits between `GRANT_REASSURANCE` and Connect.
  - **The stalled arm** (`onGranted` resolves `false`) has, inside its scope, only the sentence and "Got it": `scope.textContent === GRANT_NOT_RESUMED + 'Got it'`.
  - **Button order**, from `within(scope).getAllByRole('button').map((b) => b.textContent)`:
    - host: `['Just this once', 'Always for this agent', 'Not now']`;
    - skill: `['Connect', 'Not now']`;
    - stalled: `['Got it']`.
  - **Busy state.** Hold the fetch open with a deferred promise.
    - After focusing and clicking "Always for this agent", all three host buttons are disabled. Their names are `['Allowing…', 'Always for this agent', 'Not now']`.
    - Releasing the fetch with `{ added: true, kept: true }` resolves the row.
    - Clicking "Just this once" twice sends one fetch.
    - In the skill arm, with the key typed, Connect reads "Connecting…" and both buttons are disabled.
  - **Gating.**
    - With `conversationId` `null` and an empty key, `SLOT_HINT` shows and `GRANT_NO_CONVERSATION` doesn't. Once a key is typed, `SLOT_HINT` goes and `GRANT_NO_CONVERSATION` shows.
    - A key of `'   '` leaves Connect disabled.
    - A key of `'  sk-walk  '` is written as base64 of `sk-walk`, and neither form appears in the decision body.
  - **Other pins.**
    - `AUTHORED_SKILL_WARNING` shows exactly when `authored: true`.
    - The host arm shows `HOST_WALL_EXPLANATION`.
    - At rest there's no `alert`, in either the host arm or the plain skill arm.
    - When `onGranted` throws, the row stalls with `GRANT_NOT_RESUMED` and no alert, and `getGrantDraft(key)` is empty.
- [ ] **Step 5: Add the key-field and untrusted-text pins** to `GrantRow.test.tsx`.
  - Get the field with `const input = screen.getByLabelText('API key') as HTMLInputElement`. Then:
    - `type` is `password`;
    - `autocomplete` is `off`;
    - `spellcheck` is `false`;
    - it has the `data-1p-ignore` attribute, `data-lpignore` is `true`, and it has `data-bwignore`;
    - `expect(input).toHaveAccessibleDescription(KEY_SAFETY)`.
  - Use `HOSTILE = '<img src=x onerror=alert(1)>'` for the host (host arm), and in the description, a reach host, the saved account and the connector service (skill arm). Then:
    - the row's `li` contains no `img` and no `script`;
    - no element in the `li` has an `href`, `src`, `alt` or `aria-label` whose value contains `onerror`;
    - the literal description and host appear in `li.textContent`.
  - `left-pad` appears nowhere in `document.body.textContent`.
  - **Don't pin `title` here.** The badges put the host into `title` today. Tasks 3 and 4 add that pin test-first.
- [ ] **Step 6: Add the focus endings** to `consent-focus.test.tsx`.
  - Use the existing region harness shape (`:817`, `:974`): `Decoys`, then a `data-consent-region` `div` around one `GrantRow`. Before each click, focus the button.
  - A host "Just this once" `{added:true}` and a host "Always for this agent" `{added:true, kept:true}` each land on the region.
  - A host "Always for this agent" that gets a 500 lands on the failure: `document.activeElement` is `screen.getByRole('alert').closest('[tabindex="-1"]')`.
  - **A retry that fails the same way again.** After a 500, focus and click "Just this once" with another 500. `document.activeElement` is the new `grantLanding(key)`, never `<body>`.
  - A retry that succeeds lands on the region.
  - Skill Connect:
    - with `onGranted` resolving `true`, it lands on the region;
    - with a decision 500, it lands on the failure;
    - with `'reply-when-done'` and with `'reply-elsewhere'`, it lands on the stalled line with the matching sentence;
    - with a 500 and then a retry that stalls, it lands on the stalled line.
  - Skill "Not now" lands on the region; with a decline 503, it lands on the failure.
  - "Got it" lands on the region.
  - Call `resetGrantDraftsForTest()` in this file's `afterEach`. It doesn't reset drafts today, so a typed key would leak between tests.
- [ ] **Step 7: Prove the new pins bite.**
  - First write down which test you expect each mutation to fail. Then make it in `GrantRow.tsx`, run `GrantRow.test.tsx` and `consent-focus.test.tsx`, and compare against your prediction. Finish with `git checkout -- packages/channel-web/src/components/workspace/GrantRow.tsx`.
  - The mutations:
    1. Swap "Always for this agent" and "Not now".
    2. Move `{failure}` below the skill arm's buttons.
    3. Delete `setError(null)` from `allow()`.
    4. Drop `autoComplete="off"` from the key field.
    5. Drop `armForResolution()` from "Always for this agent".
    6. Render the description `p` in the stalled arm.
  - Each mutation must fail at least one new pin. Mutation 3 must fail the retry-same-failure pin.
  - Afterwards, `git status` shows no product file.
- [ ] **Step 8: Run Step 1's command again.** Everything passes, still on the old DOM.
- [ ] **Step 9: Commit.**

  ```bash
  git add packages/channel-web/src
  git commit -m "test(channel-web): pin GrantRow's order, gating, busy state, focus endings and key field on DOM-neutral queries (S7b-4)"
  ```

### Task 2: Pin the conversation footer on DOM-neutral queries [tier: sensitive]

Test-only. It passes on `67dc085bb`.

**Files:**
- Create: `packages/channel-web/src/components/workspace/__tests__/composer-announcer.ts`
- Create: `packages/channel-web/src/components/workspace/__tests__/AgentConversationFooter.test.tsx`
- Modify, in `packages/channel-web/src/components/workspace/__tests__/`:
  - `AgentConversationError.test.tsx` (the error and fold rows; its `renderThread` takes a thread array)
  - `AgentConversationHold.test.tsx`
  - `AgentConversationStop.test.tsx`
  - `AgentViewStop.test.tsx`
  - `AgentConversationAttach.test.tsx`
  - `AgentConversationMemoryNote.test.tsx`
  - `TaskCheckinPage.test.tsx`

**Interfaces:**
- Consumes: `expectDocumentOrder` (Task 1).
- Produces:

  ```ts
  /** The composer's live region: the one role=status outside [data-thread], [data-consent-region] and [role="note"]. Throws unless exactly one. */
  export function composerAnnouncer(): HTMLElement;
  /** The same query, or null when there is none (a read-only thread). Throws on more than one. */
  export function queryComposerAnnouncer(): HTMLElement | null;
  ```

- [ ] **Step 1: Baseline.** Run the six files above, plus `ChatWidth.test.tsx`, `AgentConversationEmpty.test.tsx` and `AgentView.test.tsx`, and tsc. All pass.
- [ ] **Step 2: Write `composer-announcer.ts`.**
- [ ] **Step 3: Re-pin the `composer-announcer` readers.**
  - `AgentConversationHold.test.tsx:82-87`: `holdAnnouncer()` returns `composerAnnouncer()`. Rewrite its doc comment (`:70-81`): the package `Announcer` carries no test id, so the helper scopes the statuses instead.
  - `AgentConversationStop.test.tsx:65`: `const announcer = () => composerAnnouncer();`.
  - `AgentViewStop.test.tsx:221, 247, 263` and `AgentConversationAttach.test.tsx:206-208` read `composerAnnouncer().textContent`.
  - `TaskCheckinPage.test.tsx:285`: `expect(queryComposerAnnouncer()).toBeNull()`.
  - `AgentConversationAttach.test.tsx:144-148`, `saysOnceVisibly`: keep the count of 2, and add both of these:
    - `expect(said).toContain(composerAnnouncer())`;
    - `expect(said.filter((n) => n.closest('.sr-only, .ax-sr-only') === null)).toHaveLength(1)`.
  - `AgentConversationMemoryNote.test.tsx:58`: drop the class assert. Add `expect(line.getAttribute('role')).toBeNull()` and `expect(line.hasAttribute('aria-live')).toBe(false)`, because the note describes the field and doesn't announce.
- [ ] **Step 4: Write `AgentConversationFooter.test.tsx`.** Copy the render harness from `AgentConversationHold.test.tsx` (its agent is `Quill`), and let it take `grants`, which that harness fixes at `[]`.
  - `it('puts the grants region above the composer')`: with one host grant in `grants` (`{ key: grantKey(hostReq), request: hostReq, conversationId: 'c1', agentId: <the harness agent's id> }`), the `[data-consent-region]` element precedes `getByPlaceholderText('Message Quill')`.
  - `it('says the hold above the field and the composer note under it')`: an open decision in `decisions` plus `composerNote`. Pin the order hold line (`COMPOSER_HOLD_COPY`), then the field, then the note.
  - `it('keeps one composer status node while its words change')`:
    - Render it held and take `const node = composerAnnouncer()`. It says "Your agent is waiting for your approval."
    - Rerender with no open decision: the same node, now `''`.
    - Rerender `busy` and `stopping`: the same node, now `'Stopping.'`.
    - `node.getAttribute('aria-live')` is `'polite'`.
  - `it('leaves the thread's consent region empty when nothing waits')`: `container.querySelector('[data-consent-region]')` is `toBeEmptyDOMElement()`.
  - `it('offers Stop, then New chat, in the read-only note while a reply runs')`: render `readOnly` with a `readOnlyNote`, `onNewChat`, `busy` and `onStop`.
    - Within `role="note"`, the button names are `['Stop', 'New chat']`.
    - The note has `tabindex="-1"`.
    - The note holds exactly one `status`.
  - Add an order pin to `AgentConversationAttach.test.tsx`, reusing its own attach harness: with an attachment and no text, the chip precedes the hold line (`ATTACHMENT_NEEDS_MESSAGE`).
  - Add two pins to `AgentConversationError.test.tsx`, using its `renderThread` and `errorRow`. That file already pins the detail as text, never markup (`:140-148`).
    - `it('keeps the line break between our words and the detail')`: `renderThread([errorRow({ reason: 'dev-service-failed', detail: 'kafka: no /opt' })])`. Then:
      - `alert.textContent` contains `turnErrorText('dev-service-failed', 'kafka: no /opt')`. That string joins label and detail with `\n` (`packages/core/src/turn-error-text.ts:254`). Import it from `@/lib/turn-error-labels`.
      - `alert.closest('[class*="whitespace-pre"]') ?? alert.querySelector('[class*="whitespace-pre"]')` is not null. That holds both for today's wrapper `div` and for the `Text wrap="lines"` inside the `Notice` after Task 8.
    - `it('shows a fold row's words')`: `renderThread([{ kind: 'fold', id: 'f1', text: '12 earlier messages were summarised' }])` shows that text. Nothing produces a fold row yet (`lib/workspace-types.ts:832-840`), but the renderer stays and S7b-4 moves it.
- [ ] **Step 5: Prove the new pins bite.** As in Task 1 Step 7, predict first, then mutate `AgentConversation.tsx`:
  1. Render the announcer only when it has words.
  2. Swap the note's Stop and New chat.
  3. Move the consent region below the composer.
  4. Drop `whitespace-pre-line` from the error row.

  Each must fail at least one new pin. Revert with `git checkout --`.
- [ ] **Step 6: Run Step 1's files, the new file and `AgentConversationError.test.tsx`.** Everything passes.
- [ ] **Step 7: Commit:** `test(channel-web): pin the conversation footer's order, voices and note on DOM-neutral queries (S7b-4)`.

### Task 3: GrantRow's host and stalled arms on package parts, with `GrantScope` [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/composites/GrantScope.tsx`
- Modify: `packages/channel-web/src/components/workspace/GrantRow.tsx`. This task covers `failure` `:406-411`, the host arm `:413-471`, the stalled arm `:523-550`, the skill arm's root `div` (`:563`) and its two buttons (`:687-712`).
- Test: `packages/channel-web/src/components/workspace/__tests__/GrantRow.test.tsx`

**Interfaces:**
- Consumes: `grantLanding` (Task 1).
- Produces:

  ```ts
  export interface GrantScopeProps {
    /** `grant-<key>`: what tests and the presence code find a row by. */
    testId: string;
    /** The node `returnFocusToConsentRegion` walks up from. */
    scopeRef: Ref<HTMLDivElement>;
    children: ReactNode;
  }
  /** Renders <div ref={scopeRef} data-testid={testId} className="ax-px-sm ax-pb-md">{children}</div>. */
  export const GrantScope; // defineComposite({ name: 'GrantScope', purpose, render })
  ```

  - The inset is `ListRow`'s own expandable-content inset (`packages/ui/src/components/List.tsx:106-107`). It keeps the buttons' and the landings' outline rings out of the flush `Card`'s clipping edge.
  - If the cascade guard flags `ax-pb-md`, use `ax-pb-sm`.

- [ ] **Step 1: Write the failing tests** in a new `describe('S7b-4: the host arm on package parts')`.
  - `it('shows the host whole, as code, in no attribute')`:
    - the element `within(scope).getByText('example.org')` has `tagName` `CODE` and `translate="no"`;
    - no element in the row's `li` has an attribute whose value contains `example.org`.
  - `it('lets a 120-character host wrap inside the row')`, with host `'h'.repeat(116) + '.dev'`:
    - `rowItemsThatWontShrink(hostEl, scope)` equals `[]`;
    - `hostEl.className` contains `ax-break-anywhere`.
  - `it('makes the failure its own landing and still the one alert')`, with a 500:
    - `grantLanding(key).getAttribute('role')` is `'alert'`;
    - `screen.getAllByRole('alert')` equals `[grantLanding(key)]`.
- [ ] **Step 2: Run** `GrantRow.test.tsx`. These three fail on the old DOM, through the badge's `title`, its row and the `section`.
- [ ] **Step 3: Implement.**
  - Write the `GrantScope` composite, with a doc comment covering why the test id, why the ref, and why the inset.
  - `failure` becomes `<Notice tone="danger" tabIndex={-1} ref={answerRef}>{error}</Notice>`.
  - **The host arm** puts this in `below`, inside `<CustomSection reason="…"><GrantScope testId={`grant-${grant.key}`} scopeRef={rowRef}>`:
    - `<Stack gap="md">`;
    - `<Text role="meta" wrap="words">{HOST_WALL_EXPLANATION}</Text>`;
    - `<Text role="code">{request.host}</Text>`;
    - `{failure}`;
    - `<Inline gap="sm" wrap>` holding three package `Button`s, `size="sm"`, `disabled={busy}`, with today's handlers and labels: `intent="primary"` for "Just this once" or "Allowing…", `"secondary"` for "Always for this agent", `"quiet"` for "Not now";
    - `<Text role="caption">{GRANT_REJECT_HINT}</Text>`.
  - **The stalled arm:** `<Stack gap="md">`, then `<Text role="meta" wrap="words" landing ref={answerRef}>{…the same three-way sentence…}</Text>`, then `<Inline><Button intent="secondary" size="sm" onClick={resolveAndReturnFocus}>{GRANT_NOT_RESUMED_DISMISS}</Button></Inline>`.
  - **The skill arm:** its root becomes `GrantScope`, and Connect and Not now become package `Button`s (`primary`, `quiet`). Everything else in it waits for Task 4.
  - Remove the shadcn `Button` import. Remove `RESOLUTION_FOCUS_RING` from the import if nothing uses it.
- [ ] **Step 4: Run.**

  ```bash
  pnpm --filter @ax/channel-web exec vitest run src/components/workspace/__tests__/GrantRow.test.tsx \
    src/components/workspace/__tests__/consent-focus.test.tsx src/components/workspace/__tests__/TodayView.test.tsx \
    src/components/workspace/__tests__/WorkspaceGrantPresence.test.tsx src/components/workspace/__tests__/WorkspaceGrantResume.test.tsx \
    src/components/workspace/__tests__/WorkspaceShell.test.tsx src/__tests__/connector-access-coverage.test.ts src/__tests__/composites-css.test.ts
  pnpm --filter @ax/channel-web exec tsc --build
  ```

  Everything passes, Task 1's pins included.
- [ ] **Step 5: Commit:** `feat(channel-web): GrantRow's host and stalled arms on package parts; GrantScope; the failure is a landing Notice (S7b-4)`.

### Task 4: GrantRow's skill arm on package parts [tier: sensitive]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/GrantRow.tsx`, the skill arm (`:552-735` on the base)
- Test: `packages/channel-web/src/components/workspace/__tests__/GrantRow.test.tsx`

**Interfaces:**
- Consumes: `GrantScope` (Task 3); `fullSkillReq` and `grantLanding` (Task 1).

- [ ] **Step 1: Write the failing tests** in a new `describe('S7b-4: the skill arm on package parts')`.
  - `it('puts no text of the grant in a title')`: with `fullSkillReq`, `li.querySelectorAll('[title]')` has length 0.
  - `it('shows each reach host whole, as code')`: each of `fullSkillReq.hosts` is a `CODE` element with exactly that text.
  - `it('lets long third-party names wrap')`.
    - Use a 120-character unbroken token in:
      - the description;
      - one host;
      - the saved account;
      - a key slot id;
      - a connector `service`.
    - For each element holding one, `rowItemsThatWontShrink(el, scope)` equals `[]`:
      - the description `Text`;
      - the host `code`;
      - the account `Text`;
      - the field label's `bdi`;
      - the hint `Notice`'s body.
    - Each element, or its nearest ancestor up to the scope, carries `ax-break-words` or `ax-break-anywhere`.
- [ ] **Step 2: Run.** The tests fail on the badges.
- [ ] **Step 3: Implement.** The arm's body is one `<Stack gap="md">`, in today's order:
  - the description as `Text role="meta" wrap="words"`, only when non-empty;
  - the authored `Notice tone="warning"`;
  - the reach hosts: `<Stack gap="xs"><Text role="meta">{REACH_LEAD_IN}</Text>{hosts.map((h) => <Text key={h} role="code">{h}</Text>)}</Stack>`;
  - the slots, in order:
    - a missing connector key stays the `Notice tone="info"`;
    - a saved slot becomes `<Stack key gap="xs"><Text role="body-strong" wrap="words">{humanizeId(account ?? s.slot)}</Text><Text role="meta" wrap="words">{the same "Using the …" sentence}</Text></Stack>`;
    - a typed slot becomes the `TextField`, with the same props and no wrapper `div`;
  - `<ConnectorAccessNotice kind="key" />`, with the same condition. It stays in `GrantRow.tsx`, because `connector-access-coverage.test.ts` needs the literal there, next to `setDestinationCredential(`;
  - the packages line as `Text role="meta"`;
  - `GRANT_REASSURANCE` as `Text role="meta"`;
  - `{failure}`;
  - the buttons `Inline gap="sm" wrap`, with the `SLOT_HINT` or `GRANT_NO_CONVERSATION` caption inside it, as today;
  - `<Text role="caption">{GRANT_REJECT_HINT}</Text>`.

  Delete `textGap`, `hostsGap`, `hasSetupHint`, `hasHosts`, and the `cn` and `StatusBadge` imports. Keep every comment that explains a guard (TASK-388, TASK-700, the packages note), and move each one with its line.
- [ ] **Step 4: Run** Task 3's command. Then run the lint-clean check on `GrantRow.tsx` and the composites; it prints `0`.
- [ ] **Step 5: Commit:** `feat(channel-web): GrantRow's skill arm on package parts; hosts and the saved account as whole text (S7b-4)`.

### Task 5: One `ConsentRegion` for the thread and Today; `ThreadGrants`; the footer `Stack` [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/composites/ConsentRegion.tsx`
- Create: `packages/channel-web/src/composites/ThreadGrants.tsx`
- Create: `packages/channel-web/src/composites/__tests__/ConsentRegion.test.tsx`
- Modify: `packages/channel-web/src/components/workspace/AgentConversation.tsx`. This covers the footer intro comment `:581-587`, the footer fragment (`const footer = (<>…</>)`, `:588`), and the grants comments and region `:590-657`.
- Modify: `packages/channel-web/src/components/workspace/TodayView.tsx`. This covers the tasks notice's spans `:508`, `:510-515` and the region `:537-559`.
- Test: `packages/channel-web/src/components/workspace/__tests__/AgentConversationFooter.test.tsx`

**Interfaces:**
- Produces:

  ```ts
  export interface ConsentRegionProps {
    /** The group's name: "Your queue", or "Permission requests for {agent}". */
    label: string;
    children?: ReactNode;
  }
  /** <div data-consent-region="" tabIndex={-1} role="group" aria-label={label} className={the four outline classes}>{children}</div> */
  export const ConsentRegion;

  export interface ThreadGrantsProps { children: ReactNode }
  /** <Card flush><div data-testid="thread-grants" className="ax-max-h-composer ax-overflow-y-auto">{children}</div></Card> */
  export const ThreadGrants;
  ```

  `ConsentRegion` may spread `{ [CONSENT_REGION_ATTR]: '' }` from `@/lib/consent-focus`, so the attribute name has one source.

- [ ] **Step 1: Write the failing tests.**
  - In `ConsentRegion.test.tsx`:
    - `it('is a named group that only code can focus, with the outline ring')`. Assert the role and name; `tabindex="-1"`; `data-consent-region` is `''`; the className contains `focus-visible:ax-outline` and no `ax-ring`.
    - `it('renders only its children, so an empty one is empty')`.
    - `it('takes the focus a resolved row inside it hands back')`: call `returnFocusToConsentRegion(innerButton)`. `document.activeElement` is the group.
  - In `AgentConversationFooter.test.tsx`: `it('scrolls the grants box past a composer's height')`. `getByTestId('thread-grants').className` contains `ax-overflow-y-auto` and `ax-max-h-composer`.
- [ ] **Step 2: Run them.** They fail.
- [ ] **Step 3: Implement.**
  - **AgentConversation.**
    - The `footer` fragment becomes `<Stack gap="md">`. Its first child is `<CustomSection reason="…"><ConsentRegion label={`Permission requests for ${agent.name}`}>`.
    - Inside the region, `grants.length > 0` gates `<CustomSection reason="…"><ThreadGrants><List label="Waiting on you in this chat">…</List></ThreadGrants></CustomSection>`.
    - Fold the region's TASK-427 comment into `ConsentRegion`'s doc comment: why it sits outside the gate, and why `group`, not `region`. Keep a one-line pointer at the call site.
    - Rewrite the intro comment's last sentence: a `Stack` spaces the footer's parts, and the column's width and side padding are `Thread`'s.
    - The note and composer branches keep their `pt-3.5` wrappers until Tasks 6 and 7.
  - **TodayView.**
    - `<CustomSection reason="…"><ConsentRegion label="Your queue">` wraps the same gated `Card`.
    - Update the region comment ("its one class is the focus ring").
    - The two tasks-notice `span`s become `<Text role="meta">`.
- [ ] **Step 4: Run.** Run the new tests, plus these:
  - `consent-focus.test.tsx`, `TodayView.test.tsx` and `ChatWidth.test.tsx`;
  - `AgentConversationEmpty.test.tsx`, `WorkspaceGrantPresence.test.tsx`, `WorkspaceGrantResume.test.tsx` and `WorkspaceShell.test.tsx`;
  - `src/__tests__/golden-path.test.tsx` and `composites-css.test.ts`;
  - then tsc.

  The lint-clean check on `TodayView.tsx` prints `0`.
- [ ] **Step 5: Commit:** `feat(channel-web): ConsentRegion for the thread's grants and Today's queue; ThreadGrants (S7b-4)`.

### Task 6: The composer block: chips, hold line, `Announcer`, composer note [tier: sensitive]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentConversation.tsx`, the composer branch `:723-816`

**Interfaces:**
- Consumes: the footer `Stack` (Task 5); `composerAnnouncer` (Task 2).

- [ ] **Step 1: Run Task 2's suites.** They are green.
- [ ] **Step 2: Implement.** The `pt-3.5` wrapper becomes `<Stack gap="sm">`, holding:
  - `{attachments.length > 0 && <Inline gap="sm" wrap>{chips}</Inline>}`;
  - `{holdReason !== null && <Text role="meta" wrap="words">{holdReason}</Text>}`;
  - `<Announcer>{the same expression}</Announcer>`;
  - `<Composer …unchanged… />`;
  - `{composerNote !== undefined && <Text role="meta" wrap="words" id={composerNoteId}>{composerNote}</Text>}`.

  Rewrite the comments at `:748-766`, keeping TASK-275 and TASK-688. The announcer is the package `Announcer`: always mounted, polite, changing its words in place. Tests find it with `composerAnnouncer()` because the surface renders other `status` nodes.
- [ ] **Step 3: Run Task 2's suites again.** They pass, including `AgentConversationMemoryNote`'s `id`/`aria-describedby` pin and `ChatWidth`.
- [ ] **Step 4: Commit:** `feat(channel-web): the composer's notes, chips and announcer on package parts (S7b-4)`.

### Task 7: The read-only note on `NoteBox`, its `Announcer`, a busy Stop; the stopped row; the expired read [tier: sensitive]

**Files:**
- Create: `packages/channel-web/src/composites/NoteBox.tsx`
- Create: `packages/channel-web/src/composites/__tests__/NoteBox.test.tsx`
- Modify: `packages/channel-web/src/components/workspace/AgentConversation.tsx`:
  - delete the local `NoteBox` (`:363-392`), moving its doc comment into the composite;
  - the note branch `:659-721`;
  - the expired read `:975-1004`;
  - the stopped row `:1212-1234`;
  - the imports.
- Modify: `packages/channel-web/src/components/workspace/AgentView.tsx:1388-1397` (the Stop comment)
- Test: `AgentViewStop.test.tsx`, `AgentConversationStop.test.tsx`

**Interfaces:**
- Produces:

  ```ts
  export interface NoteBoxProps {
    /** Code can focus it (tabIndex=-1, outline ring): the read-only note, where focus lands after Stop. */
    focusable?: boolean;
    noteRef?: Ref<HTMLDivElement>;
    children: ReactNode;
  }
  /** <div ref={noteRef} role="note" tabIndex={focusable ? -1 : undefined} className={focusable ? the four outline classes : undefined}>{children}</div> */
  export const NoteBox;
  ```

- [ ] **Step 1: Write the failing tests.**
  - `AgentViewStop.test.tsx:645` currently expects `'Stopping'` and disabled. It becomes:
    - `const stop = within(note()!).getByRole('button', { name: 'Stop' })`;
    - `aria-busy` is `'true'` and `aria-disabled` is `'true'`;
    - `expect(stop).not.toBeDisabled()`;
    - after another `fireEvent.click(stop)`, `interruptMock` still has 1 call.
  - `AgentConversationStop.test.tsx`: `it('the note's Stop keeps its name and focus while the stop is on its way')`.
    - Render a read-only note with `busy` and `onStop`. Call `stop.focus()`, click, then rerender with `stopping`.
    - `document.activeElement` is the same element, and it is still named "Stop".
  - `NoteBox.test.tsx`:
    - it has `role="note"`;
    - with `focusable`, it has `tabindex="-1"` and the outline class;
    - without it, there's no tabindex and no outline class;
    - `noteRef` reaches the `div`.
- [ ] **Step 2: Run.** These fail.
- [ ] **Step 3: Implement.**
  - **The note branch.**
    - It becomes `<CustomSection reason="…"><NoteBox focusable noteRef={noteRef}>`, holding `<Announcer>{stopping ? 'Stopping.' : stoppedShown ? 'Stopped.' : ''}</Announcer>` and then the `Notice tone="info" announce={false}`.
    - Inside the Notice: `<Stack gap="sm" align="start"><Text role="meta">{readOnlyNote}</Text><Inline gap="sm" wrap>…</Inline></Stack>`.
    - Stop is `<Button intent="secondary" size="sm" icon={Square} busy={stopping} onClick={…same…}>Stop</Button>`.
    - New chat is `<Button ref={noteNewChatRef} intent="secondary" size="sm" icon={Plus} onClick={() => onNewChat()}>New chat</Button>`.
    - No `pt-3.5` wrapper: it's a child of the footer `Stack`.
  - **The stopped row:** `<CustomSection reason="…"><NoteBox><Notice tone="info" announce={false}>{m.text}</Notice></NoteBox></CustomSection>`.
  - **The expired read:**
    - The Notice's `action` is `{ label: 'Try again', onClick: onRetryApprovals }` when `approvalRead === 'failed'`, as today.
    - It is `{ label: 'Sign in', onClick: () => { void signInWithGoogle().catch((err: unknown) => { console.warn('[decisions] could not start sign-in', err); }); } }` when `'expired'`.
    - Its child is `approvalRead === 'expired' ? DECISION_SESSION_EXPIRED : DECISION_THREAD_READ_FAILED`.
  - **Imports:** remove the shadcn `Button`, `cn`, and `RESOLUTION_FOCUS_RING` if unused. Import the package `Button` and `Announcer`.
  - **`AgentView.tsx:1395-1396`:** the read-only note's Stop is now busy as well: it keeps the name "Stop", gets `aria-busy`, ignores a second press, and keeps focus.
- [ ] **Step 4: Run.**
  - `AgentConversationStop`, `AgentViewStop` and `AgentView`, especially its "a Slack DM thread" describe;
  - `AgentConversationHold`, `AgentConversationAttach`, `consent-focus`, `TaskCheckinPage` and `ChatWidth`;
  - `NoteBox.test.tsx` and `composites-css`;
  - then tsc.

  Everything passes, including the focus-after-Stop pins (`AgentConversationStop.test.tsx:343-388`).
- [ ] **Step 5: Commit:** `feat(channel-web): the read-only note on NoteBox and an Announcer, its Stop busy like the composer's; the stopped row and the expired read on package parts (S7b-4)`.

### Task 8: The fold and error rows, and the stale thread comment [tier: sensitive]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentConversation.tsx`:
  - the `Thread` comment `:819-835`;
  - the fold row `:1199-1210`;
  - the error row `:1284-1292`.

- [ ] **Step 1: Run `AgentConversationError.test.tsx`.** It's green, including Task 2's line-break and fold pins.
- [ ] **Step 2: Implement.**
  - **Fold row:** keep the two `Separator className="flex-1"`. Between them, put `<Inline gap="xs"><Layers size={11} aria-hidden="true" /><Text role="caption" inline>{m.text}</Text></Inline>`.
  - **Error row:** `<Message …same…><Notice tone="danger"><Text role="meta" wrap="lines">{…same text…}</Text></Notice></Message>`. `wrap="lines"` keeps the line break between our words and the untrusted detail. Say so in the comment.
  - **The `Thread` comment:** the transcript is in the Tab order (`tabIndex={0}`, since S5b-2b) so a keyboard can scroll it, and code can still focus it. Replace "focusable BY CODE (`tabIndex={-1}`) without being a Tab stop".
- [ ] **Step 3: Run** `AgentConversationError.test.tsx`, Task 2's footer file and `AgentView.test.tsx`, then tsc. Run the lint-clean check on `AgentConversation.tsx`; it prints `0`.
- [ ] **Step 4: Commit:** `feat(channel-web): the fold and error rows on package parts; the thread comment says it is a Tab stop (S7b-4)`.

### Task 9: Prune, census, and the `security-checklist` [tier: sensitive]

This task writes one-way ratchet state.

**Files:** `eslint-suppressions.json` (pruned only).

- [ ] **Step 1: Rebase check.**
- [ ] **Step 2: Prune.** `git show origin/main:eslint-suppressions.json > eslint-suppressions.json && pnpm lint:ui:prune`.
  - `git diff eslint-suppressions.json` only lowers counts or deletes entries.
  - `pnpm lint` passes.
- [ ] **Step 3: Run the census** (Appendix A). Expected:
  - GrantRow, AgentConversation and TodayView are `clean`;
  - ConnectorAccessNotice is unchanged, at `no-classname=1 no-raw-elements=1`;
  - on an unmoved base, TOTAL is `{"ax-ui/no-classname":341,"ax-ui/no-raw-elements":423,"ax-ui/composites-only-preset":1,"ax-ui/no-arbitrary-values":140}`. If main moved, subtract 32, 37 and 17 from the new base's totals instead;
  - `RESOLUTION_FOCUS_RING` is used by 3 source `.tsx` files (6 before);
  - `composer-announcer`, `grant-not-resumed` and `grant-packages` appear 0 times in `packages/channel-web/src` (17 before);
  - 78 source files import `@/components/ui/button` (80 before).

  Any other number needs a line in the PR body saying why.
- [ ] **Step 4: Commit:** `chore(channel-web): suppressions pruned after the grants and footer move (S7b-4)`. Then check that the ratchet prints `ui-suppressions-ratchet: ok`.
- [ ] **Step 5: Walk the `security-checklist`.** Invoke the skill. Save the note to `~/ax-ui-eval/s7b-before-after/s7b-4/security-note.md` (local only); it goes into the PR body.
  - **Sandbox escape:** N/A. No frame, IPC, URL, process, file path or sandbox code changes.
  - **Prompt injection.**
    - The grant row shows text from third parties and from the model:
      - the host the agent tried to reach;
      - the skill's id, description and reach hosts;
      - its slot ids and saved account;
      - a connector service name;
      - the turn error's detail.
    - All of it renders as React text nodes, in `Text`, `Notice`, a `ListRow` title and a `TextField` label. Task 1 pins this, and Tasks 3 and 4 add the attribute pins.
    - **One attribute sink is removed:** `StatusBadge`'s `title` for hosts and the account.
    - **One clipping is removed:** a long host was truncated. Now the whole host shows.
    - Unchanged: the region and transcript names carry the agent's name (the owner's text) in `aria-label`.
  - **Consent integrity.**
    - These are pinned before the move (Task 1):
      - the text order and button order per arm;
      - the gating: Connect needs every key and a conversation;
      - the controls are disabled while busy;
      - every focus ending.
    - The failure stays the row's one alert.
    - The secret field keeps `type="password"`, `autocomplete="off"`, spellcheck off and the password-manager opt-outs.
    - Its value goes only to the credential POST (base64) and the draft store, never to the decision POST. Drafts are cleared on an answer or a stall.
  - **Supply chain:** `git diff origin/main -- pnpm-lock.yaml '**/package.json'` is empty.

### Task 10: S7b-4 before/after walk [tier: integration]

**Files:**
- Output: `~/ax-ui-eval/s7b-before-after/s7b-4/REPORT.md`, plus screenshots and JSON. Local only, never committed.

The walk compares function, not look. Quote this at the top of the report and judge by it:

> whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements

**Safety, for every step:**
- Every `kubectl` call carries `--context kind-ax-next-dev`. The default context is GKE prod.
- Bound every node or Playwright run with `timeout` (for example `timeout 600 node w1.mjs`).
- Write down the PID of everything you start: the port-forward and the two `vite preview`s. Kill only those PIDs.
- **No grant answer reaches the server.**
  - Every write a grant makes is stubbed in the browser: `POST /api/chat/allow-host`, `/api/chat/permission-decision`, `/api/workspace/grants/decline`, and `/settings/destinations/skill-slot/credential`.
  - The harness's route guard blocks any other non-GET under `/api`, `/auth`, `/admin` or `/settings`.
  - So "Always for this agent" never keeps a site for real.
  - After each script, `blockedWrites` must be empty, or list only the writes the step expects (W5's resume send).
- Scrub the cookie from every saved log and JSON.

- [ ] **Step 1: Harness.** Copy S7b-3's (`~/ax-ui-eval/s7b-before-after/s7b-3/`):
  - `lib.mjs`: `newPage({ stubs, rewrites })`, the route guard and `blockedWrites`; change `D`, `PORTS` and the port.
  - `kube.sh`: `psq`.
  - `build.sh`.
  - `fx3.mjs`, as the pattern for a stateful fixture.

  Then:
  - Port-forward `svc/ax-next-host` 9090 to local port 19098.
  - Create the "before" worktree at `~/dev/ai/ax-next-ui-s7b-4-before` from `git merge-base HEAD origin/main`.
  - Build both with `build.sh`. Serve before on :5297 and after on :5298 with `AX_BACKEND_URL=http://localhost:19098`. If a port is taken, pick another one and write it down.
  - Log in as the bootstrap admin, owner of Default Agent `agt_l4Zng-wsTGj9BD9kZeCqKw`:
    - mint the session row `sess_s7b_4_walk_<hex>`, with S7b-2's `cookie()` (`~/ax-ui-eval/s7b-before-after/s7b-2/probe.mjs`), following `reference_headless_authed_chat_kind.md`;
    - write down the row id.
  - Don't wait for `networkidle`. Capture light and dark, at 1440 and 390.
- [ ] **Step 2: Write `fx4.mjs`, a stateful grants fixture.**
  - **The `GET /api/workspace/grants` rewrite** appends the fixture's open grants to the real list. Each fixture grant is `{ conversationId: <the agent's current conversation>, agentId: 'agt_l4Zng-wsTGj9BD9kZeCqKw', request }`.
  - **When a grant is answered, the fixture drops it.** For a stubbed 200 it does so itself. For host "Not now" and for "Got it", which make no request, the script drops it.
  - **Requests.** Copy their shapes from `GrantRow.test.tsx`'s fixtures.
    - The host request: `{ kind: 'host', host: HOST120, sessionId: 'sess-walk-s7b4' }`, where `HOST120 = 'h'.repeat(116) + '.dev'`.
    - The skill request is Task 1's `fullSkillReq`, with:
      - a `HOST120` reach host;
      - a 120-character `account`;
      - the description `${HOSTILE} ${TOK120}`.
  - **Stubs, each switchable per step:**
    - allow-host answers `{added:true}`, `{added:true, kept:true}`, 500, or a reply delayed 1.5 s;
    - permission-decision answers 200 or 500;
    - decline answers `{declined:true}` or 503;
    - the credential write answers 200 or 500.
  - **Record every stubbed request body** (W5 needs them).
- [ ] **Step 3: Walk each state in both builds.** Check the S7b plan's base checklist (`:243-256`) plus these lines.
  - **W1. The host grant in the thread, and in Today, at 1440 and 390.**
    - the text order;
    - the Tab order: "Just this once", then "Always for this agent", then "Not now";
    - the whole `HOST120` shows, with no ellipsis;
    - nothing scrolls sideways: `document.documentElement.scrollWidth === innerWidth`, and the grants box's `scrollWidth <= clientWidth`;
    - the `[title]` elements in the row: before, the badge (holding the host); after, none.
  - **W2. Host answers.**
    - "Just this once" toasts; the row goes, and focus lands on the region.
    - Re-inject the grant. "Always for this agent" toasts, and focus lands on the region.
    - "Not now" sends nothing, and focus lands on the region.
    - In Today, the same answers land on "Your queue".
    - With the delayed stub, all three buttons are disabled, and the first reads "Allowing…". It does after "Always…" too.
  - **W3. Host failure, then retry.**
    - A 500 shows the danger box, with the server-error sentence and no "500" or route. Focus is on the box, and there's one alert.
    - A retry that gets 500 again: focus is on the new box, never `<body>`.
    - A retry that gets 200: focus is on the region.
  - **W4. The skill grant with every part, at 1440 and 390.**
    - the text order;
    - the key field's `type`, `autocomplete`, `spellcheck` and password-manager attributes, and its description;
    - Connect is disabled, with `SLOT_HINT`, until a key is typed; `'   '` keeps it disabled;
    - no `[title]` after;
    - no sideways scroll;
    - `left-pad` is never shown.
  - **W5. Connect, then stalled.**
    - Stub the credential write and the decision to 200. The resume's `POST /api/chat/messages` is blocked, which is expected. `GRANT_NOT_RESUMED` takes focus.
    - The credential stub got the key (base64), and the decision body holds neither form of it.
    - "Got it" lands on the region.
  - **W6. Skill failure, and "Not now".**
    - A decision 500, then a credential 500 (no decision POST follows it): each puts focus on the box.
    - Decline 200 lands on the region.
    - Decline 503 puts focus on the box.
  - **W7. The composer footer.**
    - Hold the composer by injecting an open decision, with S7b-3's decisions rewrite. The hold line and the polite status both say "Your agent is waiting for your approval."
    - Attach two files with 120-character names: stub the upload POST, or let the guard block it, since a failed chip still counts.
      - The chips wrap at 390.
      - With no text typed, the hold line and the status say the attachment sentence.
    - Rewrite the agent detail GET so that `memory.factsVisibility` is `'team'`.
      - The memory note shows under the field.
      - The field's `aria-describedby` names it.
  - **W8. The read-only Slack note.** Rewrite the detail GET to `origin: 'slack'` first.
    - The note and "New chat" show.
    - Then add `liveReqId: 'walk-live'` and hold `GET /api/chat/stream/walk-live` open. Stop appears, followed by New chat.
    - Tab to Stop and press Enter, with `POST /api/chat/conversations/<id>/interrupt` stubbed to `{interrupted:true}`.
      - After: Stop stays focused and named "Stop", with `aria-busy`. Before: "Stopping", disabled.
      - The note's status says "Stopping.".
    - Press Enter again: still one interrupt POST.
    - After the 8 s fallback (`STOP_FALLBACK_MS`), Stop is gone and focus is on New chat.
    - New chat opens a composer.
  - **W9. Transcript rows.** The agent detail GET carries the thread the server built (`buildThread`, `server/routes-workspace.ts:4234`). Rewrite it to add three rows:
    - an error row whose detail is `${HOSTILE}\n${TOK120}`: our words and the detail sit on separate lines, literal, wrapping at 390;
    - a stopped row: a note, with no alert;
    - a fold row: its words sit between the rules.

    Nothing in the running app produces a fold row. If the client's read drops an injected row, mark that line "not exercised", and cite its unit test from Task 2.

    Then make the decisions GET return 401. The notice says `DECISION_SESSION_EXPIRED`, with a "Sign in" button. Don't click it: it leaves for Google.
  - **W10. Hostile text.**
    - Every grant string field carries the Review Focus 2 strings, and each shows literally.
    - The grants box contains no `img`, `script`, `[src]` or `[style]`.
    - No attribute in the box holds those strings.
- [ ] **Step 4: Write the report.**
  - Give each surface a table of behaviour, verdict (same, look-only, better or lost) and evidence.
  - Fix any "lost" finding in its own commit, with a test, and walk that surface again.
  - **Expected look-only:**
    - package buttons;
    - outline rings;
    - hosts as monospace lines instead of pills;
    - the grants box: at most `min(40vh, 320px)` tall (was 50vh), no 720px cap and no scrollbar gutter;
    - the 8px body inset;
    - the footer's spacing;
    - text sizes;
    - the note's buttons;
    - the fold label may wrap.
  - **Expected better:**
    - no `title` on grant rows, and hosts and the account show whole;
    - the note's Stop keeps its focus and its name.
- [ ] **Step 5: Clean up.**
  - Delete the minted session row: `psq "DELETE FROM auth_better_v1_sessions WHERE id='<id>'"`.
  - Kill only your own PIDs, and check that nothing still listens on 5297, 5298 or 19098.
  - Remove the "before" worktree with `git worktree remove`.
  - Nothing to undo on the server: no grant answer left the browser. `blockedWrites` proves it.

### Task 11: Docs, stale lines, gate and PR [tier: mechanical]

**Files:** all modify.

- **The roadmap's S7b row** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:54`):
  - Where: after "**S7b-3 merged** (#1315 67dc085bb: …)", before " | S7 (S7b-3 after S5b-2a;…". The planning commit already marked S7b-1 to S7b-3 merged, and S5b-2b too.
  - Add: " **S7b-4 built** (no package change; GrantRow, the thread's grants region, Today's "Your queue" region and the conversation footer on package parts and four composites, `ConsentRegion`, `GrantScope`, `ThreadGrants` and `NoteBox`; hosts and the saved account show whole, in no `title`; the read-only note's Stop is busy like the composer's)".
- **The spec** (`docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`):
  - **§5.4 `:235`:**
    - Before: "then GrantRow's, if it needs one (S7b-4)".
    - After: "`ConsentRegion` (the region a resolved grant hands focus back to), `GrantScope`, `ThreadGrants` and `NoteBox` (S7b-4; `GrantRow` and the conversation footer are package parts around them)".
  - **§6.4 item 7 (`:424`):** append "S7b-4 added no package part: GrantRow and the footer moved onto existing ones and four composites."
- **The follow-ups** (`docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`):
  - mark `:189` done in S7b-4: the note's Stop is busy;
  - `:191`: "the grants region and the composer announcers and notes → **done in S7b-4**";
  - mark `:242` and `:246` done in S7b-4: `:246` was re-pinned with `composerAnnouncer()`, with no wrapper;
  - append to `:243`: "GrantRow's body takes `ListRow`'s expandable inset in its `GrantScope` composite (S7b-4); DecisionRow's is still flush."
  - **Add an "S7b-4 follow-ups" section** at the end:
    - Consent buttons on package `busy`: ApprovalCard, DecisionRow and GrantRow move together, with a live region for the progress. Today "Allowing…" shows on "Just this once" whichever host button was pressed.
    - A package inset for `ListRow`'s `below`. Then `GrantScope` drops its padding, and DecisionRow's flush body, which may clip its buttons' outline in Today's flush `Card`, gets the inset.
    - The fold row still uses the shadcn `Separator`, because the package `Divider` can't grow inside a row. A `Divider` label, or S8.
    - The grants box caps at `min(40vh, 320px)`, the composer's height (was 50vh), and lost `scrollbar-gutter: stable`. A preset token, if the walk finds the cap too low.
    - AgentConversation's expired "Sign in" swallows a failed start (TASK-288's rule), where Today's `SignInAgainButton` says so. Share the failure handling once `SignInAgainButton` is on package parts.
    - Any "lost" or "look-only" items from the walk.
- **`DESIGN.md`:** run `grep -n -i "grant\|badge\|note" DESIGN.md`. Change nothing unless a line describes something S7b-4 changed.
- **`CLAUDE.md`:** no change. S7b-4 adds no package component. Check with `grep -n "Announcer" CLAUDE.md`, which shows the S7b-3 line.

- [ ] **Step 1: Make the edits.** Then `grep -rn -E "composer-announcer|grant-not-resumed|grant-packages" docs packages/channel-web/src CLAUDE.md` prints only plan and follow-up history: the S7b plan, the S7b-3 plan, this plan and the follow-ups doc.
- [ ] **Step 2: Rebase check,** then run the pre-PR gate:

  ```bash
  pnpm build
  DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts
  pnpm lint
  pnpm --filter @ax/channel-web exec tsc --build
  node scripts/ui-suppressions-ratchet.mjs origin/main
  ```

  Everything passes. Run the Appendix A census again for the PR body.
- [ ] **Step 3: Open the PR.**
  - **Title:** `(ds) @project-ax/ui S7b-4: grants and the conversation footer — GrantRow, both consent regions, the composer notes and the read-only note on package parts and four composites`.
  - **Body:** the S7b plan's Appendix B (`:856-881`), with:
    - the directive quoted verbatim at the top;
    - "Reviewers: compare function, not look. A look-only difference is at most Minor.";
    - "What ships": the four composites and the moved callers;
    - **the two deliberate behaviour changes:** hosts and the account show as whole text in no `title`, and the read-only note's Stop is busy;
    - both censuses;
    - the security note;
    - the walk's counts;
    - the follow-ups;
    - "Boundary review: none — no hook changes."
- [ ] **Step 4: Watch code scanning.** If the CodeQL rollup fails while every Analyze job is green, a new alert was raised. Look it up with `gh api repos/{owner}/{repo}/code-scanning/alerts?ref=<branch>` and fix the code. Never dismiss the alert.

---

## Appendix A: S7b-4 census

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
}' components/workspace/GrantRow.tsx components/workspace/AgentConversation.tsx components/workspace/TodayView.tsx \
   components/credentials/ConnectorAccessNotice.tsx components/workspace/WorkspaceAttachmentChip.tsx

# Source files still on the shadcn ring for landings: 6 before, 3 after.
grep -rl "RESOLUTION_FOCUS_RING" packages/channel-web/src --include='*.tsx' | grep -v __tests__ | wc -l
# The test ids that go: 17 before, 0 after.
grep -rn -E "composer-announcer|grant-not-resumed|grant-packages" packages/channel-web/src | wc -l
# Source files on the shadcn Button: 80 before, 78 after.
grep -rl "@/components/ui/button'" packages/channel-web/src --include='*.tsx' | grep -v __tests__ | wc -l
```

The baseline on `origin/main` `67dc085bb`, measured while planning, and what's expected after Task 9:

| File | arbitrary / classname / raw, before | after |
|---|---|---|
| GrantRow | 10 / 18 / 19 | clean |
| AgentConversation | 7 / 13 / 15 | clean |
| TodayView | 0 / 1 / 3 | clean |
| ConnectorAccessNotice | 0 / 1 / 1 | 0 / 1 / 1 (not moved) |
| WorkspaceAttachmentChip | clean | clean |
| **TOTAL** | `{"ax-ui/no-classname":373,"ax-ui/no-raw-elements":460,"ax-ui/composites-only-preset":1,"ax-ui/no-arbitrary-values":157}` | `{"ax-ui/no-classname":341,"ax-ui/no-raw-elements":423,"ax-ui/composites-only-preset":1,"ax-ui/no-arbitrary-values":140}` |

## Appendix B: for S7b-5 and later

- **S7b-5** (`Popover` and the remaining collapsibles) touches none of S7b-4's files.
- **The three consent surfaces now share their shapes:**
  - one region composite;
  - landings on `Text` and `Notice`;
  - `disabled={busy}` buttons.

  A move to package `busy` (follow-up) should change all three at once. That keeps rule 8.
- **`ConsentRegion` is generic to AX.** A third consent surface uses it, not a new `div`.
- **`StatusBadge` copies string children into `title`.** Don't use it for a name that comes from a third party or the model. Use `Text`, `role="code"` for hosts and paths.
