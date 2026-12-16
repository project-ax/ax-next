// @vitest-environment jsdom
import { render } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Announcer } from '../components/Announcer.js';

describe('Announcer sequence', () => {
  it('a new sequence replaces the words node, and the region persists', () => {
    const { container, rerender } = render(<Announcer sequence={1}>Remembered again.</Announcer>);
    const region = container.querySelector('[role="status"]')!;
    const first = region.firstChild;
    rerender(<Announcer sequence={2}>Remembered again.</Announcer>);
    expect(container.querySelector('[role="status"]')).toBe(region);
    expect(region.firstChild).not.toBe(first);
    expect(region.textContent).toBe('Remembered again.');
  });

  it('the same sequence with new words changes the text in place', () => {
    const { container, rerender } = render(<Announcer sequence={1}>One.</Announcer>);
    const region = container.querySelector('[role="status"]')!;
    const first = region.firstChild;
    rerender(<Announcer sequence={1}>Two.</Announcer>);
    expect(region.firstChild).toBe(first);
    expect(region.textContent).toBe('Two.');
  });

  it('without a sequence the words change in place', () => {
    const { container, rerender } = render(<Announcer>One.</Announcer>);
    const region = container.querySelector('[role="status"]')!;
    const first = region.firstChild;
    rerender(<Announcer>Two.</Announcer>);
    expect(region.firstChild).toBe(first);
    expect(region.textContent).toBe('Two.');
  });

  it('renders the same markup with or without a sequence', () => {
    expect(renderToStaticMarkup(<Announcer sequence={3}>Saved.</Announcer>)).toBe(
      renderToStaticMarkup(<Announcer>Saved.</Announcer>),
    );
  });

  it('keeps the words as text', () => {
    const words = '<img src=x onerror=alert(1)>';
    const { container } = render(<Announcer sequence={1}>{words}</Announcer>);
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[role="status"]')!.textContent).toBe(words);
  });
});
