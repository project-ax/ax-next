// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Switch } from '../index.js';

afterEach(cleanup);

describe('Switch hideDescription', () => {
  it('describes the switch but is not drawn', () => {
    render(<Switch label="Notify" description="Only on weekdays" hideDescription checked={false} onChange={() => {}} />);
    const sw = screen.getByRole('switch', { name: 'Notify' });
    const target = document.getElementById(sw.getAttribute('aria-describedby') ?? '');
    expect(target).not.toBeNull();
    expect(target?.hidden).toBe(true);
    expect(target?.textContent).toBe('Only on weekdays');
    // Nothing drawn: no visible element carries the words, though the description still names the switch.
    expect(target?.closest('[hidden]')).toBe(target);
  });

  it('without it the description is visible', () => {
    render(<Switch label="Notify" description="Only on weekdays" checked={false} onChange={() => {}} />);
    const text = screen.getByText('Only on weekdays');
    expect(text.closest('[hidden]')).toBeNull();
    expect(document.getElementById(screen.getByRole('switch').getAttribute('aria-describedby') ?? '')?.contains(text)).toBe(true);
  });

  it('hideDescription with no description adds no aria-describedby', () => {
    render(<Switch label="Notify" hideDescription checked={false} onChange={() => {}} />);
    expect(screen.getByRole('switch').hasAttribute('aria-describedby')).toBe(false);
  });
});
