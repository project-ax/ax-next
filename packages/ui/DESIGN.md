---
name: AX
description: Figma-derived workspace system implemented with @project-ax/ui components.
colors:
  light-canvas: "hsl(216.00 17.24% 94.31%)"
  light-panel: "hsl(220.00 42.86% 98.63%)"
  light-card: "hsl(0.00 0.00% 100.00%)"
  light-foreground: "hsl(201.82 8.27% 26.08%)"
  light-muted-foreground: "hsl(201.18 8% 41%)"
  light-primary: "hsl(242.71 63.03% 58.63%)"
  light-primary-soft: "hsl(243.75 100.00% 96.86%)"
  light-action: "hsl(200.00 11.54% 10.20%)"
  light-action-foreground: "hsl(0.00 0.00% 100.00%)"
  light-brand: "hsl(244.09 57.14% 30.20%)"
  light-input: "hsl(245.14 100.00% 93.14%)"
  dark-canvas: "hsl(230.00 15.00% 7.84%)"
  dark-panel: "hsl(226.67 15.25% 11.57%)"
  dark-card: "hsl(226.15 14.94% 17.06%)"
  dark-foreground: "hsl(220.00 13.04% 90.98%)"
  dark-muted-foreground: "hsl(219.00 11.90% 67.06%)"
  dark-primary: "hsl(245.33 100.00% 82.35%)"
  dark-primary-soft: "hsl(246.92 25.49% 20.00%)"
  dark-action: "hsl(228.00 17.24% 94.31%)"
  dark-action-foreground: "hsl(200.00 11.54% 10.20%)"
  dark-brand: "hsl(248.11 100.00% 92.75%)"
  dark-input: "hsl(250.00 18.99% 30.98%)"
typography:
  welcome:
    fontFamily: "Inter, sans-serif"
    fontSize: "30px"
    fontWeight: 600
    lineHeight: "41px"
  body:
    fontFamily: "Inter, sans-serif"
    fontSize: "15px"
    fontWeight: 400
    lineHeight: 1.5
  navigation:
    fontFamily: "Inter, sans-serif"
    fontSize: "14px"
    fontWeight: 400
  label:
    fontFamily: "Inter, sans-serif"
    fontSize: "12px"
    fontWeight: 400
rounded:
  control: "9px"
  panel: "16px"
spacing:
  canvas-inset: "16px"
  panel-gap: "16px"
  sidebar-inset: "20px"
components:
  button-primary:
    backgroundColor: "{colors.light-action}"
    textColor: "{colors.light-action-foreground}"
    rounded: "{rounded.control}"
    height: "40px"
  navigation-active:
    backgroundColor: "{colors.light-primary-soft}"
    textColor: "{colors.light-primary}"
    rounded: "{rounded.control}"
  panel:
    backgroundColor: "{colors.light-panel}"
    textColor: "{colors.light-foreground}"
    rounded: "{rounded.panel}"
---
# Design System: AX

## Overview

