---
'@ax/attachments': patch
---

An artifact preview could show "bad request" instead of the page. Chrome keeps a spare connection open to the content origin, and when that connection sat idle too long we closed it with a 400. Chrome then sent the next page load down that same connection and read our 400 as the answer. We now answer 408 (Request Timeout) instead, which Chrome knows to retry on a fresh connection.
