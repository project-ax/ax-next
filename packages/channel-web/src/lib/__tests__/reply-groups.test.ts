/**
 * groupReplies — a reply that ran tools is drawn as one, in the order it
 * happened: step blocks and what the agent said between them.
 */
import { describe, expect, it } from 'vitest';
import { appendLiveCall, appendLiveText, liveReplyMessages, type LiveSegment } from '../live-segments';
import { groupReplies, liveNote, replyWords, type ReplyGroup } from '../reply-groups';
import type { ThreadMessage } from '../workspace-types';
import type { WorkspaceStep } from '../workspace-steps';

const step = (text: string): WorkspaceStep => ({ text, status: 'done', kind: 'command' });
const user = (id: string, text = 'hi'): ThreadMessage => ({ kind: 'user', id, text });
const agent = (id: string, text: string, extra: object = {}): ThreadMessage =>
  ({ kind: 'agent', id, text, at: `2026-11-08T00:00:0${id.length}Z`, ...extra }) as ThreadMessage;
const steps = (id: string, text: string, rows: WorkspaceStep[]): ThreadMessage => ({
  kind: 'steps',
  id,
  text,
  at: '2026-11-08T00:00:00Z',
  stepsLabel: '',
  steps: rows,
});
/** The reply's parts as one line each: "say: …" or "steps: a | b". */
const shape = (r: ReplyGroup): string[] =>
  r.parts.map((p) =>
    p.kind === 'text'
      ? `say: ${p.text}`
      : `steps: ${p.entries.map((e) => (e.kind === 'step' ? e.step.text : `(${e.text})`)).join(' | ')}`,
  );
const card = { artifactId: 'art1', version: 1, title: 'Report', kind: 'document', extension: 'PDF' } as const;

describe('groupReplies', () => {
  it('leaves a thread with no steps exactly as it was', () => {
    const thread = [user('u1'), agent('a1', 'Hello')];
    expect(groupReplies(thread)).toEqual(thread.map((message) => ({ kind: 'message', message })));
  });

  it('draws a multi-turn reply in order: what it said, where it said it, between step blocks', () => {
    const items = groupReplies([
      user('u1'),
      steps('t1', 'Let me look at the repo.', [step('Ran a command')]),
      agent('t2', ''),
      steps('t3', '', [step('Read router.js')]),
      agent('t4', 'The router is fine. Checking the tests next.'),
      steps('t5', '', [step('Ran the tests')]),
      agent('t6', 'Here is how it works.'),
    ]);
    expect(items).toHaveLength(2);
    const reply = items[1] as ReplyGroup;
    expect(shape(reply)).toEqual([
      'say: Let me look at the repo.',
      'steps: Ran a command | Read router.js',
      'say: The router is fine. Checking the tests next.',
      'steps: Ran the tests',
      'say: Here is how it works.',
    ]);
    expect(reply.text).toBe('Here is how it works.');
    expect(reply.id).toBe('t6');
    expect(reply.turnIds).toEqual(['t1', 't2', 't3', 't4', 't5', 't6']);
  });

  it('a message followed by more calls stays a message, and the calls start a new block', () => {
    const reply = groupReplies([
      agent('t2', 'Got it — Oct 14.'),
      steps('t3', '', [step('Saving a note to memory')]),
    ])[0] as ReplyGroup;
    expect(shape(reply)).toEqual(['say: Got it — Oct 14.', 'steps: Saving a note to memory']);
    // Nothing came after the last block, so there is no closing answer.
    expect(reply.text).toBe('');
  });

  it('puts a step summary at the head of its step, inside the block', () => {
    const reply = groupReplies([
      steps('t1', '', [{ ...step('Ran a command'), intent: 'Checking the legs.' }, step('Ran a command')]),
    ])[0] as ReplyGroup;
    expect(shape(reply)).toEqual(['steps: (Checking the legs.) | Ran a command | Ran a command']);
  });

  it('puts an artifact made mid-reply UNDER the answer, with every step above it', () => {
    const items = groupReplies([
      steps('t1', '', [step('Making a report')]),
      agent('t2', '', { artifacts: [card] }),
      steps('t3', '', [step('Checking the report')]),
      agent('t4', 'Done — the report is ready.'),
    ]);
    const reply = items[0] as ReplyGroup;
    expect(reply.activity.map((e) => (e.kind === 'step' ? e.step.text : e.text))).toEqual([
      'Making a report',
      'Checking the report',
    ]);
    expect(reply.text).toBe('Done — the report is ready.');
    expect(reply.artifacts).toEqual([card]);
  });

  it('keeps the newest version of an artifact the reply published twice', () => {
    const reply = groupReplies([
      steps('t1', '', [step('a')]),
      agent('t2', '', { artifacts: [card] }),
      agent('t3', 'ok', { artifacts: [{ ...card, version: 2 }] }),
    ])[0] as ReplyGroup;
    expect(reply.artifacts).toEqual([{ ...card, version: 2 }]);
  });

  it('never folds across the person or an approval', () => {
    const items = groupReplies([
      steps('t1', 'a', [step('x')]),
      { kind: 'approval', id: 'ap', decisionId: 'd1' },
      agent('t2', 'b'),
      user('u2'),
      steps('t3', 'c', [step('y')]),
    ]);
    expect(items.map((i) => (i.kind === 'reply' ? `reply:${i.id}` : `${i.message.kind}:${i.message.id}`))).toEqual([
      'reply:t1',
      'approval:ap',
      'agent:t2',
      'user:u2',
      'reply:t3',
    ]);
  });

  it('a live reply groups exactly like a stored one, so nothing moves when it ends', () => {
    const reply = groupReplies([
      { ...(steps('pending-agent-0', 'Sketching the frame first.', [{ text: 'Ran a command', status: 'done' }]) as object), at: '' } as ThreadMessage,
      { ...(steps('pending-agent-1', 'Now the legs.', [{ text: 'Ran a command — in progress', status: 'running' }]) as object), at: '' } as ThreadMessage,
    ])[0] as ReplyGroup;
    expect(reply.at).toBe('');
    expect(shape(reply)).toEqual([
      'say: Sketching the frame first.',
      'steps: Ran a command',
      'say: Now the legs.',
      'steps: Ran a command — in progress',
    ]);
  });

  it('once stored, a short answer is the answer', () => {
    const reply = groupReplies([
      steps('t1', '', [{ text: 'Ran a command', status: 'done' }]),
      { kind: 'agent', id: 't2', text: 'Done.', at: '2026-09-17T16:12:03.000Z' } as ThreadMessage,
    ])[0] as ReplyGroup;
    expect(reply.text).toBe('Done.');
  });
});

