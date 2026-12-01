import { describe, expect, it } from 'vitest';
import { betterAuthHeaders } from '../better-auth-headers.js';

// ---------------------------------------------------------------------------
// TASK-1083: the headers handed to Better Auth. Better Auth keys its rate
// limiter, and the session's `ip_address`, on `x-forwarded-for` (the
// `advanced.ipAddress` pin in handler.ts). The client never chooses it: it is
// http-server's `req.clientIp`, and nothing at all when there is none.
// ---------------------------------------------------------------------------

describe('betterAuthHeaders (TASK-1083)', () => {
  it("the client's x-forwarded-for never reaches Better Auth; http-server's client IP does", () => {
    const h = betterAuthHeaders({
      headers: { host: 'ax.example.com', cookie: 'a=b', 'x-forwarded-for': '192.0.2.66, 198.51.100.7' },
      clientIp: '198.51.100.7',
    });
    expect(h.get('x-forwarded-for')).toBe('198.51.100.7');
    expect(h.get('host')).toBe('ax.example.com');
    expect(h.get('cookie')).toBe('a=b');
  });

  it('no client IP: no x-forwarded-for at all, even when the client sent one', () => {
    const h = betterAuthHeaders({ headers: { 'x-forwarded-for': '192.0.2.66' }, clientIp: undefined });
    expect(h.has('x-forwarded-for')).toBe(false);
  });

  it('a request without the header still gets the client IP', () => {
    const h = betterAuthHeaders({ headers: {}, clientIp: '127.0.0.1' });
    expect(h.get('x-forwarded-for')).toBe('127.0.0.1');
  });

  it('a header value Headers refuses is skipped, as before', () => {
    const h = betterAuthHeaders({ headers: { 'x-ok': '1', 'x-bad': 'a\u0000b' }, clientIp: '127.0.0.1' });
    expect(h.get('x-ok')).toBe('1');
    expect(h.has('x-bad')).toBe(false);
  });
});
