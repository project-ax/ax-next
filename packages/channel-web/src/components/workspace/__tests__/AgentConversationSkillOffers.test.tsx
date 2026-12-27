/** The card for a skill an agent wrote, in the chat where it wrote it: under that reply, and only for its person. */
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { offer, skillsServer, type StoredOffer } from '@/components/skills/__tests__/skills-server';
import { refreshSkillOffers, resetSkillOffers } from '@/lib/skill-offers';
import type { ThreadMessage } from '@/lib/workspace-types';
import { AgentConversation } from '../AgentConversation';
import { composerAnnouncer } from './composer-announcer';

let warn: MockInstance;
beforeEach(() => {
  resetSkillOffers();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
  vi.unstubAllGlobals();
});

const AGENT = { id: 'juniper', name: 'Juniper', state: 'resting' as const, now: null, counter: null, startedAt: null, stoppedReason: null };
const said = (id: string, text: string, at: string): ThreadMessage => ({ kind: 'agent', id, text, at });
const asked = (id: string, text: string): ThreadMessage => ({ kind: 'user', id, text });
const at = (time: string) => `2026-12-24T${time}.000Z`;

function view(over: Partial<ComponentProps<typeof AgentConversation>> = {}) {
  return (
    <AgentConversation
      agent={AGENT}
      thread={[]}
      conversationId="chat-1"
      decisions={[]}
      readOnly={false}
      onSend={vi.fn()}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
      approvalRead="ok"
      onRetryApprovals={vi.fn()}
      grants={[]}
      onGrantResolved={vi.fn()}
      onGranted={vi.fn(async () => true)}
      {...over}
    />
  );
}
async function show(offers: StoredOffer[], over: Partial<ComponentProps<typeof AgentConversation>> = {}) {
  const server = skillsServer([], { offers });
  const drawn = render(view(over));
  await act(refreshSkillOffers);
  return { server, ...drawn };
}
/** What the chat says, top to bottom, out of the words given. */
const order = (...words: string[]) => {
  const text = screen.getByRole('region', { name: 'Conversation with Juniper' }).textContent;
  return words.map((w) => [text.indexOf(w), w] as const).sort(([a], [b]) => a - b).map(([i, w]) => (i < 0 ? `no ${w}` : w));
};
const QUESTION = 'Save “Compare quotes” as a skill?';

