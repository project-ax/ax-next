/** The one way the app writes words to the clipboard: from inside the press, and it says so when the browser refuses. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeClipboard } from '../clipboard';

class FakeItem {
  constructor(readonly data: Record<string, Promise<Blob>>) {}
}

afterEach(() => vi.unstubAllGlobals());

function clipboard(over: Partial<Record<'write' | 'writeText', unknown>>) {
  vi.stubGlobal('navigator', { clipboard: over });
}

describe('writeClipboard', () => {
  it('writes words it has as plain text, and nothing richer', async () => {
    const [write, writeText] = [vi.fn(), vi.fn(async () => {})];
    vi.stubGlobal('ClipboardItem', FakeItem);
    clipboard({ write, writeText });
    await writeClipboard('**Hello**');
    expect(writeText).toHaveBeenCalledExactlyOnceWith('**Hello**');
    expect(write).not.toHaveBeenCalled();
  });

  it('begins the write in the press, also when the words are still on their way', async () => {
    const write = vi.fn(async (_items: FakeItem[]) => {});
    vi.stubGlobal('ClipboardItem', FakeItem);
    clipboard({ write, writeText: vi.fn() });
    let arrive!: (words: string) => void;
    const done = writeClipboard(new Promise<string>((resolve) => { arrive = resolve; }));
    // Safari takes it only now, before anything is awaited.
    expect(write).toHaveBeenCalledTimes(1);
    arrive('later');
    await done;
    const { data } = write.mock.calls[0]![0][0]!;
    expect(Object.keys(data)).toEqual(['text/plain']);
    // jsdom's Blob has no text().
    const reader = new FileReader();
    reader.readAsText(await data['text/plain']!);
    await vi.waitFor(() => expect(reader.result).toBe('later'));
  });

  it('waits for the words where the browser has no ClipboardItem', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('ClipboardItem', undefined);
    clipboard({ writeText });
    await writeClipboard(Promise.resolve('later'));
    expect(writeText).toHaveBeenCalledExactlyOnceWith('later');
  });

  it('fails when the browser refuses, throws at once, or has no clipboard at all (plain http)', async () => {
    clipboard({ writeText: vi.fn(async () => { throw new DOMException('denied', 'NotAllowedError'); }) });
    await expect(writeClipboard('x')).rejects.toThrow('denied');
    clipboard({ writeText: vi.fn(() => { throw new Error('threw'); }) });
    await expect(writeClipboard('x')).rejects.toThrow('threw');
    vi.stubGlobal('navigator', {});
    await expect(writeClipboard('x')).rejects.toThrow('no clipboard');
    await expect(writeClipboard(Promise.resolve('x'))).rejects.toThrow('no clipboard');
  });
});
