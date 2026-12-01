# S2c — Composites escape hatch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the design system's one escape hatch and its first caller:
- `CustomSection` and `defineComposite` in `@project-ax/ui`;
- the `ax-ui/custom-section`, `ax-ui/composites-only-preset` and `ax-ui/define-composite` lint rules;
- channel-web's `src/composites/` with its own restricted-preset Tailwind build;
- the Task page's reading block, moved behind `CustomSection` as the first composite.

**USER DIRECTIVE (binding on every task, review and before/after comparison), verbatim:** "whenever we compare before and after, make sure the reviewer understands it doesn't have to look exactly the same. what's more important is that the functionality is the same, not the look and feel. the main goal here is to reuse as many UI components (basic and composed) as possible and reduce code that re-implements common UI elements"

For this card that means three things:
- A composite exists for the part no `@project-ax/ui` export covers. Inside it, use the package's exports first, and raw elements plus `ax-` classes only for the rest.
- The reading block may look different after the move (a 22px value instead of 20px, a wider gap when its row wraps). It must do the same things, and its tests drop only assertions that pinned the look.
- A finding needs lost behaviour: a missing action, state, announcement, focus or piece of data.

**Architecture:**
- **Package (Task 1):**
  - `defineComposite({ name, purpose, render })` returns a branded function component whose `displayName` is `name`. Its props type forbids `className` and `style`.
  - `CustomSection({ reason, children })` renders its one composite child and nothing of its own. A dev-only guard reports a child that isn't a composite, or a blank reason.
- **Lint (Tasks 2–4, 6):**
  - `custom-section` checks the page side.
  - `define-composite` checks the composites folder's shape.
  - `composites-only-preset` keeps `ax-` preset classes inside composites, and allows only them there.
  - A second ESLint block turns `no-classname` and `no-raw-elements` off inside `src/composites/` and bans every shadcn module there.
- **Build (Task 5):**
  - `src/composites/composites.css` selects `tailwind.composites.config.ts` with Tailwind's per-file `@config`. That config is the restricted preset, scanning only `src/composites/**/*.tsx`.
  - `main.tsx` imports it after `index.css`.
  - The legacy Tailwind build stops scanning `src/composites/`.
- **First caller (Task 7):** `TaskReadingBlock` moves to `src/composites/` as a composite built from `Stack`, `Inline` and `Text`, plus a small raw SVG. `TaskPage` wraps it in `CustomSection`.

**Tech Stack:**
- React 19, TypeScript.
- Tailwind 3.4.19 (`@config`, the restricted `ax-` preset).
- ESLint 10 flat config and `RuleTester`.
- Vitest + jsdom.
- Storybook 10.6.7, with Playwright and axe in the pinned Docker image.
- No new dependencies.

**Spec:** `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`:
- §4 "Tailwind in two places, nowhere else";
- §5.4 "AX-specific composites stay in channel-web" and "Escape hatch: `CustomSection` + composites";
- §5.5, the rows for tokens, `CustomSection`, composites and the PR report;
- §9.

The roadmap card is **S2c Composites escape hatch** (`docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`). Decisions: `.claude/memory/decisions/2026-11-29-S2C-1.md`.

## Scope

It ships as **one PR, one squash**, on branch `design/project-ax-ui-s2c`. It can't split: the half-wired policy needs `CustomSection`, the rules and `composites.css` to land with their first caller. It is smaller than S4a, which migrated well over a hundred sites; here one widget moves.

**The roadmap's "done when", as this plan reads it:**
- **"A `CustomSection` with no `reason`, or wrapping anything but one composite, fails lint"** is two rules:
  - `custom-section` (Task 2): a static reason, and exactly one child imported from `src/composites/`;
  - `define-composite` (Task 4): every component exported from `src/composites/` is a `defineComposite`.

  Together they make "one composite" checkable file by file.

  `define-composite` is a third rule on top of the card's two. §5.5 marks "Composites use `defineComposite` and live in `src/composites/`" as blocking, and nothing else can check it.
- **"Tailwind outside `src/composites/` fails lint":**
  - outside composites, `className` on a raw element already fails (`no-classname`; only the frozen legacy ones pass);
  - outside composites, any `ax-` class now fails (`composites-only-preset`).

  Legacy Tailwind on a *component* that hasn't been replaced yet (`<Input className="mt-2">`) stays allowed for now. Rulings R12 and R15 switch `no-classname` on area by area as replacements ship (S5–S6, full in S8). Widening it here would freeze thousands of entries that have nothing to comply with yet.

**Out of scope.** Task 8 records each of these as a follow-up:
- the automated PR report of new composites and CustomSections (§5.5); this PR body carries it by hand;
- moving the AX chat composites (S7);
- narrowing the preset's remaining Tailwind default scales;
- lint for `.ts` files.

## Global Constraints

- **Spec §4, verbatim:** "Apps may also use Tailwind, but only inside their composites folder (§5.4 "Escape hatch"), and only through the package's restricted preset (`@project-ax/ui/tailwind-preset`): token scales only (`gap-md`, `text-meta`, `bg-surface`), no default scales, no arbitrary values. An app's Tailwind build scans only `src/composites/**` and emits a small `composites.css`. Pages and screens have no `className` at all."
- **Spec §5.4, verbatim:**
  - "`CustomSection` is the only escape hatch. `reason` (one sentence) is required. Its child must be exactly one element whose component is a composite imported from `src/composites/` — no inline markup."
  - "Composites (`src/composites/*.tsx`) are defined with `defineComposite({ name, purpose, render })`, take typed props, and may use layout primitives, every public export, raw elements, and the restricted Tailwind preset. Still banned there: `style`, arbitrary values, non-token colors, `@radix-ui/*` and package internals."
- **Anti-goal (§3):** "A 'temporary' escape hatch that becomes the main road." A generic duplicate parked in `src/composites/` to dodge consolidation is a failed migration.
- **Component API (§5.3):**
  - no `className`, `style` or `as` props;
  - SSR-safe: no `window` or `document` at module scope or during render;
  - no inline `style=""` in rendered output.
- **Lint rules switch on only with their replacements (R12/R15).** Don't widen `no-classname`, `no-raw-elements` or the page-side `no-internal-imports` list.
- **Suppressions:**
  - Run `pnpm lint:ui:suppress` and `pnpm lint:ui:prune` as separate commands. `suppress` runs only in Task 6, where a rule switches on, and on rebase.
  - Each frozen count may only fall.
  - `node scripts/ui-suppressions-ratchet.mjs origin/main` must print `ok`. Run `git fetch` first; if the shell's `git fetch` is refused, run it through a script.
  - Never hand-merge `eslint-suppressions.json` on a rebase. Take either side and regenerate: `pnpm lint:ui:suppress`, then `pnpm lint:ui:prune`.
- **Design-system writes:** create `.ax-ds-task` in the worktree root before editing `packages/ui` or `packages/eslint-plugin-ui`. It is gitignored; don't commit it.
- **Tests:**
  - Tests on the moved screen use role, label or text queries.
  - Never loosen a behaviour assertion without an equivalent.
  - An assertion that pins only the look (a colour, a pixel size) may be dropped, but only when the task report names it as dropped under the directive.
