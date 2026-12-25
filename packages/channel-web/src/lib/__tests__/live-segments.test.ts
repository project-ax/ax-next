import { describe, expect, it } from 'vitest';
import { appendLiveCall, appendLiveText, liveReplyMessages, type LiveSegment } from '../live-segments';
import type { WorkspaceToolCall } from '../workspace-steps';

const call = (id: string, name = 'Bash'): WorkspaceToolCall => ({ id, name, status: 'done' });

describe('live segments', () => {
  it('cuts the stream where a call lands, the way a reload does', () => {
    let s: LiveSegment[] = [];
    s = appendLiveText(s, 'Sketching ');
    s = appendLiveText(s, 'first.');
    s = appendLiveCall(s, 'a');
    s = appendLiveCall(s, 'b');
    s = appendLiveText(s, 'Done.');
    expect(s).toEqual([
      { text: 'Sketching first.', callIds: ['a', 'b'] },
      { text: 'Done.', callIds: [] },
    ]);
  });

  it('places a replayed call once', () => {
    let s = appendLiveCall([], 'a');
    s = appendLiveText(s, 'More.');
    s = appendLiveCall(s, 'a');
    expect(s).toEqual([
      { text: '', callIds: ['a'] },
      { text: 'More.', callIds: [] },
    ]);
  });

  it('shapes one message per segment, and an id stays when more follow', () => {
    const msgs = liveReplyMessages(
      [
        { text: 'Sketching first.', callIds: ['a'] },
        { text: 'Here it is.', callIds: [] },
      ],
      [call('a')],
    );
    expect(msgs.map((m) => [m.kind, m.id, 'text' in m ? m.text : null])).toEqual([
      ['steps', 'pending-agent-0', 'Sketching first.'],
      ['agent', 'pending-agent-1', 'Here it is.'],
    ]);
    expect(liveReplyMessages([{ text: 'Sketching first.', callIds: ['a'] }], [call('a')])[0]!.id).toBe('pending-agent-0');
  });

  it('keeps a call no segment placed, on the last segment', () => {
    const msgs = liveReplyMessages([{ text: 'Hi.', callIds: [] }], [call('x')]);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.kind).toBe('steps');
  });

  it('draws nothing before anything arrived', () => {
    expect(liveReplyMessages([], [])).toEqual([]);
  });

  describe('with steps that have no row', () => {
    const recall = (id: string, status: WorkspaceToolCall['status'] = 'done'): WorkspaceToolCall => ({ id, name: 'memory_recall', phrase: 'Searching memory', status });
    const offer: WorkspaceToolCall = { id: 'o', name: 'skill_propose', phrase: 'Working', status: 'running' };
    /** Each message's title and rows, the way the reply above it reads. */
    const read = (segments: LiveSegment[], calls: WorkspaceToolCall[]) =>
      liveReplyMessages(segments, calls).map((m) =>
        m.kind === 'steps' ? [m.text, m.stepsLabel, m.steps.filter((s) => s.hidden !== true).length] : [m.kind, 'text' in m && m.text],
      );
    const all = (calls: WorkspaceToolCall[], text = ''): LiveSegment[] => [{ text, callIds: calls.map((c) => c.id) }];

    it('says "Searching memory…" until the agent does something else', () => {
      const [m, bash, read2] = [recall('m'), call('b'), call('r', 'Read')];
      expect(read(all([recall('m', 'running')]), [recall('m', 'running')])).toEqual([['', 'Searching memory…', 1]]);
      expect(read(all([m]), [m])).toEqual([['', 'Searching memory…', 1]]);
      expect(read(all([bash, m]), [bash, m])).toEqual([['', 'Searching memory…', 2]]);
      // Neither the offer nor the SDK's own look-up has words of its own, so the line keeps the ones it had.
      const lookUp = call('t', 'ToolSearch');
      expect(read(all([m, offer, lookUp]), [m, offer, lookUp])).toEqual([['', 'Searching memory…', 1]]);
      expect(read(all([bash, m, read2]), [bash, m, read2])).toEqual([['', 'Ran a command, read a file', 2]]);
      expect(read([...all([bash, m]), { text: 'Here it is.', callIds: [] }], [bash, m])).toEqual([['', 'Ran a command', 1], ['agent', 'Here it is.']]);
    });

    it('leaves the line to what is still running beside it', () => {
      const [running, opening] = [{ ...call('b'), status: 'running' }, { ...call('s', 'Skill'), skill: 'ticket-triage', status: 'running' }] as const;
      expect(read(all([running, recall('m')]), [running, recall('m')])).toEqual([['', 'Running a command…', 1]]);
      expect(read(all([opening, recall('m')]), [opening, recall('m')])).toEqual([['', 'Using Ticket triage…', 1]]);
      // Then the memory was the last thing it did.
      const ran = call('b');
      expect(read(all([ran, recall('m')]), [ran, recall('m')])).toEqual([['', 'Searching memory…', 2]]);
    });

    it('leaves the line to what waits for the reader', () => {
      const held: WorkspaceToolCall = { ...call('b'), status: 'waiting' };
      expect(read(all([held, recall('m')]), [held, recall('m')])).toEqual([['', 'Ran a command, 1 waiting for you', 1]]);
    });

    it('has nothing to draw when that is all there is', () => {
      expect(liveReplyMessages(all([offer]), [offer])).toEqual([]);
    });

    it('keeps them as the stored thread does, for the numbers of the rows after them', () => {
      expect(read([...all([recall('m')]), { text: 'Hello.', callIds: [] }], [recall('m')])).toEqual([['', '', 0], ['agent', 'Hello.']]);
    });

    it('has nothing to draw for blank lines either', () => {
      const blank = { text: '\n\n', callIds: [] };
      expect(liveReplyMessages([...all([recall('m')]), blank], [recall('m')])).toEqual([]);
      expect(liveReplyMessages(all([offer], '\n\n'), [offer])).toEqual([]);
      expect(liveReplyMessages([blank], [])).toEqual([]);
      // Its words stay as they came.
      expect(read([{ text: '\n\nHello.\n', callIds: [] }], [])).toEqual([['agent', '\n\nHello.\n']]);
      expect(read(all([call('b')], '\n\n'), [call('b')])).toEqual([['\n\n', 'Ran a command', 1]]);
    });

    it('stays one reply around them', () => {
      const msgs = liveReplyMessages([...all([recall('m')], 'Let me check.'), { text: 'Found it.', callIds: [] }], [recall('m')]);
      expect(msgs.map((m) => m.kind)).toEqual(['steps', 'agent']);
    });
  });
});
