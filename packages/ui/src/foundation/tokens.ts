// Design tokens: the single source for @project-ax/ui.
// Colors are bare HSL triplets (no `hsl()`), so Tailwind opacity modifiers keep working.

// `canvas` is the rail, lists and side panels. `hover` and `selected` are a row under the pointer and the row you're on.
export const bg = {
  light: {
    canvas: '150 16% 97.6%',
    surface: '0 0% 100%',
    'surface-raised': '0 0% 100%',
    overlay: '0 0% 100%',
    muted: '155 16% 96.5%',
    hover: '155 14% 94.5%',
    selected: '155 18% 91.5%',
  },
  dark: {
    canvas: '165 14% 6.3%',
    surface: '165 12% 8%',
    'surface-raised': '165 12% 8%',
    overlay: '160 9% 16%',
    muted: '160 10% 11.5%',
    hover: '160 9% 12%',
    selected: '160 12% 15.5%',
  },
} as const;

export const fg = {
  light: {
    default: '165 22% 10%',
    muted: '165 7% 38%',
    subtle: '165 6% 50%',
    inverse: '0 0% 100%',
    link: '164 62% 23%',
  },
  dark: {
    default: '150 10% 90%',
    muted: '155 6% 62%',
    subtle: '155 5% 50%',
    inverse: '165 40% 8%',
    link: '158 46% 70%',
  },
} as const;

export const accent = {
  light: {
    base: '164 62% 23%',
    soft: '155 18% 91.5%',
    hover: '164 66% 16%',
    fg: '0 0% 100%',
  },
  dark: {
    base: '158 46% 70%',
    soft: '160 12% 15.5%',
    hover: '158 48% 76%',
    fg: '165 40% 8%',
  },
} as const;

export const action = {
  light: { base: '164 62% 21%', hover: '164 66% 16%' },
  dark: { base: '158 42% 68%', hover: '158 48% 76%' },
} as const;

// `input` outlines a text field, so it reaches 3:1; `message` is the message box's fainter outline. `overlay` is a line
// inside a menu, whose dark background is as light as `border`.
export const line = {
  light: {
    border: '160 10% 90%',
    soft: '160 10% 93%',
    input: '160 8% 54%',
    message: '160 8% 78%',
    overlay: '160 10% 90%',
    ring: '164 55% 34%',
  },
  dark: {
    border: '160 8% 17%',
    soft: '160 8% 14%',
    input: '160 8% 44%',
    message: '160 7% 29%',
    overlay: '160 8% 23%',
    ring: '158 45% 58%',
  },
} as const;

// The product's name beside its logo: the normal text colour, so it goes with a logo of any colour.
export const brand = {
  light: { base: '165 22% 10%' },
  dark: { base: '150 10% 90%' },
} as const;

// How strongly the text colour is laid over what's behind a filled button (the `fill` background), at rest and under the
// pointer. An opacity, not a colour, so one button works on any background.
export const fill = {
  light: { base: '0.06', hover: '0.11' },
  dark: { base: '0.09', hover: '0.15' },
} as const;

// What the page behind a dialog, a drawer or a sheet is darkened with. The opacity is part of the value: there is one use.
export const scrim = {
  light: { base: '165 22% 10% / 0.32' },
  dark: { base: '165 30% 3% / 0.6' },
} as const;

const neutralTone = {
  light: { base: fg.light.muted, soft: bg.light.muted, fg: fg.light.inverse },
  dark: { base: fg.dark.muted, soft: bg.dark.muted, fg: fg.dark.inverse },
} as const;

