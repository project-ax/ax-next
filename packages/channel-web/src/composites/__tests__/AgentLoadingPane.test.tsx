/**
 * AgentLoadingPane: the agent view while an agent loads. A focusable region the new-agent focus restore finds by the
 * agent's id (TASK-539), blank for 300 ms, then a skeleton.
 */
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AGENT_LOADING_ATTR } from '@/lib/new-agent-return-focus';
import { AgentLoadingPane } from '../AgentLoadingPane';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('AgentLoadingPane', () => {
  it('is a focusable region named "Loading agent", marked with the agent id', () => {
    const onFocus = vi.fn();
    render(<AgentLoadingPane agentId="agt_1" onFocus={onFocus} />);
    const pane = screen.getByRole('region', { name: 'Loading agent' });
    expect(pane).toHaveAttribute('tabindex', '-1');
    expect(pane).toHaveAttribute(AGENT_LOADING_ATTR, 'agt_1');
    expect(AGENT_LOADING_ATTR).toBe('data-agent-loading');
    fireEvent.focus(pane);
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  it('is blank for 300 ms, then shows a busy skeleton named "Loading agent"', () => {
    render(<AgentLoadingPane agentId="agt_1" onFocus={() => {}} />);
    const pane = screen.getByRole('region', { name: 'Loading agent' });
    act(() => vi.advanceTimersByTime(299));
    expect(within(pane).queryByRole('status')).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    const status = within(pane).getByRole('status');
    expect(status).toHaveAttribute('aria-busy', 'true');
    expect(status).toHaveTextContent('Loading agent');
  });

  it('leaves no pending timer when it unmounts before the skeleton shows', () => {
    const { unmount } = render(<AgentLoadingPane agentId="agt_1" onFocus={() => {}} />);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
