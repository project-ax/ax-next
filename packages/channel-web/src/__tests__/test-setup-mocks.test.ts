import { expect, it, vi } from 'vitest';

/*
  `test-setup.ts` runs before every test file. A module it loads is there already when the file says what stands in for
  it, or for something it uses, and then the real one answers in the test.
*/
vi.mock('@/lib/http', async (original) => ({ ...(await original<object>()), logRequestFailure: vi.fn() }));
vi.mock('@/lib/skills-api', async (original) => ({
  ...(await original<object>()),
  readSkills: async () => Promise.reject(new Error('the stand-in')),
}));

it('what a test puts in place of a module is what the modules above it use', async () => {
  const { logRequestFailure } = await import('@/lib/http');
  const { lookAgain } = await import('@/lib/skill-picks');
  await lookAgain([{ id: 'compare-quotes', mine: true, title: 'Compare quotes' }]);
  expect(logRequestFailure).toHaveBeenCalledWith(expect.objectContaining({ message: 'the stand-in' }), expect.any(String));
});
