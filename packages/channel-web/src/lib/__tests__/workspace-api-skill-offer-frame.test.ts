/** `streamReply` and the `skillOffer` frame: an id, which only says that the list of offers is worth reading again. */
import { afterEach, expect, it, vi } from 'vitest';
import { workspaceApi } from '../workspace-api';

afterEach(() => vi.unstubAllGlobals());

it('hands on the id of an offer, reads on, and drops a frame without one', async () => {
  const frames = [
    { reqId: 'r1', skillOffer: { offerId: 'o-1' } },
    { reqId: 'r1', skillOffer: {} },
    { reqId: 'r1', skillOffer: { offerId: 7 } },
    { reqId: 'r1', text: 'Done.', kind: 'text' },
    { reqId: 'r1', done: true },
  ];
  vi.stubGlobal('fetch', vi.fn(async () => new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''))));
  const onSkillOffer = vi.fn();
  const onText = vi.fn();
  const onDone = vi.fn();
  await workspaceApi.streamReply('r1', { onText, onDone, onError: vi.fn(), onSkillOffer });
  expect(onSkillOffer.mock.calls).toEqual([['o-1']]);
  expect(onText).toHaveBeenCalled();
  expect(onDone).toHaveBeenCalledOnce();
});
