/**
 * AppConnectionStatus: the connection's lines and the turned-away list share one role="status" region.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { AppConnectionStatus } from '../AppConnectionStatus';

afterEach(cleanup);

describe('AppConnectionStatus', () => {
  it('one role="status" region holds the lines and the list', () => {
    render(
      <AppConnectionStatus refusals={{ lead: 'Turned away:', items: [{ key: 'a', text: '2 because x.' }, { key: 'b', text: '1 because y.' }] }}>
        <p>Stripe connected</p>
      </AppConnectionStatus>,
    );
    const region = screen.getByRole('status');
    expect(within(region).getByText('Stripe connected')).toBeTruthy();
    expect(within(region).getByText('Turned away:')).toBeTruthy();
    expect(within(region).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['2 because x.', '1 because y.']);
  });

  it('no refusals, no list', () => {
    render(
      <AppConnectionStatus>
        <p>Waiting</p>
      </AppConnectionStatus>,
    );
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('a reason renders as text', () => {
    render(
      <AppConnectionStatus refusals={{ lead: 'x', items: [{ key: 'a', text: '<img src=x onerror=alert(1)> **bold**' }] }}>
        <p>Waiting</p>
      </AppConnectionStatus>,
    );
    expect(screen.getByRole('listitem').textContent).toBe('<img src=x onerror=alert(1)> **bold**');
    expect(document.querySelector('img')).toBeNull();
  });
});
