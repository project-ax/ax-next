import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteSkill, getSkill, listSkills, updateSkill, upsertSkill } from '../lib/skills';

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
    expect(await upsertSkill(SKILL_MD, { files: FILES })).toEqual({ skillId: 'gh', created: true });
    expect(add).toHaveBeenCalledWith('/admin/skills', { method: 'POST', ...WRITE });
    const edit = reply({ skillId: 'gh', created: false });
    await updateSkill('gh', SKILL_MD, { files: FILES });
    expect(edit).toHaveBeenCalledWith('/admin/skills/gh', { method: 'PUT', ...WRITE });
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

  it('throws with the status when the server refuses', async () => {
    reply({ error: 'boom' }, 500);
    await expect(getSkill('gh')).rejects.toThrow(/skills API 500/);
  });
});
