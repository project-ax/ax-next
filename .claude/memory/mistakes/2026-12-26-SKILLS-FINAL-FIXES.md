# Mistakes: the fixes after the last review (SKILLS-FINAL-FIXES, 2026-12-26)

| Date | Mistake | What to do instead |
|---|---|---|
| 2026-12-26 | A skill's own description was moved into "the grey box", so that nobody takes it for ours. In the dark theme there was no box: `InsetBlock` is `muted`, and `muted`, `surface-raised` and `overlay` are one colour there, so an inset on a card or in a dialog has no edge at all. | Where a box is what tells untrusted words from ours, look at it in the dark theme too. `ReadingBox` uses `canvas` now, which is the same as `muted` in light. |
| 2026-12-26 | "The reply didn't finish" was treated as "the message didn't arrive", in Resend, in the box the words go back to, and on Today. Each sent the message twice. | A lost answer says nothing about the message. Read the chat before anything is posted again, and when that can't tell, say so and let the person decide. |
| 2026-12-26 | Two of 29 deliberate breaks weren't caught, by tests that were named after exactly that case: the state they built never reached the line. | Run the break for every guard with a test of its own. A test's name isn't evidence. |
