import type { Meta, StoryObj } from '@storybook/react-vite';
import { Markdown } from './Markdown.js';

const meta = {
  title: 'Components/Markdown',
  component: Markdown,
  args: { text: '' },
} satisfies Meta<typeof Markdown>;

export default meta;
type Story = StoryObj<typeof meta>;

// An agent's reply: headings (a `#` sits at the surrounding level, h2 here), lists, code, a quote, a rule and a footnote.
const PROSE = [
  '# Invoice check',
  '',
  'I matched **all three** invoices against the ledger and found *one* mismatch. The details are in [the export](https://example.com/export)[^1].',
  '',
  '## What I did',
  '',
  '1. Pulled the October batch.',
  '2. Compared each line with the bank export:',
  '   - amounts and dates',
  '   - the vendor’s `PO` number',
  '3. Flagged what didn’t match.',
  '',
  '### Still to do',
  '',
  '- [x] Match the invoices',
  '- [ ] Ask Dana about the missing purchase order',
  '',
  'The query I ran, so you can check it:',
  '',
  '```sql',
  'select vendor, amount, po_number from invoices where batch = \'2026-10\' and po_number is null;',
  '```',
  '',
  '> Vendors without a purchase order go to the finance inbox, not to me.',
  '',
  '---',
  '',
  'Reply here if you want me to send the reminder.',
  '',
  '[^1]: The export is the bank’s CSV from this morning.',
].join('\n');

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// Twelve columns: wider than the reader's column, so the table scrolls inside its own box (a Tab stop) and the page doesn't.
const WIDE = [
  `| ${months.join(' | ')} |`,
  `|${months.map(() => '--:').join('|')}|`,
  `| ${months.map((_, i) => `${(1200 + i * 37).toLocaleString('en-US')} invoices`).join(' | ')} |`,
  `| ${months.map((_, i) => `${(80 + i * 3).toString()} vendors`).join(' | ')} |`,
].join('\n');

const TABLES = [
  'Each column keeps its alignment:',
  '',
  '| Vendor | Status | Amount |',
  '| :-- | :-: | --: |',
  '| Northwind Traders | Paid | $1,204.00 |',
  '| Contoso | Waiting for a PO | $86.50 |',
  '| Fabrikam | Paid | $12,940.75 |',
  '',
  'This year, by month:',
  '',
  WIDE,
].join('\n');

// Review Focus 1, at phone width: every unsafe link is blank (but still opens a new tab with no opener or referrer), raw
// HTML is text, the image is its alt text, the long URL wraps, and the twelve-column table scrolls inside its own box.
const HOSTILE = [
  'Links that must not run: [javascript](javascript:alert(1)), [mixed case](JaVaScRiPt:alert(1)), [entity-encoded](java&#x73;cript:alert(1)), <javascript:alert(1)>, [vbscript](vbscript:x), [data](data:text/html,x) and [an artifact](ax://artifact/1).',
  '',
  'Raw HTML stays text: <img src=x onerror=alert(2)> and <script>alert(1)</script>.',
  '',
  'A tracking pixel shows its alt text: ![t](https://tracker.example/p.png)',
  '',
  `A 300-character URL wraps: https://example.com/${'a'.repeat(280)}`,
  '',
  WIDE,
].join('\n');

// size="sm": a note in a dense list of steps reads as meta text.
const NOTE =
  'Checked **3 invoices** against the ledger and found one without a purchase order. See [the export](https://example.com/export); the `PO` column is empty.\n\nI’ll ask Dana next.';

export const Prose: Story = { args: { text: PROSE } };
export const Table: Story = { args: { text: TABLES } };
export const Hostile: Story = { tags: ['phone'], args: { text: HOSTILE } };
export const Compact: Story = { args: { text: NOTE, size: 'sm' } };
