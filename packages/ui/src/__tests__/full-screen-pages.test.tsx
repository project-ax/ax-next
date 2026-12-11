// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppShell, BasePage, Button, FocusPage, ListPage, Section } from '../index.js';

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('full-screen pages', () => {
  it('FocusPage is the whole screen: one main, one h1, the body at h2', () => {
    render(
      <FocusPage title="Sign in" brand={<span>Acme</span>} description="d">
        <Section title="More">x</Section>
      </FocusPage>,
    );
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Sign in']);
    expect(screen.getByRole('heading', { name: 'More' }).tagName).toBe('H2');
  });
  it('says the step above the title and outside the h1', () => {
    render(
      <FocusPage title="Create your admin account" step={{ current: 2, total: 3 }}>
        x
      </FocusPage>,
    );
    expect(screen.getByText('Step 2 of 3')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Create your admin account');
  });
  it('shows no step when there is none', () => {
    render(<FocusPage title="You're all set">x</FocusPage>);
    expect(screen.queryByText(/^Step \d+ of \d+$/)).toBeNull();
  });
  it('keeps a rich title: each untrusted name in its own bdi, the app name bold', () => {
    render(
      <FocusPage
        title={
          <>
            <strong>
              <bdi>Deal Board</bdi>
            </strong>{' '}
            wants to use <bdi>Linear</bdi> as you
          </>
        }
      >
        x
      </FocusPage>,
    );
    const h1 = screen.getByRole('heading', { level: 1, name: 'Deal Board wants to use Linear as you' });
    expect(h1.querySelectorAll('bdi')).toHaveLength(2);
    expect(within(h1).getByText('Deal Board').closest('strong')).not.toBeNull();
  });
  it('never moves focus on mount', () => {
    render(<FocusPage title="Loading your workspace…" />);
    expect(document.activeElement).toBe(document.body);
  });
  it('throws inside a page, and a page inside it throws', () => {
    expect(() =>
      render(
        <ListPage title="A">
          <FocusPage title="B" />
        </ListPage>,
      ),
    ).toThrow('FocusPage: a page cannot render inside another page');
    expect(() =>
      render(
        <FocusPage title="A">
          <ListPage title="B">x</ListPage>
        </FocusPage>,
      ),
    ).toThrow('ListPage: a page cannot render inside another page');
  });
  it('a full-screen page inside an AppShell throws', () => {
    expect(() =>
      render(
        <AppShell sidebar={<div />} navLabel="Navigation">
          <FocusPage title="x" />
        </AppShell>,
      ),
    ).toThrow('FocusPage: renders outside AppShell');
    expect(() =>
      render(
        <AppShell sidebar={<div />} navLabel="Navigation">
          <BasePage title="x">b</BasePage>
        </AppShell>,
      ),
    ).toThrow('BasePage: renders outside AppShell');
  });
  it('BasePage renders the title, description and primary action, no nav trigger, and the body at h2', () => {
    render(
      <BasePage title="Q3 pipeline" description="Made by Deal Desk" primaryAction={<Button intent="primary">Download</Button>}>
        <Section title="Plan">x</Section>
      </BasePage>,
    );
    expect(screen.getAllByRole('heading', { level: 1 }).map((h) => h.textContent)).toEqual(['Q3 pipeline']);
    expect(screen.getByText('Made by Deal Desk')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Download' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Open / })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Plan' }).tagName).toBe('H2');
  });
});
