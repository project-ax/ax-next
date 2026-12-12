/**
 * The approvals read a thread couldn't make, said at the foot of the transcript (TASK-276, S7b-4).
 *
 * A thread draws its approval cards from a read of the decisions queue. When that read fails, the thread can't vouch for
 * itself, so it says so where the missing cards would have been and offers the one thing that helps. A blip is ours to
 * retry, so "Try again" reads it again. A session that ran out can't be retried at all, so "Sign in" starts a sign-in.
 *
 * `AgentView.test` pins the words and which button shows. This pins what each button does: both buttons move onto the
 * package `Notice`'s action in S7b-4, and a button that does nothing would pass every other test.
 */
import type { ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AgentConversation } from '../AgentConversation';
import type { WorkspaceAgent } from '@/lib/workspace-api';
import { signInWithGoogle } from '@/lib/auth';
import { expectDocumentOrder } from '@/test-utils/document-order';
import { DECISION_SESSION_EXPIRED, DECISION_THREAD_READ_FAILED } from '../decision-copy';

// Only the sign-in start is faked: the real one posts to the auth server and navigates away.
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  signInWithGoogle: vi.fn(),
}));

const signIn = vi.mocked(signInWithGoogle);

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
    thread: [{ kind: 'user', id: 'u1', text: 'what is on today' }],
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

beforeEach(() => {
  signIn.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AgentConversation — an approvals read it could not make', () => {
  it('asks an expired session to sign in, quietly, and Sign in starts one', () => {
    signIn.mockResolvedValue(undefined);
    render(<AgentConversation {...propsFor({ approvalRead: 'expired' })} />);
    const words = screen.getByText(DECISION_SESSION_EXPIRED);
    const button = screen.getByRole('button', { name: 'Sign in' });
    // The words, then the one thing to do about them.
    expectDocumentOrder([words, button]);
    // Signing in isn't a repair: nothing failed, so nothing interrupts.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

    fireEvent.click(button);
    expect(signIn).toHaveBeenCalledTimes(1);
  });

  // KNOWN GAP, pinned as it is so the S7b-4 move can't change it: a failed sign-in start only reaches the console, so
  // the person sees nothing (against TASK-288's rule). TASK-1323 makes it visible; update this test when it does.
  it('says a sign-in that can’t start in the console, rather than leaving the rejection unhandled', async () => {
    const refused = new Error('no Google provider configured');
    signIn.mockRejectedValue(refused);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(<AgentConversation {...propsFor({ approvalRead: 'expired' })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(warn).toHaveBeenCalledWith('[decisions] could not start sign-in', refused));
  });

  it('offers a failed read Try again, which reads the approvals again', () => {
    const onRetryApprovals = vi.fn();
    render(<AgentConversation {...propsFor({ approvalRead: 'failed', onRetryApprovals })} />);
    // A failure interrupts, and its button sits with its words.
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(DECISION_THREAD_READ_FAILED);
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();

    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(onRetryApprovals).toHaveBeenCalledTimes(1);
    expect(signIn).not.toHaveBeenCalled();
  });
});
