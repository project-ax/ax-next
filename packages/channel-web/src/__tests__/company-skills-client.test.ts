import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpError } from '../lib/http';
import { getSessionExpired, sessionExpiredActions } from '../lib/session-expired-store';
import { addSkill, CompanySkillRefused, deleteSkill, getSkill, listSkills, updateSkill } from '../lib/skills';

const reply = (body: unknown, status = 200) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(status === 204 ? null : JSON.stringify(body), { status }),
  );

const SKILL_MD = '---\nname: gh\ndescription: d\n---\nSteps.';
const FILES = [{ path: 'a.md', contents: 'a\n' }];
const WRITE = {
  headers: { 'content-type': 'application/json', 'x-requested-with': 'ax-admin' },
  credentials: 'include',
  body: JSON.stringify({ skillMd: SKILL_MD, files: FILES }),
};

afterEach(() => vi.restoreAllMocks());

describe('the company’s skills wire client', () => {
  it('lists and reads with the session cookie', async () => {
    const list = reply({ skills: [{ id: 'gh' }] });
    expect(await listSkills()).toEqual([{ id: 'gh' }]);
    expect(list).toHaveBeenCalledWith('/admin/skills', { credentials: 'include' });
    const one = reply({ id: 'gh' });
    expect(await getSkill('gh')).toEqual({ id: 'gh' });
    expect(one).toHaveBeenCalledWith('/admin/skills/gh', { credentials: 'include' });
  });

  it('adds and edits with the CSRF header, and sends the text and its files and nothing else', async () => {
    const add = reply({ skillId: 'gh' }, 201);
    await addSkill(SKILL_MD, { files: FILES });
    expect(add).toHaveBeenCalledWith('/admin/skills', { method: 'POST', ...WRITE });
    const edit = reply({ skillId: 'gh' });
    await updateSkill('gh', SKILL_MD, { files: FILES, revision: 'v1' });
    // With the version it was opened with, so it goes over no other.
    expect(edit).toHaveBeenCalledWith('/admin/skills/gh', {
      method: 'PUT',
      ...WRITE,
      body: JSON.stringify({ skillMd: SKILL_MD, files: FILES, revision: 'v1' }),
    });
  });

  it('sends which warning they read, when they save it anyway', async () => {
    const edit = reply({ skillId: 'gh' });
    await updateSkill('gh', SKILL_MD, { files: [], revision: 'v1', anyway: 'unsafe' });
    expect(JSON.parse(String(edit.mock.calls[0]![1]!.body))).toEqual({ skillMd: SKILL_MD, files: [], revision: 'v1', anyway: 'unsafe' });
  });

  it.each(['../users', 'a/b', 'A', '', '.'])('sends nothing for what can’t be an id: %j', async (id) => {
    const any = reply({});
    for (const send of [() => getSkill(id), () => updateSkill(id, SKILL_MD, { files: [], revision: 'v1' }), () => deleteSkill(id)]) {
      await expect(send()).rejects.toMatchObject({ status: 404 });
    }
    expect(any).not.toHaveBeenCalled();
  });

  it('keeps a skill’s text out of the error when the answer can’t be read', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{"bodyMd": secret steps', { status: 200 }));
    await expect(getSkill('gh')).rejects.toThrow('/admin/skills/gh: the answer could not be read');
  });

  it('deletes with the CSRF header', async () => {
    const remove = reply(null, 204);
    await deleteSkill('gh');
    expect(remove).toHaveBeenCalledWith('/admin/skills/gh', {
      method: 'DELETE',
      headers: { 'x-requested-with': 'ax-admin' },
      credentials: 'include',
    });
  });

  it('a refusal with a code keeps the server’s reason; anything else is only a status', async () => {
    reply({ error: 'Give it a name.', code: 'invalid-title' }, 400);
    await expect(updateSkill('gh', SKILL_MD, { files: [], revision: 'v1' })).rejects.toMatchObject({
      name: 'CompanySkillRefused', status: 400, code: 'invalid-title', message: 'Give it a name.',
    });
    for (const [status, body] of [[500, { error: 'boom', code: 'x' }], [413, { error: 'body-too-large' }], [400, { error: 'invalid-json' }]] as const) {
      reply(body, status);
      const failure = await getSkill('gh').catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(HttpError);
      expect(failure).not.toBeInstanceOf(CompanySkillRefused);
      expect(failure).toMatchObject({ status, message: expect.not.stringContaining(body.error) });
    }
  });

  it('an ended session is noticed', async () => {
    sessionExpiredActions.reset();
    reply({ error: 'unauthenticated' }, 401);
    await expect(listSkills()).rejects.toMatchObject({ status: 401 });
    expect(getSessionExpired()).toBe(true);
    sessionExpiredActions.reset();
  });
});
