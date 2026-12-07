// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppShell, ListPage, Section, SettingsPage } from '../index.js';
import { navTriggerLabel } from '../internal/shell.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ListPage and SettingsPage', () => {
  it('renders the one h1 and opens the body at h2', () => {
    render(
      <ListPage title="Skills">
        <Section title="Installed">x</Section>
      </ListPage>,
    );
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Skills']);
    expect(screen.getByRole('heading', { name: 'Installed' }).tagName).toBe('H2');
  });

  it('never takes focus on its own', () => {
    render(<SettingsPage title="Storage">x</SettingsPage>);
    expect(document.activeElement).toBe(document.body);
  });

  it('hands the caller a focusable title', () => {
    const ref = createRef<HTMLHeadingElement>();
    render(
      <ListPage title="Skills" titleRef={ref}>
        x
      </ListPage>,
    );
    ref.current!.focus();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1, name: 'Skills' }));
  });

  it('throws when a page renders inside a page', () => {
    // React logs the thrown render error; the throw itself is what's under test.
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() =>
      render(
        <ListPage title="A">
          <SettingsPage title="B">x</SettingsPage>
        </ListPage>,
      ),
    ).toThrow('SettingsPage: a page cannot render inside another page');
  });

  it('shows back with a "Back to …" name and calls onBack', () => {
    const onBack = vi.fn();
    render(
      <SettingsPage title="Skills" back={{ label: 'chat', onBack }}>
        x
      </SettingsPage>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it('shows the scope marker and description', () => {
    render(
      <SettingsPage title="Slack" description="Connect your Slack workspace." scope="workspace">
        x
      </SettingsPage>,
    );
    expect(screen.getByText('Connect your Slack workspace.')).toBeTruthy();
    expect(screen.getByText('Workspace setting — applies to everyone')).toBeTruthy();
  });

  it('places the nav trigger only in a compact shell, named from navLabel', () => {
    const page = <ListPage title="Tasks">x</ListPage>;
    const { rerender } = render(
      <AppShell sidebar={<div />} navLabel="Settings navigation">
        {page}
      </AppShell>,
    );
    expect(screen.queryByRole('button', { name: 'Open settings navigation' })).toBeNull();
    rerender(
      <AppShell compact sidebar={<div />} navLabel="Settings navigation">
        {page}
      </AppShell>,
    );
    expect(screen.getByRole('button', { name: 'Open settings navigation' })).toBeTruthy();
  });

  // Review Focus 2
  it('keeps the body mounted when compact flips', () => {
    const body = (
      <ListPage title="Agents">
        <input aria-label="Draft" />
      </ListPage>
    );
    const { rerender } = render(
      <AppShell sidebar={<div />} navLabel="Navigation">
        {body}
      </AppShell>,
    );
    const input = screen.getByRole('textbox', { name: 'Draft' }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'half a sentence' } });
    rerender(
      <AppShell compact sidebar={<div />} navLabel="Navigation">
        {body}
      </AppShell>,
    );
    expect(screen.getByRole('textbox', { name: 'Draft' })).toBe(input);
    expect(input.value).toBe('half a sentence');
  });

  it('keeps the header in view on desktop and lets it scroll away when compact', () => {
    const page = <SettingsPage title="Storage">x</SettingsPage>;
    const { container, rerender } = render(
      <AppShell sidebar={<div />} navLabel="Navigation">
        {page}
      </AppShell>,
    );
    const header = container.querySelector('header')!;
    expect(header.className).toContain('ax-sticky');
    rerender(
      <AppShell compact sidebar={<div />} navLabel="Navigation">
        {page}
      </AppShell>,
    );
    expect(container.querySelector('header')).toBe(header);
    expect(header.className).not.toContain('ax-sticky');
  });

  it('uses the width token for each page type', () => {
    const { container: list } = render(<ListPage title="Skills">x</ListPage>);
    expect(list.querySelector('.ax-max-w-wide')?.contains(list.querySelector('h1'))).toBe(true);
    const { container: settings } = render(<SettingsPage title="Storage">x</SettingsPage>);
    expect(settings.querySelector('.ax-max-w-content')?.contains(settings.querySelector('h1'))).toBe(true);
  });
});

describe('navTriggerLabel', () => {
  it('opens the drawer by its name, lower-cased', () => {
    expect(navTriggerLabel('Navigation')).toBe('Open navigation');
    expect(navTriggerLabel('Settings navigation')).toBe('Open settings navigation');
  });
});
