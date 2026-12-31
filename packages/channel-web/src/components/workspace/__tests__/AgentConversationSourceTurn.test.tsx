/**
 * Every message the rail can point at carries its turn id (TASK-642).
 *
 * Measured on kind: only the person's bubble carried `data-turn-id`, so a
 * memory taken from the agent's reply had a source link that found nothing
 * and did nothing.
 */
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, within } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import type { ThreadMessage, WorkspaceAgent } from '@/lib/workspace-api';
import { jumpToSource, HIGHLIGHT_ATTR, TURN_ID_ATTR } from '@/lib/thread-jump';

const quill: WorkspaceAgent = {
  id: 'a1',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function renderThread(thread: ThreadMessage[]): ReturnType<typeof render> {
  const props: ComponentProps<typeof AgentConversation> = {
    agent: quill,
    thread,
    conversationId: 'c1',
    decisions: [],
    readOnly: false,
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

function byTurn(container: HTMLElement, id: string): Element | undefined {
  return [...container.querySelectorAll(`[${TURN_ID_ATTR}]`)].find(
    (el) => el.getAttribute(TURN_ID_ATTR) === id,
  );
}

afterEach(cleanup);

describe('AgentConversation — turn ids the rail can jump to', () => {
  it('tags the person’s message and the agent’s reply, and a folded tool-only turn still lands', () => {
    const { container } = renderThread([
      { kind: 'user', id: 't1', text: 'Our go-live moved to Oct 14' },
      { kind: 'agent', id: 't2', text: 'Got it — Oct 14.', at: '2026-09-28T06:38:00.000Z' },
      {
        kind: 'steps',
        id: 't3',
        text: '',
        at: '2026-09-28T06:39:00.000Z',
        stepsLabel: '1 step',
        steps: [{ text: 'memory_note', status: 'done' }],
      } as ThreadMessage,
    ]);
    expect(byTurn(container, 't1')?.textContent).toContain('Our go-live');
    expect(byTurn(container, 't2')?.textContent).toContain('Got it');
    // The tool-only turn is folded into the reply it belongs to, so it has no
    // element of its own — a jump to it lands on that reply instead.
    expect(jumpToSource('t3')).toBe(true);
    expect(byTurn(container, 't2')?.getAttribute(HIGHLIGHT_ATTR)).toBe('flash');
  });

  it('a jump to the agent’s reply lands and highlights it', () => {
    const { container } = renderThread([
      { kind: 'agent', id: 't2', text: 'Got it — Oct 14.', at: '2026-09-28T06:38:00.000Z' },
    ]);
    expect(jumpToSource('t2')).toBe(true);
    expect(byTurn(container, 't2')?.getAttribute(HIGHLIGHT_ATTR)).toBe('flash');
  });
  it('draws a pointed-at turn through the preset highlight, on the person’s message and on the reply', () => {
    const { container } = renderThread([
      { kind: 'user', id: 't1', text: 'Our go-live moved to Oct 14' },
      { kind: 'agent', id: 't2', text: 'Got it — Oct 14.', at: '2026-09-28T06:38:00.000Z' },
    ]);
    for (const id of ['t1', 't2']) {
      const classes = byTurn(container, id)?.className.split(/\s+/) ?? [];
      expect(classes, id).toContain('highlight:ax-bg-selected');
    }
  });

  // The bubble was once the very colour of the highlight, so its edge was gone while a memory pointed at it.
  it('the person’s bubble keeps its edge on the highlight: it is see-through, laid over it', () => {
    const { container } = renderThread([{ kind: 'user', id: 't1', text: 'Our go-live moved to Oct 14' }]);
    const turn = byTurn(container, 't1') as HTMLElement;
    const fills = (el: HTMLElement, variant = '') =>
      el.className.split(/\s+/).flatMap((c) => (c.startsWith(`${variant}ax-bg-`) ? [c.slice(variant.length)] : []));
    const bubble = within(turn).getByText('Our go-live moved to Oct 14');
    expect(fills(turn, 'highlight:')).toHaveLength(1);
    expect(fills(bubble)).toEqual(['ax-bg-fill']);
    expect(fills(bubble)).not.toEqual(fills(turn, 'highlight:'));
  });
});
