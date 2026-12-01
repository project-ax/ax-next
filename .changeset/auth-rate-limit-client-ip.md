---
'@ax/http-server': minor
'@ax/auth-better': patch
'@ax/onboarding': patch
---

Sign-in rate limits now count each person by an address we decided, not one their browser wrote. Before, anyone talking to the host directly could put a fresh `X-Forwarded-For` on every request and get a fresh allowance each time. Behind Google's load balancer it went the other way: everyone shared one allowance, so one busy client could lock everybody out of sign-in for a few seconds.

Route handlers get `req.clientIp`: the connection's address, or, with `AX_TRUST_PROXY=<n>`, the n-th `X-Forwarded-For` entry from the right (`1` behind one proxy that appends, `2` behind Google's load balancer). `AX_TRUST_PROXY` used to accept only `1`. Any whole number from 1 to 99 works now, and anything else still means off. The `/setup/claim` limiter uses the same address.