- **CSS comments:** no `*/` inside a CSS comment. A glob like `**/*` closes it early, which is the S2a `ui.css` header bug.
- **Local runs:**
  - The channel-web suite needs `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock`.
  - Run `pnpm --filter @project-ax/ui build` before channel-web tests and builds. Its components and the preset resolve through `dist/`.
  - Story screenshots come only from `pnpm --filter @project-ax/ui stories:update` (Docker).
  - `--filter` goes before the script name.
- **kind:** every `kubectl` call takes `--context kind-ax-next-dev`. The default context is GKE production.
- **Parallel cards:**
  - Other UI cards in flight (S2b, S5a, …) may touch `eslint-suppressions.json`, `TaskPage.tsx` or `TaskReadingBlock.tsx`.
  - If one merges first and changed the reading block's behaviour, carry that change into the composite.
- **Pre-PR gate** (Task 8):
  - `pnpm build`
  - `pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
  - `pnpm lint`
  - the ratchet
  - `pnpm --filter @project-ax/ui typecheck`
  - `pnpm --filter @ax/channel-web exec tsc --noEmit -p .` (the S3 command; vitest alone tolerates type errors)
- **Compiler settings that bite here:** `tsconfig.base.json` sets `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `verbatimModuleSyntax`. Type-only imports need `import type`, and `CompositeProps`'s `?: never` must hold under exact optional types.

## Review Focus

1. **A page styles or extends a composite through the hatch.** This covers:
   - a `className` or `style` passed to a composite;
   - inline markup, a fragment, text or an `{expression}` inside `CustomSection`;
   - a composite defined inside the page file.

   Each must fail type-check or lint. Pinned by Task 1's type tests, Task 2's invalid table and Task 4's `outsideComposites` cases.
2. **A composite reaches for styling that isn't the preset, indirectly.** This covers:
   - a legacy class kept in a `const` or a `const` map;
   - classes built with `cva`;
   - a raw SVG colour (`fill="#4f46e5"`);
   - a `<style>` element;
   - an off-scale `ax-` class (`ax-p-4`).

   The legacy classes still exist in channel-web's global CSS, so they would silently apply. Pinned by Task 3's invalid table and Task 5's "every `ax-` class compiles" test.
3. **A composite renders nothing** (a task with no reading). `CustomSection` must add no element, so the card's `Stack` gets no empty gap. Pinned by Task 1's `a composite that renders nothing leaves nothing`, and by `TaskPage.test.tsx:1970` (`draws no reading when the latest report has none`), which must pass unchanged in Task 7.
4. **A long, unbroken, agent-written label at 390px.** It must wrap instead of widening the page, and it must stay plain text, never markup. Pinned by Task 7's `a long unbroken label can wrap` and the kept `draws the agent’s label as text`.
5. **`composites.css` missing from the shipped bundle, or in the wrong cascade place.** jsdom never loads CSS, so a broken wiring passes every unit test. The value's `ax-tabular-nums`, the line's `ax-ml-auto` and the label's `ax-min-w-none` would then silently do nothing. Pinned by Task 5's import-order test and Task 7's bundle check (`ax-tabular-nums` is not in `ui.css`).

---

### Task 1: `CustomSection` and `defineComposite` [tier: integration]

**Files:**
- Create:
  - `packages/ui/src/internal/composite.ts` (the brand)
  - `packages/ui/src/components/CustomSection.tsx`
  - `packages/ui/src/components/CustomSection.stories.tsx`
- Modify: `packages/ui/src/index.ts`, `packages/ui/src/__tests__/props.test-d.ts`
- Test: `packages/ui/src/__tests__/custom-section.test.tsx`
- Generated: two PNGs under `packages/ui/stories-test/__screenshots__/`

**Interfaces (produces):**
```ts
// internal/composite.ts — internal, not exported from index.ts
export const COMPOSITE = Symbol.for('@project-ax/ui/composite');
export function isComposite(type: unknown): boolean;   // a function carrying the brand

// components/CustomSection.tsx — exported from index.ts
export type CompositeProps = { className?: never; style?: never };
export interface CompositeDefinition<P> { name: string; purpose: string; render: (props: P) => ReactNode }
export interface CompositeComponent<P> {
  (props: P): ReactNode;
  displayName: string;
  readonly composite: { readonly name: string; readonly purpose: string };
}
export function defineComposite<P extends CompositeProps>(definition: CompositeDefinition<P>): CompositeComponent<P>;
export interface CustomSectionProps { reason: string; children: ReactElement }
export function CustomSection(props: CustomSectionProps): ReactElement;
```

**Behaviour:**
- **`defineComposite`** returns `(props) => definition.render(props)` and attaches:
  - `displayName = name`;
  - a frozen `composite = { name, purpose }`;
  - the brand, via `Object.defineProperty`, non-enumerable.

  `render` runs as the component's body, so hooks are allowed in it.
- **`CustomSection`** returns `children` as is: no element, no wrapper, no visual. `reason` is not rendered.
- **The dev guard** copies `useNestingGuard`'s pattern (`internal/nesting.ts`):
  - it reports from an effect, once per mount;
  - it is skipped when `process.env.NODE_ENV === 'production'`;
  - effects never run on the server.

  It calls `console.error` with this exact copy:
  - `CustomSection: wrap exactly one composite (defineComposite in src/composites/), not inline markup.` when `children` isn't a valid element or `!isComposite(children.type)`. A fragment, an intrinsic element and a plain component all fail.
  - `CustomSection: reason is required — one sentence saying what the design system is missing here.` when `reason.trim() === ''`.

- [ ] **Step 1: Write the failing tests** in `custom-section.test.tsx` (`// @vitest-environment jsdom`). They use `const Demo = defineComposite({ name: 'Demo', purpose: 'Test demo', render: ({ label }: { label: string }) => <Text>{label}</Text> })`.
  - `defineComposite names the component and keeps its purpose`: `Demo.displayName === 'Demo'`, and `Demo.composite` deep-equals `{ name: 'Demo', purpose: 'Test demo' }`.
  - `hooks work in render`: a composite whose render calls `useId()` and puts it on a `<span id>` renders a non-empty id.
  - `CustomSection adds no element of its own`: the `container.innerHTML` of `<CustomSection reason="r"><Demo label="x" /></CustomSection>` equals that of `<Demo label="x" />`.
  - `a composite that renders nothing leaves nothing`: with `render: () => null`, `container.firstChild` is `null`.
  - The guard, with `console.error` spied:
    - a plain function component child → called once, with the first message;
    - a `<div />` child → once;
    - `<><Demo label="x" /></>` → once;
    - `<Demo />` → not called;
    - `reason="  "` → once, with the second message;
    - a bad child inside `<StrictMode>` → still once.
  - `the guard is silent in production`: set `process.env.NODE_ENV = 'production'` for the test and restore it after.
  - SSR: `renderToString` of the `CustomSection` equals `renderToString(<Demo label="x" />)`, and contains no `style=`.
