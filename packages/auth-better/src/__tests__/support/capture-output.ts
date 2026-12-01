import { format } from 'node:util';
import { vi } from 'vitest';

/** A captured line, tagged with the channel it went to. */
type TaggedLine = { via: 'stderr' | 'stdout' | 'console'; line: string };

/** What Better Auth writes through handler.ts's `logger` starts with this. */
const BETTER_AUTH_PREFIX = '[ax/auth-better] better-auth ';

export interface Captured {
  /** Every write, from every channel, one entry per write. */
  output: string[];
  /**
   * auth-better's own lines, the ones it writes about itself. Never a line
   * Better Auth wrote through handler.ts's logger: those are in
   * `betterAuthLines`. A rebuild's Better Auth warning is written after
   * `betterAuth()` returns, so it could otherwise land in an exact
   * `authLines` assertion, depending on timing (TASK-1053).
   */
  authLines: TaggedLine[];
  /** What Better Auth wrote through handler.ts's `logger` (TASK-1053). */
  betterAuthLines: TaggedLine[];
}

/**
 * Everything written while `run` is in flight: stderr, stdout (the core
 * logger's channel) and the console. vitest gives its workers a console of its
 * own that never calls process.stdout/stderr.write, so a `console.error(err)`
 * would slip past the two stream spies unless the console is captured too.
 */
export async function captureOutput<T>(run: () => Promise<T>): Promise<{ result: T } & Captured> {
  const output: string[] = [];
  const authLines: TaggedLine[] = [];
  const betterAuthLines: TaggedLine[] = [];
  const push = (via: TaggedLine['via'], text: string): void => {
    output.push(text);
    if (text.startsWith(BETTER_AUTH_PREFIX)) betterAuthLines.push({ via, line: text });
    else if (text.startsWith('[ax/auth-better]')) authLines.push({ via, line: text });
  };
  const recordTo = (via: 'stderr' | 'stdout') =>
    ((chunk: unknown) => {
      push(via, String(chunk));
      return true;
    }) as typeof process.stderr.write;
  const spies = [
    vi.spyOn(process.stderr, 'write').mockImplementation(recordTo('stderr')),
    vi.spyOn(process.stdout, 'write').mockImplementation(recordTo('stdout')),
    ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        push('console', format(...args));
      }),
    ),
  ];
  try {
    return { result: await run(), output, authLines, betterAuthLines };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}
