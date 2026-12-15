/** AccessNoticeScope: the access disclosure's test handle. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AccessNoticeScope } from '../AccessNoticeScope';

describe('AccessNoticeScope', () => {
  it('is found by its test id, holds its child and draws nothing', () => {
    render(
      <AccessNoticeScope>
        <p>Reads your mail</p>
      </AccessNoticeScope>,
    );
    const box = screen.getByTestId('connector-access-notice');
    expect(box).toContainElement(screen.getByText('Reads your mail'));
    expect(box).not.toHaveAttribute('class');
  });
});
