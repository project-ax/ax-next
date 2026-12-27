/** The skills picked for a message: one of each, and whether they are still there when it goes. */
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { shared, skill, skillsServer } from '@/components/skills/__tests__/skills-server';
import { lookAgain, withoutSkills, withSkills, type PickedSkill } from '../skill-picks';

const QUOTES: PickedSkill = { id: 'compare-quotes', mine: true, title: 'Compare quotes' };
const NOORS: PickedSkill = { id: 'compare-quotes', mine: false, title: 'Compare quotes (Noor)' };
const VOICE: PickedSkill = { id: 'brand-voice', mine: false, title: 'Brand voice' };

describe('a list of picks', () => {
  it('keeps the order they were picked in, and has each once', () => {
    expect(withSkills([VOICE], [QUOTES, VOICE, QUOTES])).toEqual([VOICE, QUOTES]);
    expect(withoutSkills([VOICE, QUOTES], [VOICE])).toEqual([QUOTES]);
  });

  it('knows yours from a colleague’s, whatever they are called', () => {
    expect(withSkills([QUOTES], [NOORS])).toEqual([QUOTES, NOORS]);
    expect(withoutSkills([QUOTES, NOORS], [NOORS])).toEqual([QUOTES]);
  });
});

describe('looking again', () => {
  let warn: MockInstance;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    warn.mockRestore();
    vi.unstubAllGlobals();
  });

  it('finds them all, under the names they have now', async () => {
    skillsServer([shared('brand-voice', 'Noor', { title: 'Our voice' }), skill('compare-quotes', { title: 'Compare quotes' })]);
    expect(await lookAgain([QUOTES, VOICE])).toEqual({ there: [QUOTES, { ...VOICE, title: 'Our voice' }], gone: [] });
  });

  it('tells which are gone: deleted, or a colleague’s that isn’t shared any more', async () => {
    skillsServer([skill('compare-quotes', { title: 'Compare quotes' })]);
    expect(await lookAgain([VOICE, QUOTES, NOORS])).toEqual({ there: [QUOTES], gone: [VOICE, NOORS] });
  });

  it.each([
    ['says no', () => new Response(null, { status: 500 })],
    ['answers with something else', () => Response.json({ canTeach: true })],
    ['is a list of something else', () => Response.json({ canTeach: true, skills: [null] })],
    ['can’t be reached', () => Promise.reject(new TypeError('offline'))],
  ])('takes them to be there when the list %s', async (_how, reply) => {
    skillsServer([]).intercept = reply;
    expect(await lookAgain([QUOTES, VOICE])).toEqual({ there: [QUOTES, VOICE], gone: [] });
  });

  it('doesn’t hold a message up for long, and logs no name', async () => {
    vi.useFakeTimers();
    skillsServer([]).intercept = () => new Promise(() => {});
    const looked = lookAgain([QUOTES]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await looked).toEqual({ there: [QUOTES], gone: [] });
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('quotes');
  });
});
