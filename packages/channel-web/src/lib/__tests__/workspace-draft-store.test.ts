/**
 * What was typed and not sent, by agent and chat (TASK-393). See the module doc
 * for why it isn't a second copy of anything.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { signOut } from '../auth';
import type { PickedSkill } from '../skill-picks';
import {
  addToDraft, changeDraft, changeFile, chatPlace, clearSent, dropArrived, dropSkill, getDraft, moveDraft, nextMoment, pickSkill, readDraft, setDraft, START_PAGE, type DraftFile,
} from '../workspace-draft-store';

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

  test('a chat that is gone leaves its words and files to another, with what is there, the older words first', () => {
    const [gone, shown] = [chatPlace('a-quill', 'c1'), chatPlace('a-quill', 'c2')];
    changeDraft(gone, () => ({ text: 'from the first', files: [file('one')] }));
    changeDraft(shown, () => ({ text: 'in the second', files: [file('two')] }));
    moveDraft('a-quill', 'c1', 'c2');
    expect(readDraft(gone)).toMatchObject({ text: '', files: [] });
    expect(readDraft(shown)).toMatchObject({ text: 'from the first\n\nin the second', files: [{ id: 'two' }, { id: 'one' }] });
    // It was still on its way up when it moved.
    changeFile('one', { status: 'uploaded', attachmentId: 'att-1' });
    expect(readDraft(shown).files).toMatchObject([{ status: 'uploading' }, { status: 'uploaded', attachmentId: 'att-1' }]);
  });

  test('words are as old as when they were begun, also after a change or a move', () => {
    setDraft('a-quill', 'c1', 'o');
    setDraft('a-quill', 'c2', 'second');
    setDraft('a-quill', 'c1', 'oldest');
    moveDraft('a-quill', 'c1', 'c2');
    setDraft('a-quill', 'c3', 'third');
    moveDraft('a-quill', 'c2', 'c3');
    expect(getDraft('a-quill', 'c3')).toBe('oldest\n\nsecond\n\nthird');
    // Begun anew once the box was empty.
    setDraft('a-quill', 'c3', '');
    setDraft('a-quill', 'c4', 'first now');
    setDraft('a-quill', 'c3', 'then this');
    moveDraft('a-quill', 'c3', 'c4');
    expect(getDraft('a-quill', 'c4')).toBe('first now\n\nthen this');
  });

  describe('a message that seemed to be lost, and arrived', () => {
    const QUOTES: PickedSkill = { id: 'compare-quotes', mine: true, title: 'Compare quotes' };
    const VOICE: PickedSkill = { id: 'brand-voice', mine: false, title: 'Brand voice' };
    /** Puts it back in `c1`. */
    const giveBack = (text: string, more: { files?: DraftFile[]; skills?: PickedSkill[] } = {}) => {
      const written = { text, files: more.files ?? [], skills: more.skills ?? [], chat: 'c1' };
      addToDraft('a-quill', 'c1', { ...written, begun: nextMoment(), lost: [{ text, attachments: [], written }] });
    };
    const arrived = (...texts: string[]) => dropArrived('a-quill', (lost) => texts.includes(lost.text));

    test('leaves the box, with its files and its skills, and what else is there stays', () => {
      giveBack('Which\n\none?', { files: [file('one')], skills: [QUOTES] });
      setDraft('a-quill', 'c1', `${getDraft('a-quill', 'c1')}\n\nThat costs $& or more.`);
      changeDraft(chatPlace('a-quill', 'c1'), ({ files }) => ({ files: [...files, file('two')] }));
      pickSkill(chatPlace('a-quill', 'c1'), VOICE);
      giveBack('And why?');
      arrived('Which\n\none?');
      expect(readDraft(chatPlace('a-quill', 'c1'))).toMatchObject({ text: 'That costs $& or more.\n\nAnd why?', files: [{ id: 'two' }], skills: [VOICE] });
      arrived('And why?');
      expect(getDraft('a-quill', 'c1')).toBe('That costs $& or more.');
      // It is known no more: these are somebody's new words.
      setDraft('a-quill', 'c1', 'And why?');
      arrived('And why?');
      expect(getDraft('a-quill', 'c1')).toBe('And why?');
    });

    test('also when it was all there was, and when it went to another box, but not to another agent’s', () => {
      giveBack('Which one?');
      moveDraft('a-quill', 'c1', null);
      giveBack('Which one?');
      dropArrived('a-quil', () => true);
      dropArrived('a-tern', () => true);
      expect([null, 'c1'].map((id) => getDraft('a-quill', id))).toEqual(['Which one?', 'Which one?']);
      arrived('Which one?');
      expect([null, 'c1'].map((id) => getDraft('a-quill', id))).toEqual(['', '']);
    });

    test('stays once somebody changed it, and is no part of what was sent', () => {
      giveBack('Which one?');
      setDraft('a-quill', 'c1', 'Which one? The blue one');
      arrived('Which one?');
      expect(getDraft('a-quill', 'c1')).toBe('Which one? The blue one');
      setDraft('a-quill', 'c1', '');
      giveBack('Which one?');
      clearSent(chatPlace('a-quill', 'c1'), readDraft(chatPlace('a-quill', 'c1')));
      setDraft('a-quill', 'c1', 'Which one?');
      arrived('Which one?');
      expect(getDraft('a-quill', 'c1')).toBe('Which one?');
    });
  });

  test('a skill or a file without words doesn’t make the words that come after it older', () => {
    changeDraft(chatPlace('a-quill', 'c1'), () => ({ files: [file('one')] }));
    setDraft('a-quill', 'c2', 'first');
    setDraft('a-quill', 'c1', 'second');
    moveDraft('a-quill', 'c1', 'c2');
    expect(getDraft('a-quill', 'c2')).toBe('first\n\nsecond');
  });
});

