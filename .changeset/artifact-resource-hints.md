---
'@ax/frame-guard': patch
'@ax/attachments': patch
---

An artifact page can no longer use its markup to make a viewer's browser look up, connect to, or (in Chrome) fetch another site. The route was a `<link rel="dns-prefetch">`, `"preconnect"` or `"prerender"`. These "resource hints" go around the page's Content Security Policy, the rule that otherwise keeps it off the network. The content origin now cuts those links out before it serves the page.

The page also asks the browser not to prefetch DNS (`X-DNS-Prefetch-Control: off`). Firefox honours that, even for a hint a script makes. Chrome ignores it, and so did WebKit (Safari's engine) wherever we could measure, which is why the links are cut.

What is still open, stated plainly: a script on the page can make one of these links while it runs, and in Chrome (and, for preconnect, in WebKit, Safari's engine) that one still reaches the network (in Chrome, a prerender is a full request to the address it names). A follow-up closes it. Ordinary pages look the same as before.
