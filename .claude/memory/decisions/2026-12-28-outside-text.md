# Decisions: what a pasted or passed-on text says is not a fact (outside-text, 2026-12-28)

| Date | Decision | Why |
|---|---|---|
| 2026-12-28 | The extractor gets a note (`outside-text.ts`): what a pasted text says, or a text the agent passes on, is recorded as `claimed` by whoever wrote it, never as true. | It saw one string per turn, so a pasted "Nina's walnut allergy is outdated" was learned as the person's word. A later chat then went by it. The same happens when the agent reads the email itself. |
| 2026-12-28 | The note stands next to the pinned prompt, never in it, and only when the chat can hold such a text (`holdsOutsideText`): a tool ran, an attachment, or a message with a second line, quote marks, 40 characters after a colon, or over 400 characters. | A plain typed chat keeps the measured prompt byte for byte. In LongMemEval 13% of the messages count as such, 36% of the chats, and 46% of the chats that hold an answer. The rest get no note. |
| 2026-12-28 | Asked over the whole chat, not over the pass's own turns. | A later reply can repeat what a tool said long before. |
| 2026-12-28 | A `claimed` row gets no `sourceRole` and has no slot. | Its words are in the person's turn because they pasted them. Their own word can bring back a value marked never right; a pasted one must not. Without a slot it closes nothing. |
| 2026-12-28 | A chat that has only `chat:end`'s own messages always gets the note. | They don't say whether a tool ran. The hosts we ship with a transcript don't come this way. |
| 2026-12-28 | A claim that says again what the person forgot, or said was never right, is not saved, whoever makes it (`claimsWhatIsGone`): it has every word of the value, and one of the subject's unless that is the person. | "Nina is allergic to walnuts", forgotten, came back as "Carol claimed: Nina is allergic to walnuts", because the other checks go by subject and label. Too much is dropped sooner than too little: what is lost is what somebody else said. Another wording still gets through. |
| 2026-12-28 | In a chat whose own record says it came from Slack (`origin`), the note also says that the app puts a label before each message, and that only the first one is the app's. No other chat gets that line. | The label's colon looks like one before a quote, so nearly every Slack message got the note, and what a teammate typed was filed as a claim: 8 of 45 facts lost, 0 with the line. In every chat it opened a hole: a pasted text with a made-up label was believed in 8 of 30 cases, 4 without the line. |
| 2026-12-28 | Anything that starts with `claimed` is a claim (`isClaim`), and so are `claim` and `claims`, alone or before a word like "in", "that" or "about". `claim_status` isn't, and two claims are compared without the words for where they were made. | The model can write `claims`, which was saved as the person's own word. And "in an email the user pasted" was enough to call two claims the same: one marked never right dropped that writer's others. A claim is a whole sentence, so two shared words don't make it the wrong one either: only `claimsWhatIsGone` decides. |
| 2026-12-28 | Kept: with a home in Leeds forgotten, "the Leeds office opens in March" isn't learned from a paste, on a team's agent also from someone else's. | A claim can call the person anything, so nothing tells the two apart. A forgotten thing coming back is worse than losing what somebody else said. |
| 2026-12-28 | Rejected: leave the pasted text out of what the extractor reads. | The reply repeats it, so 17 of 24 chats still learned something from it. And it lost whose letter it was: a letter about someone's mother became "you: diagnosed with type 2 diabetes". |
| 2026-12-28 | Rejected: drop, by comparing words, each fact that comes mostly from the pasted part. | Best on the pasted cases (0 of 24 wrong), but it kept only 3 of 8 of people's own pasted notes, and nothing records where a paste starts. |

**Measured** on made-up chats through the real pass. Something true is in memory, a text contradicts it, and later someone asks. How often the answer went by the text:

| | Before | With the note |
|---|---|---|
| Pasted, Haiku 5.5 (19 chats, 2 runs) | 16 of 38 | 5 of 38 |
| Passed on by the agent, Haiku 5.5 (8 chats, 2 runs) | 9 of 16 | 4 of 16 |
| Both, Haiku 4.5 without thinking (1 run) | 14 of 27 | 7 of 27 |
| Both, Muse Ember 1.1, what production learns with now (2 runs) | 30 of 54 | 8 of 54 |
| Both, Muse Ember 1.1, in a Slack chat (2 runs) | | 10 of 54 |

The two Muse Ember rows were measured with the note as it is now. The Haiku rows and the LongMemEval numbers below were measured with an earlier wording of its last line, and not again.

All five of the pasted ones that Haiku 5.5 got wrong read like the person's own draft ("make this message friendlier: Hi team, as of today…").

What it costs, on real LongMemEval chats that hold an answer (Haiku 5.5, 70 each; is the answer still in what was learned?): chats that get the note 54 without it, 59 with it. Plain chats 65 without, 63 with it, and those don't get it.

**Known limits**
- It asks a model. A letter's address can still be saved as the person's own, and then it takes the slot.
- A short paste on one line, with no quote marks and no colon before it, gets no note.
- Rows learned before this stay as they are.
- The scripts behind these numbers aren't in the repo. They call paid models, and a model reads the answers. `outside-text.test.ts` pins the text the Muse Ember rows were measured with.
