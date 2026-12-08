import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { accent, bg, fg } from '../foundation/tokens.js';
import { Stack } from '../layout/Stack.js';
import { Frame } from './Frame.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Frame',
} satisfies Meta;

export default meta;
type Story = StoryObj;

type Theme = 'light' | 'dark';
const themeOf = (globals: Record<string, unknown>): Theme => (globals.theme === 'dark' ? 'dark' : 'light');

const WEEKS = [120, 150, 165, 190, 210];

// What a caller hands Frame: a whole document, its look settled before it arrives (VisualFrame bakes the app's theme
// tokens into a visual the same way). This one draws five bars, then posts its own height to its parent: the body's,
// since the root element's scrollHeight is never less than the frame it sits in, so it could only ever grow.
function signupsDoc(theme: Theme): string {
  const max = Math.max(...WEEKS);
  const widths = WEEKS.map((n, i) => `.row:nth-of-type(${i + 1}) .bar{width:${Math.round((n / max) * 100)}%}`).join('');
  const rows = WEEKS.map((n, i) => `<div class="row"><span class="week">Week ${i + 1}</span><span class="track"><span class="bar"></span></span><span>${n}</span></div>`).join('');
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><style>' +
    `body{margin:0;padding:12px;font:14px/1.4 system-ui,sans-serif;background:hsl(${bg[theme]['surface-raised']});color:hsl(${fg[theme].default})}` +
    'h1{font-size:14px;margin:0 0 8px}.row{display:flex;align-items:center;gap:8px;margin-top:6px}' +
    `.week{width:56px;color:hsl(${fg[theme].muted})}.track{flex:1}.bar{display:block;height:12px;border-radius:4px;background:hsl(${accent[theme].base})}` +
    widths +
    '</style></head><body><h1>Sign-ups per week</h1>' +
    rows +
    "<script>parent.postMessage({ type: 'size', height: Math.ceil(document.body.getBoundingClientRect().height) }, '*');</script>" +
    '</body></html>'
  );
}

// Messages are untrusted: take a numeric height and nothing else (Frame holds it to 48–1200 as well).
function isSizeReport(data: unknown): data is { type: 'size'; height: number } {
  if (typeof data !== 'object' || data === null) return false;
  const report = data as { type?: unknown; height?: unknown };
  return report.type === 'size' && typeof report.height === 'number';
}

function SizedToItsDocument({ theme }: { theme: Theme }) {
  const [height, setHeight] = useState<number>();
  return (
    <Frame
      srcdoc={signupsDoc(theme)}
      title="Sign-ups per week"
      description="Sign-ups rose every week, from 120 to 210."
      {...(height === undefined ? {} : { height })}
      onMessage={(data) => {
        if (isSizeReport(data)) setHeight(data.height);
      }}
    />
  );
}

// An agent's HTML in a srcdoc frame: scripts only, in an opaque origin. It starts at 280px and takes the height its
// own document reports, which it posts while it is still loading (so this also shows the first message isn't lost).
export const Srcdoc: Story = {
  render: (_args, { globals }) => <SizedToItsDocument theme={themeOf(globals)} />,
};

// Loading: the frame is transparent but keeps its 280px, under the loading overlay.
export const Loading: Story = {
  render: (_args, { globals }) => (
    <Frame srcdoc={signupsDoc(themeOf(globals))} title="Sign-ups per week" loading loadingLabel="Loading visual" />
  ),
};

// A url frame needs an absolute http(s) address, and Storybook has no content origin to point one at. about:blank is
// refused, so this is the refused state: nothing at all.
export const Url: Story = {
  render: () => (
    <Stack gap="sm">
      <Text>
        A url frame loads only an absolute http(s) address, like an artifact on the content origin. There is no content
        origin here, and about:blank is refused, so the frame below renders nothing. In development, the console says why,
        once.
      </Text>
      <Frame url="about:blank" title="Artifact preview" />
    </Stack>
  ),
};
