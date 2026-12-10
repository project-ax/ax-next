import type { Meta, StoryObj } from '@storybook/react-vite';
import type { CSSProperties } from 'react';
import { Disclosure } from './Disclosure.js';
import { StatusMark } from './StatusMark.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Disclosure',
} satisfies Meta;

export default meta;
type Story = StoryObj;

// Opens the disclosure: until then the summary is the canvas's one button. A story tagged `expands` is checked (axe,
// screenshot) once its summary says it is open.
const openIt: NonNullable<Story['play']> = async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole('button'));
};

// Storybook only: a bare list, as a caller's composite would draw it. The rail (a start border and an indent) shows
// which summaries sit inside which.
const LIST: CSSProperties = { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--ax-space-xs)' };
const RAIL: CSSProperties = {
  ...LIST,
  marginInlineStart: 'var(--ax-space-xs)',
  borderInlineStart: '1px solid hsl(var(--ax-line-border))',
  paddingInlineStart: 'var(--ax-space-lg)',
};

// A turn's tool steps: a file it read, then two commands it ran.
const STEPS = ['reports/q3-summary.md', 'pnpm test --filter @ax/reports', 'git status --short'];

function Steps() {
  return (
    <ul role="list" style={LIST}>
      {STEPS.map((step) => (
        <li key={step}>
          <Text role="code">{step}</Text>
        </li>
      ))}
    </ul>
  );
}

const renderSteps = () => (
  <Disclosure
    summary={
      <Text role="meta" inline>
        Read a file, ran 2 commands
      </Text>
    }
  >
    <Steps />
  </Disclosure>
);

export const Closed: Story = { render: renderSteps };

export const Open: Story = { tags: ['expands'], render: renderSteps, play: openIt };

// A held step: the warning diamond says it by shape and colour, and the words say it too.
export const WithMark: Story = {
  tags: ['expands'],
  render: () => (
    <Disclosure
      summary={
        <>
          <StatusMark tone="warning" />
          <Text role="meta" inline>
            Waiting for you: Send the email
          </Text>
        </>
      }
    >
      <Text role="code">{'send_email to="ana@example.com" subject="Q3 numbers"'}</Text>
    </Disclosure>
  ),
  play: openIt,
};

// Open, onto three rows that are disclosures themselves, each closed.
const ROWS = [
  { summary: 'Read the quarterly report', detail: 'reports/q3-summary.md' },
  { summary: 'Ran the report tests', detail: 'pnpm test --filter @ax/reports' },
  { summary: 'Checked the totals', detail: 'python scripts/check_totals.py --quarter q3' },
];

export const Nested: Story = {
  tags: ['expands'],
  render: () => (
    <Disclosure
      summary={
        <Text role="meta" inline>
          Read the report, ran its tests, checked the totals
        </Text>
      }
    >
      <ul role="list" style={RAIL}>
        {ROWS.map(({ summary, detail }) => (
          <li key={summary}>
            <Disclosure
              summary={
                <Text role="meta" inline>
                  {summary}
                </Text>
              }
            >
              <Text role="code">{detail}</Text>
            </Disclosure>
          </li>
        ))}
      </ul>
    </Disclosure>
  ),
  play: openIt,
};

// Phone width: a 300-character run with no break opportunity in it (no space, slash or hyphen: a token, base64) in the
// summary and inside. Both wrap, nothing is cut, and the page never scrolls sideways.
const LONG_SUMMARY = 'QuarterlyFinanceExportFinalReallyFinalVersion3'.repeat(7).slice(0, 300);
const LONG_CODE = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'.repeat(9).slice(0, 300);

export const LongPhone: Story = {
  tags: ['phone', 'expands'],
  render: () => (
    <Disclosure
      summary={
        <Text role="meta" inline>
          {LONG_SUMMARY}
        </Text>
      }
    >
      <Text role="code">{LONG_CODE}</Text>
    </Disclosure>
  ),
  play: openIt,
};
