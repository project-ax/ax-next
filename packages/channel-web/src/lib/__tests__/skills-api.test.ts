import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../http';
import {
  declineOffer, deleteSkill, readOfferFiles, readSkill, readSkillFiles, readSkills, saveOffer, saveSkill, SkillRefused,
} from '../skills-api';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const SAVE = { title: 'Meeting notes', description: 'Turns a call into notes', steps: '---\r\n<b>one</b>\n\n', revision: 'r1' };

const failure = async (call: Promise<unknown>): Promise<unknown> => call.then(() => null, (e: unknown) => e);

describe('the skills requests', () => {
  it('reads the list and one skill', async () => {
    fetchMock.mockImplementation(async (path) => Response.json({ at: path }));
    expect(await readSkills()).toEqual({ at: '/api/skills' });
    expect(await readSkill('meeting-notes')).toEqual({ at: '/api/skills/meeting-notes' });
  });

  it('sends a save exactly as it was typed, with the header writes need', async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    await saveSkill('meeting-notes', SAVE);
    await deleteSkill('meeting-notes');
    const [save, remove] = fetchMock.mock.calls;
    expect(save![0]).toBe('/api/skills/meeting-notes');
    expect(save![1]).toMatchObject({ method: 'PUT', headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin' } });
    expect(JSON.parse(String(save![1]!.body))).toEqual(SAVE);
    expect(remove![0]).toBe('/api/skills/meeting-notes');
    expect(remove![1]).toMatchObject({ method: 'DELETE', headers: { 'x-requested-with': 'ax-admin' } });
  });

  // `encodeURIComponent('..')` is still `..`, which the browser would turn into a request to `/api/`.
  it.each(['..', '.', '', 'a/b', '%2e%2e', 'offers?x=1', 'UPPER', 'a'.repeat(65)])(
    'asks for nothing when the id is %j: there is no such skill',
    async (id) => {
      for (const call of [() => readSkill(id), () => readSkillFiles(id), () => saveSkill(id, SAVE), () => deleteSkill(id)]) {
        const e = await failure(call());
        expect(e).toBeInstanceOf(HttpError);
        expect(e).toMatchObject({ status: 404 });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('says why a save was refused, in the server’s words', async () => {
    const error = 'You already have a skill called “Meeting notes”.';
    fetchMock.mockImplementation(async () => Response.json({ error, code: 'title-taken' }, { status: 409 }));
    const e = await failure(saveSkill('meeting-notes', SAVE));
    expect(e).toBeInstanceOf(SkillRefused);
    expect(e).toMatchObject({ status: 409, code: 'title-taken', message: error });
  });

  it('says what is wrong with a save the web server found too large', async () => {
    fetchMock.mockImplementation(async () => Response.json({ error: 'body-too-large' }, { status: 413 }));
    const e = await failure(saveSkill('meeting-notes', SAVE));
    expect(e).toBeInstanceOf(SkillRefused);
    expect(e).toMatchObject({ status: 413, code: 'invalid-steps', message: 'Write how it’s done, in up to 500,000 characters.' });
  });

  it.each([
    ['a code we don’t know', () => Response.json({ error: 'boom at line 3', code: 'nope' }, { status: 500 })],
    ['no code', () => Response.json({ error: 'not-found' }, { status: 404 })],
    ['no words', () => Response.json({ code: 'changed' }, { status: 409 })],
    ['something that isn’t JSON', () => new Response('<html>bad gateway</html>', { status: 502 })],
  ])('never shows an answer with %s', async (_what, answer) => {
    fetchMock.mockImplementation(async () => answer());
    const e = await failure(saveSkill('meeting-notes', SAVE));
    expect(e).toBeInstanceOf(HttpError);
    expect(e).not.toBeInstanceOf(SkillRefused);
    expect(String(e)).not.toMatch(/boom|not-found|html/);
  });

  it('keeps a skill’s text out of the error when an answer can’t be read', async () => {
    fetchMock.mockImplementation(async () => new Response('{"title":"Secret plan", oops', { status: 200 }));
    expect(String(await failure(readSkill('meeting-notes')))).not.toContain('Secret');
  });
});

describe('the requests about an offer', () => {
  const ID = '2f1c5a52-6d0f-4c55-9d1b-0a3a5f6f7f10';
  const EDIT = { title: 'Meeting notes', description: 'Turns a call into notes', steps: 'a\r\n' };

  it('reads its files, and a skill’s', async () => {
    fetchMock.mockImplementation(async (path) => Response.json({ files: [{ path: 'a.md', contents: String(path) }] }));
    expect(await readOfferFiles(ID)).toEqual([{ path: 'a.md', contents: `/api/skill-offers/${ID}/files` }]);
    expect(await readSkillFiles('meeting-notes')).toEqual([{ path: 'a.md', contents: '/api/skills/meeting-notes/files' }]);
  });

  it('sends a yes, a yes with changes and a no, with the header writes need', async () => {
    fetchMock.mockImplementation(async () => Response.json({ status: 'saved', skillId: 'meeting-notes' }));
    expect(await saveOffer(ID)).toBe('meeting-notes');
    await saveOffer(ID, { edit: EDIT, anyway: true });
    await declineOffer(ID);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(Array(3).fill(`/api/skill-offers/${ID}`));
    for (const [, init] of fetchMock.mock.calls) {
      expect(init).toMatchObject({ method: 'POST', headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin' } });
    }
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init!.body)))).toEqual([
      { answer: 'save' },
      { answer: 'save', edit: EDIT, anyway: true },
      { answer: 'no' },
    ]);
  });

  it.each(['..', '', 'x', `${ID}/files`, `${ID}?a=1`, ID.toUpperCase(), 'meeting-notes'])(
    'asks for nothing when the id is %j: there is no such offer',
    async (id) => {
      for (const call of [() => readOfferFiles(id), () => saveOffer(id), () => declineOffer(id)]) {
        expect(await failure(call())).toMatchObject({ status: 404 });
      }
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('says when it was answered somewhere else, and when an edit is too long', async () => {
    fetchMock.mockImplementationOnce(async () => Response.json({ error: 'This was answered somewhere else.', code: 'already-answered' }, { status: 409 }));
    expect(await failure(declineOffer(ID))).toMatchObject({ code: 'already-answered', message: 'This was answered somewhere else.' });
    fetchMock.mockImplementationOnce(async () => Response.json({ error: 'body-too-large' }, { status: 413 }));
    expect(await failure(saveOffer(ID, { edit: EDIT }))).toMatchObject({ code: 'invalid-steps' });
  });
});
