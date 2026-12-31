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

## The look
Quiet, few lines, room to breathe (`packages/ui/DESIGN.md`). The parts draw it. These are the choices a page or composite still makes.

- **Space first.** No lines between rows, under headings or around a block. No boxes to group things.
- **A line is still right** between groups in a menu (`Menu` draws it), above a save bar (`SaveBar` draws it) and beside an agent's own quote (`Markdown` draws it).
- **A list's titles line up with the heading above**, and its highlight reaches 12px past on both sides. Don't pad a `List` to "fix" that, and give anything that clips or scrolls it those 12px.
- **Words on `fill`** take the default text colour, never the muted one.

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
- Every raw HTML element (`div`, `section`, `span`, `p`, headings, lists, tables, form controls, `img`, `iframe`, `pre`, `a`, `button`, `svg`, and also `style`, `link`, `object`, `embed`, `video`, `b`, `small`, `blockquote`, …): the lint message names the part, or sends you here. The only exceptions are phrasing tags that carry meaning rather than layout (`strong`, `em`, `s`, `q`, `bdi`, `br`); they can't take a class.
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
- `pnpm --filter @ax/channel-web storybook`: whole app screens with sample data (`packages/channel-web/stories`). A page you add or change gets a story there, and `stories:update` remakes the screenshots.
