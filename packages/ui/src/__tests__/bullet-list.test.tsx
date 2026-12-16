// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { BulletItem, BulletList, Button, ExternalLink } from '../index.js';

afterEach(cleanup);

describe('BulletList', () => {
  it('is a list named by its label, one item per BulletItem, in order', () => {
    render(
      <BulletList label="What this request also asked for">
        <BulletItem>A Linear API key</BulletItem>
        <BulletItem>Read access to the Design team</BulletItem>
      </BulletList>,
    );
    const list = screen.getByRole('list', { name: 'What this request also asked for' });
    // jsdom gives a ul an implicit list role; the explicit one is List's habit (Safari can drop it from a restyled list).
    expect(list.getAttribute('role')).toBe('list');
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'A Linear API key',
      'Read access to the Design team',
    ]);
  });

  it('keeps an item’s link and button reachable, in reading order', () => {
    render(
      <BulletList label="Slack apps we couldn't delete">
        <BulletItem>
          <ExternalLink href="https://api.slack.com/apps/A1">Juniper</ExternalLink>
          <Button intent="quiet" size="sm" onClick={() => {}}>
            I deleted it
          </Button>
        </BulletItem>
      </BulletList>,
    );
    const item = screen.getByRole('listitem');
    expect(within(item).getByRole('link', { name: 'Juniper' }).getAttribute('href')).toBe('https://api.slack.com/apps/A1');
    expect(within(item).getByRole('button', { name: 'I deleted it' })).toBeTruthy();
  });

  it('lets each item take its own direction', () => {
    render(
      <BulletList label="Names">
        <BulletItem>שלום</BulletItem>
      </BulletList>,
    );
    expect(screen.getByRole('listitem').getAttribute('dir')).toBe('auto');
  });

  it('draws markup in an item as text', () => {
    const words = '<img src=x onerror=alert(1)>';
    const { container } = render(
      <BulletList label="Items">
        <BulletItem>{words}</BulletItem>
      </BulletList>,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('listitem').textContent).toBe(words);
  });

  it('server-renders with no style attribute', () => {
    const html = renderToString(
      <BulletList label="Items">
        <BulletItem>One</BulletItem>
      </BulletList>,
    );
    expect(html).toContain('<ul');
    expect(html).not.toContain('style=');
  });
});
