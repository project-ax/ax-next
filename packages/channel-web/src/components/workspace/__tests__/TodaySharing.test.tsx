/** Sharing a skill with everyone, on Today: what an admin is asked, and what the person who asked hears after a no. */
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { offer, shareRequest, skillsServer } from '@/components/skills/__tests__/skills-server';
import { refreshShareRefusals, resetSharing, useShareRefusals, type ShareRequests } from '@/lib/skill-sharing';
import { TodayView } from '../TodayView';

beforeEach(() => resetSharing());
afterEach(() => vi.unstubAllGlobals());

const none = vi.fn();
type Props = ComponentProps<typeof TodayView>;
function View(over: Partial<Props>) {
  return (
    <TodayView
      decisions={[]}
      grants={[]}
      onGrantResolved={none}
      onGranted={async () => true}
      agents={[]}
      filter="needs"
      expandedId={null}
      onExpand={none}
      onOpenAgent={none}
      onNavigate={none}
      onApprove={none}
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
      {...over}
    />
  );
}
const requests = (shown: ShareRequests['shown'], read: ShareRequests['read'] = 'ready', waiting = shown): ShareRequests => ({ shown, waiting, read });
const queue = () => screen.queryByRole('list', { name: 'Waiting on you' });
const away = () => screen.queryByRole('list', { name: 'While you were away' });

describe('a skill somebody asks to share', () => {
  it('is a question for the admin, after everything that holds something up', () => {
    render(<View shareRequests={requests([shareRequest()])} skillOffers={{ waiting: [offer()], shown: [offer()], read: 'ready' }} />);
    expect(screen.getByText('Two things are waiting on you.')).toBeInTheDocument();
    const rows = within(queue()!).getAllByText(/\?$/).map((r) => r.textContent);
    expect(rows).toEqual(['Save “Compare quotes” as a skill?', 'Share Noor’s skill “Ticket triage” with everyone?']);
  });

  it('stops counting once answered, and the card still says how that went', () => {
    render(<View shareRequests={requests([shareRequest()], 'ready', [])} />);
    expect(queue()).toBeInTheDocument();
    expect(screen.getByText('Nothing is waiting on you.')).toBeInTheDocument();
    expect(screen.queryByText(/it’ll wait for you here/)).toBeNull();
  });

  it('is no reason to say that nothing waits before the list has been read', () => {
    const { rerender } = render(<View shareRequests={requests([], 'loading')} />);
    expect(screen.getByText('Checking what is waiting on you…')).toBeInTheDocument();
    const onRetrySkillOffers = vi.fn();
    rerender(<View shareRequests={requests([], 'failed')} onRetrySkillOffers={onRetrySkillOffers} />);
    expect(screen.getByText('We could not check what is waiting on you.')).toBeInTheDocument();
    expect(screen.getByText('We couldn’t check for skills that wait for your answer.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetrySkillOffers).toHaveBeenCalledOnce();
  });

  it('is said to be unreadable once, whichever of the two lists it was, with one way to sign in', () => {
    const expired = { waiting: [], shown: [], read: 'expired' as const };
    render(<View shareRequests={expired} skillOffers={expired} />);
    expect(screen.getAllByRole('button', { name: 'Sign in' })).toHaveLength(1);
  });

  it('still shows the ones it knew about', () => {
    render(<View shareRequests={requests([shareRequest()], 'failed')} error={{ kind: 'failed', detail: 'x' }} />);
    expect(within(queue()!).getByText('Share Noor’s skill “Ticket triage” with everyone?')).toBeInTheDocument();
  });
});

describe('after an admin’s no', () => {
  const NO = { requestId: '5e0c1b1e-0d3a-4c4e-8a56-1f2b3c4d5e01', title: 'Ticket triage', wasChange: false };
  const NO_CHANGE = { requestId: '5e0c1b1e-0d3a-4c4e-8a56-1f2b3c4d5e02', title: 'Meeting notes', wasChange: true };
  const Mine = () => <View shareRefusals={useShareRefusals().shown} />;

  it('says so to whoever asked, and needs nothing from them', () => {
    render(<View shareRefusals={[NO, NO_CHANGE]} />);
    const list = within(away()!);
    expect(list.getByText('“Ticket triage” wasn’t shared.')).toBeInTheDocument();
    expect(list.getByText('Only your agents know it.')).toBeInTheDocument();
    expect(list.getByText('Your change to “Meeting notes” wasn’t shared.')).toBeInTheDocument();
    expect(list.getByText('Everyone else keeps the earlier version.')).toBeInTheDocument();
    expect(screen.getByText('Nothing is waiting on you.')).toBeInTheDocument();
    // They aren't ideas from an agent.
    expect(screen.queryByText(/Ideas from your agents/)).toBeNull();
    expect(screen.getByText('It can all wait.')).toBeInTheDocument();
  });

  it('is put away for good, and the keyboard stays there', async () => {
    const server = skillsServer([], { refusals: [NO] });
    render(<Mine />);
    await act(refreshShareRefusals);
    const ok = screen.getByRole('button', { name: 'OK, Ticket triage' });
    ok.focus();
    fireEvent.click(ok);
    expect(away()).toBeNull();
    await waitFor(() => expect(screen.getByRole('group', { name: 'While you were away' })).toHaveFocus());
    await waitFor(() => expect(server.refusals).toEqual([]));
    await act(refreshShareRefusals);
    expect(away()).toBeNull();
  });
});
