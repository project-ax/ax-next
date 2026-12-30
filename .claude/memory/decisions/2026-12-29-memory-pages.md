# Decisions: the Memory pages (memory-pages, 2026-12-29)

Step 4 of `docs/superpowers/specs/2026-12-26-simpler-memory-design.md`. The plan is `docs/superpowers/plans/2026-12-29-memory-pages.md`. All made while planning, before any code. Measured on the made-up company only, with Claude Sonnet 5.6 at low effort, unless a row says otherwise.

**What shows**

| Date | Decision | Why | Instead of | If it's wrong |
|---|---|---|---|---|
| 2026-12-29 | What shows is worked out on every read from the memories. The document only says where each one belongs. A sentence shows while every memory behind it is live. Forget and its Undo change nothing in the document. | Gone at once and back exactly as it was, both for free, also when it was forgotten in a chat or by a tool. | Removing sentences on Forget, and putting them back on Undo. | A forgotten thing stays on a page, or Undo loses it. The most expensive one here. |
| 2026-12-29 | "Live" is recall's rule: open, and not hidden as an old value said again (`rementionedSlotRows`). | An open row isn't always in effect. The page must not show what the agent itself doesn't go by. | `until === undefined`. | A value someone marked never right is back on the page. |
| 2026-12-29 | A sentence with one of its memories forgotten doesn't show. The others go under "N more" until it is written again. | Which words came from which memory isn't known. | Keep it until the next pass. | Forgotten words stay up for minutes. |
| 2026-12-29 | A sentence may not use a number or a name that only another memory of the thing has. Second time, it is left out. | Forgetting that other memory would leave its number on the page. 3 of 135 sentences did it. | Trust the prompt. | Same as above, but rarely. |
| 2026-12-29 | Once something was taken away from a thing, every word of its name must be in a memory the page shows. A thing remembers (`lost`) that one left it for good: erased, or taken back after its check. When its name doesn't stand, a thing loses the name and what is live in it, which gets a new home. What was forgotten stays there without a name, so Recently forgotten keeps its words. The sweep that erases does this too. | "Harrow takeover" gives the takeover away after it was forgotten. A model writes "acquisition" for it, and what an erased memory said is nowhere any more. | Keep the name. Or compare only the words that the forgotten memory has: a search found several ways around that. | A forgotten fact in a heading. The price of the rule: a thing gets a new name after 27 of 318 single Forgets on the made-up company, and once the next pass has given it, the Undo of that Forget comes back with the pass after it, not at once. |
| 2026-12-29 | Facts filed but not written yet are kept in a list of their own (`unseen`), not as a flag on the thing. | A memory that was forgotten, passed over by a write and brought back needs a write. One brought back before any write doesn't, and then nothing on the page moves. | `stale: true`. | Undo rewords the page. |
| 2026-12-29 | Not sorted and no way to sort (no key, a limit): a line and the search, for everyone. No list of unsorted memories. | Nothing has checked them, and Vinay settled that health and money are for search only. The spec: "a fact that isn't sorted yet is found by search". | A closed list of everything for the owner, with a warning. It was in the first version of the plan. | An install without an Anthropic key can't browse its memories, only search them. |
| 2026-12-29 | What someone types into the dialog shows at once, but only to those who may change the memory. Everyone else sees it once it is checked. | Rule 5: each memory is checked on its own. The person who typed it must see that it was saved. | Show it to all; or to nobody until then. | For a minute, a private line on a shared agent's page. |
| 2026-12-29 | Recently forgotten is for those who may change the memory. What was never on the page is a neutral line with a date. | Someone the agent is shared with must not read what its owner took back, and "private things never reach a page" holds there too. | Show every text. | A forgotten diagnosis in a list. |
| 2026-12-29 | In Recently forgotten, a memory forgotten more than 30 days ago counts as erased, even when it is still in the store. A sentence that stands on one isn't listed. No row says when it will be deleted. | From step 3: now and then erasing a memory would bring a value back, so it stays, hidden. | List what is still in the store. | The list shows, and offers to bring back, what we said was gone. |

**Model and prompts**

