/**
 * Where focus goes when a consent card leaves nothing behind (TASK-427), across the package boundary (S7-4).
 *
 * The conversation's scroll region is the package `Thread`, which marks itself `data-thread`; channel-web never writes
 * that attribute. An approval card in the transcript that retires with focus in it hands focus to that region
 * (`ThreadApproval`, TASK-536), so `returnFocusToConsentRegion` has to find the region by the package's string. This
 * renders the real `Thread`, so renaming the attribute on either side fails here instead of dropping focus on <body>.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { Thread } from '@project-ax/ui';
import { CONSENT_REGION_ATTR, THREAD_ATTR, returnFocusToConsentRegion } from '../consent-focus';

afterEach(cleanup);

describe('returnFocusToConsentRegion', () => {
  it('focuses the package Thread region a card sits in', () => {
    render(
      <Thread label="Conversation with Quill" conversationKey="c1" contentKey="0">
        <button type="button">Approve</button>
      </Thread>,
    );
    const region = screen.getByRole('region', { name: 'Conversation with Quill' });
    expect(region.hasAttribute(THREAD_ATTR)).toBe(true);

    expect(returnFocusToConsentRegion(screen.getByRole('button', { name: 'Approve' }))).toBe(true);
    expect(document.activeElement).toBe(region);
  });

  it('a consent region closer to the card wins over the thread around it', () => {
    render(
      <Thread label="Conversation with Quill" conversationKey="c1" contentKey="0">
        <div {...{ [CONSENT_REGION_ATTR]: '' }} tabIndex={-1} role="group" aria-label="Waiting on you">
          <button type="button">Approve</button>
        </div>
      </Thread>,
    );

    expect(returnFocusToConsentRegion(screen.getByRole('button', { name: 'Approve' }))).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole('group', { name: 'Waiting on you' }));
  });

  it('finds nothing for a card in neither, and says so', () => {
    render(<button type="button">Approve</button>);

    expect(returnFocusToConsentRegion(screen.getByRole('button', { name: 'Approve' }))).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });
});
