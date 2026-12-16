---
name: shadcn
description: Design-system tasks only (a (ds) card, with the .ax-ds-task marker). A read-only reference for porting a shadcn/ui or Radix pattern into @project-ax/ui (packages/ui/src/internal): upstream source, docs and examples via shadcn view, docs and search with -c packages/ui. Never add, init or apply. App UI uses the ax-ui skill instead.
user-invocable: false
allowed-tools: Bash(pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 view *), Bash(pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 docs *), Bash(pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 search *)
---

# shadcn/ui

A framework for building ui, components and design systems. Components are added as source code to the user's project via the CLI.

## In ax-next

- **App UI is not this skill's.** Pages in `packages/channel-web` are built from `@project-ax/ui` with the `ax-ui` skill; channel-web has no shadcn install and no `components.json`.
- **Here, shadcn is a reference, not an install.** On a design-system task, read how shadcn builds a part, then write it by hand in `packages/ui/src/internal/` (or `components/`) with the package's own rules: `ax-` preset classes only, `cx` (never `cn`), no arbitrary values, no `className` or `style` in public props, a story per state.
- **Read-only commands**, always with `-c packages/ui` (without it the CLI stops with `monorepo_root`):
  - `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 view <item> -c packages/ui`: the upstream source;
  - `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 docs <item> -b radix -c packages/ui`: docs and examples (the package uses Radix; without `-b radix` the links are Base UI's);
  - `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 search <registry> -q <words> -c packages/ui`.
- **Never** `add`, `init`, `apply` or `migrate`: `packages/ui` has no `components.json` and builds with `tsc` and relative imports, and generated files would be shadcn-styled and unprefixed. The version is pinned on purpose: bump it deliberately. Keep both `--config` flags: `pnpm dlx` ignores the 7-day release-age floor in `pnpm-workspace.yaml`, so the first applies it to the CLI and its dependencies, and the second stops `dlx` reusing a cached install it never checked.
- `10080` mirrors `minimumReleaseAge` in `pnpm-workspace.yaml` (minutes: 7 days), so change both together.
- Everything below is upstream shadcn guidance, kept as background on how shadcn composes a part. Where it disagrees with the package's rules (`cn()`, `bg-primary`, `className` overrides), the package wins. The `npx shadcn@latest` examples below are upstream illustrations: never run them here. The only commands this skill runs are the three above, in exactly that form; `add`, `init`, `apply`, `migrate`, `info`, `diff`, `preset`, `build` and `mcp` are not available.

## Principles

1. **Use existing components first.** Use `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 search <registry> -q <words> -c packages/ui` to check registries before writing custom UI. Check community registries too.
2. **Compose, don't reinvent.** Settings page = Tabs + Card + form controls. Dashboard = Sidebar + Card + Chart + Table.
3. **Use built-in variants before custom styles.** `variant="outline"`, `size="sm"`, etc.
4. **Use semantic colors.** `bg-primary`, `text-muted-foreground` — never raw values like `bg-blue-500`.

## Critical Rules

These rules are **always enforced**. Each links to a file with Incorrect/Correct code pairs.

### Styling & Tailwind → [styling.md](./rules/styling.md)

- **`className` for layout, not styling.** Never override component colors or typography.
- **No `space-x-*` or `space-y-*`.** Use `flex` with `gap-*`. For vertical stacks, `flex flex-col gap-*`.
- **Use `size-*` when width and height are equal.** `size-10` not `w-10 h-10`.
- **Use `truncate` shorthand.** Not `overflow-hidden text-ellipsis whitespace-nowrap`.
- **No manual `dark:` color overrides.** Use semantic tokens (`bg-background`, `text-muted-foreground`).
- **Use `cn()` for conditional classes.** Don't write manual template literal ternaries.
- **No manual `z-index` on overlay components.** Dialog, Sheet, Popover, etc. handle their own stacking.

### Forms & Inputs → [forms.md](./rules/forms.md)

- **Forms use `FieldGroup` + `Field`.** Never use raw `div` with `space-y-*` or `grid gap-*` for form layout.
- **`InputGroup` uses `InputGroupInput`/`InputGroupTextarea`.** Never raw `Input`/`Textarea` inside `InputGroup`.
- **Buttons inside inputs use `InputGroup` + `InputGroupAddon`.**
- **Option sets (2–7 choices) use `ToggleGroup`.** Don't loop `Button` with manual active state.
- **`FieldSet` + `FieldLegend` for grouping related checkboxes/radios.** Don't use a `div` with a heading.
- **Field validation uses `data-invalid` + `aria-invalid`.** `data-invalid` on `Field`, `aria-invalid` on the control. For disabled: `data-disabled` on `Field`, `disabled` on the control.

### Component Structure → [composition.md](./rules/composition.md)

- **Items always inside their Group.** `SelectItem` → `SelectGroup`. `DropdownMenuItem` → `DropdownMenuGroup`. `CommandItem` → `CommandGroup`.
- **Use `asChild` (radix) or `render` (base) for custom triggers.** `packages/ui` uses Radix, so `asChild` (upstream reads the `base` field from `info`, which isn't available here). → [base-vs-radix.md](./rules/base-vs-radix.md)
- **Dialog, Sheet, and Drawer always need a Title.** `DialogTitle`, `SheetTitle`, `DrawerTitle` required for accessibility. Use `className="sr-only"` if visually hidden.
- **Use full Card composition.** `CardHeader`/`CardTitle`/`CardDescription`/`CardContent`/`CardFooter`. Don't dump everything in `CardContent`.
- **Button has no `isPending`/`isLoading`.** Compose with `Spinner` + `data-icon` + `disabled`.
- **`TabsTrigger` must be inside `TabsList`.** Never render triggers directly in `Tabs`.
- **`Avatar` always needs `AvatarFallback`.** For when the image fails to load.

### Use Components, Not Custom Markup → [composition.md](./rules/composition.md)

- **Use existing components before custom markup.** Check if a component exists before writing a styled `div`.
- **Callouts use `Alert`.** Don't build custom styled divs.
- **Empty states use `Empty`.** Don't build custom empty state markup.
- **Toast via `sonner`.** Use `toast()` from `sonner`.
- **Use `Separator`** instead of `<hr>` or `<div className="border-t">`.
- **Use `Skeleton`** for loading placeholders. No custom `animate-pulse` divs.
- **Use `Badge`** instead of custom styled spans.

### Icons → [icons.md](./rules/icons.md)

- **Icons in `Button` use `data-icon`.** `data-icon="inline-start"` or `data-icon="inline-end"` on the icon.
- **No sizing classes on icons inside components.** Components handle icon sizing via CSS. No `size-4` or `w-4 h-4`.
- **Pass icons as objects, not string keys.** `icon={CheckIcon}`, not a string lookup.

### CLI

- **Presets are upstream only.** `preset`, `apply` and `init --preset` write a project's config, CSS and components. Never run them here: `packages/ui` has no `components.json` and its tokens come from its own `foundation/`.

## Key Patterns

These are the most common patterns that differentiate correct shadcn/ui code. For edge cases, see the linked rule files above.

```tsx
// Form layout: FieldGroup + Field, not div + Label.
<FieldGroup>
  <Field>
    <FieldLabel htmlFor="email">Email</FieldLabel>
    <Input id="email" />
  </Field>
</FieldGroup>

// Validation: data-invalid on Field, aria-invalid on the control.
<Field data-invalid>
  <FieldLabel>Email</FieldLabel>
  <Input aria-invalid />
  <FieldDescription>Invalid email.</FieldDescription>
</Field>

// Icons in buttons: data-icon, no sizing classes.
<Button>
  <SearchIcon data-icon="inline-start" />
  Search
</Button>

// Spacing: gap-*, not space-y-*.
<div className="flex flex-col gap-4">  // correct
<div className="space-y-4">           // wrong

// Equal dimensions: size-*, not w-* h-*.
<Avatar className="size-10">   // correct
<Avatar className="w-10 h-10"> // wrong

// Status colors: Badge variants or semantic tokens, not raw colors.
<Badge variant="secondary">+20.1%</Badge>    // correct
<span className="text-emerald-600">+20.1%</span> // wrong
```

## Component Selection

| Need                       | Use                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| Button/action              | `Button` with appropriate variant                                                                   |
| Form inputs                | `Input`, `Select`, `Combobox`, `Switch`, `Checkbox`, `RadioGroup`, `Textarea`, `InputOTP`, `Slider` |
| Toggle between 2–5 options | `ToggleGroup` + `ToggleGroupItem`                                                                   |
| Data display               | `Table`, `Card`, `Badge`, `Avatar`                                                                  |
| Navigation                 | `Sidebar`, `NavigationMenu`, `Breadcrumb`, `Tabs`, `Pagination`                                     |
| Overlays                   | `Dialog` (modal), `Sheet` (side panel), `Drawer` (bottom sheet), `AlertDialog` (confirmation)       |
| Feedback                   | `sonner` (toast), `Alert`, `Progress`, `Skeleton`, `Spinner`                                        |
| Command palette            | `Command` inside `Dialog`                                                                           |
| Charts                     | `Chart` (wraps Recharts)                                                                            |
| Layout                     | `Card`, `Separator`, `Resizable`, `ScrollArea`, `Accordion`, `Collapsible`                          |
| Empty states               | `Empty`                                                                                             |
| Menus                      | `DropdownMenu`, `ContextMenu`, `Menubar`                                                            |
| Tooltips/info              | `Tooltip`, `HoverCard`, `Popover`                                                                   |

## Key Fields

Upstream, `shadcn info` prints a project context with these fields. That output isn't available here: `info` isn't an allowed command and `packages/ui` has no `components.json`, so nothing is injected. The list is kept only so upstream examples make sense; for the real answers, read `packages/ui` itself (relative imports, Radix, the `ax-` Tailwind preset).

- **`aliases`** → use the actual alias prefix for imports (e.g. `@/`, `~/`), never hardcode.
- **`isRSC`** → when `true`, components using `useState`, `useEffect`, event handlers, or browser APIs need `"use client"` at the top of the file. Always reference this field when advising on the directive.
- **`tailwindVersion`** → `"v4"` uses `@theme inline` blocks; `"v3"` uses `tailwind.config.js`.
- **`tailwindCssFile`** → the global CSS file where custom CSS variables are defined. Always edit this file, never create a new one.
- **`style`** → component visual treatment (e.g. `nova`, `vega`).
- **`base`** → primitive library (`radix` or `base`). Affects component APIs and available props.
- **`iconLibrary`** → determines icon imports. Use `lucide-react` for `lucide`, `@tabler/icons-react` for `tabler`, etc. Never assume `lucide-react`.
- **`resolvedPaths`** → exact file-system destinations for components, utils, hooks, etc.
- **`framework`** → routing and file conventions (e.g. Next.js App Router vs Vite SPA).
- **`packageManager`** → use this for any non-shadcn dependency installs (e.g. `pnpm add date-fns` vs `npm install date-fns`).
- **`preset`** → resolved preset code and values for the current project. (from upstream `preset resolve`; not available here).

See [cli.md — `info` command](./cli.md) for the upstream field reference.

## Component Docs, Examples, and Usage

Run `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 docs <component> -b radix -c packages/ui` to get the URLs for a component's documentation, examples, and API reference. Fetch these URLs to get the actual content.

```bash
pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 docs button dialog select -b radix -c packages/ui
```

**When porting a component, run the pinned `docs` command above (with `-b radix -c packages/ui`) and fetch the URLs first.** This ensures you're working with the correct API and usage patterns rather than guessing.

## Workflow

1. **Get project context** — in ax-next nothing is injected, and `info` isn't one of this skill's allowed commands. The project is `packages/ui` itself: read its `src/index.ts` exports and `src/internal/`.
2. **Check what the package already has** — before porting anything, read `packages/ui/src/index.ts` (the exports) and list `packages/ui/src/internal/`. Upstream checks the `components` list and `resolvedPaths.ui` from `info` output, which isn't available here.
3. **Find components** — `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 search <registry> -q <words> -c packages/ui`.
4. **Get docs and examples** — run `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 docs <component> -b radix -c packages/ui` to get URLs, then fetch them. Use `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 view <item> -c packages/ui` to read an item's upstream source.
5. **Install or update** — *upstream only, never here:* `npx shadcn@latest add`. In ax-next, write the part by hand in `packages/ui` (see the top of this file, and [Updating Components](#updating-components) below).
6. **Fix imports in third-party components** — *upstream only (follows `add`):* after adding components from community registries (e.g. `@bundui`, `@magicui`), check the added non-UI files for hardcoded import paths like `@/components/ui/...`. These won't match the project's actual aliases. Upstream uses `info` to get the correct `ui` alias (e.g. `@workspace/ui/components`) and rewrite the imports accordingly. The CLI rewrites imports for its own UI files, but third-party registry components may use default paths that don't match the project.
7. **Review added components** — *upstream only (follows `add`):* after adding a component or block from any registry, **always read the added files and verify they are correct**. Check for missing sub-components (e.g. `SelectItem` without `SelectGroup`), missing imports, incorrect composition, or violations of the [Critical Rules](#critical-rules). Also replace any icon imports with the project's `iconLibrary` from the project context (e.g. if the registry item uses `lucide-react` but the project uses `hugeicons`, swap the imports and icon names accordingly). Fix all issues before moving on.
8. **Registry must be explicit** — When the user asks to add a block or component, **do not guess the registry**. If no registry is specified (e.g. user says "add a login block" without specifying `@shadcn`, `@tailark`, etc.), ask which registry to use. Never default to a registry on behalf of the user.
9. **Switching presets** — *upstream only, never here:* `preset`, `apply` and `init --preset` rewrite a project's config, CSS and components. `packages/ui` has no preset. See [cli.md](./cli.md#presets) for what upstream does.

## Updating Components

Upstream updates an installed component with `add --dry-run` and `add --diff`. Not here: nothing in `packages/ui` was installed by the CLI. To compare a port with upstream, run `pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 view <item> -c packages/ui`, read the upstream source it prints, and apply any change by hand under the package's rules.

## Quick Reference

Allowed here (the only commands this skill runs):

```bash
# Search registries.
pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 search @shadcn -q "sidebar" -c packages/ui

# Get component docs and example URLs (Radix links).
pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 docs button dialog select -b radix -c packages/ui

# Read an item's upstream source.
pnpm dlx --config.minimum-release-age=10080 --config.dlx-cache-max-age=0 shadcn@4.24.1 view @shadcn/button -c packages/ui
```

Upstream only, for reading: these write files or config. Never run them here.

```text
npx shadcn@latest init --name my-app --preset base-nova      # create a project
npx shadcn@latest init --preset base-nova                    # initialize an existing project
npx shadcn@latest apply a2r6bw --only theme,font             # apply a preset
npx shadcn@latest preset decode a2r6bw                       # inspect preset codes
npx shadcn@latest add button card dialog                     # add components
npx shadcn@latest add button --dry-run                       # preview an add
```

**Named presets:** `nova`, `vega`, `maia`, `lyra`, `mira`, `luma`
**Templates:** `next`, `vite`, `start`, `react-router`, `astro` (all support `--monorepo`) and `laravel` (not supported for monorepo)
**Preset codes:** Version-prefixed base62 strings (e.g. `a2r6bw` or `b0`), from [ui.shadcn.com](https://ui.shadcn.com).

## Detailed References

- [rules/forms.md](./rules/forms.md) — FieldGroup, Field, InputGroup, ToggleGroup, FieldSet, validation states
- [rules/composition.md](./rules/composition.md) — Groups, overlays, Card, Tabs, Avatar, Alert, Empty, Toast, Separator, Skeleton, Badge, Button loading
- [rules/icons.md](./rules/icons.md) — data-icon, icon sizing, passing icons as objects
- [rules/styling.md](./rules/styling.md) — Semantic colors, variants, className, spacing, size, truncate, dark mode, cn(), z-index
- [rules/base-vs-radix.md](./rules/base-vs-radix.md) — asChild vs render, Select, ToggleGroup, Slider, Accordion
- [cli.md](./cli.md) — Commands, flags, presets, templates
- [customization.md](./customization.md) — Theming, CSS variables, extending components