| Date | Decision | Why | Instead of | If it's wrong |
|---|---|---|---|---|
| 2026-12-29 | `anthropic/claude-sonnet-5-6`, effort low, through `llm:call:anthropic`, optional. No second route. | Vinay's choice, and what was measured. | OpenRouter, which memory needs anyway: another id, not measured. | One setting (`pages.model`). |
| 2026-12-29 | `llm-anthropic` keeps a closed list of old models that take a thinking budget. Every other one gets adaptive thinking and an effort, and no temperature. | Sonnet 5.6 answers 400 to a budget and to a temperature. A list of old names can't go stale. | A list of the new ones. | A loud 400, and the pages say they can't sort. |
| 2026-12-29 | The measured prompts, with three changes to the writer: the real date, a flag for "finished", the person's name in the message. | The script had them by hand or in a separate call. 51 of 51 things accepted the first time. | New prompts. | The spec's numbers no longer hold. Task 16 measures again. |
| 2026-12-29 | One new prompt, `HOME`: which existing thing is a new note about. | The measured ones sort everything at once, and then things and topics would move after every chat. 218 of 242 notes got the home the big sort gave them. | Sort everything again each time. | A memory under a neighbour, and "Forget all of" takes it along. It is in the list, and Undo works. |
| 2026-12-29 | Sonnet also does the second look for sentences that disagree. The prototype used Opus. | Vinay: Sonnet does the sorting and writing. It found 7 of 7 planted ones in each of three rounds. | Opus 5.6. | Two sentences disagree. |
| 2026-12-29 | No extra rule for what a pasted text claims. | 15 of 15 times the writer kept it a claim ("An email you pasted claims…"). | A line in the prompt. | The page believes an email. Task 16 measures it. |
| 2026-12-29, changed 2026-12-30 | One bad note never stops a sort: ask for all twice, then in halves, once each, the largest open set first, at most 24 calls for a chunk. One that is alone is asked twice. A note without an answer is search only. When a whole chunk has no answer after its two tries, one made-up harmless note is asked about: no answer there either stops the pass. | The prototype let 3% go missing. Here a single refused note would block an agent for good. Refused notes and a broken model look alike, and counting calls couldn't tell them apart: "no answer in 12 calls" took four refused notes on their own for a broken model every time, and a good note on its own for a refused one when the model was down. Simulated: one bad note among 400 costs no other; three scattered among 38 cost 1 good one on average and 5 at most (6.5 and 12 when every half was asked twice). | Its 97% rule. Or no answer in 12 calls means the model. | A sort that never ends, or a day's money on nonsense. |
| 2026-12-30 | Borrowed words are compared as letters and digits: "Quillbrook-style" has the word Quillbrook, and "£48,000" is the same number as "48000" (`withPlainNumbers`, which the rule for names uses too). | A model writes a number in its own way. As plain words, a borrowed "£48,000" passed when the other memory had "48000". | Split at spaces only. | A forgotten number stays in a sentence. |
| 2026-12-30 | The first word of a sentence counts as a borrowed name when the other memory has it with a capital in its value, or has it in its subject, and it isn't a small word. | It is where a name usually stands ("Maria runs the account"). Counted on the 137 sentences of the made-up company: 2 refused, and the first word adds none. | Not to look at the first word, because it always has a capital. | A forgotten name stays in a sentence. |
| 2026-12-30 | A sentence or a name with a character nobody can see is refused (`firstHiddenCharacter`), not only control characters. What Persian, Khmer or emoji need stays. | It is shown to a person, and goes to a model again with the next sort. | Control characters only. | A direction mark in Hebrew or Arabic text: that thing's memories show as they are. |

**When it runs, and who pays**

| Date | Decision | Why | Instead of | If it's wrong |
|---|---|---|---|---|
| 2026-12-29 | 5 minutes after the last change and at least 30 after the last pass. Opening the page or saving on it starts one at once. Nothing at start-up. | A chat changes memory many times. Without a sweep a deploy can't start every agent together. | After every chat; a sweep at boot. | Cost, or a page that lags. Both numbers are settings. |
| 2026-12-29 | 2 agents at a time, 4 calls at a time, 400 facts a pass, 150 calls a person a day. | 150 calls are about $2, $3 as our price table counts them (it has Sonnet at 1.5 times its price), of a person's $5. Sorting must not stop someone's chats. | A limit per agent: someone with three of them could still use up the day. | Someone can't chat because of a page, or a big first sort takes two days. |
| 2026-12-29 | Charged to whoever's chat or visit started it. | Like titles and learning. `system` would count as a person. | The agent's creator. | Someone pays for a colleague's agent, up to the limit above. |
| 2026-12-29 | No lock between hosts. | The chart refuses a second replica, and the facts are one SQLite file. Added to the chart's list of reasons. | A lease row. | Two hosts sort the same agent twice. The document stays readable. |

