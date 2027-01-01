import type { Config } from 'tailwindcss';
import { accent, action, bg, breakpoint, fg, line, motion, radius, space, status, text, width } from '../foundation/tokens.js';

// Restricted preset: every theme key below REPLACES Tailwind's defaults, so only token-backed
// utilities exist (a token name works, a default-scale number does not). Values point at the --ax-* variables in theme.css.

const v = (name: string): string => `var(--ax-${name})`;
const hsl = (name: string): string => `hsl(var(--ax-${name}) / <alpha-value>)`;

// Variable name -> color key: drop a leading `bg-`, fold a trailing `-default`/`-base` into DEFAULT.
function colorEntries(): Record<string, string> {
  const names: string[] = [];
  for (const k of Object.keys(bg.light)) names.push(`bg-${k}`);
  for (const k of Object.keys(fg.light)) names.push(`fg-${k}`);
  for (const k of Object.keys(accent.light)) names.push(k === 'base' ? 'accent' : `accent-${k}`);
  for (const k of Object.keys(action.light)) names.push(k === 'base' ? 'action' : `action-${k}`);
  for (const k of Object.keys(line.light)) names.push(`line-${k}`);
  names.push('brand');
  for (const [tone, themes] of Object.entries(status)) {
    for (const k of Object.keys(themes.light)) names.push(k === 'base' ? `status-${tone}` : `status-${tone}-${k}`);
  }
  const out: Record<string, string> = {};
  for (const name of names) {
    const key = name.replace(/^bg-/, '').replace(/-(default|base)$/, '') || 'DEFAULT';
    out[key] = hsl(name);
  }
  return out;
}

// CSS system colours, for forced-colors: variants only. Under forced colours (Windows High Contrast) the browser repaints
// author fills as Canvas and author borders and outlines as CanvasText, but keeps a system colour an author names; a
// state drawn only with a fill (a switch's track, a checked segment) needs one of these to survive. Outside that mode they
// would ignore the theme, so nothing uses them unprefixed.
const SYSTEM = {
  'system-canvas': 'Canvas',
  'system-text': 'CanvasText',
  'system-highlight': 'Highlight',
  'system-highlight-text': 'HighlightText',
};

// Control sizes: not part of the spacing scale, so they get their own keys (md control 30px, sm 28px, touch target 44px).
const CONTROL = { 'control-sm': '28px', 'control-md': '30px', touch: '44px' };

// Composer's box holds the height of its buttons (composerButton, below), and its text is measured by it. The room the
// action takes beside the text is the button and the gap before it. The room above and below one line of text makes that
// line as tall as the buttons.
const COMPOSER_ACTION = { 'composer-action': `calc(${v('composer-button')} + ${v('space-xs')})` };
const COMPOSER_LINE = { 'composer-line': `calc((${v('composer-button')} - ${v('text-body-line')}) / 2)` };

// A list row's height, with a pointer and with a finger.
const ROW_HEIGHT = { row: '34px', 'row-touch': '48px' };

// Avatar sizes (xs 16, sm 20, md 26, lg 36 px): square boxes, named tokens rather than arbitrary values.
const AVATAR = { 'avatar-xs': '16px', 'avatar-sm': '20px', 'avatar-md': '26px', 'avatar-lg': '36px' };

// The large Image (a chosen picture's preview): a square 128px box.
const IMAGE = { 'image-lg': '128px' };

const keyed = <T extends Record<string, unknown>>(group: T, f: (k: string) => string): Record<string, string> =>
  Object.fromEntries(Object.keys(group).map((k) => [k, f(k)]));

// Tailwind's plugin handler type, reached through Config (its types/config subpath isn't an export).
type PluginHandler = Extract<NonNullable<Config['plugins']>[number], { handler: unknown }>['handler'];

const progressVariants: { handler: PluginHandler } = {
  handler: ({ addVariant }) => {
    addVariant('progress-track', '&::-webkit-progress-bar');
    addVariant('progress-fill', ['&::-webkit-progress-value', '&::-moz-progress-bar']);
  },
};