describe('a skill offered in this chat', () => {
  const THREAD = [
    asked('u1', 'Hello'),
    said('a1', 'Hi there', at('09:00:00')),
    asked('u2', 'Compare these'),
    said('a2', 'Here is the table', at('10:00:05')),
    asked('u3', 'Thanks'),
    said('a3', 'Any time', at('10:05:00')),
  ];

  it('sits under the reply that raised it', async () => {
    await show([offer()], { thread: THREAD });
    expect(order('Any time', QUESTION, 'Here is the table', 'Thanks')).toEqual(['Here is the table', QUESTION, 'Thanks', 'Any time']);
  });

  it('sits under its own reply when there are more, the older one first, though the list has the newest first', async () => {
    const made = (n: number, title: string, time: string) => offer({ offerId: `00000000-0000-4000-8000-00000000000${n}`, title, createdAt: at(time) });
    await show([made(3, 'Third', '10:00:04'), made(2, 'Second', '10:00:03'), made(1, 'First', '08:59:59')], { thread: THREAD });
    expect(order('Any time', 'Third', 'Here is the table', 'Second', 'First', 'Hi there')).toEqual([
      'Hi there',
      'First',
      'Here is the table',
      'Second',
      'Third',
      'Any time',
    ]);
  });

  it('is there while the reply is still coming in, and stays the same card once it has', async () => {
    const live = [...THREAD.slice(0, 3), said('live', 'Here is', '')];
    const { rerender } = await show([offer()], { thread: live, busy: true });
    expect(order(QUESTION, 'Here is')).toEqual(['Here is', QUESTION]);
    const edit = screen.getByRole('button', { name: /^Edit, / });
    edit.focus();
    rerender(view({ thread: THREAD }));
    expect(order('Any time', QUESTION, 'Here is the table', 'Thanks')).toEqual(['Here is the table', QUESTION, 'Thanks', 'Any time']);
    expect(edit).toHaveFocus();
  });

  it('is there when the chat has nothing else in it', async () => {
    await show([offer()]);
    expect(screen.getByText(QUESTION)).toBeInTheDocument();
    expect(screen.queryByText('Nothing here yet')).toBeNull();
  });

  it('is not in another chat, nor in one that has no id yet', async () => {
    const { rerender } = await show([offer(), offer({ offerId: '00000000-0000-4000-8000-000000000002', conversationId: null })], { conversationId: 'chat-2' });
    expect(screen.queryByText(QUESTION)).toBeNull();
    rerender(view({ conversationId: null }));
    expect(screen.queryByText(QUESTION)).toBeNull();
  });

  it('is only there for its person: the server lists nobody else’s, and the chat says nothing of it', async () => {
    await show([], { thread: THREAD });
    expect(screen.getByRole('region', { name: 'Conversation with Juniper' })).not.toHaveTextContent(/skill/i);
  });

  it('can be answered in a chat that is only read here', async () => {
    const { server } = await show([offer()], { thread: THREAD, readOnly: true });
    fireEvent.click(screen.getByRole('button', { name: /^Save as a skill, / }));
    expect(await screen.findByText('Saved. All your agents know it.')).toBeInTheDocument();
    expect(server.answers).toHaveLength(1);
  });

  it('leaves the keyboard in the chat when it goes', async () => {
    await show([offer()], { thread: THREAD });
    screen.getByRole('button', { name: /^No, / }).focus();
    fireEvent.click(screen.getByRole('button', { name: /^No, / }));
    await waitFor(() => expect(screen.queryByText(QUESTION)).toBeNull());
    expect(screen.getByRole('region', { name: 'Conversation with Juniper' })).toHaveFocus();
  });

  describe('to someone who can’t see it come in', () => {
    const arrives = async (server: { offers: StoredOffer[] }, ...offers: StoredOffer[]) => {
      server.offers = offers;
      await act(refreshSkillOffers);
    };

    it('says the question, and only that, until it has its answer', async () => {
      const { server } = await show([], { thread: THREAD });
      expect(composerAnnouncer()).toHaveTextContent('');
      await arrives(server, offer({ contents: { 'a.md': 'Words' } }));
      expect(composerAnnouncer().textContent).toBe(QUESTION);
      fireEvent.click(screen.getByRole('button', { name: /^Save as a skill, / }));
      await screen.findByText('Saved. All your agents know it.');
      expect(composerAnnouncer().textContent).toBe('');
    });

    it('says it again for a newer version, though the question is the same', async () => {
      const { server } = await show([], { thread: THREAD });
      await arrives(server, offer());
      const words = composerAnnouncer().firstChild;
      await act(refreshSkillOffers);
      expect(composerAnnouncer().firstChild).toBe(words);
      await arrives(server, offer({ offerId: '00000000-0000-4000-8000-000000000002', steps: 'Better steps' }));
      expect(composerAnnouncer().textContent).toBe(QUESTION);
      expect(composerAnnouncer().firstChild).not.toBe(words);
    });

    it('says nothing of one that was there already, nor of another chat’s', async () => {
      const { server } = await show([offer()], { thread: THREAD });
      expect(composerAnnouncer().textContent).toBe('');
      await arrives(server, offer({ offerId: '00000000-0000-4000-8000-000000000002', conversationId: 'chat-2' }), offer());
      expect(composerAnnouncer().textContent).toBe('');
    });

    it('says it once, whatever else is said after it', async () => {
      const { server, rerender } = await show([], { thread: THREAD, busy: true, onStop: vi.fn() });
      await arrives(server, offer());
      expect(composerAnnouncer().textContent).toBe(QUESTION);
      rerender(view({ thread: THREAD, busy: true, onStop: vi.fn(), stopping: true }));
      expect(composerAnnouncer().textContent).toBe('Stopping.');
      rerender(view({ thread: THREAD }));
      expect(composerAnnouncer().textContent).toBe('');
      // The next one is news, and the first isn't when that has its answer.
      const next = offer({ offerId: '00000000-0000-4000-8000-000000000002', title: 'Weekly numbers' });
      await arrives(server, next, offer());
      expect(composerAnnouncer().textContent).toBe('Save “Weekly numbers” as a skill?');
      await arrives(server, offer());
      expect(composerAnnouncer().textContent).toBe('');
    });

    it('says it when what was being said is over', async () => {
      const { server, rerender } = await show([], { thread: THREAD, busy: true, onStop: vi.fn(), stopping: true });
      await arrives(server, offer());
      expect(composerAnnouncer().textContent).toBe('Stopping.');
      rerender(view({ thread: THREAD }));
      expect(composerAnnouncer().textContent).toBe(QUESTION);
    });

    it('lets a Stop speak first', async () => {
      const { server, rerender } = await show([], { thread: THREAD, busy: true, onStop: vi.fn() });
      await arrives(server, offer());
      rerender(view({ thread: THREAD, busy: true, onStop: vi.fn(), stopping: true }));
      expect(composerAnnouncer().textContent).toBe('Stopping.');
      rerender(view({ thread: [...THREAD, { kind: 'stopped', id: 's', text: 'You stopped this.' }] }));
      expect(composerAnnouncer().textContent).toBe('Stopped.');
    });

    it('says it in a chat that is only read here too', async () => {
      const { server } = await show([], { thread: THREAD, readOnly: true, readOnlyNote: 'Reply in Slack.' });
      await arrives(server, offer());
      const said = screen.getAllByRole('status').map((el) => el.textContent);
      expect(said).toContain(QUESTION);
    });
  });
});