describe('steps that have no row', () => {
  const gone = (text = 'Searching memory', intent?: string): WorkspaceStep => ({ ...step(text), hidden: true, ...(intent === undefined ? {} : { intent }) });

  it('are left out, and a line with nothing else isn’t drawn', () => {
    const reply = groupReplies([
      steps('t1', 'Let me check.', [gone()]),
      steps('t2', '', [gone(), step('Ran a command'), gone()]),
      agent('t3', 'Done.'),
    ])[0] as ReplyGroup;
    expect(shape(reply)).toEqual(['say: Let me check.', 'steps: Ran a command', 'say: Done.']);
    expect(reply.activity).toHaveLength(1);
    expect(shape(groupReplies([steps('t1', 'Let me check.', [gone()]), agent('t2', 'Done.')])[0] as ReplyGroup)).toEqual([
      'say: Let me check.',
      'say: Done.',
    ]);
  });

  it('leave their summary to the steps it also stood for, and take it with them when there are none', () => {
    const reply = groupReplies([
      steps('t1', '', [{ ...step('Read a.ts'), intent: 'Reading the brief.' }]),
      steps('t2', '', [gone('Searching memory', 'Checking what we know.')]),
      steps('t3', '', [step('Ran a command')]),
      steps('t4', '', [gone('Searching memory', 'Checking again.')]),
      steps('t5', '', [{ ...step('Ran the tests'), intent: 'Testing it.' }]),
      steps('t6', '', [gone('Searching memory', 'One last look.')]),
      steps('t7', 'Almost there.', [step('Wrote b.ts')]),
    ])[0] as ReplyGroup;
    expect(shape(reply)).toEqual([
      'steps: (Reading the brief.) | Read a.ts | (Checking what we know.) | Ran a command | (Testing it.) | Ran the tests',
      'say: Almost there.',
      'steps: Wrote b.ts',
    ]);
  });

  it('make no reply of their own', () => {
    expect(groupReplies([user('u1'), steps('t1', '', [gone()])])).toEqual([{ kind: 'message', message: user('u1') }]);
    // What was made or remembered is still something to show.
    const withFile = { ...steps('t1', '', [gone()]), attachments: [{ attachmentId: 'f', displayName: 'a.txt', mediaType: 'text/plain' }] } as ThreadMessage;
    expect(groupReplies([withFile])).toHaveLength(1);
    const withMemory = { ...steps('t1', '', [gone()]), memoryUsed: { statements: [{ id: 'm', text: 'They invoice monthly.' }] } } as unknown as ThreadMessage;
    expect(groupReplies([withMemory])).toHaveLength(1);
  });
});

describe('what a reply changed in memory', () => {
  const changed = (value: string) => ({ memoryChanged: [{ id: `change-${value}`, kind: 'saved', before: [], after: { id: value, value } }] });
  const values = (r: ReplyGroup) => r.memoryChanged?.map((c) => c.after?.value);

  it('a reply in several parts keeps all its changes, in order', () => {
    const reply = groupReplies([
      { ...steps('t1', '', [step('Ran a command')]), ...changed('one') } as ThreadMessage,
      agent('t2', 'Halfway.'),
      agent('t3', 'Done.', changed('two')),
    ])[0] as ReplyGroup;
    expect(values(reply)).toEqual(['one', 'two']);
  });

  it('is left off a reply that changed nothing', () => {
    expect(groupReplies([steps('t1', '', [step('Ran a command')])])[0]).not.toHaveProperty('memoryChanged');
  });

  it('is something to show, when every step is hidden and nothing was said', () => {
    const silent = steps('t1', '', [{ ...step('Forgetting a memory'), hidden: true }]);
    expect(groupReplies([{ ...silent, ...changed('one') } as ThreadMessage])).toHaveLength(1);
  });
});

