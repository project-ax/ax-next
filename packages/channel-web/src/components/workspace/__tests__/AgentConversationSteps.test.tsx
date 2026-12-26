/**
 * The step panel, drawn (TASK-352).
 *
 * The seam test (`src/__tests__/workspace-steps-seam.test.tsx`) proves the two
 * paths agree; this proves the thing they agree ON is actually drawable — the
 * disclosure starts shut and opens, sits ABOVE the reply and its artifacts,
 * folds a run of one kind, and keeps the raw input one click further down.
 */
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, within } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import type { ThreadMessage, WorkspaceAgent } from '@/lib/workspace-api';
import { STEP_DETAIL_MAX_CHARS, STEP_NAME_MAX_CHARS, type WorkspaceStep } from '@/lib/workspace-steps';
import { hidingParts } from '@/test-utils/hides-content';

const quill: WorkspaceAgent = {
  id: 'a1',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function renderThread(
  thread: ThreadMessage[],
): ReturnType<typeof render> {
  const props: ComponentProps<typeof AgentConversation> = {
    agent: quill,
    thread,
    conversationId: 'c1',
    decisions: [],
    readOnly: false,
    // As the page has it: at work for as long as a reply has no time.
    streaming: thread.some((m) => 'at' in m && m.at === ''),
    onSend: vi.fn(),
    onApprove: vi.fn(),
    onDismiss: vi.fn(),
    onUndo: vi.fn(),
    approvalRead: 'ok',
    onRetryApprovals: vi.fn(),
    grants: [],
    onGrantResolved: vi.fn(),
    onGranted: vi.fn(async () => true),
  };
  return render(<AgentConversation {...props} />);
}

const steps = (over: Partial<Extract<ThreadMessage, { kind: 'steps' }>> = {}) =>
  ({
    kind: 'steps',
    id: 't1',
    text: 'Done.',
    at: '2026-09-17T16:12:00.000Z',
    stepsLabel: '2 steps',
    steps: [
      { text: 'Bash', status: 'done' },
      { text: 'Bash', status: 'done' },
    ],
    ...over,
  }) as ThreadMessage;

function panelOf(container: HTMLElement): HTMLElement {
  const panel = container.querySelector<HTMLElement>('[data-testid="workspace-steps"]');
  if (panel === null) throw new Error('no step panel');
  return panel;
}

/**
 * The agent's prose blocks, in order: each text part of a reply is the package
 * `Markdown`, whose root is a `dir="auto"` box carrying its wrap escape
 * (`ax-break-anywhere`; `Markdown.tsx`). The step panel's summary buttons,
 * its `Text role="code"` inputs and its rows carry `ax-break-anywhere` too, so
 * the class alone no longer finds prose. Until S7-4 each sat in a frozen width
 * wrapper, found by its `text-pretty`.
 */
const prose = (container: HTMLElement): HTMLElement[] => [
  ...container.querySelectorAll<HTMLElement>('div[dir="auto"].ax-break-anywhere'),
];

/** Open the panel (it starts shut) and read its rows. */
function rows(container: HTMLElement): string[] {
  const panel = panelOf(container);
  if (panel.querySelectorAll('li').length === 0) fireEvent.click(panel.querySelector('button')!);
  return [...panel.querySelectorAll('li')].map((li) => (li.textContent ?? '').trim());
}

/**
 * Open every row of an open panel. A row's own rows are drawn only once it
 * opens, so this goes round again until nothing shut is left.
 */
function openAll(panel: HTMLElement): void {
  for (let pass = 0; pass < 10; pass += 1) {
    const shut = [...panel.querySelectorAll<HTMLElement>('li button[aria-expanded="false"]')];
    if (shut.length === 0) return;
    for (const button of shut) fireEvent.click(button);
  }
  throw new Error('a row of the step panel would not open');
}

/** One of Radix's own size variables for a collapsible's open and close animation. */
const RADIX_SIZE = /^--radix-collapsible-content-(?:height|width)\s*:\s*(?:\d+(?:\.\d+)?px)?$/;

/**
 * True when a `style` holds Radix's size variables and nothing else (or nothing
 * at all). It is checked one declaration at a time: a single regex over the whole
 * string, repeating a group with optional separators, backtracks exponentially
 * (CodeQL js/redos).
 */
function onlyRadixSizes(style: string): boolean {
  return style
    .split(';')
    .map((declaration) => declaration.trim())
    .filter((declaration) => declaration !== '')
    .every((declaration) => RADIX_SIZE.test(declaration));
}

/**
 * What cuts or hides text in the panel (`hidingParts`), with one exception
 * checked rather than skipped. An open `Disclosure`'s content box carries a
 * `style` that Radix writes for its animation: the measured
 * `--radix-collapsible-content-height` and `-width` (empty in jsdom, which
 * measures nothing). They hide nothing. So a `style` is let through only when
 * it holds those variables alone and sits on the box a summary's
 * `aria-controls` names; any other `style` is reported, whatever it holds.
 */
function cutOrHidden(panel: HTMLElement): string[] {
  const radixBox = (el: Element): boolean =>
    el.id !== '' &&
    panel.querySelector(`[aria-controls="${el.id}"]`) !== null &&
    onlyRadixSizes(el.getAttribute('style') ?? '');
  const strayStyles = [panel, ...panel.querySelectorAll('[style]')]
    .filter((el) => el.hasAttribute('style') && !radixBox(el))
    .map((el) => `${el.tagName}[style="${el.getAttribute('style')}"]`);
  return [...strayStyles, ...hidingParts(panel).filter((part) => !part.endsWith('[style]'))];
}

/** Task 1's hostile string: markup, a markdown link, emphasis and an entity. None of them may become what it spells. */
// Every attribute name an opened panel may carry: Radix's disclosure state, the marks' SVG, and our test hooks.
const PANEL_ATTRIBUTES = new Set<string>([
  ...['aria-controls', 'aria-expanded', 'data-state', 'id', 'style', 'type'], // Radix's disclosure (ids are its own)
  ...['aria-hidden', 'role', 'focusable', 'data-shape', 'data-tone', 'translate'], // marks and code
  ...['class', 'data-testid'],
  ...['d', 'fill', 'height', 'stroke', 'stroke-linecap', 'stroke-linejoin', 'stroke-width', 'viewBox', 'width', 'x', 'xmlns', 'y'], // SVG
]);
const HOSTILE = '<img src=x onerror=alert(1)> [x](javascript:alert(1)) **bold** &lt;b&gt;';

/**
 * Every row shape a thread can draw, with `HOSTILE` wherever untrusted text
 * goes: a plain row; a failed row that opens onto its input; two finished
 * commands folded into one row (one shows its command, the other its words);
 * and a summary standing for a failed command (its words above its command).
 * The finished title names the one tool with words of its own ("…, ran 3
 * commands"), so it carries `HOSTILE` too.
 */
const EVERY_ROW: WorkspaceStep[] = [
  { text: HOSTILE, status: 'done' },
  { text: HOSTILE, status: 'failed', detail: HOSTILE },
  { text: 'Ran a command', status: 'done', kind: 'command', detail: HOSTILE },
  { text: HOSTILE, status: 'done', kind: 'command' },
  { text: HOSTILE, status: 'failed', kind: 'command', detail: HOSTILE, intent: HOSTILE },
];

/*
  TASK-436, THEN TASK-503 — NOTHING IN A ROW IS CUT, AND NOTHING IS COPIED.

  jsdom has no CSS and no layout, so nothing below can assert where a row
  breaks: such an assertion would be vacuous by construction. What IS
  assertable is what the panel is built of. Nothing in it carries a class or
  an attribute that cuts or hides text (`hidingParts`, through `cutOrHidden`),
  every word sits in a box that wraps anywhere, and no `title` holds a second
  copy of a row.

  TASK-436 put the whole string in a `title` to recover what a one-line clamp
  cut. The row wraps now (TASK-503), so nothing is cut and there is nothing
  left for a `title` to recover. Touch can't open one anyway.
*/

describe('the step panel', () => {
  it('keeps two identical rows as two rows', () => {
    // An agent that ran the same tool twice did two things. Keying the list by
    // the sentence would make those a duplicate React key across siblings.
    const { container } = renderThread([steps()]);
    expect(rows(container)).toEqual(['Bash', 'Bash']);
  });

  it('starts shut, says what it did in one line, and opens on click', () => {
    const { container } = renderThread([
      steps({
        steps: [
          { text: 'Read index.js', status: 'done', kind: 'read', detail: '/tmp/r/index.js' },
          { text: 'Ran a command', status: 'done', kind: 'command', detail: 'ls -la' },
          { text: 'Ran a command', status: 'done', kind: 'command', detail: 'cat README.md' },
        ],
      }),
    ]);
    const panel = panelOf(container);
    expect(panel.querySelectorAll('li')).toHaveLength(0);
    const trigger = panel.querySelector('button')!;
    expect(trigger.textContent).toBe('Read a file, ran 2 commands');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(panel.querySelectorAll('li').length).toBeGreaterThan(0);
  });

  it('folds a run of one kind into one row, with each raw input inside it', () => {
    const { container } = renderThread([
      steps({
        steps: [
          { text: 'Ran a command', status: 'done', kind: 'command', detail: 'ls -la' },
          { text: 'Ran a command', status: 'done', kind: 'command', detail: 'cat README.md' },
          { text: 'Read index.js', status: 'done', kind: 'read', detail: '/tmp/r/index.js' },
        ],
      }),
    ]);
    expect(rows(container)).toEqual(['Ran 2 commands', 'Read index.js']);
    // The raw command is not on screen until its row is opened.
    expect(container.textContent).not.toContain('ls -la');
    const group = [...panelOf(container).querySelectorAll('li button')].find((b) =>
      (b.textContent ?? '').includes('Ran 2 commands'),
    )!;
    fireEvent.click(group);
    const codes = [...panelOf(container).querySelectorAll('code')].map((c) => c.textContent);
    expect(codes).toEqual(['ls -la', 'cat README.md']);
  });

  it('never folds a failed step into a group', () => {
    const { container } = renderThread([
      steps({
        steps: [
          { text: 'Ran a command', status: 'done', kind: 'command', detail: 'a' },
          { text: "Ran a command — didn't finish", status: 'failed', kind: 'command', detail: 'b' },
          { text: 'Ran a command', status: 'done', kind: 'command', detail: 'c' },
        ],
      }),
    ]);
    expect(rows(container)).toEqual(['Ran a command', "Ran a command — didn't finish", 'Ran a command']);
    // Shut, the title does not raise the failure — no words, no mark.
    const title = panelOf(container).querySelector('button')!;
    expect(title.textContent).toBe('Ran 3 commands');
    expect(title.querySelector('[data-tone]')).toBeNull();
    // No icon of any kind for it either: with no hold and no published file, the chevron is the title's only icon.
    expect(title.querySelectorAll('svg')).toHaveLength(1);
  });

  it('sits ABOVE the reply, and the reply\'s artifact sits below both', () => {
    const { container } = renderThread([
      steps({ id: 't1', text: '', steps: [{ text: 'Making a report', status: 'done' }] }),
      {
        kind: 'agent',
        id: 't2',
        text: '',
        at: '2026-09-17T16:12:01.000Z',
        artifacts: [{ artifactId: 'art1', version: 1, title: 'Q3 report', kind: 'document', extension: 'PDF' }],
      } as ThreadMessage,
      steps({ id: 't3', text: '', steps: [{ text: 'Checking the report', status: 'done' }] }),
      { kind: 'agent', id: 't4', text: 'Your report is ready.', at: '2026-09-17T16:12:03.000Z' } as ThreadMessage,
    ]);
    // One panel for the whole reply, holding the steps from BOTH sides of the card.
    expect(container.querySelectorAll('[data-testid="workspace-steps"]')).toHaveLength(1);
    expect(rows(container)).toEqual(['Making a report', 'Checking the report']);
    const text = container.textContent ?? '';
    const at = (s: string) => text.indexOf(s);
    expect(at('Making a report')).toBeGreaterThan(-1);
    // Work, then the file it made, then what it says about the file.
    expect(at('Making a report')).toBeLessThan(at('Q3 report'));
    expect(at('Q3 report')).toBeLessThan(at('Your report is ready.'));
  });

  it('the finished title\'s mark shows the same file picture as the card it points at', () => {
    const lucide = (svg: Element | null | undefined) =>
      (svg?.getAttribute('class') ?? '').split(/\s+/).find((c) => c.startsWith('lucide-'));
    for (const [kind, extension, picture] of [
      ['spreadsheet', 'XLSX', 'lucide-sheet'],
      ['web', 'HTML', 'lucide-globe'],
      ['code', 'PY', 'lucide-code-xml'],
      // A format with no picture of its own (the server calls it a plain file, with no extension).
      ['file', '', 'lucide-file'],
    ] as const) {
      const { container, unmount } = renderThread([
        steps({ id: 't1', text: '', steps: [{ text: 'Making a report', status: 'done' }] }),
        {
          kind: 'agent',
          id: 't2',
          text: 'Here it is.',
          at: '2026-09-17T16:12:01.000Z',
          artifacts: [{ artifactId: 'art1', version: 1, title: 'Q3 pipeline', kind, extension }],
        } as ThreadMessage,
      ]);
      // The title's icons: [the published mark, the chevron]; the mark is the one before the chevron.
      const icons = [...panelOf(container).querySelector('button')!.querySelectorAll('svg')];
      expect(lucide(icons.at(-1))).toMatch(/chevron/);
      const mark = lucide(icons.at(-2));
      const card = lucide(container.querySelector('[data-part="icon"] svg'));
      expect(card, extension).toBe(picture);
      expect(mark, extension).toBe(card);
      unmount();
    }
  });

  it('draws what the agent said between steps as a message, not inside the panel', () => {
    const { container } = renderThread([
      steps({ id: 't1', text: 'Let me look at the repo.', steps: [{ text: 'Ran a command', status: 'done' }] }),
      { kind: 'agent', id: 't2', text: 'Here is how it works.', at: '2026-09-17T16:12:03.000Z' } as ThreadMessage,
    ]);
    const said = prose(container).map((el) => el.textContent);
    expect(said).toEqual(['Let me look at the repo.', 'Here is how it works.']);
    expect(rows(container)).toEqual(['Ran a command']);
    // In order: the words, then the work, then the answer.
    const panel = panelOf(container);
    const [first, last] = prose(container);
    expect(first!.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(panel.compareDocumentPosition(last!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('starts a new step block after a message, each with its own title', () => {
    const { container } = renderThread([
      steps({ id: 't1', text: '', steps: [{ text: 'Ran a command', status: 'done', kind: 'command' }] }),
      steps({ id: 't2', text: 'The first try failed; trying another way.', steps: [{ text: 'Read a.ts', status: 'done', kind: 'read' }] }),
      { kind: 'agent', id: 't3', text: 'Done.', at: '2026-09-17T16:12:03.000Z' } as ThreadMessage,
    ]);
    const titles = [...container.querySelectorAll('[data-testid="workspace-steps"]')].map(
      (p) => p.querySelector('button')!.textContent,
    );
    expect(titles).toEqual(['Ran a command', 'Read a.ts']);
  });

  it('the title shimmers while the turn runs, and not once it ends', () => {
    // Vinay, 2026-11-08: the shimmer alone says "working", with no dot. The
    // live frame has no committed instant yet (`at` is '').
    const working = (container: HTMLElement): Element | null =>
      panelOf(container).querySelector('button')!.querySelector('[class*="ax-text-working"]');
    const live = renderThread([steps({ text: '', at: '' })]);
    expect(working(live.container)).not.toBeNull();
    live.unmount();
    const done = renderThread([steps({ text: '' })]);
    expect(working(done.container)).toBeNull();
    done.unmount();
    // A hold is not work: the turn is parked on the reader, so the title stands still.
    const held = renderThread([
      steps({ text: '', at: '', steps: [{ text: 'Sending the email — waiting for you', status: 'waiting' }] }),
    ]);
    expect(working(held.container)).toBeNull();
  });

  it('lets a step summary stand in for the steps it names, one row each', () => {
    const { container } = renderThread([
      steps({
        text: '',
        steps: [
          { text: 'Ran a command', status: 'done', kind: 'command', detail: 'ls', intent: 'Checking for a virtual environment.' },
          { text: 'Ran a command', status: 'done', kind: 'command', detail: 'which python' },
          { text: "Ran a command — didn't finish", status: 'failed', kind: 'command', detail: 'pip install x' },
          { text: 'Wrote gen.py', status: 'done', kind: 'edit', detail: 'gen.py', intent: 'Writing the drawing script.' },
        ],
      }),
    ]);
    // Two summaries, two rows: no "Ran 3 commands" under the first.
    expect(rows(container)).toEqual(['Checking for a virtual environment.', 'Writing the drawing script.']);
    // Opening a summary shows the steps it stands for, the failure still marked.
    const panel = panelOf(container);
    fireEvent.click(within(panel).getByText('Checking for a virtual environment.'));
    expect(within(panel).getByText('which python')).toBeTruthy();
    // The failed one still says so, in words, on screen, above its command:
    // a square mark and the row's own words, not a hover title and a label.
    const li = within(panel).getByText('pip install x').closest('li')!;
    expect(within(li).getByText("Ran a command — didn't finish").className).not.toContain('sr-only');
    expect(li.querySelector('svg[data-tone="danger"][data-shape="square"]')).not.toBeNull();
    expect(panel.querySelector('[title], [aria-label]')).toBeNull();
  });

  it('raises a hold on the summary row that holds it, and keeps a failure inside', () => {
    // As on the title: a hold needs the reader, a failure the agent worked around does not.
    const { container } = renderThread([
      steps({
        text: '',
        steps: [
          { text: 'Sending the email — waiting for you', status: 'waiting', intent: 'Sending the notes to the team.' },
          { text: "Ran a command — didn't finish", status: 'failed', kind: 'command', detail: 'pip install x', intent: 'Installing the tools.' },
        ],
      }),
    ]);
    rows(container);
    const summary = (text: string): HTMLElement => within(panelOf(container)).getByText(text).closest('button')!;
    expect(summary('Sending the notes to the team.').querySelector('svg[data-tone="warning"][data-shape="diamond"]')).not.toBeNull();
    expect(summary('Installing the tools.').querySelector('[data-tone]')).toBeNull();
  });

  it('draws no empty bubble above a turn that only ran tools', () => {
    const { container } = renderThread([steps({ text: '' })]);
    expect(rows(container)).toEqual(['Bash', 'Bash']);
    // Prose is drawn through Markdown; with no prose there is no Markdown block at all.
    expect(prose(container)).toHaveLength(0);
  });

  it('draws the words a turn wrote before its calls above its panel', () => {
    // A stored `steps` message's text came BEFORE its calls.
    const { container } = renderThread([steps({ text: 'Done.' })]);
    expect(prose(container)[0]?.textContent).toContain('Done.');
    const panel = panelOf(container);
    const reply = prose(container)[0]!;
    expect(reply.compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // --- a failure has to LOOK like one (TASK-419) ---------------------------
  //
  // A walk against the live deployment read a step that had failed as one that
  // had worked. The row's only difference from a successful one was three
  // trailing words in exactly the same grey — no colour, no mark, nothing a
  // reader scanning a list would catch. "It tells you if you read every word"
  // is not a signal; it is a footnote on a claim of success.
  //
  // So an exception carries a mark with a SHAPE and a COLOUR, and the row still
  // says it in words: a square for a failure, a diamond for a hold. The row's
  // words keep the ordinary muted colour; the mark carries the tone. The mark
  // is the package `StatusMark`, and its `data-tone` and `data-shape` are its
  // documented attributes, so these read what a reader sees, not a class name.

  /** The `li` for one row, by the text it carries. */
  function rowFor(container: HTMLElement, text: string): HTMLElement {
    rows(container);
    const li = [...container.querySelectorAll('li')].find((el) =>
      (el.textContent ?? '').includes(text),
    );
    if (li === undefined) throw new Error(`no step row saying "${text}"`);
    return li as HTMLElement;
  }

  it('does not draw a failed step the same way as one that worked', () => {
    const { container } = renderThread([
      steps({
        stepsLabel: "2 steps, 1 didn't finish",
        steps: [
          { text: 'Bash: pnpm build', status: 'done' },
          { text: "Bash: not-a-command — didn't finish", status: 'failed' },
        ],
      }),
    ]);

    const ok = rowFor(container, 'pnpm build');
    const bad = rowFor(container, 'not-a-command');

    // A square in the danger colour: a shape, so it reads without the colour,
    // and the colour the rest of the product uses for a failure.
    expect(bad.querySelector('svg[data-tone="danger"][data-shape="square"]')).not.toBeNull();
    // The successful row carries no mark at all.
    expect(ok.querySelector('svg')).toBeNull();
    // The words stay too — the mark is additive, never a replacement for
    // saying what happened.
    expect(bad.textContent).toContain("didn't finish");
  });

  it('marks a step waiting on a person as waiting, not as a failure', () => {
    // Per row, a hold is not a failure: a call waiting on somebody has not run
    // and has not gone wrong, and painting it red tells them it is over.
    const { container } = renderThread([
      steps({
        stepsLabel: '2 steps, 1 waiting for you',
        steps: [
          { text: 'Bash: pnpm build', status: 'done' },
          { text: 'Sending the email — waiting for you', status: 'waiting' },
        ],
      }),
    ]);
    const held = rowFor(container, 'Sending the email');
    expect(held.querySelector('svg[data-tone="warning"][data-shape="diamond"]')).not.toBeNull();
    expect(held.querySelector('[data-tone="danger"]')).toBeNull();
    // The title raises the hold too, with the same diamond, so it shows while the panel is shut: it needs the reader.
    const title = panelOf(container).querySelector('button')!;
    expect(title.querySelector('svg[data-tone="warning"][data-shape="diamond"]')).not.toBeNull();
  });

  it('leaves a step still running in the ordinary tone', () => {
    // Nothing has gone wrong yet, so nothing is marked. A row of alarm icons
    // over "in progress" is noise the real exceptions have to compete with.
    const { container } = renderThread([
      steps({
        stepsLabel: '1 step, 1 in progress',
        steps: [
          { text: 'Read README.md', status: 'done' },
          { text: 'Bash: pnpm build — in progress', status: 'running' },
        ],
      }),
    ]);
    const live = rowFor(container, 'pnpm build');
    expect(live.querySelector('svg')).toBeNull();
    // The same words, in the same tone, as a finished step: running isn't a state to call out.
    const words = (text: string): string => within(panelOf(container)).getByText(text).className;
    expect(words('Bash: pnpm build — in progress')).toBe(words('Read README.md'));
  });

  it('draws hostile step text, details and summaries as text, and builds no attribute from them', () => {
    const { container } = renderThread([steps({ text: '', steps: EVERY_ROW })]);
    rows(container);
    const panel = panelOf(container);
    openAll(panel);
    expect(panel.querySelector('img, a, b, strong, script')).toBeNull();
    expect(panel.querySelector('[title], [aria-label]')).toBeNull();
    // Nor any other attribute, on any element: none holds a word of it.
    const holding = [panel, ...panel.querySelectorAll('*')].flatMap((el) =>
      el
        .getAttributeNames()
        .filter((name) => (el.getAttribute(name) ?? '').includes('alert(1)'))
        .map((name) => `${el.tagName} ${name}`),
    );
    expect(holding).toEqual([]);
    // And no attribute a transform of it could hide in (a slug, a lowercased or cut copy): only these names appear.
    const names = new Set([panel, ...panel.querySelectorAll('*')].flatMap((el) => el.getAttributeNames()));
    expect([...names].filter((name) => !PANEL_ATTRIBUTES.has(name)).sort()).toEqual([]);
    expect(panel.textContent).toContain(HOSTILE);
    // Whole, as one text, in all eight places it was given: four rows' words
    // (the plain row, the failed row, the folded row, the summarised command),
    // three inputs, and the summary.
    expect(within(panel).getAllByText(HOSTILE)).toHaveLength(8);
  });
});

describe('a long step row (TASK-436, then TASK-503)', () => {
  it('shows the whole row, wrapped, with nothing cut and no title', () => {
    // Unbroken on purpose: a slash-separated path wraps at its slashes anyway
    // (TASK-503's patterns), so it would prove nothing about a run that can't
    // break. Each is as long as its fence lets it be.
    const row = `Read ${'q'.repeat(STEP_NAME_MAX_CHARS - 5)}`;
    const detail = 'z'.repeat(STEP_DETAIL_MAX_CHARS);
    const { container } = renderThread([
      steps({
        stepsLabel: '2 steps',
        steps: [
          { text: row, status: 'done' },
          { text: 'Ran a command', status: 'done', kind: 'command', detail },
        ],
      }),
    ]);
    rows(container);
    const panel = panelOf(container);
    openAll(panel);
    expect(within(panel).getByText(row).textContent).toBe(row);
    expect(within(panel).getByText(detail).textContent).toBe(detail);
    expect(cutOrHidden(panel)).toEqual([]);
    expect(panel.querySelector('[title]')).toBeNull();
  });

  it('says in words, on screen, what a failed row did', () => {
    // The status suffix is part of the row's words, so the outcome is on
    // screen with them, not only in a hover title.
    const { container } = renderThread([
      steps({
        stepsLabel: '1 step',
        steps: [{ text: "Sending the email — didn't finish", status: 'failed' }],
      }),
    ]);
    rows(container);
    const panel = panelOf(container);
    const words = within(panel).getAllByText("Sending the email — didn't finish");
    expect(words).toHaveLength(2); // the closed title of a one-step panel is that row (TASK-1259)
    for (const w of words) expect(w.closest('[title]')).toBeNull();
    expect(cutOrHidden(panel)).toEqual([]);
  });

  it("titles a closed panel of one failed step with that row's words, and puts no mark on the title", () => {
    const { container } = renderThread([steps({ steps: [{ text: "Restarting with dev services — didn't finish", status: 'failed' }] })]);
    const title = panelOf(container).querySelector('button')!;
    expect(title.textContent).toBe("Restarting with dev services — didn't finish");
    expect(title.querySelector('[data-tone]')).toBeNull();
    expect(title.querySelectorAll('svg')).toHaveLength(1); // the chevron only
  });

  it('puts every word of an opened panel in a box that wraps anywhere, whatever row it is in', () => {
    // A long unbroken run has to wrap where it is drawn, or it widens the
    // turn: in a summary button, an input, a row of words, or a folded row.
    const { container } = renderThread([steps({ text: '', steps: EVERY_ROW })]);
    rows(container);
    const panel = panelOf(container);
    openAll(panel);
    const words: Node[] = [];
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      if ((node.textContent ?? '').trim() !== '') words.push(node);
    }
    // Not vacuous: every row shape is open. The title, four rows' words, three
    // inputs, the summary and the folded row's "Ran 2 commands".
    expect(words.length).toBeGreaterThanOrEqual(10);
    const unwrapped = words.filter((node) => {
      const box = node.parentElement?.closest('.ax-break-anywhere');
      return box === null || box === undefined || !panel.contains(box);
    });
    expect(unwrapped.map((node) => node.textContent)).toEqual([]);
  });
});