export const status = {
  neutral: neutralTone,
  // Info has no colour of its own.
  info: neutralTone,
  success: {
    light: { base: '152 55% 28%', soft: '152 45% 94%', fg: '0 0% 100%' },
    dark: { base: '152 50% 62%', soft: '152 35% 16%', fg: '165 40% 8%' },
  },
  warning: {
    light: { base: '15 85% 36%', soft: '15 100% 94%', fg: '0 0% 100%' },
    dark: { base: '15 100% 70%', soft: '15 50% 18%', fg: '165 40% 8%' },
  },
  danger: {
    light: { base: '8 68% 42%', soft: '10 60% 96%', hover: '8 70% 36%', fg: '0 0% 100%' },
    dark: { base: '10 78% 70%', soft: '10 40% 15%', hover: '10 82% 76%', fg: '165 40% 8%' },
  },
} as const;

export const space = {
  none: '0',
  xs: '4px',
  sm: '8px',
  md: '12px',
  lg: '16px',
  xl: '24px',
  section: '32px',
} as const;

export const radius = {
  none: '0',
  sm: '4px',
  md: '6px',
  lg: '10px',
  full: '9999px',
} as const;

// Only menus and dialogs have a shadow (`overlay`); `raised` draws nothing.
export const elevation = {
  light: {
    flat: 'none',
    raised: 'none',
    overlay: '0 4px 20px hsl(165 22% 6% / 0.18)',
  },
  dark: {
    flat: 'none',
    raised: 'none',
    overlay: '0 4px 20px hsl(0 0% 0% / 0.5)',
  },
} as const;

export const motion = {
  instant: '0ms',
  fast: '120ms',
  base: '180ms',
} as const;

export const ease = 'cubic-bezier(0.2,0.8,0.2,1)';

export const width = {
  narrow: '360px',
  form: '480px',
  content: '680px',
  wide: '900px',
} as const;

// Where layouts change: compact below md. The preset's screens are these.
export const breakpoint = { md: '768px', lg: '1024px' } as const;

// The text of anything you type or pick in, below md: iOS Safari zooms the page into a focused field whose text is
// under 16px, and the app keeps maximum-scale off so people can still zoom. From md it is the body size. theme.css
// sets --ax-text-body-touch-size to this, then to the body size inside an md media query.
export const fieldTextTouch = '16px';

export const font = {
  sans: '"Libre Franklin", ui-sans-serif, system-ui, -apple-system, sans-serif',
  mono: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace',
} as const;

export const text = {
  display: { size: '24px', line: '32px', weight: 650, font: 'sans' },
  title: { size: '18px', line: '24px', weight: 650, font: 'sans' },
  heading: { size: '15px', line: '20px', weight: 600, font: 'sans' },
  subheading: { size: '13px', line: '18px', weight: 500, font: 'sans' },
  body: { size: '13px', line: '20px', weight: 400, font: 'sans' },
  'body-strong': { size: '13px', line: '20px', weight: 500, font: 'sans' },
  meta: { size: '12px', line: '18px', weight: 400, font: 'sans' },
  caption: { size: '12px', line: '16px', weight: 400, font: 'sans' },
  code: { size: '12px', line: '18px', weight: 400, font: 'mono' },
} as const satisfies Record<string, { size: string; line: string; weight: 400 | 500 | 600 | 650; font: 'sans' | 'mono' }>;

// Below md (a phone) these roles are a size up, to read at arm's length. The others stay as they are.
export const textPhone: Partial<Record<keyof typeof text, { size: string; line: string }>> = {
  heading: { size: '16px', line: '22px' },
  subheading: { size: '14px', line: '20px' },
  body: { size: '14px', line: '20px' },
  'body-strong': { size: '14px', line: '20px' },
  meta: { size: '13px', line: '18px' },
  code: { size: '13px', line: '20px' },
};

export type BgToken = keyof typeof bg.light;
export type FgToken = keyof typeof fg.light;
export type StatusTone = keyof typeof status;
export type SpaceToken = keyof typeof space;
export type TextRole = keyof typeof text;
export type RadiusToken = keyof typeof radius;
export type ElevationToken = keyof typeof elevation.light;
export type MotionToken = keyof typeof motion;
export type WidthToken = keyof typeof width;
