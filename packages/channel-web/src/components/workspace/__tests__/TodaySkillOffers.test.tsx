/**
 * The skills agents offered, on Today. One the person asked for is a question that needs them. One an agent thought of
 * is an idea under "While you were away", and counts for nothing.
 */
import type { ComponentProps } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { offer, skillsServer } from '@/components/skills/__tests__/skills-server';
import { settleSkillOffer, type SkillOffers } from '@/lib/skill-offers';
import { TodayView } from '../TodayView';

const ASKED = offer({ offerId: '00000000-0000-4000-8000-000000000001' });
const OFFERED = offer({ offerId: '00000000-0000-4000-8000-000000000002', kind: 'offered', title: 'Weekly numbers' });
const SUGGESTED = offer({ offerId: '00000000-0000-4000-8000-000000000003', kind: 'suggested', title: 'Notes', replaces: 'notes', replacesTitle: 'Meeting notes', agentId: 'gone' });
const offers = (shown: SkillOffers['shown'], read: SkillOffers['read'] = 'ready', waiting = shown): SkillOffers => ({ shown, waiting, read });
const JUNIPER = { id: 'juniper', name: 'Juniper', state: 'resting' as const, now: null, counter: null, startedAt: null, stoppedReason: null };

function view(over: Partial<ComponentProps<typeof TodayView>>) {
  return (
    <TodayView
      decisions={[]}
      grants={[]}
      onGrantResolved={vi.fn()}
      onGranted={vi.fn(async () => true)}
      agents={[JUNIPER]}
      filter="needs"
      expandedId={null}
      onExpand={vi.fn()}
      onOpenAgent={vi.fn()}
      onNavigate={vi.fn()}
      onApprove={vi.fn()}
      onDismiss={vi.fn()}
      onUndo={vi.fn()}
      tasks={[]}
      tasksError={null}
      tasksRefreshing={false}
      tasksChecking={false}
      unavailableTaskAgents={[]}
      onRetryTasks={vi.fn()}
      onReplied={vi.fn()}
      onPollTasks={vi.fn()}
      date="Thursday, December 24"
      filterControl={null}
      composer={null}
      {...over}
    />
  );
}
const away = () => screen.queryByRole('list', { name: 'While you were away' });
const queue = () => screen.queryByRole('list', { name: 'Waiting on you' });

describe('the skills agents offered', () => {
  it('ask on Today, by the agent’s name, when the person asked for one', () => {
    render(view({ skillOffers: offers([ASKED]) }));
    const card = within(queue()!);
    expect(card.getByText('Save “Compare quotes” as a skill?')).toBeInTheDocument();
    expect(card.getByText('Juniper')).toBeInTheDocument();
    expect(card.getByRole('button', { name: /^Save as a skill, / })).toBeInTheDocument();
    expect(screen.getByText('One thing is waiting on you.')).toBeInTheDocument();
    expect(away()).toBeNull();
  });

  it('are a line under While you were away when an agent thought of them, and don’t need anyone', () => {
    render(view({ skillOffers: offers([OFFERED, SUGGESTED]) }));
    expect(screen.getByRole('heading', { level: 2, name: 'While you were away' })).toBeInTheDocument();
    expect(within(away()!).getAllByRole('button').map((b) => b.textContent)).toEqual([
      '“Weekly numbers” could be a skill',
      'A change to “Meeting notes”',
    ]);
    expect(screen.getByText('Nothing is waiting on you.')).toBeInTheDocument();
    expect(queue()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '“Weekly numbers” could be a skill' }));
    expect(within(away()!).getByRole('button', { name: /^Save as a skill, / })).toBeInTheDocument();
  });

  it('are nowhere to be seen when there are none', () => {
    render(view({}));
    expect(screen.queryByText('While you were away')).toBeNull();
    expect(screen.getByText('Nothing is waiting on you.')).toBeInTheDocument();
  });

  // An empty box between two blocks of the page is a blank band in it.
  it('leave no empty place on Today when there are none', () => {
    const { rerender } = render(view({ skillOffers: offers([]) }));
    expect(screen.queryByRole('group', { name: 'While you were away' })).toBeNull();
    rerender(view({ skillOffers: offers([ASKED]) }));
    expect(screen.queryByRole('group', { name: 'While you were away' })).toBeNull();
  });

  it('stop counting once answered, and the card still says how that went', () => {
    render(view({ skillOffers: offers([ASKED], 'ready', []) }));
    expect(queue()).toBeInTheDocument();
    expect(screen.getByText('Nothing is waiting on you.')).toBeInTheDocument();
    expect(screen.queryByText(/it’ll wait for you here/)).toBeNull();
  });

  it('keep the keyboard on Today when the last one goes', async () => {
    skillsServer([], { offers: [OFFERED] });
    const { rerender } = render(view({ skillOffers: offers([OFFERED]) }));
    screen.getByRole('button', { name: '“Weekly numbers” could be a skill' }).focus();
    settleSkillOffer(OFFERED.offerId);
    rerender(view({ skillOffers: offers([]) }));
    expect(away()).toBeNull();
    await waitFor(() => expect(screen.getByRole('group', { name: 'While you were away' })).toHaveFocus());
    vi.unstubAllGlobals();
  });
});

describe('when Today couldn’t read them', () => {
  it('says so, claims nothing, and tries again', () => {
    const onRetrySkillOffers = vi.fn();
    render(view({ skillOffers: offers([], 'failed'), onRetrySkillOffers }));
    expect(screen.queryByText('Nothing is waiting on you.')).toBeNull();
    expect(screen.getByText('We couldn’t check for skills that wait for your answer.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetrySkillOffers).toHaveBeenCalledOnce();
  });

  it('still shows the ones it knew about', () => {
    render(view({ skillOffers: offers([ASKED], 'failed'), error: { kind: 'failed', detail: 'x' } }));
    expect(within(queue()!).getByText('Save “Compare quotes” as a skill?')).toBeInTheDocument();
  });

  it('claims nothing while it is still reading', () => {
    render(view({ skillOffers: offers([], 'loading') }));
    expect(screen.getByText('Checking what is waiting on you…')).toBeInTheDocument();
  });

  it('asks to sign in again, once', () => {
    const { rerender } = render(view({ skillOffers: offers([], 'expired') }));
    expect(screen.getAllByRole('button', { name: 'Sign in' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    rerender(view({ skillOffers: offers([], 'expired'), error: { kind: 'expired', detail: 'x' } }));
    expect(screen.getAllByRole('button', { name: 'Sign in' })).toHaveLength(1);
  });
});
