// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { Plus } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { Button, IconButton } from '../index.js';

afterEach(cleanup);

const classes = (el: Element): string[] => (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);

// The 44px touch floor below md is a function of the control, not a look: pin it.
describe('touch floor', () => {
  it('a size="sm" Button and a size="sm" IconButton carry ax-min-h-touch and md:ax-min-h-none', () => {
    render(
      <>
        <Button size="sm">Save</Button>
        <IconButton size="sm" label="Add" icon={Plus} />
      </>,
    );
    for (const el of [screen.getByRole('button', { name: 'Save' }), screen.getByRole('button', { name: 'Add' })]) {
      expect(classes(el)).toContain('ax-min-h-touch');
      expect(classes(el)).toContain('md:ax-min-h-none');
    }
  });
});
