import { PluginError, type ServiceHandler } from '@ax/core';
import type { RouteRequest, RouteResponse } from '../_routes-shared.js';

// Just enough of the web server and of signing in to call this package's routes.

type RouteHandler = (req: RouteRequest, res: RouteResponse) => Promise<void>;

export interface Answer<T = unknown> {
  status: number;
  body: T;
}

/** What the web server reads for a route that doesn't say (`MAX_BODY_BYTES` in @ax/http-server). */
const DEFAULT_BODY_MAX = 1024 * 1024;

const TOO_LARGE = { status: 413, body: { error: 'body-too-large' } };

export interface FakeWeb {
  services: Record<string, ServiceHandler>;
  /** Who is an admin, read at every request. Nobody, to begin with. */
  admins: Set<string>;
  /** One request, signed in as `who` (null = signed out). */
  send(who: string | null, method: string, path: string, body?: unknown): Promise<Answer>;
}

export function createFakeWeb(): FakeWeb {
  const routes: Array<{ method: string; path: string; handler: RouteHandler; maxBodyBytes?: number }> = [];
  // Who is signed in travels with the request, so that two people can ask at once.
  const cookie = (req: RouteRequest) => req.cookies['who'];
  const admins = new Set<string>();

  return {
    admins,
    services: {
      'http:register-route': async (_ctx: unknown, input: unknown) => {
        routes.push(input as (typeof routes)[number]);
        return { unregister: () => {} };
      },
      'auth:require-user': async (_ctx: unknown, input: unknown) => {
        const id = cookie((input as { req: RouteRequest }).req);
        if (id === undefined) {
          throw new PluginError({ code: 'unauthenticated', plugin: 'test', message: 'no session' });
        }
        return { user: { id, isAdmin: admins.has(id) } };
      },
    },

    async send(who, method, address, body) {
      // Not `new URL`: a browser would resolve `..` before it is sent, and a script wouldn't.
      const [pathname, query] = address.split('?') as [string, string?];
      const segments = pathname.split('/');
      const params: Record<string, string> = {};
      const route = routes.find((r) => {
        const pattern = r.path.split('/');
        return (
          r.method === method &&
          pattern.length === segments.length &&
          pattern.every((part, i) => {
            if (!part.startsWith(':')) return part === segments[i];
            params[part.slice(1)] = decodeURIComponent(segments[i]!);
            return true;
          })
        );
      });
      if (route === undefined) throw new Error(`no such route: ${method} ${pathname}`);
      const sent = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
      // The web server turns these away itself, and the route never hears of them.
      if (sent.length > (route.maxBodyBytes ?? DEFAULT_BODY_MAX)) return TOO_LARGE;
      const answer: Answer = { status: 200, body: undefined };
      const res: RouteResponse = {
        status: (n) => ((answer.status = n), res),
        json: (v) => void (answer.body = JSON.parse(JSON.stringify(v))),
        text: (v) => void (answer.body = v),
        end: () => {},
      };
      await route.handler(
        { headers: {}, body: sent, cookies: who === null ? {} : { who }, query: Object.fromEntries(new URLSearchParams(query)), params, signedCookie: () => null },
        res,
      );
      return answer;
    },
  };
}
