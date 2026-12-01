---
'@ax/attachments': patch
---

An artifact page opened in a tab of its own (its `/v/` address copied out of the viewer, say) no longer runs as the top-level page. Until now it could, and a page on top can send itself, and anything it holds, to another site. A meta refresh or a `location =` is enough, and no header on the page's own response can stop that.

Now the content origin shows a page only to a request the browser marks as a frame (`Sec-Fetch-Dest: iframe`, which a page's script can't set). Anything else, a tab above all, gets a small wrapper page instead. The wrapper has no script and nothing of the artifact. It shows the artifact in a sandboxed frame, lets that frame load its own address and nothing else, and cuts the link to any window that opened the tab (`Cross-Origin-Opener-Policy: same-origin`).

The viewer, share links, images and downloads work as before.

One trade-off, on purpose: a browser too old to send `Sec-Fetch-Dest` (Safari before 16.4, say) sees a blank preview rather than an unguarded one. So does a content origin served over plain http anywhere but loopback, because browsers send the header only to https and loopback origins.
