/**
 * Sample answers for the app's requests, keyed by method and path: `'GET /api/workspace/tasks'`.
 * `:name` stands for one path segment. A function gets the request, for an answer that depends on it.
 */
export interface SampleRequest {
  url: URL;
  body: unknown;
}
export type Answer = object | string | number | boolean | null | ((req: SampleRequest) => unknown);
export type Answers = Record<string, Answer>;

class StatusAnswer {
  constructor(
    readonly code: number,
    readonly body: unknown,
  ) {}
}

/** Answer with this status instead of 200: `status(500)`. */
export function status(code: number, body: unknown = { error: 'sample' }): StatusAnswer {
  return new StatusAnswer(code, body);
}

/** Never answers, for a loading state. */
export const never = (): Promise<never> => new Promise(() => {});

function matches(pattern: string, path: string): boolean {
  const want = pattern.split('/');
  const got = path.split('/');
  return want.length === got.length && want.every((s, i) => (s.startsWith(':') ? got[i] !== '' : s === got[i]));
}

/** The answer for a request. A later table wins over an earlier one; in a table, the exact path wins over a pattern. */
function find(tables: readonly Answers[], method: string, path: string): { answer: Answer } | null {
  for (const table of [...tables].reverse()) {
    const exact = `${method} ${path}`;
    if (Object.hasOwn(table, exact)) return { answer: table[exact]! };
    const key = Object.keys(table).find((k) => {
      const [m, p] = k.split(' ') as [string, string];
      return m === method && matches(p, path);
    });
    if (key !== undefined) return { answer: table[key]! };
  }
  return null;
}

function readBody(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== 'string') return null;
  try {
    return JSON.parse(init.body) as unknown;
  } catch {
    return init.body;
  }
}

/** A `fetch` that answers only from the tables. A request with no answer is a 501, and `onUnanswered` hears of it. */
export function answering(tables: readonly Answers[], onUnanswered: (request: string) => void): typeof fetch {
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://sample.test');
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const found = find(tables, method, url.pathname);
    if (found === null) {
      onUnanswered(`${method} ${url.pathname}${url.search}`);
      return Response.json({ error: 'no-sample-answer' }, { status: 501 });
    }
    const { answer } = found;
    const value: unknown =
      typeof answer === 'function' ? await (answer as (r: SampleRequest) => unknown)({ url, body: readBody(init) }) : answer;
    if (value instanceof Response) return value;
    if (value instanceof StatusAnswer) return Response.json(value.body, { status: value.code });
    return Response.json(value);
  };
}
