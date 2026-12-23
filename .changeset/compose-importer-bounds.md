---
'@ax/skills-parser': patch
'@ax/connectors': patch
'@ax/sandbox-protocol': patch
'@ax/sandbox-subprocess': patch
'@ax/channel-web': patch
---

Checking that a service image is pinned to a digest now takes time in proportion to its length, everywhere we check it. The old pattern could spend seconds on one long image that didn't match, and the host checked it on every read of the connector and at every session start. It accepts exactly the same images as before, so nothing saved changes. Once a pasted compose file is parsed, the importer refuses one it can't read in bounded time, and says why: more than 128 services, more than 64 profiles, or a file that's too big once its YAML aliases are counted as full copies (a self-referencing alias is one). A dependency listed twice is reported once.