// own-icons: the icons drawn straight in an element. A button whose words are cut off (ButtonBase, in a tight row) keeps
// them whole: an SVG clips what it draws, so a row gives it no smallest width and squashes it along with the words.
const ownIconsVariant: { handler: PluginHandler } = {
  handler: ({ addVariant }) => {
    addVariant('own-icons', '& > svg');
  },
};

// The height of Composer's buttons as one value: the touch target, then the md control from md. The text's margin and
// padding are worked out from it instead of having an md form of their own, because an app compiles its own few classes
// after ui.css, and a plain margin or padding among them would beat the md one here.
const composerButton: { handler: PluginHandler } = {
  handler: ({ addUtilities }) => {
    addUtilities({
      '.composer-button': { '--ax-composer-button': CONTROL.touch },
      [`@media (min-width: ${breakpoint.md})`]: { '.composer-button': { '--ax-composer-button': CONTROL['control-md'] } },
    });
  },
};

// `open-within`: the element holds an open Radix trigger (a menu, popover or dialog trigger marks itself
// data-state="open"). NavItem keeps its trailing row control visible while that control's menu is open: the menu is
// portaled out of the row, so neither hover nor focus-within still holds. A named variant, because the arbitrary
// `has-[…]` form is banned here and its selector wouldn't start with an ax- class.
const openWithinVariant: { handler: PluginHandler } = {
  handler: ({ addVariant }) => {
    addVariant('open-within', '&:has([data-state="open"])');
  },
};

// `highlight`: the element carries `data-highlight`. A conversation turn is pointed at from outside the thread (a memory's
// source link sets and clears the attribute from the DOM, `data-highlight="preview"` on hover, "flash" after a jump),
// so no prop reaches the row and no re-render happens. The turn paints its own highlight from it. A named variant,
// because the arbitrary `data-[…]` form is banned here and its selector wouldn't start with an ax- class.
const highlightVariant: { handler: PluginHandler } = {
  handler: ({ addVariant }) => {
    addVariant('highlight', '&[data-highlight]');
  },
};

// DataTable draws rows as blocks when it is short of room, whatever the screen's width: beside a tablet's sidebar a table
// gets no more than on a phone. `room-narrow` and `room-wide` measure the table's container and differ in where rows start
// to stack. Each side of that width has a variant, so no class is there on both sides for a later stylesheet's copy of a
// bare one to beat. `cell-fit` sizes a cell to its words, up to 240px.
const STACKED = ['@container ax-room-narrow (max-width: 559.98px)', '@container ax-room-wide (max-width: 799.98px)'];
const tableVariants: { handler: PluginHandler } = {
  handler: ({ addVariant, addUtilities }) => {
    addUtilities({
      '.room-narrow': { containerType: 'inline-size', containerName: 'ax-room-narrow' },
      '.room-wide': { containerType: 'inline-size', containerName: 'ax-room-wide' },
      '.cell-fit': { display: 'inline-block', verticalAlign: 'top', width: 'max-content', maxWidth: '240px' },
    });
    addVariant('stacked', STACKED);
    addVariant('tabular', ['@container ax-room-narrow (min-width: 560px)', '@container ax-room-wide (min-width: 800px)']);
  },
};

// `filled`: the element holds something to see, so not only empty boxes and screen-reader-only words. ListRow spaces its
// `below` with it. A named variant, because the arbitrary `has-[…]` form is banned here.
// Tailwind puts the prefix on a class in a variant's selector, so this is ax-sr-only.
const filledVariant: { handler: PluginHandler } = {
  handler: ({ addVariant }) => {
    addVariant('filled', '&:has(> :not(:empty, .sr-only))');
  },
};

// `not-first`: the element follows another one. Section keeps room above its title with it.
const notFirstVariant: { handler: PluginHandler } = {
  handler: ({ addVariant }) => {
    addVariant('not-first', '&:not(:first-child)');
  },
};

