/**
 * The conversation's footer: what sits under the transcript, in what order, and how it speaks (S7b-4).
 *
 * Under the transcript, in its column, come the grants waiting on the reader, then the composer: the line saying why a
 * send is held, the field, and the note that describes the field. A read-only Slack thread has a note in the composer's
 * slot instead, with Stop riding in it while a reply runs. Order is behaviour here. A grant stops the agent, so it comes
 * before the field. The hold line says why Send is quiet, so it comes before the field it's about. And the order is the
 * order a screen reader and a keyboard meet them in.
 *
 * Every pin asks for words, roles, labels and the two attributes that stay (`data-consent-region`, `data-thread`), so
 * it passes on today's DOM and on the package parts that replace it. The composer's voice is found by
 * `composerAnnouncer()` (`composer-announcer.ts`).
 */
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import type { ThreadMessage, WorkspaceAgent } from '@/lib/workspace-api';
import type { PermissionRequest } from '@/server/types';
import { grantKey, type WorkspaceGrant } from '@/lib/workspace-grant-store';
import { hostGrantTitle } from '@/lib/grant-copy';
import { CONVERSATION_IN_SLACK } from '@/lib/conversation-read-only';
import { expectDocumentOrder } from '@/test-utils/document-order';
import { COMPOSER_HOLD_COPY } from '../decision-copy';
import { memorySharedWith } from '../memory-copy';
import { composerAnnouncer } from './composer-announcer';
import { decisionFixture } from './decision-fixture';

const quill: WorkspaceAgent = {
  id: 'a-quill',
  name: 'Quill',
  state: 'resting',
  now: null,
  counter: null,
  startedAt: null,
  stoppedReason: null,
};

function propsFor(
  over: Partial<ComponentProps<typeof AgentConversation>> = {},
): ComponentProps<typeof AgentConversation> {
  return {
    agent: quill,
    thread: [],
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
    ...over,
  };
}

function renderConversation(over: Partial<ComponentProps<typeof AgentConversation>> = {}) {
  return render(<AgentConversation {...propsFor(over)} />);
}

const field = () => screen.getByPlaceholderText('Message Quill');

const hostReq: PermissionRequest = { kind: 'host', host: 'example.org', sessionId: 'sess-9' };
const hostGrant: WorkspaceGrant = { key: grantKey(hostReq, quill.id), request: hostReq, conversationId: 'c1', agentId: quill.id };

/** This thread points at the fixture's open row (`d-marcus`), so the composer holds. */
const heldThread: ThreadMessage[] = [{ kind: 'approval', id: 'm-d-marcus', decisionId: 'd-marcus' }];
const WAITING = 'Your agent is waiting for your approval.';

/**
 * Every `status` outside the transcript. The composer's voice must be the only one: a second would say the same thing
 * twice.
 *
 * Assumes the test renders no grant, no attachment chip and no read-only note. Each of those has a `status` of its own
 * (a grant's info or warning `Notice`, a chip's line, the note's own voice for Stop), and this would count it.
 */
const voicesOutsideTranscript = () => screen.getAllByRole('status').filter((el) => el.closest('[data-thread]') === null);

describe('AgentConversation — the footer under the transcript', () => {
  it('puts the grants region above the composer', () => {
    renderConversation({ grants: [hostGrant] });
    const region = screen.getByRole('group', { name: 'Permission requests for Quill' });
    expect(region).toHaveAttribute('data-consent-region');
    // The question sits inside the region that every answer hands focus back to (TASK-427)...
    const question = within(region).getByText(hostGrantTitle(hostReq));
    // ...and the region, question and all, comes before the field: a grant stops the agent until it's answered.
    expectDocumentOrder([region, question, field()]);
  });

  it('asks about a connector by this agent’s name', () => {
    const request: PermissionRequest = { kind: 'connector', connectorId: 'help-desk', name: 'Help desk', needs: 'nothing' };
    renderConversation({ grants: [{ key: grantKey(request, quill.id), request, conversationId: 'c1', agentId: quill.id }] });
    const region = screen.getByRole('group', { name: 'Permission requests for Quill' });
    expect(within(region).getByText('Let Quill use Help desk?')).toBeInTheDocument();
  });

  it('scrolls the grants box past a composer’s height', () => {
    // Two grants each asking for a key are tall enough to push the composer off screen. A composer you can't reach is
    // a worse bug than a list you have to scroll, so the box holding the list stops growing where the composer does.
    renderConversation({ grants: [hostGrant] });
    const box = screen.getByTestId('thread-grants');
    expect(box).toHaveClass('ax-overflow-y-auto', 'ax-max-h-composer');
    // A list reaches 12px past its column on both sides, and a box that scrolls cuts off what sticks out of it.
    expect(box).toHaveClass('-ax-mx-md', 'ax-px-md');
    expect(within(box).getByRole('list', { name: 'Waiting on you in this chat' })).toBeInTheDocument();
  });

  it('says the hold above the field and the composer note under it', () => {
    const note = memorySharedWith('Quill');
    renderConversation({ thread: heldThread, decisions: [decisionFixture()], composerNote: note });
    expectDocumentOrder([screen.getByText(COMPOSER_HOLD_COPY), field(), screen.getByText(note)]);
  });

  it('keeps one composer status node while its words change', () => {
    const held = propsFor({ thread: heldThread, decisions: [decisionFixture()] });
    const { rerender } = render(<AgentConversation {...held} />);
    const node = composerAnnouncer();
    expect(node.textContent).toBe(WAITING);
    expect(voicesOutsideTranscript()).toHaveLength(1);

    // The approval is answered: the same node goes quiet rather than leaving.
    rerender(<AgentConversation {...held} decisions={[]} />);
    expect(composerAnnouncer()).toBe(node);
    expect(node.textContent).toBe('');

    // A reply runs and a Stop is on its way: the same node says so.
    rerender(<AgentConversation {...held} decisions={[]} busy stopping onStop={vi.fn()} />);
    expect(composerAnnouncer()).toBe(node);
    expect(node.textContent).toBe('Stopping.');
    expect(voicesOutsideTranscript()).toHaveLength(1);
    expect(node.getAttribute('aria-live')).toBe('polite');
  });

  it('leaves the thread’s consent region empty when nothing waits', () => {
    const { container } = renderConversation();
    const region = container.querySelector('[data-consent-region]');
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();
  });

  it('offers Stop, then New chat, in the read-only note while a reply runs', () => {
    renderConversation({
      readOnly: true,
      readOnlyNote: CONVERSATION_IN_SLACK,
      onNewChat: vi.fn(),
      busy: true,
      onStop: vi.fn(),
    });
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent(CONVERSATION_IN_SLACK);
    const buttons = within(note).getAllByRole('button');
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toBe(within(note).getByRole('button', { name: 'Stop' }));
    expect(buttons[1]).toBe(within(note).getByRole('button', { name: 'New chat' }));
    // Focus goes here after Stop when there's no New chat, so code can focus it; Tab never stops on it.
    expect(note).toHaveAttribute('tabindex', '-1');
    // Its own voice for Stop, since there's no composer: exactly one.
    expect(within(note).getAllByRole('status')).toHaveLength(1);
  });
});
