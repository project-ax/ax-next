---
'@ax/http-server': minor
'@ax/auth-better': patch
'@ax/onboarding': patch
---

Sign-in rate limits now count each person by an address we decided, not one their browser wrote. Before, anyone talking to the host directly could put a fresh `X-Forwarded-For` on every request and get a fresh allowance each time. Behind Google's load balancer it went the other way: everyone shared one allowance, so one busy client could lock everybody out of sign-in for a few seconds.

Route handlers get `req.clientIp`: the connection's address, or, with `AX_TRUST_PROXY=<n>`, the n-th `X-Forwarded-For` entry from the right (`1` behind one proxy that appends, `2` behind Google's load balancer). `AX_TRUST_PROXY` used to accept only `1`. Any whole number from 1 to 99 works now, and anything else still means off. The `/setup/claim` limiter uses the same address (it used to share one bucket for everyone when proxy trust was off; now each address gets its own).

Behind Google's load balancer with proxy trust still off, requests are counted per Google front end that connected: much better than one allowance for everyone, but still shared. Per-person limits there need `AX_TRUST_PROXY=2`. Better Auth's session `ip_address` also starts holding that address instead of nothing, and on a host people reach directly it now records their real address (it used to hold nothing, or whatever single `X-Forwarded-For` they sent).
