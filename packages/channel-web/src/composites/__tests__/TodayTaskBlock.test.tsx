/**
 * TodayTaskBlock: one task's block on Today (TASK-933), as a list item holding a group its heading names.
 *
 * Every value but the actions is agent- or person-written (a task's name, its update, its ask): each is a text child,
 * and the only attribute built from one is a `title` with the same words, so a clamped line can still be read whole.
 */
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { Notice, Stack, Text } from '@project-ax/ui';
import { rowItemsThatWontShrink } from '@/test-utils/flex-shrink';
import { TodayTaskBlock, type TodayTaskBlockProps } from '../TodayTaskBlock';

const HOSTILE = '<img src=x onerror=alert(1)> **Zero** _open_';

function renderBlock(over: Partial<TodayTaskBlockProps> = {}) {
  const groupRef = createRef<HTMLDivElement>();
  const view = render(
    <ul>
      <TodayTaskBlock
        groupRef={groupRef}
        headingId="h1"
        mark={<span data-mark="" />}
        name="Zero open support tickets"
        state=", needs you"
        meta="Task · Caveman"
        body={{ text: 'Want me to draft a reply to #4410?', quiet: false }}
        {...over}
      >
        <button type="button">Reply</button>
      </TodayTaskBlock>
    </ul>,
  );
  return { ...view, groupRef };
}

const block = () => screen.getByRole('group', { name: /^Zero open support tickets/ });

describe('TodayTaskBlock', () => {
  it('is a list item holding a group named by its level-2 heading: the name, the state, then the meta', () => {
    const { groupRef } = renderBlock();
    const group = block();
    expect(group.parentElement).toBe(screen.getByRole('listitem'));
    expect(groupRef.current).toBe(group);
    const heading = within(group).getByRole('heading', { level: 2 });
    expect(heading).toHaveAttribute('id', 'h1');
    expect(group).toHaveAttribute('aria-labelledby', 'h1');
    expect(heading).toHaveAccessibleName(/^Zero open support tickets\s*, needs you\s*Task · Caveman$/);
    // The state is the mark's word, said and not shown.
    expect(within(heading).getByText(', needs you')).toHaveClass('ax-sr-only');
    expect(heading.querySelector('[data-mark]')).not.toBeNull();
    expect(within(group).getByRole('button', { name: 'Reply' })).toBeInTheDocument();
  });

  it('says no state when it has none', () => {
    renderBlock({ state: undefined, mark: null });
    expect(within(block()).getByRole('heading', { level: 2 })).toHaveAccessibleName(
      /^Zero open support tickets\s*Task · Caveman$/,
    );
  });

  it('draws agent-written words as text, each with the same words in its title', () => {
    const name = `<em>${HOSTILE}</em>`;
    const held = `Caveman asks: ${HOSTILE}`;
    const { container } = renderBlock({ name, body: { text: HOSTILE, quiet: false }, held, meta: 'Task · <b>Caveman</b>' });
    for (const text of [name, HOSTILE, held, 'Task · <b>Caveman</b>']) {
      const el = screen.getByText(text);
      expect(el.textContent).toBe(text);
      // The title is on the line's box: the words themselves are a package Text inside it, or the box itself.
      expect(el.closest('[title]')).toHaveAttribute('title', text);
      expect(el.closest('[title]')?.textContent).toBe(text);
    }
    expect(container.querySelector('img, strong, em, b')).toBeNull();
  });

  it('clamps the body and the held ask to two lines, the held ask muted', () => {
    renderBlock({ held: 'Caveman asks: Stop?', claim: 'Caveman thinks this is done.' });
    const body = screen.getByText('Want me to draft a reply to #4410?');
    expect(body.closest('p')).toHaveClass('ax-line-clamp-2');
    expect(body).not.toHaveClass('ax-text-fg-muted');
    const held = screen.getByText('Caveman asks: Stop?');
    expect(held.closest('p')).toHaveClass('ax-line-clamp-2');
    expect(held).toHaveClass('ax-text-fg-muted');
    // The claim is said whole, never clamped.
    expect(screen.getByText('Caveman thinks this is done.').closest('.ax-line-clamp-2')).toBeNull();
  });

  it('a quiet body is muted', () => {
    renderBlock({ body: { text: '2 approvals waiting', quiet: true } });
    const quiet = screen.getByText('2 approvals waiting');
    expect(quiet).toHaveClass('ax-text-fg-muted');
    expect(quiet.closest('p')).toHaveClass('ax-line-clamp-2');
  });

  it('keeps the name to one line, with the whole name in its title', () => {
    renderBlock();
    expect(screen.getByText('Zero open support tickets').closest('[title]')).toHaveClass('ax-truncate');
    const meta = screen.getByText('Task · Caveman');
    expect(meta).toHaveClass('ax-text-fg-muted');
    expect(meta.closest('[title]')).toHaveClass('ax-truncate');
  });

  it('draws no body, claim or held line it wasn’t given', () => {
    renderBlock({ body: undefined });
    expect(block().querySelectorAll('p')).toHaveLength(0);
    expect(within(block()).getAllByText(/./)).toHaveLength(4); // the name, the state, the meta, Reply
  });

  it('draws its approvals inside the group, after the actions', () => {
    renderBlock({ approvals: <p>an approval</p> });
    const approval = within(block()).getByText('an approval');
    const reply = within(block()).getByRole('button', { name: 'Reply' });
    expect(reply.compareDocumentPosition(approval) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  // jsdom lays nothing out. The approvals are a List, which reaches 12px past its column: the outer box is the block's own
  // side padding, so the rows end where the block does, and the inner one is the indent of the lines above.
  it('indents its approvals as far as its other lines', () => {
    renderBlock({ approvals: <p>an approval</p> });
    const indent = screen.getByText('an approval').parentElement!;
    expect(indent).toHaveClass('ax-pl-xl');
    expect(indent.parentElement).toHaveClass('ax-px-md');
    expect(screen.getByText('Want me to draft a reply to #4410?').closest('p')).toHaveClass('ax-pl-xl');
  });

  it('a long unbroken name, body, held ask or action line never holds the block wider than the screen', () => {
    // jsdom lays nothing out: this pins that no flex row between each line and the list item holds it at its
    // min-content width (`rowItemsThatWontShrink` says why), so a 120-character token wraps (or, the name, truncates)
    // on a phone instead of widening the page. The actions are the caller's: here a Stack holding a Notice and a line,
    // as Mark done's controls are.
    const long = (c: string) => c.repeat(120);
    const view = render(
      <ul>
        <TodayTaskBlock
          groupRef={createRef()}
          headingId="h1"
          mark={null}
          name={long('n')}
          meta={`Task · ${long('m')}`}
          claim={long('c')}
          body={{ text: long('b'), quiet: false }}
          held={long('h')}
          approvals={<p>{long('p')}</p>}
        >
          <Stack id="controls" gap="sm">
            <Notice tone="info">{long('q')}</Notice>
            <Text role="meta">{long('r')}</Text>
          </Stack>
        </TodayTaskBlock>
      </ul>,
    );
    const li = view.getByRole('listitem');
    for (const text of [long('n'), `Task · ${long('m')}`, long('c'), long('b'), long('h'), long('p'), long('q'), long('r')]) {
      expect(rowItemsThatWontShrink(view.getByText(text), li), text.slice(0, 12)).toEqual([]);
    }
  });
});