// `focus-control`: the element's own input or textarea has keyboard-visible focus. TextField's box draws the field's
// ring from it; focus-within would also light the box around its action button, which draws its own ring.
const focusControlVariant: { handler: PluginHandler } = {
  handler: ({ addVariant }) => {
    addVariant('focus-control', '&:has(> :is(input, textarea):focus-visible)');
  },
};

// `disabled-unchecked`: a checkbox or radio that can't be picked and isn't. Checkbox and RadioGroup dim it with this. A
// named variant, because Tailwind has none for "not checked".
const disabledUncheckedVariant: { handler: PluginHandler } = {
  handler: ({ addVariant }) => {
    addVariant('disabled-unchecked', '&:disabled:not(:checked)');
  },
};

// break-words only wraps a word that would overflow; `anywhere` also lowers the word's min-content width, which a
// table cell needs so a 200-character word doesn't widen the table past a phone screen.
const wrapUtilities: { handler: PluginHandler } = {
  handler: ({ addUtilities }) => {
    addUtilities({ '.break-anywhere': { overflowWrap: 'anywhere' } });
  },
};

// `cell-label` (DataTable, stacked): a cell starts with its column's header, from data-label. The header may hold a name
// someone wrote, so it is isolated. Screen readers already announce the column, so the text alternative is empty where the
// browser knows that syntax. The query is written here because a cell is a labelled line only when stacked.
const cellLabelUtilities: { handler: PluginHandler } = {
  handler: ({ addUtilities }) => {
    const label = {
      '.cell-label::before': {
        content: ['attr(data-label)', 'attr(data-label) / ""'],
        unicodeBidi: 'isolate',
        flexShrink: '0',
        fontSize: v('text-meta-size'),
        lineHeight: v('text-meta-line'),
        color: `hsl(${v('fg-muted')})`,
      },
    };
    addUtilities(Object.fromEntries(STACKED.map((query) => [query, label])));
  },
};

// `text-working` (Text working): while something is in progress, a band of light sweeps across the words. A gradient in
// the muted and default text colours is clipped to the glyphs, and the `working` keyframes move it.
// - The glyph fill turns transparent only where the clip can paint the band through the glyphs (@supports), only when
//   motion is allowed (Text adds both classes as motion-safe:), and never in forced colours.
// - Forced colours drop gradient backgrounds (CSS Color Adjust), and the spec doesn't promise to force the fill colour.
//   So the forced-colors: none gate keeps the words plain there, whatever the browser.
// - It is the fill that turns transparent, not `color`, so a later `color` class can't put solid glyphs over the band
//   (composites.css loads after ui.css and re-emits ax-text-fg and ax-text-fg-muted).
const band = (name: string): string => `hsl(var(--ax-fg-${name}))`;
const workingUtilities: { handler: PluginHandler } = {
  handler: ({ addUtilities }) => {
    const [muted, fg] = [band('muted'), band('default')];
    addUtilities({
      '@media (forced-colors: none)': {
        '@supports ((-webkit-background-clip: text) or (background-clip: text))': {
          '.text-working': {
            backgroundImage: `linear-gradient(90deg, ${muted} 0%, ${muted} 40%, ${fg} 50%, ${muted} 60%, ${muted} 100%)`,
            backgroundSize: '200% 100%',
            '-webkit-background-clip': 'text',
            backgroundClip: 'text',
            '-webkit-text-fill-color': 'transparent',
          },
        },
      },
    });
  },
};

// A pressed button shrinks a little (the `press` scale, under `active:`). Written here for the same reason as the filters below:
// Tailwind's own scale needs the base layer's variables, and this package has none.
const pressUtilities: { handler: PluginHandler } = {
  handler: ({ addUtilities, theme }) => {
    addUtilities({ '.scale-press': { transform: `scale(${theme('scale.press')})` } });
  },
};

