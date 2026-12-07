// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Section } from '../index.js';

afterEach(cleanup);

describe('Section', () => {
  it('heads itself at the context level and gives its children the next one', () => {
    render(
      <Section title="Outer">
        <Section title="Inner">
          <Section title="Deep">x</Section>
        </Section>
      </Section>,
    );
    expect(screen.getByRole('heading', { name: 'Outer' }).tagName).toBe('H2');
    expect(screen.getByRole('heading', { name: 'Inner' }).tagName).toBe('H3');
    expect(screen.getByRole('heading', { name: 'Deep' }).tagName).toBe('H4');
  });

  it('is a region named by its title', () => {
    render(<Section title="Your storage">x</Section>);
    expect(screen.getByRole('region', { name: 'Your storage' })).toBeTruthy();
  });

  it('keeps a hidden title as a heading for screen readers only', () => {
    render(
      <Section title="Installed (2)" titleHidden>
        x
      </Section>,
    );
    expect(screen.getByRole('heading', { name: 'Installed (2)' }).className).toBe('ax-sr-only');
  });

  it('shows the workspace scope marker only when scoped', () => {
    const { rerender } = render(
      <Section title="Workspace" scope="workspace">
        x
      </Section>,
    );
    expect(screen.getByText('Workspace setting — applies to everyone')).toBeTruthy();
    rerender(<Section title="Workspace">x</Section>);
    expect(screen.queryByText('Workspace setting — applies to everyone')).toBeNull();
  });

  it('renders description and action', () => {
    render(
      <Section title="Last 24 hours" description="3 people" action={<button>Refresh</button>}>
        x
      </Section>,
    );
    expect(screen.getByText('3 people')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy();
  });

  // Same order as PageHeader: description, then the scope marker.
  it('puts the description before the scope marker', () => {
    render(
      <Section title="Workspace" description="Where files live." scope="workspace">
        x
      </Section>,
    );
    const description = screen.getByText('Where files live.');
    const marker = screen.getByText('Workspace setting — applies to everyone');
    expect(description.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // A long title and an action wrap at 390px instead of squeezing the title.
  it('lets the title row wrap', () => {
    render(
      <Section title="A long section title" action={<button>Refresh</button>}>
        x
      </Section>,
    );
    const row = screen.getByRole('button', { name: 'Refresh' }).parentElement!;
    expect(row.contains(screen.getByRole('heading', { name: 'A long section title' }))).toBe(true);
    expect(row.className.split(' ')).toContain('ax-flex-wrap');
  });
});
