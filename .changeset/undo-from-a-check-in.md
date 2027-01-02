---
"@ax/decisions": patch
"@ax/channel-web": patch
---

You can take back a yes to an app's action that an agent asked for while it worked in the background, for ten seconds.

Until now, saying yes to an email from a task's check-in sent it that instant, and there was nothing left for Undo to stop. Now it waits ten seconds first, like everything else you can undo. That goes for every app action we make for a task after your yes, reading as well as sending, because we can't tell the two apart. Undo in that time and nothing is sent: the question comes back instead.

It usually goes out right as the ten seconds are up, and sometimes a little later. If the server is down at that moment, it goes out once the server is back.

The card also stopped guessing. When the ten seconds are up it says the action is going ahead, and it says it's done only once we know. It stays on the page until then, and for a minute after.

When our server restarts, it finishes what it's sending (for a few seconds) and starts nothing new. Anything still waiting goes out once it's back.
