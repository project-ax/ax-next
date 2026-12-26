/** KeptMountedPage: a page kept mounted, hidden from sight and the accessibility tree, while another page covers it. */
import { useContext } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PageCovered } from '@/lib/page-covered';
import { KeptMountedPage } from '../KeptMountedPage';

const child = <button type="button">Send</button>;

describe('KeptMountedPage', () => {
  it('hidden: takes the hidden attribute and no class, and keeps its child out of the accessibility tree', () => {
    render(<KeptMountedPage hidden>{child}</KeptMountedPage>);
    const node = screen.getByText('Send');
    const box = node.parentElement!;
    expect(box).toHaveAttribute('hidden');
    expect(box).not.toHaveAttribute('class');
    expect(node.isConnected).toBe(true);
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('shown: a bounded flex column, no hidden attribute', () => {
    render(<KeptMountedPage hidden={false}>{child}</KeptMountedPage>);
    const box = screen.getByRole('button', { name: 'Send' }).parentElement!;
    expect(box).not.toHaveAttribute('hidden');
    for (const c of ['ax-flex', 'ax-min-w-none', 'ax-flex-1', 'ax-flex-col', 'ax-overflow-hidden']) expect(box).toHaveClass(c);
  });

  it('keeps the same child node when it goes from hidden to shown', () => {
    const { rerender } = render(<KeptMountedPage hidden>{child}</KeptMountedPage>);
    const before = screen.getByText('Send');
    rerender(<KeptMountedPage hidden={false}>{child}</KeptMountedPage>);
    expect(screen.getByRole('button', { name: 'Send' })).toBe(before);
  });

  it('tells what is on it whether it is covered', () => {
    const Told = () => (useContext(PageCovered) ? 'covered' : 'in sight');
    const { container, rerender } = render(<KeptMountedPage hidden><Told /></KeptMountedPage>);
    expect(container).toHaveTextContent('covered');
    rerender(<KeptMountedPage hidden={false}><Told /></KeptMountedPage>);
    expect(container).toHaveTextContent('in sight');
  });
});
