/**
 * What was typed and not sent, by agent and chat (TASK-393). See the module doc
 * for why it isn't a second copy of anything.
 */
import { afterEach, describe, expect, test } from 'vitest';
import { getDraft, resetDraftsForTest, setDraft } from '../workspace-draft-store';

afterEach(() => {
  resetDraftsForTest();
});

describe('workspace-draft-store', () => {
  test('a chat nobody typed in has no draft', () => {
    expect(getDraft('a-quill', 'c1')).toBe('');
    expect(getDraft('a-quill', null)).toBe('');
  });

  test('each chat of each agent has its own, an empty new chat included', () => {
    setDraft('a-quill', 'c1', 'for the first');
    setDraft('a-quill', 'c2', 'for the second');
    setDraft('a-quill', null, 'for a new one');
    setDraft('a-tern', null, 'for tern');
    expect(getDraft('a-quill', 'c1')).toBe('for the first');
    expect(getDraft('a-quill', 'c2')).toBe('for the second');
    expect(getDraft('a-quill', null)).toBe('for a new one');
    expect(getDraft('a-tern', null)).toBe('for tern');
    expect(getDraft('a-tern', 'c1')).toBe('');
  });

  test('an empty one is forgotten, and only it', () => {
    setDraft('a-quill', 'c1', 'partial');
    setDraft('a-quill', 'c2', 'another');
    setDraft('a-quill', 'c1', '');
    expect(getDraft('a-quill', 'c1')).toBe('');
    expect(getDraft('a-quill', 'c2')).toBe('another');
  });
});
