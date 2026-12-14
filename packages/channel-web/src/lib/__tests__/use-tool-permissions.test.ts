import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import * as toolPermissionsLib from '../connector-tool-permissions';
import type { ToolPermissions } from '../connector-tool-permissions';
import { useToolPermissions } from '../use-tool-permissions';

const inventory: ToolPermissions = {
  status: 'ok',
  checkedAt: '2026-10-01T00:00:00Z',
  tools: [
    { toolKey: 'mcp.linear.search_issues', name: 'search_issues', title: 'Search issues', description: '', readOnly: true, outward: false },
    { toolKey: 'mcp.linear.create_issue', name: 'create_issue', title: 'Create issue', description: '', readOnly: false, outward: true },
  ],
  // A saved default for one tool; the other is still a suggestion.
  defaults: [{ toolKey: 'mcp.linear.search_issues', verdict: 'allow' }],
};

afterEach(() => vi.restoreAllMocks());

async function loaded() {
  vi.spyOn(toolPermissionsLib, 'getToolPermissions').mockResolvedValue(inventory);
  const hook = renderHook(() => useToolPermissions('linear', '/admin/connectors'));
  await waitFor(() => expect(hook.result.current.load.kind).toBe('ready'));
  return hook;
}

describe('use-tool-permissions: edited and resetEdits', () => {
  it('is not edited while only suggestions are pending, though they are changes to save', async () => {
    const { result } = await loaded();
    expect(result.current.edited).toBe(false);
    expect(result.current.changes).toEqual([{ toolKey: 'mcp.linear.create_issue', verdict: 'hold' }]);
  });

  it('a verdict the admin picks is an edit; picking what the row already showed is not', async () => {
    const { result } = await loaded();
    act(() => result.current.setVerdict('mcp.linear.search_issues', 'allow'));
    expect(result.current.edited).toBe(false);
    act(() => result.current.setVerdict('mcp.linear.search_issues', 'deny'));
    expect(result.current.edited).toBe(true);
    // Back to what it showed: nothing of the admin's own is left.
    act(() => result.current.setVerdict('mcp.linear.search_issues', 'allow'));
    expect(result.current.edited).toBe(false);
  });

  it('resetEdits drops the admin’s edits and puts the suggestions back', async () => {
    const { result } = await loaded();
    act(() => result.current.setVerdict('mcp.linear.search_issues', 'deny'));
    act(() => result.current.setVerdict('mcp.linear.create_issue', 'allow'));
    expect(result.current.edited).toBe(true);
    expect(result.current.suggested.size).toBe(0);

    act(() => result.current.resetEdits());
    expect(result.current.edited).toBe(false);
    expect(result.current.verdicts.get('mcp.linear.search_issues')).toBe('allow');
    expect(result.current.verdicts.get('mcp.linear.create_issue')).toBe('hold');
    expect([...result.current.suggested]).toEqual(['mcp.linear.create_issue']);
    // The suggestion is still unsaved.
    expect(result.current.changes).toEqual([{ toolKey: 'mcp.linear.create_issue', verdict: 'hold' }]);
  });

  it('an edit to a row the current load no longer shows is not an edit', async () => {
    const { result } = await loaded();
    act(() => result.current.setVerdict('mcp.linear.gone', 'deny'));
    expect(result.current.edited).toBe(false);
  });
});
