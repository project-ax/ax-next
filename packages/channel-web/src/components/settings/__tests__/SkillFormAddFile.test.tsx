/**
 * The skill form's "Add file" button: a package Button (never shrinks below its
 * label), adds a file row on click, and is disabled at the 16-file cap.
 */
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { getSkill } from '@/lib/skills';
import type { SkillDetail } from '@ax/skills';
import { SkillForm } from '../SkillForm';

vi.mock('@/lib/connectors', () => ({ listConnectors: vi.fn(async () => []) }));
vi.mock('@/lib/skills', () => ({ getSkill: vi.fn(), upsertSkill: vi.fn(), updateSkill: vi.fn() }));

async function addFileButton(n: number): Promise<HTMLElement> {
  vi.mocked(getSkill).mockResolvedValue({
    manifestYaml: 'name: demo\ndescription: Demo skill.\nversion: 1\n',
    bodyMd: 'Body.',
    files: Array.from({ length: n }, (_, i) => ({ path: `f${i}.txt`, contents: 'x' })),
  } as unknown as SkillDetail);
  render(<SkillForm skillId="demo" onSaved={vi.fn()} onCancel={vi.fn()} />);
  fireEvent.click(await screen.findByRole('button', { name: /Advanced/ }));
  return screen.findByRole('button', { name: 'Add file' });
}

describe('SkillForm Add file', () => {
  it('is a package Button that never shrinks below its label', async () => {
    const btn = await addFileButton(0);
    expect(btn.className).toContain('ax-shrink-0');
  });

  it('adds a file row on click', async () => {
    const btn = await addFileButton(0);
    expect(screen.queryByLabelText('Bundle file path 1')).toBeNull();
    fireEvent.click(btn);
    expect(await screen.findByLabelText('Bundle file path 1')).toBeTruthy();
  });

  it('is disabled at 16 files', async () => {
    const btn = await addFileButton(16);
    expect((btn as HTMLButtonElement).disabled).toBe(true);
  });

  it('is enabled at 15 files', async () => {
    const btn = await addFileButton(15);
    expect((btn as HTMLButtonElement).disabled).toBe(false);
  });
});