The visual reference is [AX — A different kind of workspace](https://www.figma.com/design/yDka46zOpwgipUxTBWiXuo/?node-id=24-20), page `24:20`: light frame `24:36`, dark frame `31:9`, and the accompanying material notes. Extracted on October 8, 2026. The study uses quiet floating panels, a cool neutral canvas, restrained violet emphasis, and subtly raised controls.

The implementation is `@project-ax/ui` (`packages/ui`): token values live in `src/foundation/tokens.ts`, generated into `theme.css` as `--ax-*` custom properties; parts compile to `ui.css`. channel-web's `index.css` keeps only the chat-visuals token contract (the `var(--ax-*)` aliases, `--radius` and the chart colours `--chart-1` … `--chart-5`), the Inter `@font-face` rules, `@tailwind base` (Preflight), and the page-level rules (`body`, `::selection`, the caret colour and the scrollbar). Frontmatter records the effective values, including the accessibility adaptations below. All surfaces compose `@project-ax/ui` components; channel-web has no shadcn primitives left (S8-1 deleted `src/components/ui/`). The design reference supplies visual treatment; AX retains its current routes, permissions, conversation behavior, and operator branding.

Key characteristics:

- Cool layered surfaces in both light and dark themes.
- Inter typography, soft corners, and quiet shadows.
- Violet selection; monochrome primary actions.
- Original AX mark and pearl orb exported from Figma.

## Colors

These are the reference values, mapped to AX's semantic roles:

| Role / CSS token | Figma light | Figma dark |
|---|---|---|
| Outer canvas / `--ax-bg-canvas` | `#EEF0F3` | `#111217` |
| Floating panel / `--ax-bg-surface` | `#FAFBFD` | `#191B22` |
| Raised surface / `--ax-bg-surface-raised`, `--ax-bg-overlay` | `#FFFFFF` | `#252832` |
| Main text / `--ax-fg-default` | `#3D4448` | `#E5E7EB` |
| Secondary text / `--ax-fg-muted` | `#657076` | `#A1A8B5` |
| Violet emphasis / `--ax-accent` | `#5953D8` | `#ADA5FF` |
| Selected wash / `--ax-accent-soft` | `#F0EFFF` | `#292640` |
| Primary action / `--ax-action` | `#171B1D` | `#EEEFF3` |
| Action text / `--ax-fg-inverse` | `#FFFFFF` | `#171B1D` |
| Wordmark / `--ax-brand` | `#272179` | `#DFDAFF` |
| Composer edge / `--ax-line-input` | `#DFDCFF` | `#45405E` |

The implementation darkens light secondary text to `hsl(201.18 8% 41%)` so small text clears 4.5:1 on muted and canvas surfaces. Error and warning colors are AX extensions because the reference does not specify operational states. Error red is `hsl(0 60% 49%)` in light and `hsl(4 86% 66%)` in dark; both normal and hover treatments are covered by the contrast tests.

Primary-action buttons use `--ax-action`, not the selection color. Hover, border, rule, and popover tokens are implementation extensions in `src/foundation/tokens.ts`. Automatic theme and explicit light/dark overrides share the same values.

## Typography

Inter is the display, navigation, and body family, self-hosted in regular, medium, and semibold weights under `packages/channel-web/public/fonts`. The font license is included. IBM Plex Mono remains the existing code/technical-data font.

- Welcome title: 30px / 41px, semibold.
- Workspace wordmark: 29px, semibold; compact settings and authentication marks retain their existing size variants.
- Body: 15px, regular, 1.5 line-height. The composer's field is 16px below md so iOS doesn't zoom on focus (`ax-text-body-touch`); other fields are still 15px (a follow-up).
- Navigation: labels use the `body` text role, `body-strong` when selected.
- Section labels: 12px, regular, normal tracking and case.

Use the shared label and brand components so scale changes remain consistent. Operational tables may retain their existing compact text sizes. Tables use the package `DataTable`; menus, tooltips and tabs use `Menu`, `Tooltip` and `Tabs` from `@project-ax/ui`.

## Layout

The reference desktop is 1440 × 960. AX uses 16px outer padding (the `lg` token), a 16px panel gap, a 258px expanded sidebar, and 16px panel corners. Workspace and Settings share this frame. The collapsed sidebar and the agent details rail retain their existing behavior.

The reference composer is 820 × 220. AX uses a responsive, centered 900px content column, with its gutters outside it; the inner composer is the spacious (welcome) `Composer`, at least 164px tall at every width (`ax-min-h-composer-roomy`), only for a confirmed empty, editable conversation. Active conversations and Today keep the compact composer. Approval, streaming, error, and past-conversation states retain their existing guards.

Below 768px, outer padding and panel gaps disappear, panels become full-screen, navigation moves into the AppShell drawer, and details keep their existing sheet. The welcome composer has a 164px minimum height. Interactive mobile controls retain at least 44px targets. These responsive choices adapt the desktop-only reference to AX's current mobile flows.

On tablets below 1024px, agent details use the existing sheet while the navigation sidebar stays inline. This leaves room for the conversation and its composer when both desktop side columns would squeeze them. Agent settings keep their existing 768px breakpoint. The welcome group centers only when it fits; shorter windows keep its beginning reachable through normal scrolling.

## Elevation & Depth

Depth combines tonal layering and diffuse shadows. Panels float slightly above the canvas. Shadows are the `elevation` tokens in `tokens.ts`, with separate light and dark values: `flat` (none), `raised` and `overlay`. Cards and panels take `raised`; popovers, menus and dialogs take `overlay`. Buttons draw no shadow: a secondary button is a raised surface with a border, and a primary one is the solid action fill.

- `raised`: light `0 7px 18px hsl(222 18% 72% / 0.08)`; dark `0 7px 18px hsl(0 0% 0% / 0.22)`.
- `overlay`: light `0 12px 40px -8px hsl(220 18% 40% / 0.18), 0 2px 6px hsl(220 18% 40% / 0.04)`; dark `0 12px 40px -8px hsl(0 0% 0% / 0.5), 0 2px 6px hsl(0 0% 0% / 0.22)`.

## Shapes

Use 9px control corners and 16px panel/composer corners. Corners are the `radius` tokens: `sm` 7px, `md` 9px, `lg` 16px. Borders are the `line` tokens; the main floating panels rely on tone and shadow.

## Components

**Buttons.** Every button is the package `Button` (or `IconButton`, which takes a required `label`, for an icon-only control). `intent="primary"` uses monochrome action tokens; `secondary` (the default) is subtly raised; `quiet` has no fill until hover. Sizes are `sm` and `md`. `busy` shows the spinner inside the button and ignores presses; the package `Spinner` is never used on its own. A button that goes somewhere is the link form, `href` with `onNavigate` (in-app routes pass the route's link props), so it stays a real `<a href>` and Cmd- or middle-click opens a new tab; `download` saves a file. A link to another site inside a sentence is `ExternalLink` (a new tab; only an absolute http(s) URL becomes a link). A button that starts a removal takes `tone="danger"`: red words on a quiet or secondary button. The removal itself still asks through `ConfirmAction`, whose confirm is the only solid red button. A compact row of pressable items (side-panel toggles, tool verdicts, days of the week) is `ToggleGroup`, single or multiple; a rule between blocks is `Divider` (an `<hr>`, or `role="separator"` when vertical, so screen readers announce it; there is no decorative-only form yet). Preserve visible focus rings and disabled behavior. An icon inside words is `Icon` (12px, decorative unless labelled; a tone for meaning).

**Cards and fields.** `Card` uses the raised surface with panel corners and shadow. Fields come from `@project-ax/ui` (`TextField`, `TextArea`, `Select`, `Combobox`, `Checkbox`, `Switch`, `RadioGroup`, `Fieldset`, `Form`, `FormActions`); each takes a required `label`. Settings pages save through `SaveBar`: it appears only while something is unsaved, sticks to the bottom of what it saves (the page keeps a focused control clear of it), and offers Discard and Save. A save that lands says so in a toast, never a "Saved." line.

**Editor pages.** The task and routine editors, including Workspace defaults, are pages built on `EditorPage` (a `DetailPage`), not dialogs. Each has a link (`/workspace/tasks/new`, `/workspace/tasks/<agentId>/<routineId>/edit`, and the routine paths under `/workspace/settings/routines/`). The opener pushes it with `{ returnTo }` in `history.state`, so the back link returns where the editor was opened from, even after a reload. A pasted link falls back to the route's parent. Edit pages save through `SaveBar`. Create pages end with Cancel and their own submit label. Leaving with unsaved edits, by link, Back or the sidebar, asks "Discard unsaved changes?". Settings has URLs too: `/workspace/settings/<tab>` and `/workspace/settings/routines/<category>`. They sit under `/workspace` because `/admin` and `/settings` are API paths. The skill editor, the agent editor and Promote skill are pages too, all under `/workspace/settings`: `skills/new`, `skills/agents/<agentId>/new`, `skills/<skillId>/edit`, `skills/workspace/new` and `skills/workspace/<skillId>/edit` (admin), `agents/new`, `agents/<agentId>/edit`, and `agents/<agentId>/authored/<skillId>/promote` (admin). The agent editor keeps its Skills and Authored Skills sections on its own page, and unsaved skill attachments ask before leaving, as the form does. The connector editors are pages too, all under `/workspace/settings` and admin-only: `connectors/new` (the remote MCP server form), `connectors/new/general`, `connectors/<connectorId>/edit`, `connectors/requests/<connectorId>/set-up`, `connectors/directory` (the directory, which is not an editor) and `connectors/directory/set-up`. A listing's "Set it up" is handed over in memory, so a reload on that last path says there is no listing.

**Navigation.** Every navigation row is `NavItem` from `@project-ax/ui`: one selected style (`aria-current`, accent-soft fill), in the column, the icon rail and the drawer. Section labels come from `NavSection`. Existing unread/status marks keep their semantics.

**Pages.** A page's frame comes from its page type in `@project-ax/ui`: `ListPage` (lists), `SettingsPage` (settings forms), `DetailPage` (one thing; `back` is required) and `WorkspacePage` (a workspace with a pinned edge). Every page in the app frame has one 900px column (the `wide` token), and so does `Thread`; side padding sits outside it, so titles, bodies and footers keep the same edges from page to page. The type renders the one `h1`, plus back, actions, the primary action, the description, a `status` beside the title and the scope marker. `back` is either `{label, onBack}` or a real link `{label, href, onNavigate}`, so open-in-new-tab keeps working. The type also owns width, padding, scrolling, the spacing between the page's blocks, and the phone nav button. `DetailPage` scrolls as one page under a header that sticks on desktop. `WorkspacePage` never scrolls its header, `top` or `footer`; its `body` is `scroll`, or `fill` when a child such as `Thread` does the scrolling. `SettingsPage` takes an optional `nav`: a column the sidebar's width (258px, not sticky) beside the body under the header, inside the same column. `WorkspacePage` takes an optional `aside` (`{label, size, title, meta, content}`): `default` is 360px, `wide` is half the page with a 480px floor. With `presentation: 'sheet'`, plus `onClose` (and `ownClose` when the content has its own close), the same aside is a modal side sheet at the right edge instead of a column, at its own size's width (`default` the narrow 360px, `wide` the `sheet-wide` width, the viewport less 24px), and never wider than `sheet-wide`, so a strip of the page always shows beside it; the caller chooses by its own breakpoint, and closing it returns focus to the control that opened it. The aside pads and scrolls its content in both presentations. With a `title` it draws a heading row (the title at level 2, `meta` beside it, clear of the sheet's Close) and its content opens at level 3; untitled, it draws the padded content only, opening at level 2. Popovers are the package `Popover`; its anchored form takes a `trigger`, `open`, `onOpenChange` (with a close reason, `'escape'` or `'outside'`) and a `label` that is our words only. `density="compact"` makes the header one row: the h1 truncates and carries a `title`, with no description or back. The Settings pages, Tasks, Task, the check-in, Today, the agent view (compact header, the panel in its aside, which becomes a sheet below `lg`) and Agent settings (one `SettingsPage`, `nav` from `lg`, stacked below it) no longer hand-build any of these. The full-screen pages have two more types, for pages with no shell: `FocusPage` (480px, centred) takes a brand slot, a "Step n of N" line, and a title that may carry inline markup; `BasePage` (900px) shows a title, description and primary action, and its body fills the screen. Both scroll the document and render their own `main`. Every page is on a page type, and lint bans raw `h1` and `header` in channel-web.

**Sections.** `Section` is the one way to title a block. Its heading level comes from how deeply it is nested. `scope="workspace"` adds the marker "Workspace setting — applies to everyone". `titleHidden` keeps the heading for screen readers only (with no action, description or scope marker it takes no space: the body starts at the top of the section), and `titleRef` lets a caller move focus to the title. `Text` takes `wrap`: `words` breaks long words, `lines` also keeps line breaks. A short bulleted list built from data (a few names, each maybe with a link or a button) is `BulletList`: it looks like Markdown's list, and its `label` names it for screen readers.

**Composer.** The package `Composer`: a bordered, growing field with Attach (through `FilePicker`), any tools and Send/Stop; Enter sends and Shift+Enter adds a line. Draft ownership, file validation and Stop behavior stay with its callers.

**Conversation.** The package `Thread` scrolls the turns and keeps the newest line in view while you're at the end (it stays put once you scroll up); the composer sits in its footer. Each turn is a package `Message`: a person's words in a capped bubble (plain text, line breaks kept), an agent's reply beside its avatar with one clock under it. `TurnAnchor` marks a turn so a memory can jump to it and highlight it.

**Brand and welcome artwork.** `AxDesignMark` chooses the original light/dark Figma SVG. `BrandMark` continues honoring operator-provided icon or full logos; in dark mode a logo with no dark variant is inverted (`Image invert`). All three draw through the package `Image`, at token sizes. With no logo, and beside an icon logo on the sign-in, boot and setup pages, the name is the `BrandWordmark` composite (display size; the brand colour when there is no logo); beside an icon logo in the sidebar it is body text. Admin › Branding previews the logo on a light and a dark tile (`LogoPreviewTile`), whatever the app's theme. The pearl orb is decorative and appears only in the confirmed empty conversation. SVG assets are in `src/assets/design`; asset provenance is recorded there.

**Motion.** Keep existing brief interaction transitions. Global reduced-motion preferences shorten transitions and animations and disable smooth scrolling.

## Do's and Don'ts

- Do compose `@project-ax/ui` components; put markup nothing fits in a composite in `packages/channel-web/src/composites/`.
- Do use semantic tokens for every surface, state, and foreground.
- Do keep canvas, panel, and raised surfaces distinct.
- Do preserve authentication, approval, error, focus-restoration, and streaming behavior when changing presentation.
- Do title a block with `Section`, not a `Heading` inside a `Card`.
- Don't hand-build a page header, an `h1` or a page `max-w`. A page's title and width come from its page type.
- Don't replace operational state colors with brand colors.
- Don't add reference-only navigation or mock product behavior to the application.
- Don't load Inter remotely or reconstruct the exported mark/orb with approximate artwork.