// Tailwind's own invert and hue-rotate write `filter: var(--tw-blur) … var(--tw-invert) …` and expect the base layer to
// have set every one of those variables. This package emits utilities only, so the base layer never runs, one unset
// variable makes the whole `filter` invalid, and the picture is left as it was. These two compose through var()
// fallbacks instead: either alone, or both together (an inverted logo keeps its hues).
const FILTER = 'var(--tw-ax-invert,) var(--tw-ax-hue-rotate,)';
const filterUtilities: { handler: PluginHandler } = {
  handler: ({ addUtilities }) => {
    addUtilities({
      '.invert': { '--tw-ax-invert': 'invert(100%)', filter: FILTER },
      '.hue-rotate-180': { '--tw-ax-hue-rotate': 'hue-rotate(180deg)', filter: FILTER },
    });
  },
};

// WebKit and Blink draw their own clear button in a type="search" input. A TextField's action is the one control at
// its end (SidebarChats' "Close search"), so the native one goes: two X's side by side read as a bug.
const searchUtilities: { handler: PluginHandler } = {
  handler: ({ addUtilities }) => {
    addUtilities({
      '.search-no-cancel::-webkit-search-cancel-button': { '-webkit-appearance': 'none', appearance: 'none' },
    });
  },
};

// What floats over the page is lighter than the page in the dark theme, nearly the colour of the page's own hairlines. A
// panel with this draws every hairline inside it (a Divider, a framed picture, the quote mark and the rule in Markdown)
// in the shade made for it.
const overlayLineUtilities: { handler: PluginHandler } = {
  handler: ({ addUtilities }) => {
    addUtilities({
      '.overlay-lines': { '--ax-line-border': 'var(--ax-line-overlay)', '--ax-line-soft': 'var(--ax-line-overlay)' },
    });
  },
};

// A textarea that grows with its text (Composer). `field-sizing: content` sizes it to its content, capped by a max-height
// utility, with no measured height in a style attribute (the CSP forbids inline styles). Where it isn't supported the
// textarea keeps its `rows`, and Composer sets rows from the line count, so explicit lines still grow it.
const fieldSizingUtilities: { handler: PluginHandler } = {
  handler: ({ addUtilities }) => {
    addUtilities({ '.field-sizing-content': { 'field-sizing': 'content' } });
  },
};

// The room a ListRow's words keep beside its trailing controls; with less, the controls go under them. `row-led` is the
// same for words that follow a leading part: 48px more, an lg Avatar and the gap after it. A Composer's text keeps
// `row-words` too, and takes the next line with less.
// The number is measured, and sits between two of the app's screens. In "Memories used" under a reply, a memory has at most
// about 172px beside its note (on a Mac; less in Linux): too little for its second line, so the note has to go under. In
// Routines on a 390px phone, a routine that is off has about 174px beside its switch and buttons, which have to stay. The
// app's screens.spec.ts checks both.
const ROW_ROOM = { 'row-words': '173px', 'row-led': '221px' };

