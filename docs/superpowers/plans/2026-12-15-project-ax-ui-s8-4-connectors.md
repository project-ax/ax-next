# S8-4: the connectors area on package parts (108 frozen UI-lint violations → 0)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** the nine connector and Slack-settings files in `packages/channel-web` carry no frozen UI-lint violation. Each is rebuilt from package parts first, a package extension only where a caller here needs one, and a composite last. ConnectorDetails' Remove gets its red cue back (the S8-1 follow-up).

**Census** (S8-1 branch `83f3aa8af`, which is `main` once PR #1327 merges). Measured with `eslint` over the nine files and an empty suppressions file (command under Global Constraints):

| File (under `packages/channel-web/src/components/`) | no-classname | no-raw-elements | no-arbitrary-values | total |
|---|---|---|---|---|
| `workspace/ConnectorDetails.tsx` | 15 | 15 | 7 | 37 |
| `workspace/ConnectorsTab.tsx` | 9 | 10 | 5 | 24 |
| `workspace/AddConnector.tsx` | 6 | 9 | 3 | 18 |
| `workspace/AgentConnectors.tsx` | 5 | 5 | 2 | 12 |
| `workspace/AgentSlackBot.tsx` | 3 | 5 | 0 | 8 |
| `workspace/AgentSlackDms.tsx` | 1 | 1 | 0 | 2 |
| `slack/BotTokenReplaceDialog.tsx` | 1 | 3 | 0 | 4 |
| `slack/SlackConfigToken.tsx` | 1 | 0 | 0 | 1 |
| `credentials/ConnectorAccessNotice.tsx` | 1 | 1 | 0 | 2 |
| **total** | **42** | **49** | **17** | **108** |

The totals match `eslint-suppressions.json` exactly. Two raw `<section tabIndex={-1}>` wrappers (`AgentSlackBot.tsx:718`, `AgentSlackDms.tsx:53`) aren't counted: `section` isn't on the configured ban list yet, but it is in the rule's replacement table, and the list widens before S8 ends. They move too (call 10).

**Architecture:**
- The package gains four small things, each landing with its first caller in this PR:
  - `Button tone="danger"`;
  - `EmptyState` `action.ref`;
  - `Switch hideDescription`;
  - `ExternalLink`.
- channel-web gains three composites: `VerdictLegend`, `GrantLinesLanding` and `AccessNoticeScope`.
- Then the nine files move, one task per area, with their tests.
- Then: census, baselines, docs, gate.

**Tech Stack:** React 19, TypeScript (`exactOptionalPropertyTypes` on), `@project-ax/ui` on Radix, the restricted `ax-` Tailwind preset, Vitest + Testing Library (jsdom), Storybook 10 + Playwright + axe in the digest-pinned Docker image.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`:
- §5.3: destructive actions go only through `ConfirmAction`. Call 2 keeps that.
- §5.4: the `Button` row says "No `danger`." Call 2 changes it, and Task 9 edits the row. Anything not on the §5.4 list needs a design-system task (Tasks 1 and 2 are those).

The roadmap's S8 row is `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md:55`.

**User directive (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

---

## Package changes owned by S8-4

For the cross-check against S8-2. S8-2 owns `Text.tsx`, `ToggleGroup.tsx`, `IconButton.tsx`, `Timeline.tsx`, `touch-floor.test.tsx`, the IconButton tests in `button.test.tsx`, and a `TimelineFold` line in `index.ts`. **S8-4 edits none of those.** It also leaves alone `Fieldset`/`FieldsetFrame`, `button.test.tsx`, `props.test-d.ts` and `ssr.test.tsx`: its own tests go in new files.

All paths are under `packages/ui/`.

| Path | Change | Task |
|---|---|---|
| `src/components/Button.tsx` | `tone?: 'danger'` on the button form only, and only with `intent` quiet or secondary (a props union). The link form gets `tone?: never`. | 1 |
| `src/internal/ButtonBase.tsx` | `tone?: 'danger' \| undefined`. `DANGER` becomes a per-intent record (primary unchanged). The comment at `:15` changes. | 1 |
| `src/components/FormActions.tsx` | Comment at `:44` only (it says the public Button has no danger). | 1 |
| `src/components/EmptyState.tsx` | `action.ref?: Ref<HTMLButtonElement> \| undefined`, passed to its `Button`. | 1 |
| `src/components/Switch.tsx` | `SwitchProps` becomes an interface extending `CheckboxProps` with `hideDescription?: boolean \| undefined`. | 1 |
| `src/internal/FieldFrame.tsx` | `hideDescription` in the frame-only half of `FieldFrameProps`. With it, the description renders `hidden` (still the `aria-describedby` target). | 1 |
| `src/components/Button.stories.tsx` | A new `DangerTone` story. | 1 |
| `src/components/ExternalLink.tsx` | **New.** | 2 |
| `src/internal/link.ts` | **New.** `TEXT_LINK`, the one text-link class. | 2 |
| `src/components/Markdown.tsx` | `LINK` comes from `internal/link.ts`. No output change; `FOCUS` stays for `SCROLLS`. | 2 |
| `src/components/ExternalLink.stories.tsx` | **New.** One story, `InASentence`. | 2 |
| `src/index.ts` | **One new line, directly after line 7 (`Markdown`):** `export { ExternalLink, type ExternalLinkProps } from './components/ExternalLink.js';`. Nothing else (S8-2's line is `:49`). | 2 |
| `ui.css` | Regenerated (`pnpm --filter @project-ax/ui gen`). On a rebase conflict, regenerate it; never hand-merge. | 1, 2 |
| `src/__tests__/button-tone.test.tsx` | **New** (Button only; no IconButton). | 1 |
| `src/__tests__/switch-description.test.tsx` | **New.** | 1 |
| `src/__tests__/props-s8-4.test-d.ts` | **New** (type contracts; folded into `props.test-d.ts` at S8-6). | 1, 2 |
| `src/__tests__/external-link.test.tsx` | **New** (includes its server-render check). | 2 |
| `src/__tests__/states.test.tsx` | One `it` in `describe('EmptyState')`. | 1 |
| `src/foundation/__tests__/contrast.test.ts` | One `it` (danger text on every surface). | 1 |
| `stories-test/__screenshots__/` | Four new PNGs: `components-button--danger-tone-{light,dark}.png` and `components-externallink--in-a-sentence-{light,dark}.png`. | 8 |

**New channel-web composites**, listed for the same cross-check. All are under `packages/channel-web/src/composites/`, each with a test in `__tests__/`:
- `VerdictLegend.tsx`;
- `GrantLinesLanding.tsx`;
- `AccessNoticeScope.tsx`.

Their reasons are in call 13.

**Files edited outside the nine:**
- the package files above;
- the three composites;
- these test files: `workspace/__tests__/ConnectorDetails.test.tsx`, `ConnectorsTab.test.tsx`, `AddConnector.test.tsx`, `AgentConnectors.test.tsx`, `AgentConnectors.setup.test.tsx`, `AgentSlackBot.test.tsx`, `AgentSlack.test.tsx`, and `credentials/__tests__/ConnectorAccessNotice.test.tsx`;
- `eslint-suppressions.json` (pruned);
- the docs in Task 9.

**Not edited:**
- `workspace/bits.tsx` (S8-3);
- `settings/*` and `admin/*` (S8-5; their tests only run);
- `AgentSettings.tsx`, `AgentSlack.tsx`, `GrantRow.tsx`, and the test files of out-of-scope surfaces.

---

## Calls this plan makes (the spec leaves them to the plan)

1. **Spacing and words.**
   - Muted secondary lines (`text-[11.5px]`/`[12px]`/`[12.5px]`/`[13px]` + `text-muted-foreground`) become `Text role="meta"`. A smaller caption stays `Text role="caption"`.
   - `mt-*`/`mb-*` wrappers go: the parent `Stack`, `Section` (its body is a `Stack gap="md"`) or `Fieldset` spaces its children.
   - Gaps map as in S2B-1: `gap-0.5/1/1.5` → `xs`, `gap-2` → `sm`, `gap-3` → `md`, `gap-4/5` → `lg`.
   - Arbitrary sizes and `max-w-[65ch]` are dropped (look only).

2. **`Button tone="danger"`** (S8-1 follow-up).
   - **Use:** a button whose press *starts* a removal: ConnectorDetails' Remove, which opens the parent's `ConfirmAction`. The removal itself still asks through `ConfirmAction` (§5.3).
   - **Types:** quiet or secondary only. The props union refuses `intent="primary"` with it: the solid red button stays the confirm's (`ConfirmAction` and `FormActions` reach it through `ButtonBase`). The link form refuses `tone`.
   - **Look:** red words, a soft red hover, and the red icon through `currentColor`.
   - **Contrast:** danger text is at least 4.65:1 on every surface, light and dark, and 4.72:1 on the soft hover fill. Task 1 pins both.
   - **Not added:** a tone on `IconButton` (no caller, and S8-2 owns it); a tone on ConfirmAction's own trigger. No other button in the nine files removes something.

3. **Headings come from context.**
   - A raw `h3`/`h4`/`h5` becomes a `Section` title, or `Heading` where there's no region. The outline stays what it is today:
     - in AgentSettings' `Section` (h2): "Linear" h3 › "What Quill may do" h4 › "Looks things up" h5;
     - "Access you approved" is h4;
     - "Add a connector" h3 › "Available" h4;
     - each Slack card title is h3.
   - Test files that render a surface outside AgentSettings wrap it in a package `Section`, as `AgentRail.test.tsx:975` does. Only the two Slack test files pin levels.

4. **Status words are `StatusBadge`s.** ConnectorDetails' connection line and setup line use the package status part:
   - `success` for connected;
   - `neutral` for "can't check" and for not set up yet (TASK-795: muted, nothing broken);
   - `danger` otherwise.
   
   The red words of an error stay red (the badge's danger tone). The children are one string of our own copy, which `StatusBadge` also puts in `title`. No provider text goes into an attribute.

5. **A connector row's health icon becomes a decorative `StatusMark`**: `danger` for an error, `neutral` for not set up.
   - The no-op `<button>` with its tooltip goes. Its name was the row's own description (`statusLine` is the same `healthReason`). That description is read with the row's title button (ListRow's `aria-describedby`), so the reason stays reachable by keyboard and screen reader without a second Tab stop that does nothing.
   - The tests that pinned the button move to the description and the mark's `data-tone` (a public attribute).

6. **Signed-in line:** `Text role="meta" wrap="words"`. The provider's account stays a text node inside `<bdi>`. It wraps instead of truncating, so the `title` copy of the untrusted account goes (one less untrusted string in an attribute).

7. **Live words: a visible `Text` plus the existing package `Announcer`**, mounted empty with its surface; its words change.
   - Sites: "Cancelling…" (`AgentSlackBot.tsx:206`), AddConnector's empty search (`:335`), and "Waiting for sign-in" (`:510`).
   - The old regions mounted with their words, which screen readers drop.
   - **Chosen per the controller: what the package exports today.** S8-2's `Text live` is a follow-up ("adopt when S8-2 lands"), not a dependency.
   - Cost until then: in browse mode, a screen reader reads the words twice (the Announcer and the visible line).

8. **`EmptyState` `action.ref`.** AgentConnectors parks focus on the empty state's Add after the last removal through a ref: `focusAfterRemoval(() => addButton.current, () => emptyAddButton.current)`. This retires the `data-return-focus-empty` wrapper `<div>` (S8-1 call 4: selectors become refs).

9. **`Switch hideDescription`.** ConnectorsTab's ability rows keep TASK-768:
   - the sentence describes the switch through `aria-describedby`;
   - it is never drawn, and not read as a stray line in browse mode (`hidden`).
   
   The package now does what the raw `<span hidden>` did. Only `Switch` gets it: the text fields spread native props, so a shared prop could leak.

10. **Notices are their own focus landings.** The raw `<section ref tabIndex={-1}>` around the saved-token notice (AgentSlackBot) and the DMs-switched notice (AgentSlackDms) becomes `<Notice tone="success" tabIndex={-1} ref={…}>`, with the ref typed `HTMLDivElement`. `Notice` already takes both, and draws the landing ring the comment promises.

11. **Slack token steps are `Markdown`** from module constants:
    - `SELF_TOKEN_STEPS` in `AgentSlackBot.tsx`;
    - `REPLACE_TOKEN_STEPS` in `BotTokenReplaceDialog.tsx`.
    
    Both are built with the newly exported `SLACK_APPS_URL`. A numbered list with bold words and one link is what Markdown renders, with its URL policy and new-tab links. **Never interpolate a name or a server value into them** (a review focus).

12. **`ExternalLink`** (package) replaces `SlackAppsLink`'s raw `<a className>`. `SlackAppsLink` keeps its name and all six callers (four in `admin/`, untouched).
    - **Contract:**
      - only an absolute `http:`/`https:` URL becomes a link;
      - what renders is the **parsed** URL (`new URL(href).href`), so the check and the browser read the same string;
      - `target="_blank"` and `rel="noopener noreferrer"`, as Markdown's links;
      - the words are one string, in a `<bdi>`, because S8-5's caller passes a bot name;
      - anything else renders the words with no link.
    - **Look:** Markdown's link class, shared through `internal/link.ts`.
    - **Security-checklist required** (Task 2).

13. **Three composites, each wrapped on the page in `CustomSection`:**
    - **`VerdictLegend`** (`{label, items: {value, label, Icon}[]}` → a named `<ul role="list">` of icon + word on one wrapping line). No package part is a compact key to an icon-only control's icons: `List` draws rows. S8-5's `ConnectorToolPermissions` has the same legend and reuses it.
    - **`GrantLinesLanding`** (`{children}` → `<div tabIndex={-1} data-return-focus="grant-lines">` with ConsentRegion's outline-ring classes). `GrantLine` (`bits.tsx:408`, S8-3's) hands focus back after a revoke with `focusAfterRemoval('[data-return-focus="grant-lines"]')`, and no package part carries a data attribute. It retires when S8-3 lands GrantLine's focus by ref or on `ConsentRegion`.
    - **`AccessNoticeScope`** (`{children}` → `<div data-testid="connector-access-notice">`). Eight test files find the access disclosure by that id, and five of them are outside S8-4. No package part carries a test id (the DecisionScope precedent).
    
    Rejected:
    - a raw `<section>` (a dodge: it joins the ban list);
    - re-pinning the 13 test-id sites;
    - a padding-only inset (S7b-3's ruling);
    - a "keep mounted" wrapper (call 15).

14. **AddConnector's team consent is one `Notice`.** Its `action` is Continue and its `onDismiss` backs out (an X named "Dismiss"); this replaces a Notice plus a Cancel/Continue row.
    - The buttons sit inside the Notice's padding, so a focus ring isn't clipped at the flush card's edge (S7b-4's reason for GrantScope), and no inset composite is needed.
    - Look and copy change: Continue is the Notice's secondary action, and Cancel becomes Dismiss. A new test pins the back-out.

15. **AddConnector's list and empty result share one `Card flush`.** The `List` renders whenever anything is available. Its rows stay mounted when a search hides them (each owns an in-flight sign-in; `AvailableRow` returns null). The `EmptyState` sits in the same card when nothing shows.
    - This replaces `<div hidden>` around the card.
    - Cost: while a search hides every row, the card holds an empty `<ul>` (recorded as a follow-up).
    - The "Available" count gets a space: `Available 4`, so its accessible name isn't `Available4`.

16. **The details footer** becomes a `Divider` and an `Inline justify="end"` holding Remove.
    - The `connector-details-footer` test id goes: tests find Remove by role in the region "Linear".
    - The sticky/offset class assertions are look-only and are deleted (named in the PR body).

17. **Slack cards: `<Card>` wrapping a package `Section`** (title, `description`, `action={menu}`, body) replaces SlackCard's hand-built header (`Inline` + raw `h3` + `Stack`). `Card` loses `label`, so the region is named once, by the heading.

18. **Test policy** (S2B-1, S8-1):
    - Behaviour assertions are kept, with selectors adapted.
    - Look-only assertions (a size, colour or position class) are deleted, and each is named in the PR body.
    - A test titled "muted" re-pins to `ax-text-fg-muted`.
    - A behaviour that moved gets a new test: Remove's danger tone (Bug Fix Policy for S8-1's lost cue), the consent's Dismiss, the grant-lines landing, and TASK-768's not-drawn sentence.

19. **Story baselines are generated once, in Task 8,** after every new story exists.

---

## Global Constraints

**Preflight (before Task 1):**
- The worktree is on `origin/main` with S8-1 merged. Check: `test ! -d packages/channel-web/src/components/ui && grep -q ButtonLinkProps packages/ui/src/components/Button.tsx`. If it fails, stop: S8-4 assumes S8-1's package Button, ToggleGroup and Divider.
- Re-run the census command below. Expected: 108 (42/49/17). Line numbers in this plan are from `83f3aa8af`; if `main` moved, use the census output.

**Census command.** Use it after each area task and in Task 8. Put an empty suppressions file in the scratchpad first: `echo '{}' > "$SCRATCH/empty-supp.json"`. Then:

```bash
W=packages/channel-web/src/components
pnpm exec eslint --suppressions-location "$SCRATCH/empty-supp.json" -f json \
  $W/workspace/ConnectorDetails.tsx $W/workspace/ConnectorsTab.tsx $W/workspace/AddConnector.tsx \
  $W/workspace/AgentConnectors.tsx $W/workspace/AgentSlackBot.tsx $W/workspace/AgentSlackDms.tsx \
  $W/slack/BotTokenReplaceDialog.tsx $W/slack/SlackConfigToken.tsx $W/credentials/ConnectorAccessNotice.tsx \
  | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const c={};for(const f of JSON.parse(s))for(const m of f.messages)c[m.ruleId]=(c[m.ruleId]||0)+1;console.log(JSON.stringify(c),Object.values(c).reduce((a,b)=>a+b,0))})'
```

**Rules:**
- **Never add suppressions.** Never run `pnpm lint:ui:suppress`.
- After removing violations, run `pnpm lint:ui:prune` and stage `eslint-suppressions.json` (never hand-merge it). Totals only fall (`scripts/ui-suppressions-ratchet.mjs`).
- In channel-web: no `style` prop, no arbitrary Tailwind values, no `className` on raw elements, and no new raw `section`/`button`. Package internals and composites use the `ax-` preset only.
- Only the files listed above. Never `workspace/bits.tsx`. Never the S8-2 package files (`Text.tsx`, `ToggleGroup.tsx`, `IconButton.tsx`, `Timeline.tsx`, `Fieldset`), `button.test.tsx`, `props.test-d.ts` or `ssr.test.tsx`.
- **No untrusted text in an attribute.** Account names, Slack handles and bot names stay text nodes. `aria-label`s, `title`s and `Markdown` sources are our own words.
- Every existing behaviour test stays green (call 18). `tsc -b` (channel-web includes its tests) and `pnpm lint` are clean at the end of each task.
- **Package edits:**
  - Need the gitignored marker: `touch .ax-ds-task && git check-ignore .ax-ds-task` prints the path.
  - After a package edit, run `pnpm --filter @project-ax/ui gen` (ui.css) and `pnpm --filter @project-ax/ui run build`: channel-web tests consume the built dist.
- **Commit trailer on every commit:**
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
  `Claude-Session: https://claude.ai/code/session_01EQRs7YDj3dHzHhA8jhhgFa`
- Never run kubectl. Never edit the root `.claude/memory/*.md` archives; write shards only. No `Memory-Rewrite` trailer. Never push.

## Review Focus

1. **Remove keeps its red cue and still asks first.**
   - `tone="danger"` is only on ConnectorDetails' Remove.
   - The types refuse primary + danger and a link + danger.
   - ConfirmAction's confirm and FormActions' danger submit look exactly as before (`confirm-action.test.tsx:286` unchanged).
   
   Tasks 1 and 4.
2. **ExternalLink.**
   - Only an absolute http(s) URL becomes a link, and the rendered `href` is the parsed one.
   - `javascript:`, `data:`, relative and protocol-relative URLs, and a leading space all render the words alone.
   - New tab with `rel="noopener noreferrer"`; the words are a text node.
   
   Task 2.
3. **Markdown sources are constants.** `SELF_TOKEN_STEPS` and `REPLACE_TOKEN_STEPS` interpolate only `SLACK_APPS_URL`. Task 7.
4. **Live words are still announced.**
   - "Cancelling…", AddConnector's empty search and "Waiting for sign-in to {connector}" sit in `Announcer`s that mount empty with their surface.
   - The old `role="status"` tests now find the Announcer.
   
   Tasks 6 and 7.
5. **Focus after removal still lands.**
   - Removing the last connector focuses the empty state's Add (`AgentConnectors.test.tsx:512`, unchanged).
   - A revoke's selector `[data-return-focus="grant-lines"]` still finds a focusable box, in ConnectorDetails and in ConnectorsTab.
   
   Tasks 4 and 5.
6. **Heading outline unchanged** (call 3). Task 4 pins "Linear" h3 and "What Quill may do" h4; Task 7 pins the Slack card titles at h3.
7. **TASK-768:** an ability's sentence is the switch's accessible description, the node is `hidden`, and an off "Read web pages" has no description at all (TASK-769). Tasks 1 and 5.
8. **The row's health reason is reachable without the old icon button.** It is the title button's accessible description, and the mark's tone still separates an error from "not set up". Task 5.
9. **Untrusted text stays text:** the hostile-account test (`ConnectorDetails.test.tsx:725`) stays green. Task 4.
10. **No behaviour assertion was deleted.** Each look-only deletion is named in the PR body.

---

### Task 1: package — `Button tone="danger"`, `EmptyState` `action.ref`, `Switch hideDescription` [tier: integration]

**Files:**
- Modify (under `packages/ui/`):
  - `src/components/Button.tsx`, `src/internal/ButtonBase.tsx`;
  - `src/components/FormActions.tsx` (the `:44` comment only);
  - `src/components/EmptyState.tsx`, `src/components/Switch.tsx`, `src/internal/FieldFrame.tsx`;
  - `src/components/Button.stories.tsx`.
- Create: `src/__tests__/button-tone.test.tsx`, `src/__tests__/switch-description.test.tsx`, `src/__tests__/props-s8-4.test-d.ts`.
- Modify tests: `src/__tests__/states.test.tsx` (inside `describe('EmptyState')`) and `src/foundation/__tests__/contrast.test.ts`.
- Regenerate: `ui.css`.

**Interfaces (Produces):**

```ts
// Button.tsx: today's ButtonActionProps without `intent`, then the tone union. ButtonProps stays the exported union.
interface ButtonActionBase extends Omit<ButtonCommonProps, 'intent'> {
  type?: 'button' | 'submit' | 'reset'; onClick?: (e: MouseEvent<HTMLButtonElement>) => void; form?: string;
  ref?: Ref<HTMLButtonElement>; href?: never; onNavigate?: never; download?: never;
}
/** `tone="danger"`: red words for a button that starts a removal. The removal still asks through ConfirmAction, whose
 *  confirm is the one solid danger button, so a danger tone is quiet or secondary only. */
export type ButtonActionProps = ButtonActionBase &
  ({ intent?: ButtonIntent; tone?: undefined } | { intent?: 'secondary' | 'quiet'; tone: 'danger' });
export interface ButtonLinkProps extends ButtonCommonProps { /* as today */ tone?: never }

// ButtonBase.tsx
tone?: 'danger' | undefined;
// Danger: primary is the solid look (ConfirmAction's confirm, FormActions' danger submit); quiet and secondary are the
// public Button's tone: red words, a soft red hover.
const DANGER: Record<ButtonBaseIntent, string> = {
  primary: 'ax-border-transparent ax-bg-status-danger ax-text-status-danger-fg hover:ax-bg-status-danger-hover',
  secondary: 'ax-border-line-border ax-bg-surface-raised ax-text-status-danger hover:ax-bg-status-danger-soft',
  quiet: 'ax-border-transparent ax-bg-transparent ax-text-status-danger hover:ax-bg-status-danger-soft',
};
// className: tone === 'danger' ? DANGER[intent] : INTENT[intent]

// EmptyState.tsx
action?: { label: string; onClick: () => void; /** Reaches the button, for focus that must land on it. */ ref?: Ref<HTMLButtonElement> | undefined };
// <Button intent="secondary" onClick={action.onClick} {...(action.ref !== undefined ? { ref: action.ref } : {})}>

// Switch.tsx
export interface SwitchProps extends CheckboxProps {
  /** The description describes the switch (aria-describedby) but is not drawn, and a screen reader in browse mode
   *  doesn't meet it as a stray line: for a row that already shows a short hint (TASK-768). */
  hideDescription?: boolean | undefined;
}
// FieldFrame.tsx: frame-only prop. With it, the description is
// <span id={descriptionId} hidden><bdi className={TEXT}>{description}</bdi></span> instead of the caption.
```

- [ ] **Step 0:** `touch .ax-ds-task && git check-ignore .ax-ds-task`. Expected: the path is printed.
- [ ] **Step 1: Failing tests.**
  - `button-tone.test.tsx` (`// @vitest-environment jsdom`):
    - `tone="danger"` quiet: the class has `ax-text-status-danger` and `hover:ax-bg-status-danger-soft`, and neither `ax-bg-status-danger` (no solid fill) nor `ax-text-fg`;
    - secondary + danger: `ax-border-line-border ax-bg-surface-raised ax-text-status-danger`;
    - disabled danger: native `disabled` and `ax-opacity-50`;
    - no tone: no `status-danger` class for any intent.
  - `switch-description.test.tsx`:
    - with `description` and `hideDescription`, the switch's accessible description is the words, the `aria-describedby` target exists and is `hidden` (`not.toBeVisible()`), and the words aren't visible;
    - without `hideDescription`, the description is visible (today);
    - `hideDescription` without a description adds no `aria-describedby`.
  - `states.test.tsx`: `action.ref reaches the button` (`createRef`, then compare with `getByRole('button', { name: 'Create' })`).
  - `contrast.test.ts`, a new `it('Button tone="danger" text')`:
    - `status.danger[t].base` on every `bg[t][surface]` ≥ 4.5;
    - and on `status.danger[t].soft` ≥ 4.5.
  - `props-s8-4.test-d.ts` (header comment: "S8-4's prop contracts, apart from props.test-d.ts while S8-2 edits it; fold in at S8-6"), with `P<T>` as in `props.test-d.ts`:
    - allowed: `{ children: 'Remove', tone: 'danger' }` and the same with `intent: 'quiet'`;
    - `@ts-expect-error` on `tone: 'danger', intent: 'primary'`, on `href: '/x', tone: 'danger'`, and on `tone: 'warning'`;
    - allowed: `EmptyState` `action: { label, onClick, ref: createRef<HTMLButtonElement>() }`;
    - allowed: `Switch` `hideDescription: true`.
  
  Run `pnpm --filter @project-ax/ui test`. Expected: the new runtime tests FAIL, and the typecheck flags the new type cases.
- [ ] **Step 2:** Implement the interfaces. Rewrite the `ButtonBase.tsx:15` comment to say what `tone` is now. Rewrite the `FormActions.tsx:44` comment to: "ButtonBase, not Button: the public Button's danger tone is for quiet and secondary buttons; a danger submit is the solid look ConfirmAction's confirm uses."
- [ ] **Step 3:** Add the `DangerTone` story to `Button.stories.tsx` (import `Trash2`): an `Inline gap="md"` holding three buttons, all `tone="danger"` with `icon={Trash2}`:
  - `intent="quiet" size="sm"`;
  - `intent="secondary" size="sm"`;
  - `intent="quiet" disabled`.
- [ ] **Step 4:** Run `pnpm --filter @project-ax/ui gen`, `pnpm --filter @project-ax/ui test` and `pnpm --filter @project-ax/ui run build`, then `pnpm lint`.
  - Expected: PASS.
  - `git diff packages/ui/ui.css` only adds rules (the soft-red hover).
  - `confirm-action.test.tsx` and `button.test.tsx` pass untouched.
- [ ] **Step 5:** Commit: `(ds) S8-4: Button tone="danger", EmptyState action.ref, Switch hideDescription`.

### Task 2: package — `ExternalLink` [tier: sensitive]

**Security-checklist required:** a URL from a caller (S8-5 passes one built from server data), the new-tab opener, and words that may be a person-written name.

**Files:**
- Create (under `packages/ui/`):
  - `src/components/ExternalLink.tsx`, `src/internal/link.ts`;
  - `src/components/ExternalLink.stories.tsx`, `src/__tests__/external-link.test.tsx`.
- Modify: `src/components/Markdown.tsx`; `src/index.ts` (the one line after `:7`); `src/__tests__/props-s8-4.test-d.ts` (append).
- Regenerate: `ui.css`. No diff is expected: the classes are Markdown's.

**Interfaces (Produces):**

```ts
// internal/link.ts
// The one look of a text link: Markdown's links and ExternalLink.
export const TEXT_LINK =
  'ax-text-fg-link ax-underline ax-underline-offset-2 focus-visible:ax-outline focus-visible:ax-outline-2 focus-visible:ax-outline-offset-2 focus-visible:ax-outline-line-ring';

// components/ExternalLink.tsx
export interface ExternalLinkProps {
  /** Another site. Only an absolute http: or https: URL becomes a link; anything else shows the words without one. */
  href: string;
  /** The words: one string, a text node in a <bdi> (a caller may pass a person-written name). */
  children: string;
}
export function ExternalLink({ href, children }: ExternalLinkProps): JSX.Element;
// const site = toSite(href): new URL(href) in try/catch; null unless protocol is 'http:' or 'https:'.
// site === null  -> <bdi>{children}</bdi>
// otherwise      -> <a href={site.href} target="_blank" rel="noopener noreferrer" className={TEXT_LINK}><bdi>{children}</bdi></a>
```

- [ ] **Step 1: Failing tests** in `external-link.test.tsx` (jsdom):
  - an https URL: the link is named by the words, with `href` exact, `target="_blank"` and `rel="noopener noreferrer"`;
  - `HTTPS://API.SLACK.COM/apps` renders `href="https://api.slack.com/apps"` (the parsed URL);
  - `it.each` refuses a link and shows the words for:
    - `javascript:alert(1)` and `JaVaScRiPt:alert(1)`;
    - `data:text/html,x`;
    - `/relative` and `//evil.example`;
    - `mailto:a@b.c`;
    - `' javascript:alert(1)'`;
    - `''`;
  - `<img src=x onerror=alert(1)>` as the words: no `img` element, and the text is shown;
  - the link's `className` equals the one on the anchor that `<Markdown text="[x](https://example.com)" />` renders;
  - `renderToString(...)` has no `style=`.
  
  In `props-s8-4.test-d.ts`: `@ts-expect-error` on an element child, on `className` and on a missing `href`.
  
  Run: FAIL.
- [ ] **Step 2:** Implement `link.ts` and `ExternalLink.tsx`. In `Markdown.tsx`, replace the `LINK` definition with `TEXT_LINK` from `internal/link.ts` (keep `FOCUS` for `SCROLLS`). Add the `index.ts` line.
- [ ] **Step 3:** Add `ExternalLink.stories.tsx` (`title: 'Components/ExternalLink'`). Story `InASentence`: `<Text>Open <ExternalLink href="https://api.slack.com/apps">Slack's app settings</ExternalLink> and generate a token.</Text>`.
- [ ] **Step 4:** Run `pnpm --filter @project-ax/ui gen`, then `test` and `run build`, then `pnpm lint`.
  - Expected: PASS.
  - `markdown*.test.tsx` pass untouched (Markdown's output is byte-identical).
- [ ] **Step 5:** Invoke the `security-checklist` skill: three threat models, every item answered. Write the note to `~/ax-ui-eval/s8-4/security-note.md`; Task 10 folds it into the PR body. Its prompt-injection section also covers:
  - Task 7's constant Markdown sources;
  - Task 4's untrusted account line.
- [ ] **Step 6:** Commit: `(ds) S8-4: ExternalLink — one inline link to another site, with Markdown's link look`.

### Task 3: channel-web composites — `VerdictLegend`, `GrantLinesLanding`, `AccessNoticeScope` [tier: mechanical]

**Files:**
- Create: `packages/channel-web/src/composites/VerdictLegend.tsx`, `GrantLinesLanding.tsx`, `AccessNoticeScope.tsx`.
- Create tests: `packages/channel-web/src/composites/__tests__/VerdictLegend.test.tsx`, `GrantLinesLanding.test.tsx`, `AccessNoticeScope.test.tsx`.

The pattern to copy is `DecisionScope.tsx` and `ConsentRegion.tsx` with its test. Each is a `defineComposite` object literal:
- `name` equals the export name;
- `purpose` is a plain string;
- named exports only;
- `ax-` classes only.

**Interfaces (Produces):**

```tsx
// VerdictLegend: the key to an icon-only choice control.
export interface VerdictLegendProps { label: string; items: readonly { value: string; label: string; Icon: LucideIcon }[] }
// <ul role="list" aria-label={label} className="ax-m-none ax-p-none ax-list-none ax-flex ax-flex-wrap ax-gap-x-md ax-gap-y-xs">
//   <li key={value} className="ax-inline-flex ax-items-center ax-gap-xs ax-font-sans ax-text-meta ax-text-fg-muted">
//     <Icon aria-hidden="true" className="ax-h-md ax-w-md ax-shrink-0" />{label}</li></ul>
// purpose: 'The key to an icon-only choice control: a short named list of each icon and its word, on one wrapping line.'

// GrantLinesLanding: where focus lands after a grant line is revoked.
export interface GrantLinesLandingProps { children: ReactNode }
// <div tabIndex={-1} data-return-focus="grant-lines" className={/* ConsentRegion's outline-ring classes */}>{children}</div>
// purpose: 'Where focus lands after a grant line is revoked: the box around the grant lines that GrantLine finds by its
//           data-return-focus mark. It draws only the focus ring.'

// AccessNoticeScope: the access disclosure's test handle.
export interface AccessNoticeScopeProps { children: ReactNode }
// <div data-testid="connector-access-notice">{children}</div>
// purpose: 'The box around the connector access disclosure, drawing nothing: tests on every surface that shows it find it by its test id.'
```

- [ ] **Step 1: Failing tests:**
  - `VerdictLegend`: a list named by `label`; one item per entry, in order; `textContent` is the words joined (`AllowAsk firstDeny` with the three verdict fixtures); every svg is `aria-hidden="true"`.
  - `GrantLinesLanding`:
    - `tabindex="-1"`, `data-return-focus="grant-lines"`, and the outline-ring classes (`ConsentRegion.test.tsx`'s `OUTLINE_RING`);
    - no role;
    - `document.querySelector('[data-return-focus="grant-lines"]').focus()` makes it the active element.
  - `AccessNoticeScope`: `getByTestId('connector-access-notice')` contains its child and has no class.
  
  Run `pnpm --filter @ax/channel-web exec vitest run src/composites/__tests__`. Expected: FAIL.
- [ ] **Step 2:** Implement the three composites.
- [ ] **Step 3:** Run the composite tests, `pnpm --filter @ax/channel-web exec tsc -b` and `pnpm lint` (`define-composite`, `composites-only-preset`). Expected: PASS. Tasks 4–6 wire every composite in this PR, so none is half-wired.
- [ ] **Step 4:** Commit: `feat(channel-web): S8-4 composites — VerdictLegend, GrantLinesLanding, AccessNoticeScope`.

### Task 4: `ConnectorDetails.tsx` (37 → 0) [tier: integration]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/ConnectorDetails.tsx`.
- Tests: `workspace/__tests__/ConnectorDetails.test.tsx`, and `workspace/__tests__/AgentConnectors.setup.test.tsx`, but only the details-view SetupLine test at `:303-310`.

**Interfaces:** consumes `Button tone` (Task 1), `VerdictLegend` and `GrantLinesLanding` (Task 3), and the package `Section`, `StatusBadge`, `Divider`, `Text`, `CustomSection`.

**Target shape:**
- **Main render** (`:186-252`). Keep `<Stack gap="sm">` with the back `Inline`, then `<Section title={row.name} action={menu}>`. Its children, directly (the `Stack gap="none"` and the `mt-*` divs go):
  1. the status lines: `SetupLine`, or `<Stack gap="xs"><ConnectionLine/><SignedInLine/></Stack>`;
  2. `{unsupported && <ConnectorsUnsupported …/>}`;
  3. `<ToolPermissions …/>`;
  4. the grants: `(grants.length > 0 || grantsFailed) && <Section title="Access you approved">`, holding `<CustomSection reason="GrantLine (workspace/bits.tsx) hands focus back after a revoke by its data-return-focus mark, and no package part carries a data attribute."><GrantLinesLanding><Stack gap="xs">{failed AsyncState}{GrantLines}</Stack></GrantLinesLanding></CustomSection>`;
  5. `{row.removable && <><Divider /><Inline justify="end"><Button intent="quiet" size="sm" icon={Trash2} tone="danger" onClick={onRemove} disabled={busy}>Remove</Button></Inline></>}`.
- **`ConnectionLine`:** `<StatusBadge tone={ok ? 'success' : health === 'ok' && data.status === 'unknown' ? 'neutral' : 'danger'} dot>`. Its children are one string: `${word}${ok && who !== null ? ` · ${who}` : ''}`.
- **`SignedInLine`:** `<Text role="meta" wrap="words">{line}</Text>`, with the `<bdi>` and `<Timestamp>` as today and no `title`. Delete the `text` variable if nothing reads it.
- **`SetupLine`:** `<Inline gap="sm" wrap><StatusBadge tone="neutral" dot>{reason}</StatusBadge>{button}</Inline>`.
- **`ToolList`:** `<Section title={`What ${agentName} may do`} description={count}>`. Its children, directly, so an empty `Stack` never takes a gap:
  1. `<CustomSection reason="No package part is a key to an icon-only control's icons: List draws rows, and this is one short wrapping line."><VerdictLegend label="What each choice means" items={TOOL_VERDICT_OPTIONS} /></CustomSection>`;
  2. `<Text role="meta">{ROUTINES_WAIT_NOTE}</Text>`;
  3. the notices;
  4. `possiblyIncomplete` as `Text role="meta"`;
  5. the two `ToolGroup`s.
- **`ToolGroup`:** `<Section title={label} description={caption}>` around the existing `Card flush` + `List` (h5 by nesting).
- **Imports:** drop `cn`, `CircleCheck` and `CircleAlert` if nothing else uses them.

**Comments to correct (stale lines):**

| Line | Today | Change |
|---|---|---|
| `:7` | "Remove" stays pinned at the bottom while the list scrolls. | Says it sits at the end of the details, after a rule (test `:818` already pins "not sticky"). |
| `:76` | "The list's neutral icon…" | "The list row's neutral mark…" |
| `:306-311` (ConnectionLine doc) | "the same word the list's error icon uses" | Now a status badge; drop "error icon". |
| `:363-366` (SignedInLine doc) | "truncated, whole in `title`" | "a text node only; it wraps". |
| `:497` | "A Notice has no margin of its own…" | Remove: the Section spaces it. |

- [ ] **Step 1: Tests first** (`ConnectorDetails.test.tsx`):
  - `:150-151`: the count moves into the region: `within(screen.getByRole('region', { name: 'What Quill may do' })).getByText('3 tools')`.
  - `:179`: rename the title to "draws the legend, the routines note, and the footer’s Remove" (a stale word).
  - `:188-196`: the region's last button is Remove, and there is still no Edit connector: `within(screen.getByRole('region', { name: 'Linear' })).getAllByRole('button').at(-1)` has text `Remove`.
  - `:239` (`connector-details-footer` null): becomes `within(region 'Linear').queryByRole('separator')` null. If the region has another separator, delete the line and name it.
  - `:818-826`: delete the class assertions (look-only, named). Keep "Remove is enabled", and rename the test to "Remove sits at the end of the details".
  - **New** "Remove wears the danger tone" (S8-1 lost the cue; Bug Fix Policy): `expect(screen.getByRole('button', { name: 'Remove' })).toHaveClass('ax-text-status-danger')` (precedent: `AgentSlackMenu.test.tsx:70`).
  - **New** "a revoke has a place to land": in region "Access you approved", `querySelector('[data-return-focus="grant-lines"]')` has `tabindex="-1"` and contains the Revoke button.
  - **New** "the status badge's tone": `Connected` → the badge's `[data-tone]` is `success`; a `needs-reconnect` row's "Sign-in expired" → `danger`. Read the mark from `word.parentElement.querySelector('[data-tone]')`.
  - `AgentConnectors.setup.test.tsx:303-310` ("says “Not signed in yet” (muted)"): re-pin to `word.parentElement` having `ax-text-fg-muted` and its mark `data-tone="neutral"`.
  
  Run both files. Expected: FAIL only where the markup changes.
- [ ] **Step 2:** Move `ConnectorDetails.tsx` to the target shape and fix the comments.
- [ ] **Step 3:** Run `pnpm --filter @ax/channel-web exec tsc -b`, the two test files, then the census command (`ConnectorDetails.tsx` → 0), `pnpm lint:ui:prune` and `pnpm lint`. Expected: PASS, and `findLine` plus the hostile-account test (`:683-731`) pass untouched.
- [ ] **Step 4:** Commit: `refactor(channel-web): ConnectorDetails on package parts; Remove wears the danger tone (S8-4)`.

### Task 5: `AgentConnectors.tsx` (12) and `ConnectorsTab.tsx` (24) → 0 [tier: integration]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentConnectors.tsx` and `ConnectorsTab.tsx`.
- Tests: `workspace/__tests__/AgentConnectors.test.tsx`, `AgentConnectors.setup.test.tsx` and `ConnectorsTab.test.tsx`.

**Interfaces:** consumes `EmptyState action.ref` and `Switch hideDescription` (Task 1), `GrantLinesLanding` (Task 3), and the package `StatusMark`.

**Target shape, AgentConnectors** (the fragment's children are already spaced by AgentSettings' `Section`):
- **The notice** (`:327-336`): `<Notice tone="danger">` directly, or `<Text role="meta">{notice.text}</Text>`.
- **`ConnectorsHeader`:** `<Inline justify="between" align="start" gap="md" wrap><Text role="meta">Tools {name} can work in…</Text>{Add connector button}</Inline>`.
- **`NoConnectors`:** drop the wrapper `<div>`. It takes an `addRef` prop passed as `action.ref`.
  - `AgentConnectors` owns `const emptyAddButton = useRef<HTMLButtonElement>(null)`.
  - `onRemove` calls `focusAfterRemoval(() => addButton.current, () => emptyAddButton.current)` (call 8).
- **Row trailing:** `{row.health !== 'ok' && <StatusMark tone={row.health === 'needs-sign-in' ? 'neutral' : 'danger'} />}`, with a one-line comment: the reason is the row's description, read with its title; the mark separates an error from "not set up yet" (TASK-795).
  - Delete `HealthIcon` and its doc.
  - Drop `cn`, `Tooltip` and `CircleAlert` if unused.
  - Fix the `:475` comment (gone with the wrapper).

**Target shape, ConnectorsTab:**
- **`:175`, `:294`:** the Notices without their `mt-*` divs.
- **`OtherAbilities`:** `<Switch id={id} label={label} hideLabel description={description} hideDescription checked … />`. This replaces `aria-describedby={descriptionId}` and the `<span hidden>`. Drop `descriptionId`. The TASK-768 comment shrinks to one line saying `hideDescription` keeps the sentence the switch's description without drawing it.
- **`Permissions`:** the outer `Stack gap="none"` → `gap="md"`. The warning Notice goes in directly; the incomplete note becomes `Text role="meta"`.
- **`Grants`:** `<CustomSection reason="GrantLine (workspace/bits.tsx) hands focus back after a revoke by its data-return-focus mark, and no package part carries a data attribute."><GrantLinesLanding><Stack gap="xs">…</Stack></GrantLinesLanding></CustomSection>`. The four notes (`:492`, `:498`, `:504`, `:510`) become `Text role="meta"`.

- [ ] **Step 1: Tests first.**
  - In `AgentConnectors.test.tsx` and `AgentConnectors.setup.test.tsx`, add a helper `rowMark(name)`: the `[data-tone]` svg in the `li` whose title button is `name`. `rowTitleBefore(mark)` keeps working.
  - Each `findByRole('button', { name: reason })` becomes three checks:
    - `findByText(reason)` (the row's description) and `toBeVisible()`;
    - `rowMark(row)` with `data-tone` `danger` or `neutral` in place of the `text-destructive`/`text-muted-foreground` and `lucide-circle-alert` checks;
    - `expect(screen.queryByRole('button', { name: reason })).toBeNull()`.
    
    Sites: `AgentConnectors.test.tsx:610-618`, `:702-712`, `:722-735`, `:757`; `AgentConnectors.setup.test.tsx:178-198`.
  - The tooltip-on-focus test `:713-719` becomes "the reason is the row title's description": `expect(screen.getByRole('button', { name: 'Gmail' })).toHaveAccessibleDescription(/Sign-in expired/)`. Do the same for the team row (`:722-735`) and ask-owner (`:610-618`). Name the deleted tooltip lines in the PR body.
  - `ConnectorsTab.test.tsx:240`: becomes `expect(screen.queryByText(/Asks you before opening a new site/)).toBeNull()`. The old id is now generated, so the old line would pass vacuously.
  - **New** in the "says Read web pages asks first" test (TASK-768, pinned at last): `expect(screen.getByText('Asks you before opening a new site')).not.toBeVisible()`.
  - **New** "a revoke has a place to land" for the "Granted by you" lines: the landing box exists with `tabindex="-1"`.
  
  Run. Expected: FAIL where the markup changes.
- [ ] **Step 2:** Move both files.
- [ ] **Step 3:** Run `tsc -b`, the three test files, `AgentRail.test.tsx` (out of scope, run only: it drives the grant lines and Revoke), then the census (both files → 0), `pnpm lint:ui:prune` and `pnpm lint`. Expected: PASS. The focus tests at `AgentConnectors.test.tsx:500-522` pass untouched.
- [ ] **Step 4:** Commit: `refactor(channel-web): AgentConnectors and ConnectorsTab on package parts (S8-4)`.

### Task 6: `AddConnector.tsx` (18) and `ConnectorAccessNotice.tsx` (2) → 0 [tier: integration]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AddConnector.tsx` and `packages/channel-web/src/components/credentials/ConnectorAccessNotice.tsx`.
- Tests: `workspace/__tests__/AddConnector.test.tsx` and `credentials/__tests__/ConnectorAccessNotice.test.tsx`.

**Interfaces:** consumes `AccessNoticeScope` (Task 3), and the package `Section`, `Heading`, `Announcer` and `Stack`.

**Target shape, AddConnector** (`:295-396`, calls 7, 14, 15):
- **Variables:** `const emptyTitle = available.length === 0 ? `${name} already has every connector you can add.` : 'Nothing matches that search.'` and `const empty = load === 'ok' && shown.length === 0`.
- **Root:** `<Stack gap="sm">`, holding the back `Inline` and then:
- **`<Section title="Add a connector" description={`Pick one your workspace offers. If it needs a sign-in or a key, we add it to ${name} once that’s done.`}>`**, whose children are:
  1. the `TextField`;
  2. `<Heading>Available{load === 'ok' && <>{' '}<Text role="meta" inline>{String(shown.length)}</Text></>}</Heading>`;
  3. the two `AsyncState`s;
  4. `<Announcer>{empty ? emptyTitle : ''}</Announcer>`, which keeps the "one live region that stays mounted" comment;
  5. `{load === 'ok' && <Card flush>{available.length > 0 && <List …>{rows}</List>}{shown.length === 0 && <EmptyState title={emptyTitle} />}</Card>}`, which keeps the rows-stay-mounted comment;
  6. `<ConnectorAccessNotice kind="attach" />`;
  7. the caption `Text`.
- **`AddKeyDialog`:** after the `Section`, inside the `Stack`.
- **`AvailableRow`:**
  - `meta` is the string `'Waiting for sign-in'` when pending;
  - `below={<Stack gap="sm">…</Stack>}`, holding:
    - `<Announcer>{pending ? `Waiting for sign-in to ${connector.name}` : ''}</Announcer>`;
    - `{consenting && !pending && <Notice tone="info" action={{ label: 'Continue', onClick: () => { setConsenting(false); void signIn.start(); } }} onDismiss={() => setConsenting(false)}>{sentence}</Notice>}`;
    - `{message !== null && <Notice tone="danger">{message}</Notice>}`.
  - `Inline` and the quiet Cancel go.
- **The `:35` header comment** ("shadcn primitives + semantic tokens only (invariant #6)." — stale since S8-1) becomes: "`@project-ax/ui` parts only (invariant #6)."

**Target shape, ConnectorAccessNotice:**
- **Props:** the `className` prop goes. AddConnector was its only user; the other six call sites pass none.
- **Render:** `<CustomSection reason="No package part carries a test id: the settings, workspace and admin tests that mount this disclosure through their own surfaces find it by one."><AccessNoticeScope><Notice tone="info" title={headline}>{details}</Notice></AccessNoticeScope></CustomSection>`.
- **Doc at `:19-20`:** the test id now lives on `AccessNoticeScope`; add "settings/" to the list of test folders.

- [ ] **Step 1: Tests first.**
  - `AddConnector.test.tsx`:
    - `:148` and `:193` → `'Available 4'` and `'Available 1'`;
    - `:199` → `getByText('Nothing matches that search.', { selector: 'p' })` and `toBeVisible()`;
    - `:201` → `getByText('Nothing matches that search.', { selector: '[role="status"]' })`;
    - the "Waiting for sign-in" checks (`:259`, `:293`, `:304`, `:309`) stay as they are: the Announcer's words name the connector, so the exact match still finds only the row's meta.
  - **New** "the team consent's Dismiss backs out": click `Add — Notion` on a shared agent, then `within(row('Notion')).getByRole('button', { name: 'Dismiss' })`. The consent sentence is gone, `beginOAuth` isn't called, and `Add — Notion` is enabled.
  - **New** "says Waiting for sign-in to a screen reader": `getByText('Waiting for sign-in to Notion', { selector: '[role="status"]' })` while pending.
  - `ConnectorAccessNotice.test.tsx`:
    - delete "forwards layout classes to its wrapper" (the prop is gone; named in the PR body);
    - **new** "keeps its test id on the box around the Notice": `getByTestId('connector-access-notice')` contains `getByRole('status')`.
  
  Run. Expected: FAIL where the markup changes.
- [ ] **Step 2:** Move both files.
- [ ] **Step 3:** Run `tsc -b`, then the two test files and every file that finds `connector-access-notice`, which shouldn't change:
  - `AgentConnectors.test.tsx`, `AgentConnectors.addKey.test.tsx`, `GrantRow.test.tsx`;
  - `settings/__tests__/ConnectorOAuthConnect.test.tsx`, `RemoteMcpConnectorForm.test.tsx`, `GeneralConnectorForm.test.tsx`;
  - `admin/__tests__/AgentForm.test.tsx`;
  - `src/__tests__/connector-access-coverage.test.ts`.
  
  Then the census (both files → 0), `pnpm lint:ui:prune` and `pnpm lint`. Expected: PASS.
- [ ] **Step 4:** Commit: `refactor(channel-web): AddConnector and ConnectorAccessNotice on package parts (S8-4)`.

### Task 7: the Slack files, `AgentSlackBot.tsx` (8), `AgentSlackDms.tsx` (2), `BotTokenReplaceDialog.tsx` (4), `SlackConfigToken.tsx` (1) → 0 [tier: integration]

**Files:**
- Modify: `packages/channel-web/src/components/workspace/AgentSlackBot.tsx`, `AgentSlackDms.tsx`; `packages/channel-web/src/components/slack/BotTokenReplaceDialog.tsx`, `SlackConfigToken.tsx`.
- Tests: `workspace/__tests__/AgentSlackBot.test.tsx` and `AgentSlack.test.tsx`. `slack/__tests__/BotTokenReplaceDialog.test.tsx` should pass unchanged.

**Interfaces:** consumes `ExternalLink` (Task 2), and the package `Section`, `Markdown`, `Announcer` and `Notice` (`tabIndex`, `ref`).

**Target shape** (calls 7, 10, 11, 12, 17):
- **`SlackConfigToken.tsx`:**
  - `export const SLACK_APPS_URL = 'https://api.slack.com/apps';`;
  - `SlackAppsLink` returns `<ExternalLink href={SLACK_APPS_URL}>Slack's app settings</ExternalLink>`;
  - the header comment adds that the URL is shared, for the Markdown steps.
- **`SlackCard`:** `<Card><Section title={title} description={description} action={menu}>{children}</Section></Card>`. It replaces `Card label`, the `Inline`, the raw `h3` and the `Stack`s. Its doc stays true: the title is a heading, and the ⋯ sits on its right.
- **`Cancelling`:** becomes `function Cancelling({ active }: { active: boolean })`, returning `<>{active && <Text role="meta" working>{copy}</Text>}<Announcer>{active ? copy : ''}</Announcer></>`, where `copy` is `AGENT_SLACK_CARD_COPY.cancelling`.
  - Rendered unconditionally where it is today: `<Cancelling active={busy} />` at `:497`, and `<Cancelling active={busy === 'cancel'} />` at `:570`.
  - Its doc says the Announcer is mounted with the card.
- **The self-way steps** (`:391-400`): `<Markdown text={SELF_TOKEN_STEPS} />`, with a module constant:

  ```ts
  // Our own words only: never interpolate a name or a server value into Markdown text.
  const SELF_TOKEN_STEPS = [
    `1. Open [Slack's app settings](${SLACK_APPS_URL}). Under **Your App Configuration Tokens**, click **Generate Token** for your workspace.`,
    '2. Paste the refresh token below. We keep it for every Slack app you set up here, so you only do this once.',
  ].join('\n');
  ```

- **The live card's description** (`:683`): `<>{C.inviteLead}<Text role="code" inline>/invite @{bot.handle}</Text></>`. `inline` is required: without it the code role is a block.
- **The saved notice** (`:718`): `<Notice tone="success" tabIndex={-1} ref={savedNotice}>`, with `useRef<HTMLDivElement>(null)`. The raw `<section>` goes.
- **`AgentSlackDms`:**
  - `:114` becomes `<Stack gap="md" align="start">`;
  - `AgentSlackDmsSwitched` becomes `<Notice tone="success" tabIndex={-1} ref={ref}>`, with `useRef<HTMLDivElement>(null)`.
- **`BotTokenReplaceDialog`:** `<Markdown text={REPLACE_TOKEN_STEPS} />`, with the same comment:

  ```ts
  const REPLACE_TOKEN_STEPS = [
    `1. Open [Slack's app settings](${SLACK_APPS_URL}). Under **Your App Configuration Tokens**, find this workspace. Slack allows one token per person there, so if one is listed, revoke it, then click **Generate Token**.`,
    '2. Paste its refresh token below. We keep it encrypted, and nobody can read it back.',
  ].join('\n');
  ```

- [ ] **Step 1: Tests first.** In `AgentSlackBot.test.tsx` and `AgentSlack.test.tsx`, render inside the page's section so the card titles stay h3. `rerender` keeps the wrapper, and `renderIt` and the direct `render(…)` calls go through it:

  ```tsx
  import { render as rtlRender, … } from '@testing-library/react';
  import { Section } from '@project-ax/ui';
  /** As on the page: AgentSettings' section (an h2) puts each card's title at h3 (AgentRail.test does the same). */
  function InSettingsSection({ children }: { children: ReactNode }) {
    return <Section title="Slack">{children}</Section>;
  }
  const render = (ui: ReactElement) => rtlRender(ui, { wrapper: InSettingsSection });
  ```

  - `AgentSlack.test.tsx:115` → `queryByRole('heading', { level: 3 })` null (the wrapper's own heading is h2).
  - `AgentSlackBot.test.tsx:775` and `:839` ("stops saying Cancelling…") → `expect(screen.queryByText('Cancelling…')).toBeNull()`. The Announcer is now mounted with the card, so a `status` node always exists.
  - `:646` and `:808` (`findByRole('status')` has "Cancelling…") stay.
  - If a broad text query now also matches the wrapper's "Slack" heading, scope it to the card with `within(…)`.
  
  Run. Expected: PASS against today's code. The wrapper only supplies the page's heading context, and the re-pins state behaviour, not markup. They guard Step 2.
- [ ] **Step 2:** Move the four files.
- [ ] **Step 3:** Run `tsc -b`, then these files: `AgentSlackBot.test.tsx`, `AgentSlack.test.tsx`, `AgentSlackBotLifecycle.test.tsx`, `AgentSlackBotChanges.test.tsx`, `slack/__tests__/BotTokenReplaceDialog.test.tsx`, and (out of scope, run only, they render `SlackAppsLink`) `admin/__tests__/SlackTab.test.tsx` and `SlackBotRequests.test.tsx`. Expected:
  - PASS;
  - the link is still named "Slack's app settings", with its `href`;
  - the saved-notice and DMs-switched focus tests (`AgentSlackBot.test.tsx:1262-1271`, `AgentSlack.test.tsx:200-207`) pass unchanged.
- [ ] **Step 4:** Census (four files → 0), `pnpm lint:ui:prune`, `pnpm lint`. Expected: PASS.
- [ ] **Step 5:** Commit: `refactor(channel-web): Slack cards, token steps and the apps link on package parts (S8-4)`.

### Task 8: census, prune, baselines and the layout smoke [tier: mechanical]

- [ ] **Step 1:** Run the census command over all nine files. Expected: `{} 0`.
- [ ] **Step 2:** Run `pnpm lint:ui:prune`, then this check:

  ```bash
  node -e "const s=require('./eslint-suppressions.json');const want=['workspace/ConnectorDetails','workspace/ConnectorsTab','workspace/AddConnector','workspace/AgentConnectors','workspace/AgentSlackBot','workspace/AgentSlackDms','slack/BotTokenReplaceDialog','slack/SlackConfigToken','credentials/ConnectorAccessNotice'].map(p=>'packages/channel-web/src/components/'+p+'.tsx');console.log(want.filter(k=>k in s))"
  ```

  Expected: `[]`. Use full paths: `settings/ConnectorsTab.tsx` is S8-5's and keeps its entries.
- [ ] **Step 3:** Run `node scripts/ui-suppressions-ratchet.mjs origin/main` and `pnpm lint`. Expected: ok. Each rule's total falls by this PR's count (17/42/49, unless `main` moved).
- [ ] **Step 4: Baselines.**
  - Run `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock timeout 3600 pnpm --filter @project-ax/ui stories:update` (about 37 min). Expected: every story passes axe.
  - `git status packages/ui/stories-test/__screenshots__` shows only the four new PNGs.
  - A changed existing baseline needs a stated reason, or a fix. Markdown's output is unchanged, so its stories must not move.
- [ ] **Step 5: Layout smoke.** This step is optional and needs a local web preview and Chrome. Run `scripts/check-agent-connector-layout.mjs`, as its header shows. It measures the list row's title and status line and the "Sign in again" dialog, none of which S8-4 changes. Record "passed" or "not run" for the PR body.
- [ ] **Step 6:** Commit `test(ui): S8-4 story baselines`. If Step 2 pruned anything, commit it separately: `chore(channel-web): S8-4 suppressions pruned`.

### Task 9: docs and the decisions shard [tier: mechanical]

**Files:**
- Modify: `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md` (S8 row, `:55`).
- Modify: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (`:194`, the generic-patterns paragraph at `:225`, the composites paragraph at `:234`).
- Modify: `DESIGN.md:141`.
- Create: `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-4-connectors.md`, a copy of this plan. S8-1 precedent: the roadmap row cites the plan in the repo.
- Create: the shard, `target=$(scripts/memory-write-target.sh --shard decisions S8-4); mkdir -p "$(dirname "$target")"`. Don't call the variable `path`.

**Edits:**
- [ ] **Roadmap.**
  - In the S8 row's S8-1 follow-ups, replace "a package `Button tone="danger"` candidate (ConnectorDetails' Remove lost its red cue; today only `ConfirmAction` paints danger);" with "a package `Button tone="danger"` (built in S8-4);".
  - Before ` | S6b, S7b |`, append:

  > **S8-4 built** (plan `2026-12-15-project-ax-ui-s8-4-connectors.md`): the connector and Slack settings files (`ConnectorDetails`, `ConnectorsTab`, `AddConnector`, `AgentConnectors`, `AgentSlackBot`, `AgentSlackDms`, `BotTokenReplaceDialog`, `SlackConfigToken`, `ConnectorAccessNotice`) are on package parts: 108 frozen violations → 0 (no-classname 42, no-raw-elements 49, no-arbitrary-values 17). The package gains `Button tone="danger"` (quiet or secondary only: red words for a button that starts a removal, which still asks through `ConfirmAction`; ConnectorDetails' Remove has its red cue back), `EmptyState` `action.ref`, `Switch hideDescription` (TASK-768's described-but-not-drawn sentence) and `ExternalLink` (an inline link to another site: absolute http(s) only, the parsed URL rendered, a new tab, Markdown's link look). Status words are `StatusBadge`s; a connector row's health icon is a decorative `StatusMark` (its reason is the row's description); the Slack token steps are `Markdown` from our own constants; the saved and switched notices are their own focus landings. Three composites: `VerdictLegend` (the tool-verdict key), `GrantLinesLanding` (GrantLine's revoke landing, found by `data-return-focus`) and `AccessNoticeScope` (the access notice's test id). **S8-4 follow-ups:** S8-3: GrantLine lands focus by ref or on `ConsentRegion` → delete `GrantLinesLanding`; S8-5: `ConnectorToolPermissions`' legend → `VerdictLegend`, SlackTab's leftover-app link → `ExternalLink`, the admin Slack token steps → `Markdown`; after S8-2 merges, "Cancelling…" and "Waiting for sign-in" → `Text live` (one node instead of a `Text` and an `Announcer`); AddConnector keeps an empty list in its card while a search hides every row; fold `props-s8-4.test-d.ts` into `props.test-d.ts` (S8-6); neither `ExternalLink` nor Markdown's links say they open a new tab; an S8-walk row for the connection badge at 390px.

- [ ] **Spec:**
  - `:194`: "No `danger`." becomes "`tone="danger"` only on a quiet or secondary button that starts a removal (S8-4); the removal still asks through `ConfirmAction`, whose confirm is the one solid danger button."
  - The generic-patterns paragraph: after the `Markdown (…)` entry, add "`ExternalLink` (one inline link to another site, S8-4: absolute http(s) only, a new tab, Markdown's link look, the words as text)".
  - The composites paragraph: after the S7b-4 sentence, add "`VerdictLegend` (the tool-verdict key), `GrantLinesLanding` (where focus lands after a grant line is revoked) and `AccessNoticeScope` (the access disclosure's test handle) (S8-4)."
- [ ] **DESIGN.md:141:**
  - Replace "The public `Button` has no danger tone: only `ConfirmAction` paints a destructive button." with "A button that starts a removal takes `tone="danger"`: red words on a quiet or secondary button. The removal itself still asks through `ConfirmAction`, whose confirm is the only solid red button."
  - After the `download` sentence, add "A link to another site inside a sentence is `ExternalLink` (a new tab; only an absolute http(s) URL becomes a link)."
- [ ] **Shard.** Write it with this text, adding any ruling made while building, marked R:

  ```markdown
  # S8-4 decisions (`@project-ax/ui` S8-4: the connectors area on package parts)

  Design: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§5.3, §5.4). Plan: `docs/superpowers/plans/2026-12-15-project-ax-ui-s8-4-connectors.md`. Rulings made while building are marked R.

  | Date | Decision | Rationale | Alternatives |
  |---|---|---|---|
  | 2026-12-15 | **`Button tone="danger"`** on the button form only, and only with `intent` quiet or secondary (the props union refuses primary and the link form). Red words and a soft red hover; ConfirmAction's confirm and FormActions' danger submit keep the solid look through ButtonBase. First use: ConnectorDetails' Remove. | S8-1 took Remove's red cue away (the public Button had no danger). A removal still asks through ConfirmAction (§5.3), so the one solid danger button stays the confirm's. Measured: danger text ≥ 4.65:1 on every surface in both themes. Cost if wrong: one prop to remove. | A `danger` intent (allows a solid red button outside a confirm); a tone on IconButton (no caller; S8-2 owns it); a composite. |
  | 2026-12-15 | **`ExternalLink`** in the package: an inline link to another site. Only an absolute `http:`/`https:` URL becomes a link, and the PARSED `href` renders; `target="_blank"` + `rel="noopener noreferrer"`; the words are one string in a `<bdi>`; Markdown's link class, shared through `internal/link.ts`. `SlackAppsLink` renders it. | Generic, not AX-specific: callers here and in S8-5 (SlackTab, a bot name). Rendering the parsed URL leaves no gap between the check and the browser. Cost if wrong: a small component. | Markdown for one link (block-level, can't sit inside a sentence); a composite with its own link look; `safeUrl` (allows relative and mailto, which a link to another site doesn't need). |
  | 2026-12-15 | **`EmptyState` `action.ref`.** | AgentConnectors parks focus on the empty state's Add after the last removal; the selector needed a raw wrapper div. A ref is S8-1's pattern (call 4). | A composite carrying the data attribute. |
  | 2026-12-15 | **`Switch hideDescription`**: FieldFrame renders the description `hidden`, still the `aria-describedby` target. | TASK-768: the ability's sentence describes the switch but is not drawn and not echoed in browse mode; the row shows a short hint. Only Switch: the text fields spread native props. | `Text` with a hidden option; a composite; `aria-description` (read unevenly, TASK-768). |
  | 2026-12-15 | **Status words are `StatusBadge`s** (ConnectorDetails' connection and setup lines: success, neutral, danger); a connector row's health icon is a decorative `StatusMark`. The no-op icon button and its tooltip go. | The package's status part keeps red words for an error and muted ones for "not set up yet" (TASK-795). In the list the reason is already the row's description, read with the row's title button, so a Tab stop that only repeated it is gone. Cost if wrong: a tooltip to restore. | StatusMark + Text by hand (re-implements StatusBadge); an IconButton that does nothing (no tone; S8-2 owns IconButton). |
  | 2026-12-15 | **Live words are a `Text` plus the existing `Announcer`** ("Cancelling…", the empty search, "Waiting for sign-in to X"), mounted empty with their surface. S8-2's `Text live` is adopted later, not depended on. | The controller's rule: S8-2 owns Text.tsx and lands in parallel. Mounting empty makes the change announced (the old regions mounted with their words). Cost: browse mode reads the words twice until `Text live`. | A Notice (draws a box); wait for S8-2. |
  | 2026-12-15 | **Three composites**: `VerdictLegend` (no package part is a compact key to an icon-only control's icons; List draws rows), `GrantLinesLanding` (GrantLine in bits.tsx, S8-3's, finds its landing by `data-return-focus="grant-lines"`; no package part carries a data attribute), `AccessNoticeScope` (eight test files, five outside S8-4, find the disclosure by its test id). | Last resort, each with its reason in CustomSection. GrantLinesLanding retires when S8-3 lands GrantLine's focus by ref or on ConsentRegion; VerdictLegend is promoted if a second control kind needs a key. | A raw `<section>` (joins the ban list before S8 ends); re-pinning 13 test-id sites; a package IconKey with one kind of caller. |
  | 2026-12-15 | **The Slack token steps are `Markdown`** from module constants built with the exported `SLACK_APPS_URL`. Never interpolate a name or a server value into them. | A numbered list with bold words and a link is what Markdown renders, with its URL policy and new-tab links. | A composite list; the package List (rows, not prose steps). |
  | 2026-12-15 | **Notices are their own focus landings**: `Notice tabIndex={-1} ref` replaces the raw `<section tabIndex={-1}>` around the saved-token and DMs-switched notices. | Beyond the 108, same files: the section re-implemented Notice's own landing, ring included, and joins the ban list before S8 ends. | Leave them for S8-6. |
  | 2026-12-15 | **AddConnector's team consent is one Notice**: `action` Continue and `onDismiss` ("Dismiss") instead of a Notice and a Cancel/Continue row. | The buttons sit inside the Notice's padding, so focus rings aren't clipped at the flush card's edge (S7b-4's reason for GrantScope), with no inset composite. Cost: backing out is an X named Dismiss. | Buttons under the Notice (clipped rings); an inset composite. |
  | 2026-12-15 | **Tests**: the Slack card tests render inside a `Section` (as AgentRail.test does) so the card titles stay h3; S8-4's package tests are new files (`button-tone`, `external-link`, `switch-description`, `props-s8-4.test-d`) so they don't collide with S8-2's edits to `button.test.tsx` and `props.test-d.ts`. Look-only assertions are deleted and named in the PR body. | S8-2 runs in parallel and owns those files. | Edit the shared files and merge. |
  ```

- [ ] **Step 5:** Run `scripts/memory-append-check.sh origin/main`. Expected: ok.
- [ ] **Step 6:** Commit: `docs: S8-4 — roadmap, spec, DESIGN.md, plan and decisions shard`.

### Task 10: the gate and the PR body [tier: integration]

- [ ] Run, with `DOCKER_HOST` set:
  - `pnpm build`;
  - `pnpm lint`;
  - `node scripts/ui-suppressions-ratchet.mjs origin/main`;
  - `pnpm --filter @project-ax/ui test`;
  - `pnpm --filter @ax/channel-web test`;
  - `pnpm test:eslint-rules`;
  - `pnpm test:scripts`;
  - `scripts/memory-append-check.sh origin/main`.
  
  The four new story baselines exist (Task 8). If S8-2 merged first, rebase, regenerate `ui.css`, re-run `pnpm lint:ui:prune` and the ratchet, and re-run this gate.
- [ ] Write the PR body to `~/ax-ui-eval/s8-4/pr-body.md`. It covers:
  - the directive, verbatim;
  - a before/after table of **function** per surface: details, list, add, Slack cards, token dialog;
  - the calls above;
  - the census (108 → 0, by rule and file);
  - the package changes, with the composites and their reasons;
  - the security note from Task 2;
  - every look-only assertion deleted, with file:line;
  - the two UX calls for the reviewer to look at: the health icon becomes a mark, and the consent's Cancel becomes Dismiss;
  - the layout smoke result;
  - the follow-ups.
  
  End it with the session's two PR attribution lines (the "Generated with Claude Code" line and the session URL).

---

## Open questions for the human

None. Two calls change what a person sees or presses, and the PR body names them for review:
- Call 5: a connector row's no-op health icon button becomes a mark. Its reason stays the row's description, which is read with the row's title.
- Call 14: the team consent's Cancel becomes the Notice's Dismiss.
