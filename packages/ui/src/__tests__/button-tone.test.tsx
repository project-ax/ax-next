// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Button } from '../index.js';

afterEach(cleanup);

describe('Button tone="danger"', () => {
  it('quiet: red words and a soft red hover, no solid fill', () => {
    render(
      <Button intent="quiet" tone="danger">
        Remove
      </Button>,
    );
    const cls = screen.getByRole('button', { name: 'Remove' }).className.split(/\s+/);
    expect(cls).toContain('ax-text-status-danger');
    expect(cls).toContain('hover:ax-bg-status-danger-soft');
    expect(cls).not.toContain('ax-bg-status-danger');
    expect(cls).not.toContain('ax-text-fg');
  });

  it('secondary: the button fill with red words, and a soft red hover', () => {
    render(
      <Button intent="secondary" tone="danger">
        Remove
      </Button>,
    );
    const cls = screen.getByRole('button', { name: 'Remove' }).className.split(/\s+/);
    for (const c of ['ax-border-transparent', 'ax-bg-fill', 'ax-text-status-danger', 'hover:ax-bg-status-danger-soft']) expect(cls).toContain(c);
  });

  it('disabled: native disabled and dimmed', () => {
    render(
      <Button intent="quiet" tone="danger" disabled>
        Remove
      </Button>,
    );
    const b = screen.getByRole('button', { name: 'Remove' });
    expect((b as HTMLButtonElement).disabled).toBe(true);
    expect(b.className.split(/\s+/)).toContain('ax-opacity-50');
  });

  it.each(['primary', 'secondary', 'quiet'] as const)('no tone: %s has no danger class', (intent) => {
    render(<Button intent={intent}>Plain</Button>);
    expect(screen.getByRole('button', { name: 'Plain' }).className).not.toContain('status-danger');
  });
});