- [ ] **Step 2: Add the type tests** to `props.test-d.ts`. Put each `@ts-expect-error` on a one-line case, so it points at the right error.
  - The file is `.ts`, so it has no JSX. Define its own `Demo` with a render that returns `p.label`, and build elements with `createElement`.
  - `Parameters<typeof Demo>[0]` equals `{ label: string }`.
  - `CustomSection`, each an expected error: `reason` missing; `className`; `children` as an array of two elements; `children` as a string.
  - `defineComposite`, each an expected error: `render` taking `{ className: string }`; `render` taking `{ style?: object }`; `purpose` missing.
- [ ] **Step 3:** Run `pnpm --filter @project-ax/ui test`. Expected: the new tests fail (no such exports).
- [ ] **Step 4: Implement.** Export from `index.ts`: `CustomSection`, `CustomSectionProps`, `defineComposite`, `CompositeDefinition`, `CompositeComponent`, `CompositeProps`. Keep `isComposite` internal.
- [ ] **Step 5: The story.** `CustomSection.stories.tsx`, title `Components/CustomSection`, one story `WrapsOneComposite`.
  - It defines a story-local composite made only of `Stack` and `Text`, and wraps it in `<CustomSection reason="…">`.
  - Story files aren't compiled into `ui.css`, so the story may add no new `ax-` class.
  - Run `pnpm --filter @project-ax/ui stories:update`. Then do the verify run: the same Docker command with `pnpm exec playwright test` and no `--update-snapshots`. Axe and both screenshots must pass. CI's `ui-stories` job runs the same check.
- [ ] **Step 6: Verify.** `pnpm --filter @project-ax/ui test`, `pnpm --filter @project-ax/ui typecheck` and `pnpm --filter @project-ax/ui build` all pass.
- [ ] **Step 7:** Commit `feat(ui): CustomSection and defineComposite — the composites escape hatch`.

### Task 2: `ax-ui/custom-section` [tier: integration]

**Files:**
- Create:
  - `packages/eslint-plugin-ui/lib/composites.js`
  - `packages/eslint-plugin-ui/rules/custom-section.js`
  - `packages/eslint-plugin-ui/__tests__/tester.js`: `RuleTester` wired to vitest, as in `rules.test.js`, exporting `tester` and `tsLanguageOptions`
  - `packages/eslint-plugin-ui/__tests__/custom-section.test.js`
- Modify:
  - `packages/eslint-plugin-ui/index.js`: register the rule
  - `__tests__/rules.test.js`: the plugin-shape list of rule names

**Interfaces (produces):**
```js
// lib/composites.js — shared by Tasks 3 and 4
export function isCompositesFile(filename); // true when the posix path has a `src/composites/` segment (any depth)
export function importsFromComposites(source, filename);
// true for '@/composites' and '@/composites/…'; for a relative source, true when
// path.posix.join(dirname(filename), source), normalized, has a `src/composites` segment;
// false when filename has no directory (RuleTester's '<input>')
// rule 'ax-ui/custom-section', no options; messageIds: missingReason, staticReason, oneComposite, notComposite, directProps
```

**Behaviour:**
- **Elements checked:** any `<X>` where `X` is the literal name `CustomSection`, or a local name bound to `CustomSection` imported from `@project-ax/ui` (`import { CustomSection as CS }`). Matching the literal name too fails closed on a home-made `CustomSection`.
- **`reason`:**
  - It must be a static string: `reason="…"`, `reason={'…'}` or a template with no `${}`.
  - After trimming it must be non-empty.
  - Missing or blank → `missingReason`.
  - Anything else → `staticReason`: a variable, a call, a template with expressions, or a bare `reason`.
  - It is static because the harvester and the PR report read reasons from source and never run it (§9).
- **A spread** (`{...p}`) or **a `children=` attribute** → `directProps`.
- **Children:**
  - Ignore whitespace-only text and `{/* comments */}`.
  - What's left must be exactly one JSX element; otherwise `oneComposite`, reported on the `CustomSection` opening tag. That rules out a fragment, text and an `{expression}`.
  - A lowercase (intrinsic) child is markup → `oneComposite`.
  - A capitalized child must come from a value import (not `import type`) whose source passes `importsFromComposites`. Otherwise `notComposite`, with data `name`.
  - A member-expression child (`<C.Grid />`) → `notComposite`.
  - The composite's own props and children aren't checked: markup a page passes in is still linted as page code.
- **Messages (exact):**
  - `missingReason`: `CustomSection needs reason="…": one sentence saying what @project-ax/ui is missing here.`
  - `staticReason`: `CustomSection's reason must be a plain string, so it can be read without running the code.`
  - `oneComposite`: `CustomSection wraps exactly one composite — a single <Component /> from src/composites/, with no markup, text, fragment or {expression} around it.`
  - `notComposite`: `<{{name}}> is not imported from src/composites/. CustomSection wraps only a composite (defineComposite in src/composites/).`
  - `directProps`: `Pass CustomSection its reason and its one composite child directly, not through a spread or a children prop.`

**Fixtures for the tables:**
- `PAGE = '/r/packages/channel-web/src/components/workspace/Page.tsx'`
- `IMP = "import { CustomSection } from '@project-ax/ui';\nimport { Grid } from '@/composites/Grid';\n"`

| Valid (filename `PAGE` unless noted) | Why |
|---|---|
| `IMP` + `<CustomSection reason="No pattern for a week grid."><Grid weeks={w} /></CustomSection>` | the canonical form |
| the same with `import { Grid } from '../../composites/Grid'` | relative; resolves to `/r/packages/channel-web/src/composites/Grid` |
| children `\n  {/* why */}\n  <Grid />\n` | whitespace and comments ignored |
| `reason={'No pattern.'}`; ``reason={`No pattern.`}`` | static forms |
| `import { CustomSection as CS }` + `<CS reason="x"><Grid /></CS>` | alias |
| `import Grid from '@/composites/Grid'` | default import |
| `<CustomSection reason="x"><Grid>text</Grid></CustomSection>` | the composite's own children aren't checked |
| a file with no `CustomSection` | — |
| filename `/r/packages/channel-web/src/composites/Week.tsx`, `import { Grid } from './Grid'` | a composite inside a composite |

| Invalid (filename `PAGE` unless noted) | Errors (RuleTester wants them in source order) |
|---|---|
| `<CustomSection><Grid /></CustomSection>` | `missingReason` |
| `reason=""`; `reason="   "` | `missingReason` |
| `reason={why}`; ``reason={`No ${x}`}``; `<CustomSection reason>` | `staticReason` |
| two `<Grid />` children | `oneComposite` |
| text child `Hello`; `<div />` child; `<><Grid /></>` | `oneComposite` |
| `{grid}`; `{ok && <Grid />}`; self-closing `<CustomSection reason="x" />` | `oneComposite` |
| `<Card />` imported from `@project-ax/ui` | `notComposite` |
| `<X />` imported from `@/components/workspace/X` | `notComposite` |
| a locally defined `function Local()`, used as `<Local />` | `notComposite` |
| `import * as C from '@/composites/Grid'` + `<C.Grid />` | `notComposite` |
| `import type { Grid } from '@/composites/Grid'` + `<Grid />` (TS parser) | `notComposite` |
| `import { Grid } from './composites/Grid'`, which resolves to `…/workspace/composites/Grid` | `notComposite` |
| `import { Grid } from '../composites/Grid'` with no filename | `notComposite` |
| `<CustomSection {...p}><Grid /></CustomSection>` | `directProps`, `missingReason` |
| `<CustomSection reason="x" children={<Grid />} />` | `directProps`, `oneComposite` |
| alias `CS`, no reason | `missingReason` |

