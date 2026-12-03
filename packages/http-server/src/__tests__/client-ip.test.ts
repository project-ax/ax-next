import { describe, expect, it } from 'vitest';
import { describeProxyTrust, resolveClientIp, trustedProxyHops } from '../client-ip.js';

// ---------------------------------------------------------------------------
// The client IP rule, as pure tables (TASK-1083). `AX_TRUST_PROXY` is a hop
// count: a whole number 1–99, anything else off. With it off the client IP is
// the connection's address. With it on, it is the n-th X-Forwarded-For entry
// from the right, and only if that entry is an IP address; a shorter header or
// an entry that isn't one gives the connection's address, never an entry the
// client wrote. Client addresses come from the documentation ranges. The
// connections are 127.0.0.1, 10.0.0.5 (a proxy's private address) and
// 35.191.0.10 (a Google front end); 34.117.0.1 is a load balancer's own entry.
// All of them are strings only: nothing here connects anywhere.
// ---------------------------------------------------------------------------

describe('trustedProxyHops', () => {
  it.each([
    [undefined, 0], ['', 0], ['0', 0], ['1', 1], ['2', 2], ['99', 99], ['100', 0], ['01', 0],
    [' 1', 0], ['1 ', 0], ['true', 0], ['-1', 0], ['1.5', 0], ['0x2', 0],
  ])('trustedProxyHops(%j) → %i', (raw, hops) => expect(trustedProxyHops(raw)).toBe(hops));
});

describe('resolveClientIp', () => {
  // [socketAddress, forwardedFor, trustedHops, expected, why]
  it.each([
    ['127.0.0.1', undefined, 0, '127.0.0.1', 'trust off, no header'],
    ['127.0.0.1', '203.0.113.1', 0, '127.0.0.1', 'trust off ignores the header'],
    ['10.0.0.5', '198.51.100.7', 1, '198.51.100.7', 'one proxy'],
    ['10.0.0.5', '203.0.113.9, 198.51.100.7', 1, '198.51.100.7', 'client-written entries to the left are ignored'],
    ['35.191.0.10', '198.51.100.7, 34.117.0.1', 2, '198.51.100.7', "Google's LB: client, then the LB"],
    ['35.191.0.10', '203.0.113.9,198.51.100.7,34.117.0.1', 2, '198.51.100.7', "Google's LB after a client-sent value"],
    ['35.191.0.10', '198.51.100.7, 34.117.0.1', 1, '34.117.0.1', 'hop count too low: the LB itself, shared, not spoofable'],
    ['127.0.0.1', undefined, 1, '127.0.0.1', 'trust on, no header'],
    ['127.0.0.1', '203.0.113.9', 2, '127.0.0.1', 'fewer entries than hops: the connection, never the client entry'],
    ['10.0.0.5', 'unknown', 1, '10.0.0.5', 'not an IP'],
    ['10.0.0.5', '198.51.100.7:5678', 1, '10.0.0.5', 'a port makes it not an IP'],
    ['10.0.0.5', '', 1, '10.0.0.5', 'empty header'],
    ['10.0.0.5', ' , ', 1, '10.0.0.5', 'only empty entries'],
    ['10.0.0.5', '  198.51.100.7  ', 1, '198.51.100.7', 'trimmed'],
    ['10.0.0.5', '2001:db8::7', 1, '2001:db8::7', 'IPv6'],
    ['10.0.0.5', 'fe80::1%eth0', 1, '10.0.0.5', 'an IPv6 zone id: net.isIP takes it, Better Auth does not'],
    ['10.0.0.5', 'fe80::1%25eth0', 1, '10.0.0.5', 'a percent-encoded zone id'],
    [undefined, undefined, 0, undefined, 'no connection address'],
    [undefined, '198.51.100.7', 1, '198.51.100.7', 'a trusted entry still counts'],
  ])('socket %j, X-Forwarded-For %j, hops %i → %j (%s)', (socketAddress, forwardedFor, trustedHops, expected, _why) =>
    expect(resolveClientIp({ socketAddress, forwardedFor, trustedHops })).toBe(expected));
});

describe('describeProxyTrust', () => {
  const OFF = 'proxy trust: off (AX_TRUST_PROXY not set)';
  const BAD =
    'WARNING: proxy trust: off (AX_TRUST_PROXY is set, but not to a whole number from 1 to 99, so it is ignored)';
  const ROWS: Array<[string | undefined, string]> = [
    [undefined, OFF], ['', OFF],
    ['1', 'proxy trust: on, 1 hop (AX_TRUST_PROXY=1)'],
    ['2', 'proxy trust: on, 2 hops (AX_TRUST_PROXY=2)'],
    ['99', 'proxy trust: on, 99 hops (AX_TRUST_PROXY=99)'],
    ['0', BAD], ['100', BAD], ['01', BAD], [' 2', BAD], ['2 ', BAD], ['true', BAD], ['1.5', BAD],
    // An operator used to Express's `trust proxy` may write an address or a CIDR here. Never echoed.
    ['198.51.100.7', BAD], ['203.0.113.0/24', BAD], ['2001:db8::7', BAD],
  ];
  it.each(ROWS)('describeProxyTrust(%j) → %j', (raw, text) => expect(describeProxyTrust(raw)).toBe(text));
  it.each(ROWS)('describeProxyTrust(%j) says on exactly when trustedProxyHops does', (raw) =>
    expect(describeProxyTrust(raw).startsWith('proxy trust: on')).toBe(trustedProxyHops(raw) > 0));
});
