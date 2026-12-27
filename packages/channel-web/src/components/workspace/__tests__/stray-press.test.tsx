/**
 * A press meant for a card that has just gone, or closed up: whatever slid into its place doesn't take it. On the real
 * screens, because it is what each of them draws that counts.
 */
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SkillOfferPage } from '@/components/skills/SkillOfferPage';
import { offer, shareRequest, skillsServer, type StoredRequest } from '@/components/skills/__tests__/skills-server';
import { refreshSkillOffers, resetSkillOffers, useSkillOffers } from '@/lib/skill-offers';
import { refreshShareRequests, resetSharing, useShareRequests } from '@/lib/skill-sharing';
import type { Decision } from '@/lib/workspace-types';
import { AgentConversation } from '../AgentConversation';
import { TodayView } from '../TodayView';
import { decisionFixture, resolvedFixture } from './decision-fixture';

let warn: MockInstance;
let waited = 0;
beforeEach(() => {
  resetSkillOffers();
  resetSharing();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  // It stands still, so that a slow test isn't a late press. In whole milliseconds, or half a second could add up to less.
  const start = Math.round(performance.now());
  vi.spyOn(performance, 'now').mockImplementation(() => start + waited);
  wait(500);
});
afterEach(() => {
  warn.mockRestore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
/** That much later. What moved half a second ago no longer holds a press up. */
function wait(ms: number) {
  waited += ms;
}

const JUNIPER = { id: 'juniper', name: 'Juniper', state: 'resting' as const, now: null, counter: null, startedAt: null, stoppedReason: null };
const FIRST = offer({ title: 'First' });
const SECOND = offer({ offerId: '00000000-0000-4000-8000-000000000002', title: 'Second' });
const ELSEWHERE = offer({ offerId: '00000000-0000-4000-8000-000000000003', title: 'Elsewhere', conversationId: 'chat-2' });
const none = vi.fn();

function Today({ decisions = [], filter = 'needs', onApprove = none }: { decisions?: Decision[]; filter?: 'needs' | 'working'; onApprove?: () => void }) {
  const requests = useShareRequests();
  return (
    <TodayView
      shareRequests={{ ...requests, read: 'ready' }}
      skillOffers={useSkillOffers()}
      decisions={decisions}
      grants={[]}
      onGrantResolved={none}
      onGranted={async () => true}
      agents={[JUNIPER]}
      filter={filter}
      expandedId={decisions[0]?.id ?? null}
      onExpand={none}
      onOpenAgent={none}
      onNavigate={none}
      onApprove={onApprove}
      onDismiss={none}
      onUndo={none}
      tasks={[]}
      tasksError={null}
      tasksRefreshing={false}
      tasksChecking={false}
      unavailableTaskAgents={[]}
      onRetryTasks={none}
      onReplied={none}
      onPollTasks={none}
      date="Thursday, December 24"
      filterControl={null}
      composer={null}
    />
  );
}
const Chat = ({ decisions = [] }: { decisions?: Decision[] }) => (
  <AgentConversation
    agent={JUNIPER}
    thread={[{ kind: 'user', id: 'u1', text: 'Hello' }, ...decisions.map((d) => ({ kind: 'approval' as const, id: `m-${d.id}`, decisionId: d.id }))]}
    conversationId="chat-1"
    decisions={decisions}
    readOnly={false}
    onSend={none}
    onApprove={none}
    onDismiss={none}
    onUndo={none}
    approvalRead="ok"
    onRetryApprovals={none}
    grants={[]}
    onGrantResolved={none}
    onGranted={async () => true}
  />
);

/** The page, for longer than a press counts as stray. */
async function show(page: ReactNode, ...offers: ReturnType<typeof offer>[]) {
  const server = skillsServer([], { offers });
  const drawn = render(page);
  await act(refreshSkillOffers);
  wait(500);
  const answers = () => server.answers.map((a) => a.answer);
  /** The list has these now, and is read again. */
  const lists = async (...now: ReturnType<typeof offer>[]) => {
    server.offers = now;
    await act(refreshSkillOffers);
  };
  return { answers, lists, ...drawn };
}
/** The first one that says so. For a screen reader the skill's name comes after that. */
const button = (says: string) => screen.getAllByRole('button', { name: (name) => name === says || name.startsWith(`${says}, `) })[0]!;
/** With a pointer: `detail` counts the clicks, and a keyboard's has none. */
const point = (name: string, detail = 1) => fireEvent.click(button(name), { detail });
const gone = (title: string) => waitFor(() => expect(screen.queryByText(`Save “${title}” as a skill?`)).toBeNull());

describe('a press meant for a skill’s card that has just gone', () => {
  it('doesn’t answer the one that took its place', async () => {
    const { answers } = await show(<Today />, FIRST, SECOND);
    point('No');
    await gone('First');
    point('No', 2);
    point('Save as a skill');
    point('Edit');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(button('No')).not.toHaveAttribute('aria-busy', 'true');
    expect(answers()).toEqual(['no']);
    wait(500);
    point('No');
    await gone('Second');
    expect(answers()).toEqual(['no', 'no']);
  });

  it('nor when the first one closed up to say it was saved', async () => {
    const { answers } = await show(<Today />, FIRST, SECOND);
    point('Save as a skill');
    await screen.findByText('Saved. All your agents know it.');
    point('Save as a skill', 2);
    expect(answers()).toEqual(['save']);
    expect(button('Save as a skill')).not.toHaveAttribute('aria-busy', 'true');
  });

  it('nor a newer version that came in under the pointer', async () => {
    const { answers, lists } = await show(<Chat />, FIRST);
    await lists(offer({ offerId: '00000000-0000-4000-8000-000000000004', title: 'First', steps: 'Other steps' }));
    point('Save as a skill');
    expect(screen.queryByRole('button', { busy: true })).toBeNull();
    expect(answers()).toEqual([]);
  });

  it('nor an approval that asks for an answer there', async () => {
    const onApprove = vi.fn();
    render(<button onClick={onApprove}>Send</button>);
    const { answers } = await show(<Today decisions={[decisionFixture({ agentId: 'juniper' })]} onApprove={onApprove} />, FIRST);
    point('No');
    await gone('First');
    point('Move it', 2);
    expect(onApprove).not.toHaveBeenCalled();
    // Where nothing asks for an answer, nothing moved under the pointer that could give one.
    point('Send');
    expect(onApprove).toHaveBeenCalledOnce();
    expect(answers()).toEqual(['no']);
  });

  it('nor one on the page that comes after its own', async () => {
    const page = (offerId: string) => <SkillOfferPage offerId={offerId} agents={[JUNIPER]} onNavigate={none} />;
    const { answers, rerender } = await show(page(FIRST.offerId), FIRST, SECOND);
    point('No');
    await gone('First');
    rerender(<Today />);
    point('No', 2);
    expect(button('No')).not.toHaveAttribute('aria-busy', 'true');
    expect(answers()).toEqual(['no']);
  });

  it('doesn’t hold up the keyboard', async () => {
    const { answers } = await show(<Today />, FIRST, SECOND);
    point('No', 0);
    await gone('First');
    point('No', 0);
    await gone('Second');
    expect(answers()).toEqual(['no', 'no']);
  });
});

describe('a press meant for an approval that has just gone, or closed up', () => {
  const OPEN = decisionFixture({ agentId: 'juniper' });
  const rest = { ...OPEN, id: 'd-other', summary: 'Book the room?' };

  it.each([
    ['Today', Today],
    ['the chat', Chat],
  ])('doesn’t answer the skill below it on %s', async (_where, Page) => {
    const { answers, rerender } = await show(<Page decisions={[OPEN, rest]} />, FIRST);
    // It has its answer, and closes up to say so.
    rerender(<Page decisions={[resolvedFixture('executed', { agentId: 'juniper' }), rest]} />);
    point('Save as a skill', 2);
    expect(answers()).toEqual([]);
    wait(500);
    // Later that line goes too.
    rerender(<Page decisions={[rest]} />);
    point('No');
    expect(answers()).toEqual([]);
    wait(500);
    point('No');
    await gone('First');
    expect(answers()).toEqual(['no']);
  });
});

describe('a press where nothing moved', () => {
  it('counts, though an offer came in for another chat', async () => {
    const { answers, lists } = await show(<Chat />, FIRST);
    await lists(ELSEWHERE, FIRST);
    point('No');
    await gone('First');
    expect(answers()).toEqual(['no']);
  });

  it('counts on an offer’s own page, whatever the others do', async () => {
    const { answers, lists } = await show(<SkillOfferPage offerId={FIRST.offerId} agents={[JUNIPER]} onNavigate={none} />, FIRST, SECOND);
    await lists(FIRST);
    point('Save as a skill');
    await screen.findByText('Saved. All your agents know it.');
    expect(answers()).toEqual(['save']);
  });

  it('counts for an idea on Today while the queue isn’t what it shows', async () => {
    const idea = { ...FIRST, kind: 'offered' as const };
    const { answers, rerender, lists } = await show(<Today filter="working" decisions={[decisionFixture({ agentId: 'juniper' })]} />, idea);
    point('“First” could be a skill');
    rerender(<Today filter="working" />);
    await lists(SECOND, idea);
    point('No');
    await waitFor(() => expect(answers()).toEqual(['no']));
  });
});

describe('a press on a skill somebody asks to share', () => {
  const NOORS = shareRequest();
  const DANAS = shareRequest({ requestId: '5e0c1b1e-0d3a-4c4e-8a56-1f2b3c4d5e02', aboutSkill: 'danas', author: 'Dana', createdAt: '2026-12-24T11:00:00.000Z' });
  async function asks(...shareRequests: StoredRequest[]) {
    const server = skillsServer([], { admin: true, shareRequests });
    render(<Today />);
    await act(refreshShareRequests);
    wait(500);
    return { server, answers: () => server.shareAnswers.map((a) => [a.requestId, a.answer]) };
  }

  it('doesn’t answer the one that took the place of another', async () => {
    const { answers } = await asks(NOORS, DANAS);
    point('No');
    await waitFor(() => expect(screen.queryByText(/^Share Noor’s/)).toBeNull());
    point('No', 2);
    point('Share with everyone', 2);
    expect(answers()).toEqual([[NOORS.requestId, 'no']]);
    wait(500);
    point('No');
    await waitFor(() => expect(answers()).toHaveLength(2));
  });

  it.each<[string, Partial<StoredRequest>, Partial<StoredRequest>]>([
    ['a newer version', {}, { requestId: '5e0c1b1e-0d3a-4c4e-8a56-1f2b3c4d5e03', steps: 'Other steps' }],
    ['another version to compare with', { replacesTitle: 'x', replacesSteps: 'x', replacesVersion: 'v1' }, { replacesSteps: 'y', replacesVersion: 'v2' }],
    ['a yes, where No was', { nameTaken: { title: 'x', by: null } }, { nameTaken: null }],
  ])('doesn’t count when %s came in under the pointer', async (_what, before, after) => {
    const { server, answers } = await asks({ ...NOORS, ...before });
    server.shareRequests = [{ ...NOORS, ...before, ...after }];
    await act(refreshShareRequests);
    point('replacesVersion' in before ? 'Share the change' : 'Share with everyone');
    expect(answers()).toEqual([]);
    expect(screen.queryByRole('button', { busy: true })).toBeNull();
  });
});
