/**
 * What was typed and not sent, by agent and chat (TASK-393). See the module doc
 * for why it isn't a second copy of anything.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { signOut } from '../auth';
import { changeDraft, changeFile, getDraft, moveDraft, chatPlace, readDraft, setDraft, START_PAGE, type DraftFile } from '../workspace-draft-store';

const file = (id: string): DraftFile => ({
  id,
  file: new File(['x'], `${id}.txt`),
  name: `${id}.txt`,
  contentType: 'text/plain',
  status: 'uploading',
  progress: 0,
  attachmentId: null,
  message: null,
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

  test('a chat that is gone leaves its words and files to another, under what is there', () => {
    const [gone, shown] = [chatPlace('a-quill', 'c1'), chatPlace('a-quill', 'c2')];
    changeDraft(gone, () => ({ text: 'from the first', files: [file('one')] }));
    changeDraft(shown, () => ({ text: 'in the second', files: [file('two')] }));
    moveDraft('a-quill', 'c1', 'c2');
    expect(readDraft(gone)).toMatchObject({ text: '', files: [] });
    expect(readDraft(shown)).toMatchObject({ text: 'in the second\n\nfrom the first', files: [{ id: 'two' }, { id: 'one' }] });
    // It was still on its way up when it moved.
    changeFile('one', { status: 'uploaded', attachmentId: 'att-1' });
    expect(readDraft(shown).files).toMatchObject([{ status: 'uploading' }, { status: 'uploaded', attachmentId: 'att-1' }]);
  });
});

describe('nobody finds what somebody else wrote', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test('it is only in the memory of this page', async () => {
    const stored = vi.spyOn(Storage.prototype, 'setItem');
    setDraft('a-quill', 'c1', 'private');
    changeDraft(START_PAGE, () => ({ text: 'private too', files: [file('one')], forAgent: 'a-quill' }));
    expect(stored).not.toHaveBeenCalled();
    expect(document.cookie).toBe('');
    // What a page that is loaded again has.
    vi.resetModules();
    const again = await import('../workspace-draft-store');
    expect(again.getDraft('a-quill', 'c1')).toBe('');
    expect(again.readDraft(START_PAGE)).toMatchObject({ text: '', files: [], forAgent: null });
  });

  // Signing in goes by way of Google, which loads it again as well.
  test('and signing out loads the page again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response()));
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload } });
    await signOut();
    expect(reload).toHaveBeenCalledOnce();
  });
});
