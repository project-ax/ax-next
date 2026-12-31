---
name: AX
description: The look of AX, built from @project-ax/ui parts.
colors:
  light-bg-canvas: "hsl(150 16% 97.6%)"
  light-bg-surface: "hsl(0 0% 100%)"
  light-bg-overlay: "hsl(0 0% 100%)"
  light-bg-muted: "hsl(155 16% 96.5%)"
  light-bg-hover: "hsl(155 14% 94.5%)"
  light-bg-selected: "hsl(155 18% 91.5%)"
  light-fg-default: "hsl(165 22% 10%)"
  light-fg-muted: "hsl(165 7% 38%)"
  light-fg-link: "hsl(164 62% 23%)"
  light-fg-inverse: "hsl(0 0% 100%)"
  light-action: "hsl(164 62% 21%)"
  light-action-hover: "hsl(164 66% 16%)"
  light-line-input: "hsl(160 8% 54%)"
  light-line-message: "hsl(160 8% 78%)"
  light-line-border: "hsl(160 10% 90%)"
  light-line-overlay: "hsl(160 10% 90%)"
  light-line-ring: "hsl(164 55% 34%)"
  light-brand: "hsl(165 22% 10%)"
  light-status-success: "hsl(152 55% 28%)"
  light-status-warning: "hsl(15 85% 36%)"
  light-status-danger: "hsl(8 68% 42%)"
  light-scrim: "hsl(165 22% 10% / 0.32)"
  dark-bg-canvas: "hsl(165 14% 6.3%)"
  dark-bg-surface: "hsl(165 12% 8%)"
  dark-bg-overlay: "hsl(160 9% 16%)"
  dark-bg-muted: "hsl(160 10% 11.5%)"
  dark-bg-hover: "hsl(160 9% 12%)"
  dark-bg-selected: "hsl(160 12% 15.5%)"
  dark-fg-default: "hsl(150 10% 90%)"
  dark-fg-muted: "hsl(155 6% 62%)"
  dark-fg-link: "hsl(158 46% 70%)"
  dark-fg-inverse: "hsl(165 40% 8%)"
  dark-action: "hsl(158 42% 68%)"
  dark-action-hover: "hsl(158 48% 76%)"
  dark-line-input: "hsl(160 8% 44%)"
  dark-line-message: "hsl(160 7% 29%)"
  dark-line-border: "hsl(160 8% 17%)"
  dark-line-overlay: "hsl(160 8% 23%)"
  dark-line-ring: "hsl(158 45% 58%)"
  dark-brand: "hsl(150 10% 90%)"
  dark-status-success: "hsl(152 50% 62%)"
  dark-status-warning: "hsl(15 100% 70%)"
  dark-status-danger: "hsl(10 78% 70%)"
  dark-scrim: "hsl(165 30% 3% / 0.6)"
typography:
  display: { fontFamily: "Libre Franklin, sans-serif", fontSize: "24px", fontWeight: 650, lineHeight: "32px" }
  title: { fontFamily: "Libre Franklin, sans-serif", fontSize: "18px", fontWeight: 650, lineHeight: "24px" }
  heading: { fontFamily: "Libre Franklin, sans-serif", fontSize: "15px", fontWeight: 600, lineHeight: "20px", phoneFontSize: "16px", phoneLineHeight: "22px" }
  subheading: { fontFamily: "Libre Franklin, sans-serif", fontSize: "13px", fontWeight: 500, lineHeight: "18px", phoneFontSize: "14px", phoneLineHeight: "20px" }
  body: { fontFamily: "Libre Franklin, sans-serif", fontSize: "13px", fontWeight: 400, lineHeight: "20px", phoneFontSize: "14px", phoneLineHeight: "20px" }
  body-strong: { fontFamily: "Libre Franklin, sans-serif", fontSize: "13px", fontWeight: 500, lineHeight: "20px", phoneFontSize: "14px", phoneLineHeight: "20px" }
  meta: { fontFamily: "Libre Franklin, sans-serif", fontSize: "12px", fontWeight: 400, lineHeight: "18px", phoneFontSize: "13px", phoneLineHeight: "18px" }
  caption: { fontFamily: "Libre Franklin, sans-serif", fontSize: "12px", fontWeight: 400, lineHeight: "16px" }
  code: { fontFamily: "IBM Plex Mono, monospace", fontSize: "12px", fontWeight: 400, lineHeight: "18px", phoneFontSize: "13px", phoneLineHeight: "20px" }
rounded:
  none: "0"
  sm: "4px"
  md: "6px"
  lg: "10px"
  full: "9999px"
