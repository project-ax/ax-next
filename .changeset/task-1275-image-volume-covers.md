---
'@ax/sandbox-protocol': patch
'@ax/connectors': patch
'@ax/sandbox-k8s': patch
---

A dev service on Kubernetes can no longer quietly write into a folder its image marks as a volume (a Dockerfile `VOLUME`). We now read each image's settings from its registry when a session opens, and cover every such folder you didn't list as writable: read-only, or writable with the usual size limit when it sits inside or holds one you did list. If a service now stops at startup, add the path it names to its writable paths. If we can't read an image's settings, the session doesn't start and says so, which means service images must be public, on a public registry.
