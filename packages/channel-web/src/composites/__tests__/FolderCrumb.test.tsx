/**
 * FolderCrumb: an ancestor folder in the Files trail. A quiet button that opens the folder and, unlike the package
 * Button (`shrink-0 whitespace-nowrap`), lets a long agent-written name wrap inside the panel.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { FolderCrumb } from '../FolderCrumb';

afterEach(cleanup);

describe('FolderCrumb', () => {
  it('is a plain button named by the folder, and opens it', () => {
    const onOpen = vi.fn();
    render(<FolderCrumb label="reports" onOpen={onOpen} />);
    const crumb = screen.getByRole('button', { name: 'reports' });
    expect(crumb.getAttribute('type')).toBe('button');
    fireEvent.click(crumb);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it('looks like a quiet package button: muted words, and a fill with plain ones when pointed at', () => {
    render(<FolderCrumb label="reports" onOpen={() => {}} />);
    const crumb = screen.getByRole('button', { name: 'reports' });
    expect(crumb).toHaveClass('ax-text-fg-muted', 'enabled:hover:ax-bg-fill', 'enabled:hover:ax-text-fg', 'motion-safe:active:ax-scale-press');
    expect(crumb.className).not.toContain('underline');
  });

  it('draws a hostile name as text', () => {
    render(<FolderCrumb label="<img src=x onerror=alert(1)>" onOpen={() => {}} />);
    const crumb = screen.getByRole('button');
    expect(crumb.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(crumb.querySelector('img')).toBeNull();
  });

  // jsdom can't measure: these are the classes that let a 60-character name wrap inside a 320px panel.
  it('wraps anywhere and may shrink, never one nowrap line', () => {
    render(<FolderCrumb label="quarterly_review_2026_Q3_regional_breakdown" onOpen={() => {}} />);
    const classes = screen.getByRole('button').className.split(' ');
    expect(classes).toEqual(expect.arrayContaining(['ax-break-anywhere', 'ax-min-w-none', 'ax-text-start']));
    expect(classes).not.toContain('ax-whitespace-nowrap');
    expect(classes).not.toContain('ax-shrink-0');
  });
});