spacing:
  none: "0"
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  section: "32px"
components:
  button-primary:
    backgroundColor: "{colors.light-action}"
    textColor: "{colors.light-fg-inverse}"
    rounded: "{rounded.md}"
    height: "30px"
  navigation-current:
    backgroundColor: "{colors.light-bg-selected}"
    textColor: "{colors.light-fg-default}"
    rounded: "{rounded.md}"
  message-box:
    backgroundColor: "{colors.light-bg-surface}"
    rounded: "{rounded.lg}"
---
# Design System: AX

## Overview

AX is quiet. A plain page, few lines, room to breathe, and one colour that means "press this". Space and type do the sorting, so the words are what we see.

It isn't a stack of rounded floating cards, or a page of tinted boxes. Nothing gets a frame just for being a thing.

The design and its reasons are in [the new look spec](../../docs/superpowers/specs/2026-12-30-new-look-and-layout-design.md). The new layout in that spec (icon rail, list, what's open) isn't built yet. This file describes what is.

The code is the truth. Values live in `src/foundation/tokens.ts`, which generates the `--ax-*` variables in `theme.css`. Parts compile to `ui.css`. A test keeps the colours, type, corners and spacing above equal to the tokens. channel-web's `index.css` adds the font files, the variables charts in chat read (colours, corner and `--chart-1` to `--chart-5`), and a few page rules (reset, `body`, selection, caret, scrollbar, less motion).

## Colors

Light and dark have the same roles. The system setting picks one, unless someone chose.

- **Backgrounds.** The page is `surface`. The sidebar and side panel columns are `canvas`, a faint tint that marks them off with no line. The phone drawer and a side sheet are `surface`. Menus and dialogs are `overlay`. Quoted text and code are `muted`. A row is `hover` under the pointer and `selected` when you're on it.
- **Green** means press this: the main button, links, ticked boxes and switches that are on. It also fills progress bars and marks what's done.
- **Red-brown** words mean something is wrong. **Orange** means something is waiting on you, or needs care. Info has no colour of its own.
- **The product name** is the normal text colour, so it goes with a logo of any colour.
- **`fill`** is the text colour laid lightly over whatever is behind it (6%, 11% pointed at; 9% and 15% in dark). Secondary buttons and your message bubble use it. Words on a fill are never muted: that is too faint there.
- **`scrim`** darkens the page behind a dialog, the phone drawer or a side sheet, in both themes.

Text reaches 4.5 to 1 on every background it can sit on, and a text field's outline reaches 3 to 1. The message box keeps a fainter outline. `contrast.test.ts` checks the pairs.

## Typography

Libre Franklin, one variable font we serve ourselves, in Latin, extended Latin, Vietnamese and Cyrillic. Anything it lacks falls back to the system font. It has no equal-width digits, so asking for them does nothing. Code is IBM Plex Mono, the one font we don't serve ourselves: the app's page loads it from Google Fonts. Where that is blocked, and in charts agents draw, code is in the system's mono.

Sizes come from roles, listed above. Phones (below 768px) read most of them a size up. What you type or pick in a field is 16px on phones, the message box included, or iPhones zoom in.

Use `Text` and `Heading` so a change lands everywhere.

## Layout

The sidebar (258px, or a 56px icon rail) and the page sit flat and touching. Pages beside the sidebar share one centred 900px column, with side padding outside it. Parts space things from the `spacing` scale above. With no boxes, the eye runs down the left edge, so words and icons start where the title does: a highlight reaches out past them, and never pushes them in.

Below 768px the page fills the screen and navigation moves into a drawer. On phones, buttons, rows of options and fields are at least 44px to touch. A checkbox or switch beside its label is smaller. Below 1024px the agent's side panel is a sheet instead of a column, so the conversation keeps its room.

## Elevation & Depth

Pages and panels are flat. Only what floats over them has a shadow: menus, popovers, tooltips, dialogs, drawers, sheets and toasts. That is `overlay`; `flat` draws nothing. High contrast drops fills and shadows, so parts carry transparent borders or outlines that show up there.

## Shapes

6px (`md`) on buttons, fields and rows. 10px (`lg`) on menus, dialogs, message bubbles and the message box. 4px (`sm`) on small things such as inline code. Full rounding for badges and switches.

**Lines.** Reach for space first. No lines between rows, under headings or in tables, and none around a card. An outline means you can type or pick from a list there. A line is right:

- between groups in a menu, and under a menu's search box
- above the save bar, which floats over content
- beside a quote and across a rule in an agent's own Markdown
- under the chosen tab
- down the side of a turn's activity steps
- in red, around a file tile that failed
- where a page asks for one with `Divider` (inside a dialog it takes `line-overlay`, which shows there), or a diff marks a changed line
- around an embedded page (`Frame`) or a picture asked to be `framed`

## Components

**Buttons.** `Button`, or `IconButton` (with a `label`) for an icon alone. 30px (`md`) or 28px (`sm`), so a button lines up with a field; 44px to touch on phones. `primary` is solid green. `secondary`, the default, is a faint fill. `quiet` is nothing until pointed at. None has a shadow. A press shrinks it a little, unless less motion is asked for. `busy` shows a spinner inside and ignores presses. `tone="danger"` puts red words on a button that starts a removal; `ConfirmAction` then asks, and its confirm is solid red. With `href` it is a real link, so Cmd-click opens a tab.

**Toggles.** `ToggleGroup` and segmented `RadioGroup` options are plain when off. On, they take a stronger fill and medium words. A switch is 36px wide.

**Lists and tables.** A list's titles line up with the heading above, and a row's highlight reaches 12px past them on both sides. Whatever clips or scrolls a list needs that room inside it. Rows are at least 34px (48px on phones). Only a row that opens something lights up. `DataTable` separates with space, not a grid. Its first column starts, and its last one ends, where the heading above does.

**Navigation.** `NavItem` and `NavSection`. The current row has the `selected` fill and medium words, the same in the sidebar, rail and drawer. `Sidebar` takes `header`, or `back` for a menu you can leave: its arrow starts where the items' words do. A count of things waiting is an orange badge; the icon rail shows an orange diamond instead.

**Cards, quotes and badges.** `Card` groups by space alone and draws no box. Quoted or preview content is an `InsetBlock`: one tinted level. Only warning and danger badges have a background; neutral, info and success are muted words. A badge shows a mark when it asks for one (`dot`). A `Notice` is tinted, because it asks to be read.

**Fields and dialogs.** Each field takes a `label`. Text fields, pickers and the message box have a visible outline; toggles and switches show their state with a fill. A dialog's title and buttons stay put while the middle scrolls, with 16px of side room inside so a row's highlight isn't cut. Settings save through `SaveBar`, which shows only while something is unsaved; a save that lands says so in a toast.

**Editor pages.** The task and routine editors, including Workspace defaults, are pages built on `EditorPage` (a `DetailPage`), not dialogs. Each has a link (`/workspace/tasks/new`, `/workspace/tasks/<agentId>/<routineId>/edit`, and the routine paths under `/workspace/settings/routines/`). The opener pushes it with `{ returnTo }` in `history.state`, so the back link returns where the editor was opened from, even after a reload. A pasted link falls back to the route's parent. Edit pages save through `SaveBar`. Create pages end with Cancel and their own submit label. Leaving with unsaved edits, by link, Back or the sidebar, asks "Discard unsaved changes?". Settings has URLs too: `/workspace/settings/<tab>` and `/workspace/settings/routines/<category>`. They sit under `/workspace` because `/admin` and `/settings` are API paths. The skill editor, the agent editor and Promote skill are pages too, all under `/workspace/settings`: `skills/new`, `skills/agents/<agentId>/new`, `skills/<skillId>/edit`, `skills/workspace/new` and `skills/workspace/<skillId>/edit` (admin), `agents/new`, `agents/<agentId>/edit`, and `agents/<agentId>/authored/<skillId>/promote` (admin). The agent editor keeps its Skills and Authored Skills sections on its own page, and unsaved skill attachments ask before leaving, as the form does. The connector editors are pages too, all under `/workspace/settings` and admin-only: `connectors/new` (the remote MCP server form), `connectors/new/general`, `connectors/<connectorId>/edit`, `connectors/requests/<connectorId>/set-up`, `connectors/directory` (the directory, which is not an editor) and `connectors/directory/set-up`. A listing's "Set it up" is handed over in memory, so a reload on that last path says there is no listing.

**Pages.** A page's frame comes from its page type in `@project-ax/ui`: `ListPage` (lists), `SettingsPage` (settings forms), `DetailPage` (one thing; `back` is required) and `WorkspacePage` (a workspace with a pinned edge). Every page in the app frame has one 900px column (the `wide` token), and so does `Thread`; side padding sits outside it, so titles, bodies and footers keep the same edges from page to page. The type renders the one `h1`, plus back, actions, the primary action, the description, a `status` beside the title and the scope marker. `back` is either `{label, onBack}` or a real link `{label, href, onNavigate}`, so open-in-new-tab keeps working. The type also owns width, padding, scrolling, the spacing between the page's blocks, and the phone nav button. `DetailPage` scrolls as one page under a header that sticks on desktop. `WorkspacePage` never scrolls its header, `top` or `footer`; its `body` is `scroll`, or `fill` when a child such as `Thread` does the scrolling. `SettingsPage` takes an optional `nav`: a column the sidebar's width (258px, not sticky) beside the body under the header, inside the same column. `WorkspacePage` takes an optional `aside` (`{label, size, title, meta, content}`): `default` is 360px, `wide` is half the page with a 480px floor. With `presentation: 'sheet'`, plus `onClose` (and `ownClose` when the content has its own close), the same aside is a modal side sheet at the right edge instead of a column, at its own size's width (`default` the narrow 360px, `wide` the `sheet-wide` width, the viewport less 24px), and never wider than `sheet-wide`, so a strip of the page always shows beside it; the caller chooses by its own breakpoint, and closing it returns focus to the control that opened it. The aside pads and scrolls its content in both presentations. With a `title` it draws a heading row (the title at level 2, `meta` beside it, clear of the sheet's Close) and its content opens at level 3; untitled, it draws the padded content only, opening at level 2. Popovers are the package `Popover`; its anchored form takes a `trigger`, `open`, `onOpenChange` (with a close reason, `'escape'` or `'outside'`) and a `label` that is our words only. `density="compact"` makes the header one row: the h1 truncates and carries a `title`, with no description or back. The Settings pages, Tasks, Task, the check-in, Today, the agent view (compact header, the panel in its aside, which becomes a sheet below `lg`) and Agent settings (one `SettingsPage`, `nav` from `lg`, stacked below it) no longer hand-build any of these. The full-screen pages have two more types, for pages with no shell: `FocusPage` (480px, centred) takes a brand slot, a "Step n of N" line, and a title that may carry inline markup; `BasePage` (900px) shows a title, description and primary action, and its body fills the screen. Both scroll the document and render their own `main`. Every page is on a page type, and lint bans raw `h1` and `header` in channel-web.

**Sections.** `Section` is the one way to title a block. Its heading level comes from how deeply it is nested. A title has 24px or more above it, so it reads with what it names: on a page, in a dialog, a side panel or a group of fields, side by side, and in a `Stack` with any gap. Other parts (`Card`, `Popover`, `Tabs`, `Disclosure`, `Message`, an opened row, a one-column `Grid`) and a wrapper of your own don't know to add it: there, put the section in a `Stack` with what comes before it. A mark before a title's words sits 8px from them. A section that takes a list's place on the same page takes `back`, in the shape a page does: it sits above the title, its arrow over the title's first letter, and is named by its words alone. `scope="workspace"` adds the marker "Workspace setting — applies to everyone". `titleHidden` keeps the heading for screen readers only (with no action, description or scope marker it takes no space: the body starts at the top of the section), and `titleRef` lets a caller move focus to the title. `Text` takes `wrap`: `words` breaks long words, `lines` also keeps line breaks. A short bulleted list built from data (a few names, each maybe with a link or a button) is `BulletList`: it looks like Markdown's list, and its `label` names it for screen readers.

**Message box.** `Composer` is one line: plus, any tools, the text, Send (or Stop). When the text would get less than 144px, it takes the next line. It grows as you type, the buttons stay at the bottom, Enter sends and Shift+Enter adds a line.

**Conversation.** `Thread` scrolls and follows the newest line until you scroll up. You are on the right, in a bubble. The agent is on the left, with no bubble, picture or name on screen; hidden words say who is speaking. An agent's tables have no grid.

**Brand.** `BrandMark` shows an operator's logo. With none, it shows the name, with the AX mark or, for another name, a dot. A logo with no dark version is inverted in dark mode. The AX mark is drawn in the accent, light and dark. An empty conversation centres a short line and the message box, with no picture. SVG sources are in channel-web's `src/assets/design`.

**Motion.** Brief (120 to 180ms). The reduced-motion setting all but removes it.

## Do's and Don'ts

- Do compose `@project-ax/ui` parts. Markup nothing fits goes in a composite in `packages/channel-web/src/composites/`.
- Do take every colour from a token.
- Do title a block with `Section`, not a `Heading` inside a `Card`.
- Do keep focus rings visible. Composites draw their own controls, so they draw their own rings.
- Do keep sign-in, approval, error, focus and streaming behaviour when changing how something looks.
- Don't draw a line, box or shadow to separate things that space already separates.
- Don't use a state colour as decoration.
- Don't hand-build a page header, an `h1` or a page `max-w`.
- Don't load any more fonts from somewhere else, or redraw the mark.
