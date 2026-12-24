import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  holdSkillOffer,
  letGoOfSkillOffer,
  refreshSkillOffers,
  resetSkillOffers,
  settleSkillOffer,
  useSkillOfferReads,
  useSkillOffers,
} from '../skill-offers';
import { offer } from '../../components/skills/__tests__/skills-server';

let warn: MockInstance;
const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  resetSkillOffers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  warn.mockRestore();
});

const ONE = offer({ offerId: '00000000-0000-4000-8000-000000000001', title: 'One', createdAt: '2026-12-24T09:00:00.000Z' });
const TWO = offer({ offerId: '00000000-0000-4000-8000-000000000002', title: 'Two', createdAt: '2026-12-24T10:00:00.000Z' });
const answer = (...offers: unknown[]) => fetchMock.mockImplementationOnce(async () => Response.json({ offers }));
/** An answer that comes when the test says so. */
function later() {
  let come!: (res: Response) => void;
  fetchMock.mockImplementationOnce(() => new Promise((resolve) => (come = resolve)));
  return (...offers: unknown[]) => come(Response.json({ offers }));
}
const titles = (offers: readonly { title: string }[]) => offers.map((o) => o.title);
const read = () => renderHook(() => useSkillOffers()).result;

describe('the offers that wait', () => {
  it('are loading until the first answer, then in the server’s order', async () => {
    const now = read();
    expect(now.current).toEqual({ waiting: [], shown: [], read: 'loading' });
    answer(TWO, ONE);
    await act(refreshSkillOffers);
    expect(now.current).toEqual({ waiting: [TWO, ONE], shown: [TWO, ONE], read: 'ready' });
  });

  it.each([
    ['failed', () => new Response(null, { status: 500 })],
    ['failed', () => new Response('<!doctype html>')],
    ['failed', () => Response.json({})],
    ['expired', () => new Response(null, { status: 401 })],
  ])('keeps what it has when a read %s, and says so', async (how, res) => {
    const now = read();
    answer(ONE);
    await act(refreshSkillOffers);
    fetchMock.mockImplementationOnce(async () => res());
    await act(refreshSkillOffers);
    expect(titles(now.current.waiting)).toEqual(['One']);
    expect(now.current.read).toBe(how);
  });

  it('believes the newest read, whichever answers last', async () => {
    const now = read();
    const slow = later();
    const first = refreshSkillOffers();
    answer(TWO);
    await act(refreshSkillOffers);
    slow(ONE);
    await act(() => first);
    expect(titles(now.current.waiting)).toEqual(['Two']);
  });

  it('never brings back one that was answered while a read was on its way', async () => {
    const now = read();
    answer(TWO, ONE);
    await act(refreshSkillOffers);
    const slow = later();
    const reading = refreshSkillOffers();
    act(() => settleSkillOffer(ONE.offerId));
    expect(titles(now.current.waiting)).toEqual(['Two']);
    slow(TWO, ONE);
    await act(() => reading);
    expect(titles(now.current.waiting)).toEqual(['Two']);
  });

  it('keeps showing one that is being answered, in its place, without counting it', async () => {
    const now = read();
    answer(TWO, ONE);
    await act(refreshSkillOffers);
    act(() => holdSkillOffer(TWO));
    answer(ONE);
    await act(refreshSkillOffers);
    expect(titles(now.current.waiting)).toEqual(['One']);
    expect(titles(now.current.shown)).toEqual(['Two', 'One']);
    act(() => letGoOfSkillOffer(TWO.offerId));
    expect(titles(now.current.shown)).toEqual(['One']);
  });
});

describe('useSkillOfferReads', () => {
  const reads = () => fetchMock.mock.calls.length;
  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockImplementation(async () => Response.json({ offers: [] }));
  });

  it('reads on arriving somewhere and on coming back to the tab', () => {
    const { rerender } = renderHook((p: { place: string; visible: boolean }) => useSkillOfferReads({ ...p, inChat: false }), {
      initialProps: { place: 'today', visible: true },
    });
    expect(reads()).toBe(1);
    rerender({ place: 'skills', visible: true });
    expect(reads()).toBe(2);
    rerender({ place: 'skills', visible: false });
    expect(reads()).toBe(2);
    rerender({ place: 'skills', visible: true });
    expect(reads()).toBe(3);
    vi.advanceTimersByTime(60_000);
    expect(reads()).toBe(3);
  });

  it('keeps asking while a chat is on screen, and only then', () => {
    const { rerender, unmount } = renderHook((p: { visible: boolean }) => useSkillOfferReads({ ...p, place: 'chat-1', inChat: true }), {
      initialProps: { visible: true },
    });
    vi.advanceTimersByTime(30_000);
    expect(reads()).toBe(4);
    rerender({ visible: false });
    vi.advanceTimersByTime(30_000);
    expect(reads()).toBe(4);
    rerender({ visible: true });
    expect(reads()).toBe(5);
    unmount();
    vi.advanceTimersByTime(30_000);
    expect(reads()).toBe(5);
  });
});