describe('the skills picked for a message', () => {
  const QUOTES: PickedSkill = { id: 'compare-quotes', mine: true, title: 'Compare quotes' };
  const VOICE: PickedSkill = { id: 'brand-voice', mine: false, title: 'Brand voice' };
  const place = chatPlace('a-quill', 'c1');

  test('a pick is added to what is there, and never takes its place', () => {
    changeDraft(place, () => ({ text: 'Here they are.', files: [file('one')] }));
    pickSkill(place, QUOTES);
    pickSkill(place, VOICE);
    pickSkill(place, QUOTES);
    expect(readDraft(place)).toMatchObject({ text: 'Here they are.', files: [{ id: 'one' }], skills: [QUOTES, VOICE] });
    dropSkill(place, QUOTES);
    expect(readDraft(place)).toMatchObject({ text: 'Here they are.', files: [{ id: 'one' }], skills: [VOICE] });
    expect(readDraft(chatPlace('a-quill', 'c2')).skills).toEqual([]);
  });

  test('they count as a draft by themselves', () => {
    pickSkill(place, QUOTES);
    setDraft('a-quill', 'c1', '');
    expect(readDraft(place).skills).toEqual([QUOTES]);
  });

  test('what was sent goes, and what came in the meantime stays', () => {
    const sent = { text: 'Which one?', files: [file('one')], skills: [QUOTES] };
    changeDraft(place, () => ({ ...sent, sending: true, forAgent: 'a-quill' }));
    pickSkill(place, VOICE);
    changeDraft(place, ({ files }) => ({ files: [...files, file('two')] }));
    clearSent(place, sent);
    expect(readDraft(place)).toMatchObject({ text: '', files: [{ id: 'two' }], skills: [VOICE], sending: false, forAgent: null });
  });

  test('they go with the words when their chat is gone, or when a message comes back', () => {
    pickSkill(place, QUOTES);
    pickSkill(chatPlace('a-quill', 'c2'), VOICE);
    moveDraft('a-quill', 'c1', 'c2');
    addToDraft('a-quill', 'c2', { text: 'Again', begun: nextMoment(), files: [], skills: [QUOTES, VOICE] });
    expect(readDraft(chatPlace('a-quill', 'c2'))).toMatchObject({ text: 'Again', skills: [VOICE, QUOTES] });
    expect(readDraft(place).skills).toEqual([]);
  });

  test('why a message didn’t go is old news once it is changed', () => {
    for (const change of [() => pickSkill(place, VOICE), () => dropSkill(place, QUOTES), () => setDraft('a-quill', 'c1', 'Which one?')]) {
      changeDraft(place, () => ({ skills: [QUOTES], problem: 'It didn’t go.' }));
      change();
      expect(readDraft(place).problem).toBeNull();
    }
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