export const axPreset: Config = {
  content: [],
  prefix: 'ax-',
  // invert and hueRotate are replaced by filterUtilities, and scale by pressUtilities: both work without the base layer.
  corePlugins: { preflight: false, invert: false, hueRotate: false, scale: false },
  theme: {
    screens: { ...breakpoint },
    spacing: keyed(space, (k) => v(`space-${k}`)),
    colors: { transparent: 'transparent', current: 'currentColor', ...colorEntries(), ...SYSTEM },
    fontSize: {
      ...Object.fromEntries(
        Object.keys(text).map((role) => [
          role,
          [
            v(`text-${role}-size`),
            {
              lineHeight: v(`text-${role}-line`),
              fontWeight: v(`text-${role}-weight`),
              // The two large roles are set a little tighter.
              ...(role === 'display' || role === 'title' ? { letterSpacing: '-0.012em' } : {}),
            },
          ],
        ]),
      ),
      // The text of a field (TextField, TextArea, Select, Combobox, Composer): 16px below md, so iOS Safari doesn't zoom the page on focus, and the
      // body size from md. One class: theme.css changes the variable at md, so ui.css has no @media font-size rule.
      'body-touch': [v('text-body-touch-size'), { lineHeight: v('text-body-line'), fontWeight: v('text-body-weight') }],
      // Avatar initials, about 38% of the tile (the old AgentTile ratio, floored at 9px).
      'avatar-xs': ['9px', { lineHeight: '1', fontWeight: '500' }],
      'avatar-sm': ['9px', { lineHeight: '1', fontWeight: '500' }],
      'avatar-md': ['10px', { lineHeight: '1', fontWeight: '500' }],
      'avatar-lg': ['14px', { lineHeight: '1', fontWeight: '500' }],
    },
    fontFamily: { sans: v('font-sans'), mono: v('font-mono') },
    borderRadius: keyed(radius, (k) => v(`radius-${k}`)),
    boxShadow: { flat: v('elevation-flat'), overlay: v('elevation-overlay') },
    maxWidth: keyed(width, (k) => v(`width-${k}`)),
    transitionDuration: keyed(motion, (k) => v(`motion-${k}`)),
    scale: { press: '0.95' },
    // `working` moves Text working's band across the words, right to left over its double-width gradient (see
    // workingUtilities). The keyframe name gets the prefix: ax-working.
    animation: {
      none: 'none',
      spin: 'spin 1s linear infinite',
      pulse: 'pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite',
      working: 'working 2s linear infinite',
    },
    keyframes: {
      spin: { to: { transform: 'rotate(360deg)' } },
      pulse: { '50%': { opacity: '0.5' } },
      working: { from: { backgroundPosition: '100% 0' }, to: { backgroundPosition: '-100% 0' } },
    },
    // Added on top of the token scales: control heights (Button, IconButton), the 44px touch target below md, the
    // skeleton block height / 90% line width, the Switch's track (36px: its thumb travels 12px of it, so it doesn't follow a
    // control's size), FileTile's 200px image preview, and the sidebar column (258px expanded,
    // 56px as the icon rail; one width for the workspace and Settings sidebars and the drawer). Menu and Combobox cap their
    // height at half the viewport or the room Radix measured, whichever is smaller; Menu width="trigger" and Combobox are
    // at least as wide as their trigger. Popover publishes its own variables, so it has its own keys. A url Frame (an
    // artifact preview) is never shorter than 480px. The large Image is 128px square. A Composer grows to 40% of the viewport
    // or 320px, whichever is smaller (below md, where the keyboard takes half the screen, 25% or 200px), then scrolls.
    // A bounded CodeBlock (a request's input, a diff) grows to 20rem, then scrolls. A dialog (ConfirmAction, FormDialog) is
    // at most the viewport's height less the overlay's md padding above and below; its body scrolls inside it. A wide
    // sheet aside (WorkspacePage, an artifact being read on a phone) is the viewport less xl, so a strip of the page still
    // shows beside it.
    extend: {
      // The text colour at the theme's fill opacity, and the scrim, which carries its own. Backgrounds only: there is no
      // such text or border colour.
      backgroundColor: {
        fill: `hsl(${v('fg-default')} / ${v('fill')})`,
        'fill-hover': `hsl(${v('fg-default')} / ${v('fill-hover')})`,
        scrim: `hsl(${v('scrim')})`,
      },
      height: { ...CONTROL, ...ROW_HEIGHT, ...AVATAR, ...IMAGE, 'skeleton-block': '160px', 'file-preview': '200px' },
      width: {
        ...CONTROL,
        ...AVATAR,
        ...IMAGE,
        '9/10': '90%',
        switch: '36px',
        narrow: v('width-narrow'),
        sidebar: '258px',
        'sidebar-collapsed': '56px',
        'sheet-wide': `calc(100vw - ${v('space-xl')})`,
      },
      minHeight: { ...CONTROL, ...ROW_HEIGHT, frame: '480px' },
      minWidth: {
        ...CONTROL,
        ...ROW_ROOM,
        form: v('width-form'),
        trigger: 'var(--radix-dropdown-menu-trigger-width)',
        'popover-trigger': 'var(--radix-popover-trigger-width)',
      },
      flexBasis: { ...ROW_ROOM },
      margin: { ...COMPOSER_ACTION },
      maxHeight: {
        menu: 'min(50vh, var(--radix-dropdown-menu-content-available-height))',
        popover: 'min(50vh, var(--radix-popover-content-available-height))',
        composer: 'min(40vh, 320px)',
        'composer-phone': 'min(25vh, 200px)',
        code: '20rem',
        dialog: `calc(100dvh - 2 * ${v('space-md')})`,
      },
      // A shrink-to-fit inline box (StatusBadge) caps at its container so its text can truncate. A file chip is inline
      // too: it hugs a short name and caps at 280px, or at its container when that is narrower.
      // A card with an image preview (FileTile) caps a little wider, at 320px. A person's message (Message) and the files
      // they sent with it take at most 80% of the thread's column, so the two sides of a conversation read apart.
      // An open Popover is at most the narrow width, or the room Radix measured when that is smaller (it mirrors
      // maxHeight.popover). Radix shifts the content along its trigger's edge, so that room is the viewport's width less
      // what Popover keeps free at its edges, and the popover fits a 320px screen, where the narrow width (360px) would not.
      maxWidth: {
        full: '100%',
        'file-chip': 'min(100%, 280px)',
        'file-preview': 'min(100%, 320px)',
        bubble: '80%',
        popover: `min(${v('width-narrow')}, var(--radix-popover-content-available-width))`,
        // A sheet aside of either size (WorkspacePage) is at most the wide sheet's width, so a strip of the page shows
        // beside it to tap, even on a phone no wider than the narrow width.
        'sheet-wide': `calc(100vw - ${v('space-xl')})`,
      },
      // ListRow's stretched primary action needs an empty ::after: Tailwind's after: variant reads --tw-content, which
      // only the base layer sets, and this package emits utilities only. Its focus ring is drawn inside that layer
      // (negative offset) so a scroller around the row can't clip it.
      content: { empty: "''" },
      outlineOffset: { inset: '-2px' },
      // A CodeBlock diff row hangs its wrapped lines under its text. Its start padding holds the xs gutter plus the
      // two-character marker (2ch, in the row's own monospace font), and its first line is pulled back by the same 2ch,
      // so the marker sits in the gutter and every later line starts at the text. A changed row's 2px rail
      // (ax-border-s-2) takes room an unchanged row doesn't have, so an unchanged row pads 2px more and every row's text
      // starts in one column.
      padding: { ...COMPOSER_LINE, 'diff-row': `calc(${v('space-xs')} + 2ch)`, 'diff-row-same': `calc(${v('space-xs')} + 2ch + 2px)` },
      textIndent: { 'diff-row': '-2ch' },
    },
  },
  plugins: [
    // A native <progress> (FileTile) draws its track and fill through vendor pseudo-elements. Each selector is its own
    // rule: a browser drops a whole selector list that names a pseudo-element it doesn't know.
    // A plain { handler } object, not `tailwindcss/plugin`: the preset is a published export and must not import
    // tailwindcss at runtime.
    progressVariants,
    ownIconsVariant,
    composerButton,
    openWithinVariant,
    tableVariants,
    filledVariant,
    notFirstVariant,
    focusControlVariant,
    disabledUncheckedVariant,
    highlightVariant,
    wrapUtilities,
    cellLabelUtilities,
    workingUtilities,
    searchUtilities,
    filterUtilities,
    overlayLineUtilities,
    fieldSizingUtilities,
    pressUtilities,
  ],
};

export default axPreset;