ESLint 10's `RuleTester` rejects duplicate cases and placeholders without `data`. Keep the cases distinct, and pass `data` for `notComposite`.

- [ ] **Step 1:** Write `tester.js` and the failing tests from the tables.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/eslint-plugin-ui test`. Expected: fails.
- [ ] **Step 3:** Implement the helper and the rule, register the rule in `index.js`, and add `custom-section` to the shape list in `rules.test.js`.
- [ ] **Step 4:** Run the same command. Expected: pass.
- [ ] **Step 5:** Commit `feat(eslint-plugin-ui): custom-section — a static reason and exactly one composite`.

### Task 3: `ax-ui/composites-only-preset` [tier: integration]

**Files:**
- Create: `packages/eslint-plugin-ui/rules/composites-only-preset.js`, `packages/eslint-plugin-ui/__tests__/composites-only-preset.test.js`
- Modify: `index.js`, the shape list in `rules.test.js`

**Interfaces:**
- **Consumes:** `isCompositesFile` and `tester` (Task 2).
- **Produces:** rule `ax-ui/composites-only-preset`, no options. MessageIds: `presetOnly`, `compositesOnly`, `rawColor`, `noStyleElement`, `noCva`.

**Behaviour:**
- **Where classes are read, in both directions:** `className` and `class` attribute values, and the arguments of `cn`, `clsx` and `cx` calls.
- **The walk** copies `no-arbitrary-values`' shape: string literals, template quasis and expressions, arrays, both branches of a conditional, `+`, object keys and values, and TS `as`/`satisfies`/`!`. Of object keys it reads only string literals (clsx's `{ 'ax-x': on }`); an identifier key is a name, not a reference, so never resolve it. It changes three things:
  - `a && b` reads only `b`, because `a` is a condition; `||` and `??` read both sides;
  - an `Identifier` that resolves to a `const` declared in the file reads that const's initializer. Resolve it by walking `context.sourceCode.getScope(node)` and its `.upper` chain for `scope.set.get(name)`, and read each binding once (cycle guard);
  - a `MemberExpression` reads its object, so `TONE[tone]` reads every value of `const TONE = {…}`.
- **Leave `no-arbitrary-values` untouched.** Its frozen totals would move, and the ratchet lets a total rise only through an options change.
- **Tokens:** split on whitespace and drop empty tokens. The utility is the part after the last `:`, without a leading `!` and then without a leading `-`.
- **Inside composites** (`isCompositesFile`):
  - every utility must start with `ax-`; otherwise `presetOnly`, with data `token` (the token as written);
  - `fill`, `stroke`, `color`, `stopColor`, `floodColor` or `lightingColor` with a static string value → `rawColor` (data `value`), unless the value is `none`, `currentColor`, `transparent` or `inherit` (any case) or starts with `url(`;
  - a `<style>` element → `noStyleElement`;
  - a `cva(…)` call → `noCva`.
- **Outside composites:** a utility that starts with `ax-` → `compositesOnly`, with data `token`. Strings outside class positions are never read, such as the `'ax-admin'` header and `{ type: 'ax-visual:theme' }`.
- **Reports:** one per offending token.
- **Messages (exact):**
  - `presetOnly`: `Composites use only the restricted preset: ax- token classes (ax-gap-md, ax-text-meta, ax-bg-surface). "{{token}}" is not one.`
  - `compositesOnly`: `ax- classes belong to the design system: only composites in src/composites/ use the restricted preset. Found "{{token}}". Use a @project-ax/ui component, or move this markup into a composite and wrap it in CustomSection.`
  - `rawColor`: `Composites take colours from tokens: use currentColor with an ax- text colour class, or none, instead of "{{value}}".`
  - `noStyleElement`: `A <style> element bypasses the restricted preset. Style a composite with ax- classes.`
  - `noCva`: `Build a composite's class lists with a literal map and cn/cx, not cva: lint can't tell cva's variant names from classes.`

**Fixtures for the tables:** `CMP = '/r/packages/channel-web/src/composites/Grid.tsx'`; `PAGE` as in Task 2. Cases that use `as const` take the TS parser.

| Valid | File |
|---|---|
| `<div className="ax-flex ax-gap-md md:ax-gap-lg hover:ax-bg-surface-raised !ax-p-md -ax-mt-sm ax-group group-hover:ax-text-fg" />` | CMP |
| `<div className={cn('ax-flex', ok && 'ax-gap-sm', { 'ax-font-mono': mono })} />` | CMP |
| `const label = 'Open tickets';` then `<span className={cx(label && 'ax-text-meta')} />` (the left of `&&` isn't read) | CMP |
| `const TONE = { warn: 'ax-text-status-warning', ok: 'ax-text-fg' } as const;` then `<span className={TONE[t]} />` | CMP |
| ``<div className={`ax-flex ${ok ? 'ax-gap-sm' : 'ax-gap-md'}`} />`` | CMP |
| `<svg><polyline stroke="currentColor" fill="none" /><rect fill="url(#g)" /></svg>` | CMP |
| `<X title="flex p-4" aria-label="p-4" />` | CMP |
| `<div className="flex gap-2 max-w-2xl" />` (legacy Tailwind is `no-classname`'s job; `max-w-…` merely contains "ax-") | PAGE |
| `fetch(u, { headers: { 'x-requested-with': 'ax-admin' } })`; `post({ type: 'ax-visual:theme' })` | PAGE |
| `<polyline stroke="#000" />`; `<style>{'p{}'}</style>`; `cva('ax-x')` (checked only inside composites) | PAGE |

| Invalid | File | Errors |
|---|---|---|
| `<div className="flex gap-2" />` | CMP | `presetOnly` ×2 (`flex`, `gap-2`) |
| `<div className="ax-flex md:p-4" />` | CMP | `presetOnly` (`md:p-4`) |
| `cn('text-sm')` | CMP | `presetOnly` |
| `const ROW = 'p-4';` then `<div className={ROW} />` | CMP | `presetOnly` |
| `const TONE = { a: 'text-sm' } as const;` then `<span className={TONE[k]} />` | CMP | `presetOnly` |
| ``<div className={`ax-flex ${ok ? 'gap-2' : ''}`} />`` | CMP | `presetOnly` |
| `<polyline stroke="#4f46e5" />`; `<rect fill="red" />` | CMP | `rawColor` |
| `<style>{'.x{color:red}'}</style>` | CMP | `noStyleElement` |
| `const v = cva('ax-flex');` | CMP | `noCva` |
| `<div className="ax-flex" />`; `<div className="md:ax-gap-md" />` | PAGE | `compositesOnly` |
| `<Button className="w-full ax-mt-md" />` | PAGE | `compositesOnly` ×1 |
| `cn('ax-panel flex')` | PAGE | `compositesOnly` |
| `const C = 'ax-flex';` then `<div className={C} />` | PAGE | `compositesOnly` |
| `<div className="ax-flex" />` with no filename (treated as outside) | — | `compositesOnly` |

- [ ] **Step 1:** Write the failing tests from the tables.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/eslint-plugin-ui test`. Expected: fails.
- [ ] **Step 3:** Implement the rule, register it, and add it to the shape list.
- [ ] **Step 4:** Run the same command. Expected: pass.
- [ ] **Step 5:** Commit `feat(eslint-plugin-ui): composites-only-preset — ax- classes inside composites, and only there`.

### Task 4: `ax-ui/define-composite` [tier: mechanical]

**Files:**
- Create: `packages/eslint-plugin-ui/rules/define-composite.js`, `packages/eslint-plugin-ui/__tests__/define-composite.test.js`
- Modify:
  - `index.js`
  - `rules.test.js`: the shape test now names all eight rules
  - `rules/no-classname.js`: the message only

**Interfaces:**
- **Consumes:** `isCompositesFile` and `tester` (Task 2).
- **Produces:** rule `ax-ui/define-composite`, no options. MessageIds: `useDefineComposite`, `staticDefinition`, `nameMismatch`, `missingPurpose`, `namedExportsOnly`, `outsideComposites`.

**Behaviour:**
- **`defineComposite` callees:** the literal name, and any local alias of `defineComposite` imported from `@project-ax/ui`.
- **Outside composites:** any call to it → `outsideComposites`.
- **Inside composites**, a *component name* starts with an uppercase letter and contains a lowercase one: `TaskReadingBlock` is one, `SPARK_W` is not.
  - **`export const <Name> = …`** with a component name, checked in this order:
    1. the initializer must be a `defineComposite(…)` call, else `useDefineComposite`;
    2. its only argument must be an object literal with no spread, else `staticDefinition`;
    3. its `name` must be a static string equal to `<Name>`, else `nameMismatch` (data `name`);
    4. its `purpose` must be a static, non-empty string, else `missingPurpose`.
  - **`export function <Name>` or `export class <Name>`** → `useDefineComposite`.
  - **`export { <Name> }`**, with no source: the local must be a top-level `const`, checked as above under the exported name. Otherwise `useDefineComposite`.
  - **`export default …`, `export … from '…'` and `export * from '…'`** → `namedExportsOnly`, unless type-only (`export type { X } from`).
  - **Not checked:**
    - types and interfaces;
    - exports that aren't component names (`SPARK_W`, `formatWeek`, `useWeek`);
    - unexported helpers (`function ReadingSparkline`).
- **Messages (exact):**
  - `useDefineComposite`: `Components exported from src/composites/ are made with defineComposite({ name, purpose, render }): export const {{name}} = defineComposite({…}).`
  - `staticDefinition`: `Pass defineComposite an object literal, so its name and purpose can be read without running the code.`
  - `nameMismatch`: `defineComposite's name must be the string "{{name}}" — the name it is exported as.`
  - `missingPurpose`: `defineComposite needs purpose: one plain-string sentence saying what this composite shows.`
  - `namedExportsOnly`: `Export each composite by name from its own file: no default exports or re-exports in src/composites/.`
  - `outsideComposites`: `defineComposite belongs in src/composites/. Define the composite there and import it.`
- **`no-classname`'s message** becomes the text below. Its messageId is unchanged, so no test and no frozen count moves.

  `Pages don't style elements. Use a component from @project-ax/ui (Stack, Inline, Text, …). If none fits, put the markup in a composite in src/composites/ and wrap it in <CustomSection reason="…"> on the page.`

**Fixtures for the tables:** `CMP` and `PAGE` as in Task 3. `DEF = "import { defineComposite } from '@project-ax/ui';\n"`. Cases with TS-only syntax (`export type`, `export type { … } from`) take the TS parser.

| Valid | File |
|---|---|
| `DEF` + `export const Grid = defineComposite({ name: 'Grid', purpose: 'Week grid', render: () => null });` | CMP |
| the same plus `export type GridProps = { a: string }; export const SPARK_W = 96; export function formatWeek() {}; function Cell() { return null; }` | CMP |
| `const Grid = defineComposite({ name: 'Grid', purpose: 'Week grid', render: () => null }); export { Grid };` | CMP |
| aliased `import { defineComposite as dc }`, used as `export const Grid = dc({ name: 'Grid', purpose: 'p', render: () => null })` | CMP |
| ``purpose: `Week grid` ``; `export type { X } from './x'` | CMP |
| a page with no `defineComposite` call | PAGE |

| Invalid | File | Errors |
|---|---|---|
| `export function Grid() { return null; }`; `export class Grid {}` | CMP | `useDefineComposite` |
| `export const Grid = () => null;` | CMP | `useDefineComposite` |
| `function Grid() { return null; } export { Grid };` | CMP | `useDefineComposite` |
| `name: 'Other'`; `name` missing; `name: n` | CMP | `nameMismatch` |
| `purpose` missing; `purpose: ''`; `purpose: p` | CMP | `missingPurpose` |
| `export const Grid = defineComposite(def);`; `defineComposite({ ...def })` | CMP | `staticDefinition` |
| `export default defineComposite({ … })`; `export { Grid } from './Grid'`; `export * from './Grid'` | CMP | `namedExportsOnly` |
| `DEF` + `const X = defineComposite({ name: 'X', purpose: 'p', render: () => null });` | PAGE | `outsideComposites` |

- [ ] **Step 1:** Write the failing tests from the tables.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/eslint-plugin-ui test`. Expected: fails.
- [ ] **Step 3:** Implement the rule and register it. The shape test names all eight rules. Change the `no-classname` message.
- [ ] **Step 4:** Run the same command. Expected: pass.
- [ ] **Step 5:** Commit `feat(eslint-plugin-ui): define-composite — composites are named, purposed and live in src/composites/`.

### Task 5: The composites Tailwind build [tier: integration]

**Files:**
- Create:
  - `packages/channel-web/tailwind.composites.config.ts`
  - `packages/channel-web/src/composites/composites.css`
  - `packages/channel-web/src/__tests__/composites-css.test.ts`
- Modify:
  - `packages/channel-web/tailwind.config.ts`: `content`
  - `packages/channel-web/src/main.tsx`: one import line

**Interfaces (produces):**
- `tailwind.composites.config.ts` default-exports the following, with `axPreset` imported from `@project-ax/ui/tailwind-preset`:

  `{ presets: [axPreset], content: { relative: true, files: ['./src/composites/**/*.tsx', '!./src/composites/**/__tests__/**', '!./src/composites/**/*.test.tsx'] } } satisfies Config`
- `composites.css` is a header comment, then `@config "../../tailwind.composites.config.ts";`, then `@tailwind utilities;`.
- The legacy `tailwind.config.ts` content becomes `['./index.html', './src/**/*.{ts,tsx}', '!./src/composites/**']`, with a one-line comment: composites compile only through the restricted preset.

**Notes:**
- **Already checked with a scratch run on Tailwind 3.4.19:**
  - a CSS file's `@config` picks its own config inside the same PostCSS pipeline;
  - a TS config that imports the ESM preset loads;
  - `relative: true` and `!` globs work;
  - `p-4`, `ax-p-4` and unprefixed classes generate nothing.
- **Import it from `main.tsx`, on the line after `import './index.css';`.** Never `@import` it from `index.css`: Vite inlines `@import`s before Tailwind runs, so one file would carry both configs.
- **Cascade:** loading after `ui.css` lets a composite's own responsive variants win over a duplicated base class.
- **The header comment** says what the file is and where its config lives, with no globs (Global Constraints, CSS comments).
- **Content is `.tsx` only.** The `ax-ui` blocks lint `.tsx` only, so every class this build compiles comes from a file lint has checked.

- [ ] **Step 1: Write the failing test** `composites-css.test.ts` (`// @vitest-environment node`).
  - `composites.css compiles only ax- utilities`:
    - run `postcss([tailwindcss()])` on the file's text, with `from` set to its absolute path so `@config` resolves;
    - walk the rules, skipping keyframes;
    - every selector matches `/^\.(?:[a-z-]+\\:)*ax-/`.
  - `every ax- class a composite uses compiles`:
    - for each `src/composites/**/*.tsx` outside `__tests__`, extract tokens from string literals with the regexes in `packages/ui/src/__tests__/classes.test.ts`;
    - copy that file's `escapeSelector` and its anchored `selectorRe`;
    - expect each selector in the CSS.

    This is vacuous until Task 7 adds the first composite and the file-count assertion.
  - `the restricted preset generates no default-scale or unprefixed class`:
    - build `tailwindcss({ ...compositesConfig, content: [{ raw: 'p-4 ax-p-4 text-sm ax-text-sm bg-white ax-bg-white ax-p-md ax-text-meta' }] })`;
    - the CSS contains `.ax-p-md` and `.ax-text-meta`;
    - it matches none of `/\.p-4\b/`, `/\.ax-p-4\b/`, `/\.text-sm\b/`, `/\.ax-text-sm\b/`, `/\.bg-white\b/`, `/\.ax-bg-white\b/`.
  - `main.tsx loads composites.css right after index.css`: both import lines are present, and the composites line comes later (`indexOf`).
  - `the legacy build doesn't scan composites`: the text of `tailwind.config.ts` contains `'!./src/composites/**'`.
- [ ] **Step 2:** Run `pnpm --filter @project-ax/ui build && pnpm --filter @ax/channel-web test src/__tests__/composites-css.test.ts`. Expected: fails (no such files).
- [ ] **Step 3:** Create the config and the CSS file, and make the two edits.
- [ ] **Step 4: Verify.**
  - The same test command passes.
  - `pnpm --filter @ax/channel-web build` succeeds (`tsc --build`, then `vite build`).
- [ ] **Step 5:** Commit `build(channel-web): composites.css — the restricted preset over src/composites only`.

### Task 6: Lint wiring and the switch-on [tier: sensitive]

It is sensitive because it writes one-way state: whatever `eslint-suppressions.json` freezes here may only go down afterwards.

**Files:**
- Modify:
  - `eslint.config.mjs`
  - root `package.json` (`lint:ui:suppress`)
  - `eslint-suppressions.json` (regenerated)
  - `scripts/__tests__/ui-lint-wiring.test.js`

**Config:**
- **The channel-web block** (`files: ['packages/channel-web/src/**/*.tsx']`):
  - add `'ax-ui/custom-section': 'error'`, `'ax-ui/composites-only-preset': 'error'` and `'ax-ui/define-composite': 'error'`;
  - update its comment to say which rules are on, and that `src/composites/` has its own block below.
- **A new block, right after it:**
  ```js
  {
    files: ['packages/channel-web/src/composites/**/*.tsx'],
    ignores: ['**/__tests__/**', '**/*.test.tsx'],
    rules: {
      'ax-ui/no-classname': 'off',
      'ax-ui/no-raw-elements': 'off',
      'ax-ui/no-internal-imports': ['error', {}],
    },
  },
  ```
  Its comment says:
  - composites are where channel-web writes Tailwind, through the restricted preset; raw elements and `className` are how they apply it;
  - `style`, arbitrary values and the three new rules are inherited from the block above;
  - the import ban runs at full scope here, because composites use only public exports (§9). The rule's options are written `{}` on purpose: flat config keeps an earlier block's options when a later one gives only a severity, so a bare `'error'` would keep the page-side `uiModules` list;
  - the `ax-ui` plugin comes from the block above, so don't declare it again;
  - keep this `files` glob different from the block above, because the ratchet reads that one block only.
- **`lint:ui:suppress`:** append `--suppress-rule ax-ui/composites-only-preset`. Leave `custom-section` and `define-composite` out: they have nothing to freeze, and outside the script they never can have.

- [ ] **Step 1: Write the failing wiring tests** in `ui-lint-wiring.test.js`. They use `lintText` on new paths: `packages/channel-web/src/composites/Probe.tsx` for a composite, and `packages/channel-web/src/components/NewThing.tsx` for a page.
  - `a composite may use ax- classes and raw elements`: `import { defineComposite } from '@project-ax/ui';` with `export const Probe = defineComposite({ name: 'Probe', purpose: 'Wiring probe', render: () => <section className="ax-flex ax-gap-sm"><p>x</p></section> });` gives no `ax-ui/*` message.
  - `a composite can't use legacy Tailwind, style, arbitrary values or shadcn`. Each case is otherwise a valid `Probe`:
    - `className="flex"` → `ax-ui/composites-only-preset`;
    - `style={{}}` → `ax-ui/no-style-prop`;
    - `className="ax-p-[3px]"` → `ax-ui/no-arbitrary-values`;
    - `import { Button } from '@/components/ui/button'` → `ax-ui/no-internal-imports`. `button` isn't in the page-side list, so this proves the full ban.
  - `a composite is defined with defineComposite`: `export function Probe() { return null; }` → `ax-ui/define-composite`.
  - `Tailwind outside composites fails`, in the page path:
    - `<div className="flex" />` → `ax-ui/no-classname`;
    - `<Button className="ax-mt-md" />` → `ax-ui/composites-only-preset`.
  - `CustomSection needs a reason and one composite`, in the page path with `import { CustomSection } from '@project-ax/ui'; import { Probe } from '@/composites/Probe';`:
    - `<CustomSection><Probe /></CustomSection>` → `ax-ui/custom-section`;
    - `<CustomSection reason="x"><div /></CustomSection>` → `ax-ui/custom-section`;
    - `<CustomSection reason="No pattern for a probe."><Probe /></CustomSection>` → no `ax-ui/custom-section` message.
  - `the composites block keeps every inherited rule`: `eslint.calculateConfigForFile` on the composites path. Read each rule's severity from `v[0]`; it may be a number or a string, so normalize it.
    - Severity 2: `no-style-prop`, `no-arbitrary-values`, `custom-section`, `composites-only-preset`, `define-composite`, and `no-internal-imports`, whose options are `{}`.
    - Severity 0: `no-classname`, `no-raw-elements`.
- [ ] **Step 2:** Run `pnpm test:scripts ui-lint-wiring`. Expected: fails.
- [ ] **Step 3:** Make the config and script edits.
- [ ] **Step 4: The switch-on**, each command separate:
  1. Print the per-rule totals of `eslint-suppressions.json`.
  2. Run `pnpm lint:ui:suppress`.
  3. Run `pnpm lint:ui:prune`.

  **Expected:** `git diff -U0 eslint-suppressions.json` adds `ax-ui/composites-only-preset` entries and changes no existing `count`.
  - The new entries are about 12, all hand-written `ax-*` classes from `src/index.css`: `ax-brand`, `ax-md`, `ax-pearl`, `ax-composer-well`, `ax-composer`, `ax-composer-welcome`, `ax-composer-input`, `ax-app-frame`, `ax-app-panels`, `ax-panel`.
  - They sit in `BrandMark`, `Markdown`, `workspace/AgentConversation`, `workspace/ChatComposer`, `workspace/WorkspaceShell`, `workspace/WorkspaceSidebar` and `admin/AdminPane`.
  - Any other hit: if it is another class hand-written in `src/index.css`, freeze it too and list it. If the restricted preset generates it, it is a real preset class outside composites: fix it instead of freezing it, and report it.
  - Report the frozen total and the files.
- [ ] **Step 5: Verify.**
  - `pnpm lint` exits 0.
  - `node scripts/ui-suppressions-ratchet.mjs origin/main` prints `ax-ui/composites-only-preset switched on in this range: frozen N (base 0)` and `ok`.
  - `pnpm test:scripts` passes, including the untouched `ui-suppressions-ratchet.test.js`.
- [ ] **Step 6:** Commit `feat(lint): the composites escape hatch is enforced — CustomSection, composites folder and preset rules on`.

### Task 7: The first caller — the Task page's reading [tier: sensitive]

**`security-checklist`: required (light).** This task moves the code that renders the agent-written reading label, which is untrusted model output.

**Files:**
- Move (`git mv`, then edit):
  - `packages/channel-web/src/components/workspace/TaskReadingBlock.tsx` → `packages/channel-web/src/composites/TaskReadingBlock.tsx`
  - `packages/channel-web/src/components/workspace/__tests__/TaskReadingBlock.test.tsx` → `packages/channel-web/src/composites/__tests__/TaskReadingBlock.test.tsx`
- Modify:
  - `packages/channel-web/src/components/workspace/TaskPage.tsx`: the import at `:223`, the call site at `:1372`
  - `packages/channel-web/src/components/workspace/__tests__/no-fixtures.test.ts`
  - `packages/channel-web/src/__tests__/composites-css.test.ts`
  - `eslint-suppressions.json`

**Interfaces:**
- **Consumes:** Task 1's exports, and Tasks 5–6's wiring.
- **Produces:**
```ts
export interface TaskReadingBlockProps { agentName: string; task: TaskDetailReport | null; updates: readonly TaskUpdate[] }
export const TaskReadingBlock: CompositeComponent<TaskReadingBlockProps>;
//   = defineComposite({ name: 'TaskReadingBlock',
//       purpose: 'An agent-reported number and its label, with a decorative trend line and the earlier values in words.',
//       render })
```
- **In `TaskPage`:** `<CustomSection reason="No pattern shows an agent-reported number with its trend line."><TaskReadingBlock agentName={agentName} task={detail.task} updates={detail.updates} /></CustomSection>`, imported from `@/composites/TaskReadingBlock`.

**What must not change:**
1. Nothing renders when `task` is null or has no `reading`. The two `useId` calls stay before that early return.
2. A `section` is named by a visually hidden `h2`, `{agentName}’s reading` (U+2019), through `aria-labelledby`. It is described by a visually hidden `p`, `These are the numbers {agentName} reported at each check-in.`, through `aria-describedby`.
3. The value goes through `formatReading`. The label is a plain React text child: it is agent-written and never markup.
4. With 2 or more readings, the trend SVG sits at the row's end:
   - `<svg>`: width `96`, height `24`, `viewBox="0 0 96 24"`, `aria-hidden="true"`, `focusable="false"`;
   - exactly one `polyline`: `points={sparklinePoints(trend, 96, 24, 2)}`, `fill="none"`, `stroke="currentColor"`, `strokeWidth={2}`, round caps and joins.
5. `Earlier: 12 · 9 · 5` is shown, not visually hidden, when there are earlier values.
6. A long unbroken label wraps instead of widening the page.

**Build it from components first:**
- `Stack gap="xs"`: the row, then the Earlier line;
- `Inline wrap gap="md"`: the row;
- `Text role="meta" inline`: the label;
- `Text role="caption"`: the Earlier line.

Raw elements and `ax-` classes go only where no export fits:
- the `section`, because no component takes `aria-labelledby` or `aria-describedby`;
- the two hidden elements (`ax-sr-only`), because `Heading` and `Text` have no visually hidden option;
- the value's emphasis: `ax-text-title ax-text-fg ax-tabular-nums`, a text role replacing today's 20px;
- the value-and-label group (`ax-flex ax-min-w-none ax-items-baseline ax-gap-sm`, because `Inline` can't shrink) and the label's wrapper (`ax-min-w-none ax-break-words`);
- the SVG (`ax-shrink-0 ax-text-fg-muted`), inside an `ax-ml-auto` wrapper.

Two more edits:
- `ReadingSparkline` stops being exported: nothing imports it.
- Keep the file's TASK-952 doc comment, with its first line now saying it is a composite.

No `scripts/check-*.mjs` visits the Task page, so none changes. Only dated plan docs mention the old path; leave them as history.

- [ ] **Step 1: Move the test file and update it.** Confirm the changed tests fail.
  - Delete `expect(svg).toHaveClass('text-muted-foreground')` and `expect(earlier).toHaveClass('text-[12px]', 'text-muted-foreground')`. They pin only the look (a colour, a size); name both in the report as dropped under the directive.
  - `expect(earlier).not.toHaveClass('sr-only')` → `.not.toHaveClass('ax-sr-only')`. It still says "seen, not only heard".
  - New, `a long unbroken label can wrap`: with `const LONG = 'x'.repeat(40)`, the label's parent has `ax-min-w-none` and `ax-break-words`, and its grandparent has `ax-min-w-none`.
  - Every other assertion stays verbatim: the U+2019 copy, `toHaveAccessibleDescription`, the SVG contract, the null renders, and `<img …>` drawn as text.
  - The `querySelector('svg')` and `polyline` checks stay. A decorative, `aria-hidden` SVG has no role or label to query.
- [ ] **Step 2:** `git mv` the component and rewrite it as above. Make the `TaskPage` import and `CustomSection` edits. `TaskPage.test.tsx` should pass unchanged: it reads the region by name and text.
- [ ] **Step 3: The sweeps.**
  - `no-fixtures.test.ts` also reads the top-level `.ts` and `.tsx` files of `join(import.meta.dirname, '../../../composites')`, so the moved file stays behind the wall. Its `describe` becomes "workspace components and composites".
  - `composites-css.test.ts` gains `expect(files.length).toBeGreaterThan(0)`.
- [ ] **Step 4: Suppressions.**
  - Delete the `packages/channel-web/src/components/workspace/TaskReadingBlock.tsx` entry from `eslint-suppressions.json` by hand. ESLint never prunes entries for a deleted file, and the ratchet fails on them.
  - Then run `pnpm lint:ui:prune`.
  - `TaskPage`'s counts don't change, and the composite has no entry.
- [ ] **Step 5: Gate.**
  - `pnpm --filter @project-ax/ui build`
  - `pnpm --filter @ax/channel-web exec tsc --noEmit -p .`
  - `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm --filter @ax/channel-web test`
  - `pnpm lint`
  - the ratchet → `ok`
  - `pnpm --filter @ax/channel-web build`, then `grep -l 'ax-tabular-nums' packages/channel-web/dist-web/assets/*.css` names the bundle's stylesheet. `ax-tabular-nums` isn't in `ui.css`, so this proves `composites.css` ships.
- [ ] **Step 6: The security note (light):**
  - the label is still only a React text child (the test is kept);
  - no new reach: no network, no dependency, no `dangerouslySetInnerHTML`.

  Record it in the report.
- [ ] **Step 7 (best effort): before and after on kind.** Capture the Task page reading in light and dark, at 1440 and 390, on a task whose reports carry readings.
  - Use the S4 harness: `kubectl --context kind-ax-next-dev port-forward svc/ax-next-host 19090:9090`, and `AX_BACKEND_URL=http://localhost:19090 vite preview` in each worktree.
  - Judge function, not look.
  - If kind or such a task isn't available, say so. The jsdom contract and the bundle check stand.
- [ ] **Step 8:** Commit `refactor(channel-web): the Task page reading is the first composite, behind CustomSection`.

### Task 8: Docs, follow-ups and the full gate [tier: mechanical]

**Files:**
- Modify:
  - `CLAUDE.md:160`
  - `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`: the S2c row (`:42`) and the switch-on bullet (`:17-25`)
  - `docs/superpowers/plans/2026-11-25-project-ax-ui-s3-followups.md`

- [ ] **Step 1: The stale line, `CLAUDE.md:160`.** It says lint bans only arbitrary values and `style`, and that `className`, raw elements and `@/components/ui` imports are still to switch on. All three are on. Replace the paragraph with exactly the text inside this fence, keeping its three-space indent:

  ```markdown
  **Migration in progress (2026-11):** the design system is moving to `@project-ax/ui` (`packages/ui`; design: `docs/superpowers/specs/2026-11-24-agent-first-ui-design.md`). shadcn primitives the package hasn't replaced yet are still fine in channel-web. `pnpm lint` bans arbitrary Tailwind values (`p-[3px]`), the `style` prop, `className` on raw elements, direct `@radix-ui/*` imports, and the raw tags and shadcn imports the package has already replaced; the lists widen as each step ships — see `docs/superpowers/plans/2026-11-24-project-ax-ui-roadmap.md`. When no component fits, put the markup in a composite in `packages/channel-web/src/composites/` (`defineComposite`; Tailwind only through the restricted `ax-` preset) and wrap it on the page in `<CustomSection reason="…">`. Existing violations are frozen in `eslint-suppressions.json` and may only go down — CI's `scripts/ui-suppressions-ratchet.mjs` fails a PR that raises a rule's total. After removing violations, run `pnpm lint:ui:prune`, or lint fails with "There are suppressions left that do not occur anymore".
  ```
- [ ] **Step 2: The roadmap.**
  - **S2c row:** the scope gains `define-composite` (§5.5). The done-when gains **Built**: three rules; the first composite is `TaskReadingBlock` on the Task page.
  - **Switch-on bullet:** "S1, S2a, S3 and S4 are on" becomes "S1, S2a, S2c, S3 and S4 are on", adding S2c's part: `custom-section`, `composites-only-preset` and `define-composite`, plus a `src/composites/` block. That block turns `no-classname` and `no-raw-elements` off there and bans every shadcn module.
- [ ] **Step 3: The follow-ups doc** gains an "S2c follow-ups" section, in the doc's voice:
  - **The automated report of new composites and CustomSections (§5.5).** This PR lists them by hand. A CI job that posts them needs PR-comment write permission and must treat PR text as untrusted, so it is its own card, with `security-checklist`.
  - **The preset still has Tailwind's structural default scales:** font weight, line height, opacity, z-index, border width, grid columns, fractions and filters such as `invert`. So a composite can re-decide weight or leading next to a text role. Decide whether composites get a narrower preset.
  - **What `composites-only-preset` can't see:** a class that reaches a composite through a prop or from another file. That is why `cva` is banned in composites; same-file consts and maps are read.
  - **`.ts` files in `src/composites/` aren't linted**, because the `ax-ui` blocks are tsx-only. The composites build compiles `.tsx` only, so a class kept in a `.ts` helper never takes effect.
  - **The hand-written `ax-*` classes in `src/index.css`** share the preset's prefix and are frozen under `composites-only-preset`. They leave with S5a (the shell) and S7 (composer, markdown, welcome orb).
  - **There is no visually hidden option on `Heading` or `Text`.** The reading composite keeps a raw `h2` and `p` with `ax-sr-only` because of it.
  - **The full shadcn ban in composites** will bite S7 if a chat composite still needs a primitive the package hasn't shipped (Tooltip, Menu). Either land S6a's first, or narrow the composites block deliberately, with the design owner.
- [ ] **Step 4: The full gate.** Each must pass:
  - `pnpm build`
  - `DOCKER_HOST=unix:///Users/vpulim/.orbstack/run/docker.sock pnpm -r --no-bail run test && pnpm test:eslint-rules && pnpm test:scripts`
  - `pnpm lint`
  - `git fetch origin && node scripts/ui-suppressions-ratchet.mjs origin/main` → `ok`
  - `pnpm --filter @project-ax/ui typecheck`
  - `pnpm --filter @ax/channel-web exec tsc --noEmit -p .`

  If a Docker-backed file times out waiting for a container, re-run it alone and report both runs.
- [ ] **Step 5: The PR body** gets:
  - the directive paragraph from this plan's Goal;
  - a "New composites and CustomSections (§5.5)" table: name | purpose | file | reason | where;
  - the ratchet's switch-on line;
  - Task 7's security note;
  - the before/after, or why there isn't one.
- [ ] **Step 6:** Commit `docs: composites escape hatch — CLAUDE.md lint note, roadmap S2c built, S2c follow-ups`.