**Store and hooks**

| Date | Decision | Why | Instead of | If it's wrong |
|---|---|---|---|---|
| 2026-12-29 | One document per agent in `storage:*`: ids, names, sentences. No memory text. A changed audience or version counts as none. | It can be thrown away. Forgetting and erasing have one place to look. | Tables in both stores; labels on the rows. | Delete the key and it is built again. |
| 2026-12-29 | Deleting an agent aborts its pass and doesn't wait for it. Every change to the document checks for that, inside the write queue. | Whoever deletes the agent would wait for a model call. | Wait for the pass to end. | A document without an agent. |
| 2026-12-29 | A pass reads the document first and the rows after it, once. What people save or take back meanwhile is seen from the document (`undone`, and ids the rows don't know). | Every correction starts a pass, so an Undo during one is the likeliest race of all. Reading again before each save would only shorten the race, so the `undone` rule is needed either way. Speed isn't the reason: reading 2,000 memories took 7 ms, 10,000 took 95 ms. | Read all rows again before each save. | An old sentence that Undo brought back vanishes until the next pass. |
| 2026-12-29 | `memory:correct` takes `{ids, value}`. No subject, no relation, no reason. `memory_fix` keeps its two reasons inside the plugin. | A sentence can stand on several memories, and the approved dialog has one field. | A second hook beside the old one. | Hook, route, client and dialog change together (Task 5). |
| 2026-12-29 | Several memories behind a sentence: one new one in each slot, or one in all when there are no slots. The value is what the person typed, word for word. | Each slot has one current value, and a model must not reword a person's correction. | Close the extra ones as forgotten: then a later "it's $20k again" is never learned. | `lives in: You live in Denver.` in the profile. Clumsy, but clear. |
| 2026-12-29 | `memory:facts:revert` opens a list of memories again, in both stores. | Undo of the above. `reinstate` refuses a row that something replaced. | One call per row: the second does nothing, the new row is closed by then. | Undo brings back half. |
| 2026-12-29 | Only an owner changes a shared agent's memory: checked in every hook that changes it, a 403 at the route. Not in a scheduled task either. | The spec. Main checks it in the agent's tools only. Everyone who could use a shared agent could change its memory through the routes. | Check in the routes. | The hole stays for the next caller. |
| 2026-12-29 | The recall route answers a search or what a chat taught, and nothing else. | Without the old list nobody asks for everything, and nothing has checked those memories. | Keep `{}` for later. | A script that read the whole memory through the route gets a 400. |
| 2026-12-29 | `memory:pages` is `forbidden` for a shared channel's turn on a Just-me agent. | The name of a thing is made from all its memories, private ones too. Leaving out rows isn't enough. | Show what the channel may read. | A private name in a channel. Nobody calls it from a chat today. |
| 2026-12-29 | Undo of "Forget all of" is `memory:unforget` with the ids the call returned, up to 1000. | One Undo, one path. | A hook of its own. | A very large thing can't be brought back in one press. |

**Page**

| Date | Decision | Why | Instead of | If it's wrong |
|---|---|---|---|---|
| 2026-12-29 | A topic has its own address (`…/settings/memory/customers`). | The browser's Back works, and a reload stays. | State in the page. | Back leaves the settings. |
| 2026-12-29 | Someone the agent is shared with gets the page too, read only, from the chat's Memory panel. | The spec: everyone who uses it can read its memory. Main sends them back to the chat. | Owners only. | They can't see what is remembered about them. |
| 2026-12-29 | A plain list up to 8 lines, topics from 9. | The prototype's has 4 and says no number. Eight fit a phone screen or so. | One topic page for two sentences. | A constant. |
| 2026-12-29 | Forget is one press, no question. | The approved design: Undo for 30 days, in three places. The only exception to `ax-ui`'s "destructive = `ConfirmAction`". | A confirm. | Someone forgets by accident and finds Undo. |
| 2026-12-29 | A short value about a thing reads "Priya prefers: craft beer". | The prototype's "Priya: craft beer" loses what it says. As a label it survives a correction, because the server takes labels off: 484 of 485 made-up rows read the same after being saved again. | "Priya: prefers craft beer": corrected, it reads "Priya: prefers prefers cider". | A doubled word on the page. |
| 2026-12-29 | The pages are read only while the Memory page is open. | A read can start a sort, and the agent's view is there for every chat. | Read with the agent. | A sort for each chat someone opens. |
| 2026-12-29 | "Learned in this chat" keeps its Fix button. In "Memories used" the row itself opens the dialog. | Its rows hold a link to the message, and a pressable row can't hold a link. | Drop the link. | Two ways to open one dialog. |
| 2026-12-29 | "Your admin knows" became "An admin can switch it back on…", and Recently forgotten also says that the chats stay. | We don't tell the admin. The spec wants the page to say the second. | The prototype's words. | A sentence. |

**Measured while planning** (made-up company; $2 and $10 per million tokens)

| | |
|---|---|
| First sort, 369 memories | 58 calls, 2.5 minutes, about $0.79. The spec's "a minute and 17 cents" is from the older way of sorting. |
| First sort, 116 memories | about $0.27 |
| After a chat, 8 new facts and 3 things changed | about $0.06, an estimate |
| Page or search only, same as the prototype | 457 of 485. No health or pay newly on a page. |
| Sentences | 135 for 51 things, none over 16 words |
| The document's rules | Tried in a throwaway model: 120 seeds of 4,000 random changes, with filings and writes that overlap others and use the rows from their start. Earlier wordings broke in eight ways. The worst: Undo pressed while a pass writes lost the old sentence, a correction saved just as a pass began was thrown out, and a memory taken back and then un-forgotten was sorted again in every pass, for money. The plan has the wording that held. One quiet pass always finished the work. |

**Accepted limits**
1. Someone's exact words last until their thing is written again, when something new comes in about it.
2. A first sort that a restart cuts short loses at most its first steps, about 12 calls and $0.35.
3. A colleague's name inside a sentence stays when they change it, until the next write.
4. Measured in English only. Headings are compared with memories by whole words, less a final "s" (not of "ss"). Another form of a word ("hiring" and "hire", "acquisition" and "acquires"), or a script without spaces, isn't matched, and then a thing gets a new heading after a Forget in it for nothing. Two words that differ only in that "s" count as one. For the check for borrowed names see 12.
5. A person who corrects a sentence, leaves the page open, and presses Undo after a pass: the old memory is back at once under "N more", and its sentence comes with the next pass. When the heading has a word that no memory of the thing has, the thing is on no page until then.
6. A real memory was never used to test this. A real agent can sort worse than the made-up one.
7. On a team agent every member may change the memory, so all of them see a typed correction before it is checked.
8. When step 3 has to keep a forgotten memory past its 30 days, its hidden sentence stays in the document as long as the memory does. It shows nowhere.
9. Someone corrects a memory back to an older value and then takes that back. The store keeps this like a Forget of that value, and so do the files and the erase. A heading with a word of it gets a new name in the next pass.
10. The words of a heading are looked for one by one, so a live memory can vouch for one in another sense. "Ross leaving" stays after that was forgotten when another memory says that Ross covers for someone who is leaving. Asking for all words in one memory doesn't close this, and costs more new headings.
11. Capitals count only in small words. So "May launch" stays beside "it may slip", and so does the name of someone called Will or Mark beside those words.
12. The check for borrowed names goes by capitals. It notices no name in a script without them, with spaces between words or not: Arabic, Hebrew, Hindi, Korean, Japanese. Nor one in small letters: "maria@quillbrook.com", or the first word of a sentence when the other memory has "contact: maria". Nor one written another way ("Amelie" for "Amélie", an inflected "Марии"), or one that is also a small word ("Per"). In German every noun counts, so good sentences are left out there too.
13. The check for borrowed numbers knows "48,000" as 48000 and "04" as 4, and no more. "£48k" beside "£48,000", "the 17th" beside "17 March" and "48,000kr" beside "48,000" are different to it. So such a number can stay after a Forget, or cost a good sentence.
