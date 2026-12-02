---
'@ax/http-server': patch
---

At startup the host now says, in one line, whether it trusts a proxy in front of it: `proxy trust: off (AX_TRUST_PROXY not set)`, or `proxy trust: on, 2 hops (AX_TRUST_PROXY=2)`. A wrong guess here is quiet (everyone behind the load balancer lands in one rate-limit bucket), so we'd like the pod log to say what we understood.

A value we can't read, like `true` or an address, gets a `WARNING` and still means off, same as before. The line never repeats the value, because it might be an address and a log is no place for one. The Helm chart sets it with `http.trustedProxyHops`: off by default, `2` in `gke-values.yaml` for Google's load balancer.
