import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkspaceLoadError } from '../WorkspaceLoadError';

describe('WorkspaceLoadError', () => {
  it.each([
    ['failed', 'We could not load your workspace.', /It is usually a blip/],
    ['empty', 'We couldn’t find anything to load.', /Refreshing usually sorts it/],
  ] as const)('%s: one main, its h1 and description', (reason, title, description) => {
    render(<WorkspaceLoadError reason={reason} onRetry={() => {}} />);
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy();
    expect(screen.getByText(description)).toBeTruthy();
  });

  it('Try again calls onRetry once', () => {
    const onRetry = vi.fn();
    render(<WorkspaceLoadError reason="failed" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('never moves focus on mount', () => {
    render(<WorkspaceLoadError reason="failed" onRetry={() => {}} />);
    expect(document.activeElement).toBe(document.body);
  });
});
