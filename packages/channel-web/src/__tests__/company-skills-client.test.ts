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
    const one = reply({ id: 'a/b' });
    expect(await getSkill('a/b')).toEqual({ id: 'a/b' });
    expect(one).toHaveBeenCalledWith('/admin/skills/a%2Fb', { credentials: 'include' });
  });

  it('adds and edits with the CSRF header, and sends the text and its files and nothing else', async () => {
    const add = reply({ skillId: 'gh', created: true }, 201);
    await addSkill(SKILL_MD, { files: FILES });
    expect(add).toHaveBeenCalledWith('/admin/skills', { method: 'POST', ...WRITE });
    const edit = reply({ skillId: 'gh', created: false });
    await updateSkill('gh', SKILL_MD, { files: FILES, revision: 'v1' });
    // With the version it was opened with, so it goes over no other.
    expect(edit).toHaveBeenCalledWith('/admin/skills/gh', {
      method: 'PUT',
      ...WRITE,
      body: JSON.stringify({ skillMd: SKILL_MD, files: FILES, revision: 'v1' }),
    });
  });

  it('removes with the CSRF header', async () => {
    const remove = reply(null, 204);
    await deleteSkill('gh');
    expect(remove).toHaveBeenCalledWith('/admin/skills/gh', {
      method: 'DELETE',
      headers: { 'x-requested-with': 'ax-admin' },
      credentials: 'include',
    });
  });

  it('a refusal with a code keeps the server’s reason; anything else is only a status', async () => {
    reply({ error: '"version" must be a number', code: 'invalid-version' }, 400);
    await expect(updateSkill('gh', SKILL_MD, { files: [], revision: 'v1' })).rejects.toMatchObject({
      name: 'CompanySkillRefused', status: 400, code: 'invalid-version', message: '"version" must be a number',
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
