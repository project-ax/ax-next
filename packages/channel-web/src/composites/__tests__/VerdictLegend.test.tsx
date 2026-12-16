/** VerdictLegend: the key to an icon-only choice control. */
import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Ban, Check, HelpCircle } from 'lucide-react';
import { VerdictLegend } from '../VerdictLegend';

const ITEMS = [
  { value: 'allow', label: 'Allow', Icon: Check },
  { value: 'ask', label: 'Ask first', Icon: HelpCircle },
  { value: 'deny', label: 'Deny', Icon: Ban },
] as const;

describe('VerdictLegend', () => {
  it('is a list named by its label, one item per entry, in order', () => {
    render(<VerdictLegend label="What the choices mean" items={ITEMS} />);
    const list = screen.getByRole('list', { name: 'What the choices mean' });
    // jsdom gives a ul an implicit list role; Safari needs the explicit one.
    expect(list).toHaveAttribute('role', 'list');
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(3);
    expect(items.map((li) => li.textContent)).toEqual(['Allow', 'Ask first', 'Deny']);
    expect(list.textContent).toBe('AllowAsk firstDeny');
  });

  it('hides every icon from assistive tech', () => {
    const { container } = render(<VerdictLegend label="Key" items={ITEMS} />);
    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(3);
    for (const svg of svgs) expect(svg).toHaveAttribute('aria-hidden', 'true');
  });
});
