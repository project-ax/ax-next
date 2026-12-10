# `@project-ax/ui` + channel-web consolidation — roadmap

> Workstreams 1 and 2 of the design, as PR-sized cards. Step 1 has a full task-level plan
> (`2026-11-24-project-ax-ui-step1-foundation.md`). Every later card gets its own task-level plan when it's
> picked up (yolo-ship's planner writes it), because each step's API is shaped by what the previous one
> migrated.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md` (§5, §6). Read it first.

## Rules every card follows

- Title prefix `[TASK-n] (ds)`. `(ds)` cards create `.ax-ds-task` in their worktree root (step 1 adds the guard
  that requires it).
- A component lands **in the same PR as its first channel-web callers** (no half-wired exports).
- Migrated files: removed from `eslint-suppressions.json` with `pnpm lint:ui:prune`; the suppression count only
  goes down.
- UI lint rules switch on as their replacements ship (ruling R15: S1 = `no-arbitrary-values` + `no-style-prop`;
  S2a = `no-classname` on intrinsic elements only + `no-raw-elements` for `div`/`span`/`p`/`h2`–`h6`, the tags
  S2a's components replace (ruling R12); S3–S6 = `no-internal-imports`, per area, and each area widens the
  `no-raw-elements` element list and bans the shadcn modules it replaces through `uiModules` (a banned module's
  components can't carry a `className`, so `no-classname` needs no `components` list until S8's partly replaced
  `Button`); S8 ends with the full lists). Each switch-on adds its rule
  to the root `lint:ui:suppress` script and regenerates `eslint-suppressions.json` — the CI ratchet
  (`scripts/ui-suppressions-ratchet.mjs`) lets a rule's total rise only in the PR that flips its severity in
  `eslint.config.mjs` from `off` to `error` or widens its options (and it refuses narrowing a rule that has frozen
  entries). S1, S2a, S2c, S3, S4, S5a-1, S5a-2, S6a-1 and S6a-2 are on; S5b and later are still to come. S2c switched on `custom-section`, `composites-only-preset` and `define-composite`, plus a `src/composites/` block that turns `no-classname` and `no-raw-elements` off there and bans every shadcn module. S3 and S4 run `no-internal-imports` with `uiModules: ['alert', 'skeleton', 'empty', 'badge', 'card']`, and `no-raw-elements` also covers `ul`/`ol`/`li`/`dl`/`dt`/`dd`/`time`. S5a-1 widens `no-raw-elements` again to `aside`/`main`/`footer`; the frame is `Sidebar` and `AppShell` now. S5a-2 adds `nav` (every nav row is `NavItem` under a `NavSection`). S6a-1 adds `dropdown-menu`, `tooltip`, `tabs` and `table` to `uiModules` and `table`/`thead`/`tbody`/`tr`/`td`/`th` to `no-raw-elements` (`Menu`, `Tooltip`, `Tabs`, `DataTable`). S6a-2 adds `input`, `textarea`, `label`, `select`, `checkbox`, `switch`, `radio-group`, `field`, `input-group` and `command` to `uiModules` and `input`, `textarea`, `select`, `label`, `form`, `fieldset`, `legend` to `no-raw-elements` (the field components, `Form`, `Fieldset`, `Combobox`). S7-3 replaced the two composers and the three file inputs (`Composer`, `FilePicker`), so nothing is frozen under `no-internal-imports` any more. S7-2 adds `progress` to `uiModules` and `img`, `iframe` and `progress` to `no-raw-elements` (`Image`, `Frame`, `Progress`), freezing nothing.
- Tests on a migrated screen move from `querySelector`/`toHaveClass` to role/label queries in the same PR.
- A PR that applies a §6.3 rule visible to users (rules 2, 3, 4, 5, 9) attaches before/after screenshots
  (light + dark, 1440 + 390).
- Pre-PR: `pnpm build`, `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`,
  `pnpm lint`, `tsc` for touched packages.
- New dependencies: `security-checklist` supply-chain walk, exact pins.
- `scripts/check-*-layout.mjs` (workspace composer, agent connectors/memory/skills, routines) assert specific
  channel-web markup. A card migrating one of those surfaces updates or retires its check in the same PR.

## Cards

| Card | Scope | Depends on | Done when |
|---|---|---|---|
| **S1 Foundation** | `@project-ax/ui` scaffold, tokens, generated `theme.css`, contrast test, channel-web consumes `theme.css` through legacy aliases, `@project-ax/eslint-plugin-ui` (className/style/raw-elements/arbitrary/imports) with ESLint bulk suppressions on channel-web, write guard hook + lint hook, CODEOWNERS | — | Step-1 plan's tasks pass; channel-web renders identically; a new arbitrary value or `style` in channel-web fails `pnpm lint` |
| **S2a Build + stories infra** | Restricted Tailwind preset (`prefix: 'ax-'`, token scales only), generated `ui.css`, Storybook (react-vite) + axe + Playwright story screenshots in CI (Storybook's `preview.css` supplies the base layer). Ships with `Text`, `Heading`, `Stack`, `Inline`, `Grid`, `Divider` and their stories; switch on `ax-ui/no-classname` (intrinsic elements only) + `ax-ui/no-raw-elements` (`div`/`span`/`p`/`h2`–`h6`) and regenerate suppressions — the element list and component `className` widen per area in S3–S6, and S8 ends with the full lists | S1 | Stories pass axe; screenshot baseline committed; preset test proves `p-4` is not generated |
| **S2b Text + layout migration** | Replace the most-repeated class strings on raw elements with `Text`/`Heading`/`Stack`/`Inline`; `Text` and `Heading` gain `visuallyHidden`. Re-measured 2026-12-03, after S3, S4 and S2c had moved many: the 18 strings a prop can express sit on 342 elements, led by `text-sm text-muted-foreground` ×51, `text-xs text-muted-foreground` ×46, `flex flex-col gap-2` ×43 and `sr-only` ×43. Split into S2b-1 (files with no shadcn field import) and S2b-2 (the rest, after S6a) | S2a; S2b-2 also S6a | Suppression count drops by the migrated occurrences; functionality unchanged, and the only look changes are the §5.1 collapse (text roles, space tokens) and rows centring their items (walk). **S2b-1 built**: 100 elements in 41 files; `no-classname` and `no-raw-elements` −100 each, `no-arbitrary-values` −24. **S2b-2 built**: 88 elements in 30 files; `no-classname` and `no-raw-elements` −88 each, `no-arbitrary-values` −14. **S2b-3 (follow-ups) built**: package buttons never shrink, "Add file" is a package `Button`, `RunWarning` and `SettingsActions` tests, and 31 more elements onto `Inline`, `Stack` and `Text`; `no-classname` and `no-raw-elements` −31 each, `no-arbitrary-values` −4 (one site, `AgentForm.tsx:553`, waits for S5b-1) |
| **S2c Composites escape hatch** | `CustomSection` (`reason`) + `defineComposite({name,purpose,render})` + lint rules `custom-section`, `composites-only-preset`, `define-composite` (§5.5); channel-web `src/composites/` created. First caller: move one existing bespoke widget behind `CustomSection` (no half-wired export) | S2a | A `CustomSection` with no `reason`, or wrapping anything but one composite, fails lint; Tailwind outside `src/composites/` fails lint. **Built**: the three rules; the first composite is `TaskReadingBlock` on the Task page |
| **S3 States + feedback** | `AsyncState`, `EmptyState`, `Notice`, `Toast`, `Button` (`intent`, `size`, `busy`), `IconButton`, `ConfirmAction`. Migrate every loading/error/empty/confirm site; delete PaneStatus, ReadFailure, ReadError×2, LoadingRows×2, Note×2, SectionNote, the 3 LoadFailures, the 3 `Busy` copies, private ConfirmDialog. Add confirms to Revoke and site Remove (rule 5) | S2a | §6.3 rules 5 + 7 hold app-wide; retry copy is "Try again" everywhere. **Built (S3a–c)** |
| **S4 Rows + status** | `List`, `ListRow`, `KeyValueList`, `StatusBadge`, `StatusMark`, `Timestamp`, `Avatar`, `FileTile`, `Timeline`, `InsetBlock`, `Card`. Migrate ~20 row impls, all badges/dots/pills, 7 time helpers; delete dead `ProviderRow`, `KeyForm`, `StatusDot`, `AgentStateLabel` | S2a (S3 for row menus' confirms) | Rules 8, 10, 11 hold; one divider method; no nested cards. **Built (S4a–b)** |
| **S5a Shell + nav** | `AppShell`, `Sidebar` (its `header`/`footer` slots are the spec's Header and Footer), `NavTrigger`, `NavSection`, `NavItem`; migrate the workspace frame, AdminShell and every nav row; drop Button `navigation`/`settings-nav` (`settings-row` already went in S4b, #1271). Ships as S5a-1 (the frame) and S5a-2 (the rows) | S2a | One active-row style. **Built (S5a-1 frame; S5a-2 rows, merged #1295)** |
| **S5b Headers + archetypes** | `PageHeader`, `Section` (incl. `scope="workspace"`), `ListPage`, `DetailPage`, `SettingsPage`, `FocusPage`, `WorkspacePage`, `BasePage`. Migrate every page frame (split by surface: admin/settings/routines vs workspace/today/tasks vs full-page) | S5a, S4, S2c | Rules 1, 2, 3, 9 hold; one `h1` per page. Ships as S5b-1, S5b-2 and S5b-3. **S5b-1 built, merged #1305** (`Section`, `ListPage`, `SettingsPage`; every admin tab and Tasks moved on; `AdminPane`, `AdminPaneHeader`, `SettingsActions` and `SettingsHelp` deleted; a page convention test added). **S5b-2 owes** `DetailPage`, `WorkspacePage`, `SettingsPage nav`, Today, Task, check-in, agent view and Agent settings, the `header` ban and deleting `WorkspaceHeader`. **S5b-3 owes** `FocusPage`, `BasePage`, the full-screen pages and the `h1` ban. Follow-ups: (S5b-2, must fix) in AgentSettings, "Authored by your agents" is now an h2 (was h3) because `SkillsAppStore`'s nested `Section` has no parent level there; it comes back when AgentSettings' section title becomes a `Section`. (S5b-2) the shared `body-strong` titles in `AgentSelfImprovementSection`, `RoutineConsentSection`, `WebhookAddressFields` and `UsageOverrideEditor` become Sections. (S6b) `ModelConfigTab`'s hand-built save bar. The package's no-remount promise now covers page types too: the body keeps its DOM when `compact` flips |
| **S5-walk (walk)** | Drive migrated surfaces on kind (light/dark, 1440/390) incl. approval, streaming, error, focus-restore | S5b | Walk report filed; regressions carded |
| **S6a Fields + controls** | `TextField`, `TextArea`, `Select`, `Combobox`, `Checkbox`, `Switch`, `RadioGroup`, `Form`, `FormActions`, `DataTable`, `Tabs`, `Menu`, `Tooltip`. Swap them in place inside existing editors and tables (layout and editing flow unchanged) | S2a, S3 | No shadcn field/table/tabs/menu/tooltip import left in channel-web outside `components/ui/`, except the two composers S7 replaces (`ChatComposer`, TaskReplyBox's compact reply) and three file inputs, frozen in `eslint-suppressions.json`; every field has a label (required by type, raw fields banned by lint, tested). **S6a-1 built** (`Menu`, `Tooltip`, `Tabs`, `DataTable`; shadcn menu/tooltip/tabs/table deleted and banned); **S6a-2 built** (`TextField`, `TextArea`, `Select`, `Combobox`, `Checkbox`, `Switch`, `RadioGroup`, `Fieldset`, `Form`, `FormActions`; shadcn checkbox, switch, radio-group, select and command deleted and banned) |
| **S6b Editing model** | `FormDialog`. Apply rule 4 (dialog ≤ ~6 fields, else routed `DetailPage`) and rule 6 (Save model) to every editor. Also owns ApprovalCard's "Edit first" dialog and `MemoryFixDialog`, which S7b leaves on the shadcn `Dialog`, and moves its editors' shadcn `Collapsible`/`Popover` onto the package `Disclosure`/`Popover` if S7b has shipped them | S5b, S6a | Rules 4 + 6 hold; dialog widths are `sm|md|lg` only |
| **S6-walk (walk)** | Same as S5-walk for editors and tables | S6b | as above |
| **S7 Chat + media** | **Built (S7-1…S7-4).** Four sequential PRs; the plan is `2026-12-07-project-ax-ui-s7-chat-media.md`. **S7-1** `Markdown` (`react-markdown` and `remark-gfm` move into the package). **S7-2** `Frame`, `Image`, `Progress`; lint bans raw `img`, `iframe` and `progress` and the shadcn `progress` module. **S7-3** `FilePicker`, `Composer`: the two composers and three file inputs; shadcn input-group, input, textarea, field and label are deleted. **S7-4** `Thread`, `Message`, and a `TurnAnchor` composite. `security-checklist` runs on S7-1 and S7-2 (untrusted markdown, frames and images). `Chart` waits for a caller: chat visuals draw their charts inside the sandboxed frame. The AX chat composites moved to S7b. The workspace page frame around chat stays with S5b | S4, S2c, S6a | Chat, artifacts, visuals, attachments, stop, error and focus behave as before (a before/after walk in each PR); `no-style-prop` and `no-internal-imports` have no frozen entries left. **S7-1 built** (`Markdown`; channel-web's renderer, `.ax-md` and its two dependencies deleted); **S7-2 built** (`Frame`, `Image`, `Progress`; `no-style-prop` 7 → 0; shadcn `progress` and `@radix-ui/react-progress` deleted); **S7-3 built** (`Composer`, `FilePicker`; `no-internal-imports` 3 → 0; shadcn `input-group`, `input`, `textarea`, `field`, `label` and `@radix-ui/react-label` deleted; the composer well and its tokens deleted) |
| **S7-walk (walk)** | Chat surfaces: streaming, approvals in chat, visuals, artifacts, attachments | S7 | as above |
| **S7b Consent + activity** | `Disclosure`, `Popover` and `CodeBlock` in the package. The AX chat composites that S7 left frozen move onto package components, or into `src/composites/` where nothing fits: `ApprovalCard`, `GrantRow`, the decision blocks, `MemoryUsedChip`, the activity steps and the in-thread approval row. `CodeBlock` also takes the raw `pre` in ArtifactPreview, AgentFiles, DecisionRequestBlock and BundleDiffView. `security-checklist` (tool input and model output shown in approvals). Ships as S7b-1…S7b-5 (plan `2026-12-09-project-ax-ui-s7b-consent-activity.md`). Nothing in S7b needs S6b: ApprovalCard's "Edit first" dialog and `MemoryFixDialog` stay on the shadcn `Dialog` for S6b. **S7b-1 built** (`CodeBlock`; lint bans raw `pre`). **S7b-2 built** (`Disclosure`; `Text working`; the activity steps, the status row, "Thinking…" and `MemoryUsedChip` moved; `.shimmer` deleted) | S7 (S7b-3 after S5b-2a; S7b-5 after S5b-2b) | Approvals, grants, decisions and activity behave as before (walk) |
| **S8 Finish** | Delete `src/components/ui/`; channel-web Tailwind config → restricted preset over `src/composites/**`; suppressions file empty for channel-web; CLAUDE.md invariant #6 → `@project-ax/ui` + "UI work uses the `ax-ui` skill"; shadcn skill → `-c packages/ui`, DS tasks only; DESIGN.md → `packages/ui`; `ax-ui` skill + `build-skill.ts` + CI drift check; final baseline re-run into `packages/ui/eval/results/` | S6b, S7b | Zero UI-rule violations in channel-web; every story axe-clean; §6.1 counts re-recorded |

## Parallelism

```
S1 → S2a → { S2b, S2c, S3, S4, S5a }        S3 → S6a
           S4 + S2c + S6a    → S7  → S7-walk
           S5a + S4 + S2c    → S5b → S5-walk
           S5b + S6a         → S6b → S6-walk
           S7                → S7b
           S6b + S7b         → S8
           S6a + S2b-1       → S2b-2
```

- After S2a, up to six cards can be in flight (S2b, S2c, S3, S4, S5a, then S6a once S3 lands). auto-ship runs
  3 at a time by default, so this drains in waves unless that cap is raised.
- S2a gates everything. Keep it to its listed scope; anything that can wait goes to a later card.
- Within S5b and S6b, split by surface; the component lands with whichever surface PR gets there first and
  the others rebase onto it. S7 splits by component group instead, into four sequential PRs (its plan), because
  every chat surface needs all of its components.
- `eslint-suppressions.json` is one file every card edits, so parallel cards conflict on it. Never hand-merge
  it: after rebasing, take either side and regenerate with `pnpm lint:ui:prune` (plus `pnpm lint:ui:suppress`
  in a card that switches a rule on), then let the CI ratchet check the totals.

**Baseline capture** (part of S1): before the theme swap, capture light/dark × 1440/390 screenshots of every
surface on kind and an axe run, into `packages/ui/eval/results/2026-11-baseline/` (the §6.1 counts are already
in the spec).
