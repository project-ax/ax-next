// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BasePage, Fieldset, FocusPage, Grid, Section, Stack, StatusMark } from '../index.js';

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

  // The outer Stack draws a gap between its in-flow children. A hidden heading inside it (even in a 0px-tall
  // wrapper) still costs that gap above the body, so with nothing else to show it sits outside the Stack.
  it('keeps a lone hidden title out of the body stack, so no gap sits above the body', () => {
    render(
      <Section title="Runs" titleHidden>
        <p>body</p>
      </Section>,
    );
    const heading = screen.getByRole('heading', { name: 'Runs' });
    const section = heading.closest('section')!;
    expect(heading.parentElement).toBe(section);
    const stack = section.lastElementChild!;
    expect(stack.contains(heading)).toBe(false);
    expect(stack.firstElementChild!.textContent).toBe('body');
  });

  it('keeps a hidden title with an action in the title row', () => {
    render(
      <Section title="Runs" titleHidden action={<button>Refresh</button>}>
        <p>body</p>
      </Section>,
    );
    const row = screen.getByRole('button', { name: 'Refresh' }).parentElement!;
    expect(row.contains(screen.getByRole('heading', { name: 'Runs' }))).toBe(true);
    expect(row.className.split(' ')).toContain('ax-justify-end');
  });

  // The gap of the column plus what the section adds is 24px or more, and nothing is added where the gap is enough.
  it.each([
    ['none', 'not-first:ax-mt-xl'],
    ['xs', 'not-first:ax-mt-xl'],
    ['sm', 'not-first:ax-mt-lg'],
    ['md', 'not-first:ax-mt-md'],
    ['lg', 'not-first:ax-mt-sm'],
    ['xl', null],
    ['section', null],
  ] as const)('in a Stack with the %s gap it adds the room its title is short of', (gap, room) => {
    render(
      <Stack gap={gap}>
        <p>before</p>
        <Section title="Under it">x</Section>
      </Stack>,
    );
    expect(screen.getByRole('region', { name: 'Under it' }).getAttribute('class')).toBe(room);
  });

  it('adds room by the column it is in, not one further out', () => {
    render(
      <Stack gap="sm">
        <Fieldset legend="Group">
          <p>before</p>
          <Section title="In a group">x</Section>
        </Fieldset>
        <Grid columns={2}>
          <Section title="Left">x</Section>
          <Section title="Right">x</Section>
        </Grid>
        <Section title="Outer">
          <Section title="Inner">x</Section>
        </Section>
      </Stack>,
    );
    const room = (name: string) => screen.getByRole('region', { name }).getAttribute('class');
    expect(room('In a group')).toBe('not-first:ax-mt-lg');
    // Side by side: room above only one of them would set their titles at different heights.
    expect([room('Left'), room('Right')]).toEqual([null, null]);
    expect(room('Inner')).toBe('not-first:ax-mt-md');
  });

  // The two full-screen pages leave 16px between their blocks.
  it.each([
    ['BasePage', BasePage],
    ['FocusPage', FocusPage],
  ] as const)('in the body of a %s it adds the room its title is short of', (_name, Page) => {
    render(
      <Page title="Quarterly review">
        <p>before</p>
        <Section title="Under it">x</Section>
      </Page>,
    );
    expect(screen.getByRole('region', { name: 'Under it' }).getAttribute('class')).toBe('not-first:ax-mt-sm');
  });

  it('a hidden title needs no room', () => {
    render(
      <Stack gap="sm">
        <p>before</p>
        <Section title="Runs" titleHidden>
          x
        </Section>
      </Stack>,
    );
    expect(screen.getByRole('region', { name: 'Runs' }).getAttribute('class')).toBeNull();
  });

  it('a mark before the words shares their line, with room between them', () => {
    render(
      <Section
        title={
          <>
            <StatusMark tone="warning" />
            Needs you
          </>
        }
      >
        x
      </Section>,
    );
    const heading = screen.getByRole('heading', { name: 'Needs you' });
    expect(heading.className.split(' ')).toEqual(expect.arrayContaining(['own-icons:ax-inline-block', 'own-icons:ax-mr-sm']));
  });

  // A section that takes a list's place leads back to it. A page's own back says "Back to …"; this one is its words.
  it('back is a button above the title, named by its words alone', () => {
    const onBack = vi.fn();
    render(
      <Section title="Calendar" back={{ label: 'Connectors', onBack }} description="Read and change events.">
        x
      </Section>,
    );
    const region = screen.getByRole('region', { name: 'Calendar' });
    const back = within(region).getByRole('button', { name: 'Connectors' });
    expect(back.compareDocumentPosition(screen.getByRole('heading', { name: 'Calendar' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(back.getAttribute('type')).toBe('button');
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('back is a real link when it is given an address', () => {
    const onNavigate = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <Section title="Calendar" back={{ label: 'Connectors', href: '/connectors', onNavigate }}>
        x
      </Section>,
    );
    const back = screen.getByRole('link', { name: 'Connectors' });
    expect(back.getAttribute('href')).toBe('/connectors');
    fireEvent(back, createEvent.click(back));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });

  it('hands the caller its back control, to move focus to', () => {
    const ref = createRef<HTMLElement>();
    render(
      <Section title="Calendar" back={{ label: 'Connectors', onBack: () => {} }} backRef={ref}>
        x
      </Section>,
    );
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Connectors' }));
  });

  it('back over a hidden title leaves no empty row between it and the body', () => {
    render(
      <Section title="Calendar" titleHidden back={{ label: 'Connectors', onBack: () => {} }}>
        <p>body</p>
      </Section>,
    );
    // Out of the flow, the heading takes no gap of its own; a box around it alone would.
    const heading = screen.getByRole('heading', { name: 'Calendar' });
    expect(heading.className).toBe('ax-sr-only');
    expect(heading.parentElement!.contains(screen.getByRole('button', { name: 'Connectors' }))).toBe(true);
  });

  it('hands the caller a focusable title', () => {
    const ref = createRef<HTMLHeadingElement>();
    render(
      <Section title="Apps" titleRef={ref}>
        x
      </Section>,
    );
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Apps' }));
    expect(screen.getByRole('heading', { name: 'Apps' }).getAttribute('tabindex')).toBe('-1');
  });

  it('keeps a title out of the Tab order when no titleRef is given', () => {
    render(<Section title="Apps">x</Section>);
    expect(screen.getByRole('heading', { name: 'Apps' }).hasAttribute('tabindex')).toBe(false);
  });
});