describe('liveNote', () => {
  const note = (text: string) => ({ kind: 'note' as const, turnId: 't', text, intent: true as const, n: 1 });
  const step = { kind: 'step' as const, step: { text: 'Ran a command', status: 'done' as const }, n: 2 };

  it('is the first line of the latest note, without the markdown', () => {
    expect(liveNote([note('## **Working** out the `legs`\nmore detail'), step])).toBe('Working out the legs');
  });

  it('stops standing for the steps after a few with no new words', () => {
    expect(liveNote([note('Plan.'), step, step, step])).toBe('Plan.');
    expect(liveNote([note('Plan.'), step, step, step, step])).toBeUndefined();
  });

  it('is nothing when the agent has said nothing', () => {
    expect(liveNote([step])).toBeUndefined();
  });
});

describe('live reply with a card', () => {
  it('keeps the trailing words as the reply when a live card follows them', () => {
    const reply = groupReplies([
      { ...(steps('pending-agent-0', 'Drawing.', [{ text: 'Ran a command', status: 'done' }]) as object), at: '' } as ThreadMessage,
      { kind: 'agent', id: 'pending-agent-1', text: 'Here it is.\n\nIt pedals.', at: '' },
      {
        kind: 'agent',
        id: 'pending-visuals',
        text: '',
        at: '',
        artifacts: [{ artifactId: 'a', version: 1, title: 'pelican', kind: 'image', extension: 'SVG' }],
      },
    ])[0] as ReplyGroup;
    expect(reply.text).toBe('Here it is.\n\nIt pedals.');
    expect(reply.artifacts.map((a) => a.title)).toEqual(['pelican']);
  });
});

describe('whitespace between calls', () => {
  it('is not a message: back-to-back calls stay one block', () => {
    // Live, the stream can carry "\n\n" between two calls; it said nothing.
    const reply = groupReplies([
      { ...(steps('pending-agent-0', '', [{ text: 'Ran a command', status: 'done' }]) as object), at: '' } as ThreadMessage,
      { ...(steps('pending-agent-1', '\n\n', [{ text: 'Ran a command', status: 'done' }]) as object), at: '' } as ThreadMessage,
      { ...(steps('pending-agent-2', '  \n', [{ text: 'Ran a command — in progress', status: 'running' }]) as object), at: '' } as ThreadMessage,
    ])[0] as ReplyGroup;
    expect(reply.parts.map((p) => p.kind)).toEqual(['activity']);
  });
});

describe('replyWords', () => {
  const wordsOf = (...run: ThreadMessage[]) => replyWords(groupReplies(run)[0] as ReplyGroup);

  it('is every stretch it said, in order, with an empty line between two', () => {
    expect(
      wordsOf(
        steps('t1', 'Let me look.', [step('Ran a command')]),
        steps('t2', 'The router is fine.', [step('Ran the tests')]),
        agent('t3', '**Done.**\n\n| A | B |\n| - | - |'),
      ),
    ).toBe('Let me look.\n\nThe router is fine.\n\n**Done.**\n\n| A | B |\n| - | - |');
  });

  it('is no steps, no summary of one, and no title of a card or a file', () => {
    expect(
      wordsOf(
        steps('t1', '', [{ ...step('Ran a command'), intent: 'Checking the list.', detail: 'ls' }]),
        agent('t2', 'Ready.', { artifacts: [card], attachments: [{ attachmentId: 'f1', displayName: 'notes.pdf', mediaType: 'application/pdf' }] }),
      ),
    ).toBe('Ready.');
  });

  it('leaves the blank lines around a stretch, and keeps those in it and what its first line starts with', () => {
    expect(wordsOf(steps('t1', '\n \n    code\n\n  more\n\n', [step('Ran a command')]), agent('t2', '\n\nDone. \n'))).toBe('    code\n\n  more\n\nDone.');
  });

  it('is empty when it said nothing, or only blank lines', () => {
    expect(wordsOf(steps('t1', '', [step('Ran a command')]))).toBe('');
    expect(wordsOf(steps('t1', '\n\n', [step('Ran a command')]), agent('t2', ' \n\t\n'))).toBe('');
  });

  it('is the same while the reply comes in and after a reload', () => {
    let segments: LiveSegment[] = [];
    for (const words of ['Let me ', 'look.\n\n']) segments = appendLiveText(segments, words);
    segments = appendLiveCall(segments, 'c1');
    segments = appendLiveText(segments, '\n\nDone.');
    const live = liveReplyMessages(segments, [{ id: 'c1', name: 'Bash', status: 'done', detail: 'ls' }]);
    expect(wordsOf(...live)).toBe('Let me look.\n\nDone.');
    expect(wordsOf(steps('t1', 'Let me look.', [step('Ran a command')]), agent('t2', 'Done.'))).toBe('Let me look.\n\nDone.');
  });
});
