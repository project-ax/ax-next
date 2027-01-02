# Forgotten memories

When someone forgets a memory, it is hidden at once and Undo works. After 30
days we erase it for good. There is no undo after that.

## What is erased, and when

A daily sweep in the host does it. The first one runs about 10 minutes after
the host starts, then every 24 hours.

It erases:

- the forgotten memory;
- its older copies: earlier rows that said the same thing, give or take some
  detail, and were already replaced or marked wrong when it was forgotten. One
  that was still in use then is another memory and stays, also when it is
  replaced later;
- what "memories used" and the lines under a reply kept of those rows;
- every sentence on the Memory page that was written from it, and the name of a
  thing there when no other memory explains it. The next time the page is sorted,
  they are written again from what is left. The same goes for a sentence about
  something else under that heading, when it has a word that only the erased
  memory had there. If the stored page can't be read, we delete all of it, and it
  is made again;
- the agent's `/memory` files that still hold the words. The next change or new
  session writes them again, without them. A file that would take too long to
  search counts as holding them.

What an agent is told when a session starts holds its memory too, and we keep it
with the session. That text goes after 7 days, whether anything was forgotten or
not. The host looks about 3 minutes after it starts, then every 24 hours.

Memories forgotten before this release get their 30 days from the first sweep,
not from the day they were forgotten.

Now and then a memory waits longer. If erasing it would change what memory
shows today, the sweep leaves it and looks again the next day. In rare cases it
stays for good, hidden, and so does its sentence on the Memory page.

An Undo during a sweep wins. We leave that agent for the next one. The memory
stays, and its sentence on the Memory page is written again.

Deleting an agent removes its notes, the names it holds back, their key, its
snapshots, its Memory pages and its `/memory` folder right away.

## After "Forget all of"

When someone presses "Forget all of" on the Memory page, the agent also stops
noting anything new that mentions that thing. We look for its name and its short
form ("Harrowgate" for "Harrowgate Foods") in the whole memory. What doesn't say
the name is still learned, for instance a note about a contact there. So is a
short form in small letters ("harrowgate"). What a person types on the page is
always saved.

On a shared agent the thing can be a colleague: a heading under People that is
their name or a part of it. Then the agent also learns nothing that they say
about themselves, in any chat, until somebody ends it. Nobody tells them that,
unless they own the agent too. On an old team agent every member is asked,
because every member may change its memory there.

It ends with Undo, right after the press or later under "Recently forgotten" on
the Memory page, or when the agent asks and the person says yes. The 30 days
don't end it. A yes counts for all of the thing, not just for the one memory it
was about.

Three things people may ask about:

- **"Why does it say it can't save this here?"** Only someone who may change the
  memory hears that all of a thing was forgotten, and only in a private chat. In
  a channel, in a scheduled task, to people from outside, and to a member who
  isn't an owner, the agent only says that it can't be saved from this
  conversation. That also goes for a colleague whom an owner had forgotten as a
  whole, and who says something about themselves. An owner can say yes in a
  private chat, or press Undo under "Recently forgotten" on the page.
- **"It said it didn't work, and now the agent learns nothing about it."** If the
  press fails halfway and some of the memories are gone, the name stays held
  back. Undo on one of them, under "Recently forgotten", ends that. In a rare case
  it takes another one: a memory that was only waiting there for a heading of its
  own doesn't count. If nothing is gone, press again, then Undo.
  `memory_held_lift_failed` names the agent.
- **"I pressed it by mistake, weeks ago."** After 30 days the memories are erased
  and the page has nothing left to press. Telling the agent to remember something
  about it, and then saying yes, ends it.

## If cleaning up after a deleted agent fails

The next sweep tries again, until it works. The host only remembers this while
it is running. **A restart forgets it**, and nothing tries again. So look for
`memory_erase_failed` with a `stage` starting `deleted-`. It names the agent.
Remove by hand whatever that agent still has:

| Stage | What to remove |
| --- | --- |
| `deleted-notes` | the stored keys starting `memory:forgotten:<agent id>:` or `memory:held:<agent id>:`, and `memory:forgotten-key:<agent id>` |
| `deleted-receipts` | the stored keys starting `memory:recall-receipts:` whose value has that `agentId` |
| `deleted-changes` | the stored keys starting `memory:changes:` whose value has that `agentId` |
| `deleted-pages` | the stored key `memory:pages:<agent id>` |
| `deleted-files` | the agent's folder in the memory export volume |

An agent deleted before this release keeps its folder and its snapshots, and
nothing looks at them again. A host that dies in the middle of the clean-up logs
nothing.

In the keys with `<agent id>` in them, the id is URL-encoded. The folder
is named by a hash of the agent id. This prints it:

```bash
node -e 'console.log(require("crypto").createHash("sha256").update(JSON.stringify([process.argv[1]])).digest("hex"))' AGENT_ID
```

## What stays

- **The chats.** The messages in past conversations don't change, including
  what the agent looked up in them.
- **Database backups**, until they expire.
- **Notes.** For each erased memory we keep a note: whose it was (an account
  id), and keyed hashes of who it was about and of its words. The words
  themselves are not kept. The note stops us learning the same thing again from
  a later chat.
- **Names that are held back**, after "Forget all of". Keyed hashes of them, and
  of the account id when it was a colleague, and the ids of the memories that
  went. Not the names or the account id themselves.

A hash is not magic. Someone who has both the database and
`AX_CREDENTIALS_KEY` could still guess common words and names, and check their
guesses.

## If `AX_CREDENTIALS_KEY` is lost or changed

Each agent with notes or with names it holds back has its own key for them,
sealed with `AX_CREDENTIALS_KEY`. If we can't open that key, then for that agent:

- the pass that learns after a chat can learn forgotten things again. But if the
  agent holds names back, it learns nothing at all after a chat. Once the key can
  be opened again, a chat goes on where it stopped, the next time somebody writes
  in that chat;
- the agent saves no notes of its own. When someone asks it to save or correct
  something, it asks back first. In a channel or a scheduled task, an agent that
  holds names back can do neither;
- "Forget all of" fails, and forgets nothing;
- nothing more is erased.

On the Memory page everything else still works: saving, fixing, "Forget this"
and Undo.

Two log lines point to it, and both name the agent: `memory_observer_failed`
with `reason: observer-threw` after every chat, if the agent holds names back,
and `memory_erase_failed` with `stage: notes` every day, if it has something to
erase. The first one has a `code`: `decrypt-failed` when this `AX_CREDENTIALS_KEY`
doesn't open the key, `forgotten-key-missing` when the key is gone from the
database, `forgotten-key-unreadable` when what we opened is no key. Other faults
can log both lines too, so look at the key itself as well (below).

So whoever changes `AX_CREDENTIALS_KEY` also encrypts the values stored under
`memory:forgotten-key:` again with the new key.

### If the old key is gone

Then nobody can open those values. Two things help:

- **Within 30 days, the person can do it.** Undo under "Recently forgotten" works
  without the key. It lets go of the name, and brings the memories back. "Forget
  this" still works on each of them. Once the agent holds no names, it learns
  again. **That looks cured, and isn't.** Until its key is deleted too (the next
  point), nothing is erased for that agent, though the page says "deleted for good
  after 30 days", and "Forget all of" fails. If it has notes of erased memories,
  the rest of the list above stays true as well.
- **Deleting the agent's key, its notes and its held names.** That can't be
  undone, and the agent can then learn old forgotten things again.

Delete them only for agents whose key can't be opened. An agent that got its key
after the change is fine, and would lose what it must not learn.

**1. Find those agents.** This only reads. An agent's key is written once, so the
ones that can't be opened are older than the first start of the host with the
new `AX_CREDENTIALS_KEY`. Put in that time, with its time zone:

```sql
SELECT substr(key, length('memory:forgotten-key:') + 1) AS agent, updated_at
FROM storage_postgres_v1_kv
WHERE starts_with(key, 'memory:forgotten-key:')
  AND updated_at < '2027-01-31 12:00:00+00'
ORDER BY updated_at;
```

Leave out any that somebody has encrypted again by hand since: that may not have
changed the date. If you aren't sure about an agent, leave it alone. Nobody can
make again what you delete here.

**2. Delete, one agent at a time.** Put in the agent exactly as the first query
shows it. It prints what it deleted:

```sql
WITH this AS (SELECT 'AGENT' AS agent)
DELETE FROM storage_postgres_v1_kv USING this
WHERE key = 'memory:forgotten-key:' || agent
   OR starts_with(key, 'memory:forgotten:' || agent || ':')
   OR starts_with(key, 'memory:held:' || agent || ':')
RETURNING key;
```

The agent makes a new key when it next needs one. No restart is needed.

## Going back to the release before this one

The older version works with the same data, and it still erases every day. So
don't wait with an Undo that somebody needs. What it doesn't know is the names
that "Forget all of" holds back:

- an agent can learn about those things again, and "Forget all of" holds nothing
  back there. The names from before count again when this release returns;
- Undo there brings the memories back, but doesn't let go of the name. When this
  release returns, the agent learns nothing new about that thing. Press "Forget
  all of" again, then Undo;
- an agent deleted meanwhile leaves its held names behind. Delete the stored keys
  starting `memory:held:<agent id>:` by hand.

What was erased stays erased.

### If the older version doesn't know the daily erase

That is a release from before #1373. It never logs `memory_erase_sweep`. The
three points above are true for it too, and:

- nothing more is erased, and what is forgotten stays hidden in the database;
- an agent deleted meanwhile also leaves its notes and its key. Remove what the
  table above names for `deleted-notes`;
- it doesn't read the notes, so an agent can learn an erased thing again from a
  later chat;
- an older value can come back. If the row that ended it was erased, and the one
  after that is then forgotten, the older version opens it again. It stays open
  when this release returns;
- the text sessions were started with is kept again until the agent is deleted.

### If the older version doesn't know the Memory pages

It leaves the stored key `memory:pages:<agent id>` as it is. That matters in two
cases, also after this release returns:

- **An agent deleted meanwhile** leaves its Memory pages behind. Nothing looks at
  them again. Delete the key by hand.
- **A memory erased meanwhile** leaves its sentence in the key. No page shows the
  sentence, but a heading made from that memory can still show. Our daily sweep
  doesn't find either of them, because the memory is already gone. They go within
  half an hour or so after that agent's memory next changes. Looking at the page
  isn't always enough. And a word of that memory can stay in a sentence about
  something else, even then. To be sure, delete the key by hand. The page is made
  again the next time someone looks at it. `memory_forgotten_erased` names the
  agents. An older version without the daily erase leaves nothing of this kind.

## Log lines to look for

| Event | Level | Meaning |
| --- | --- | --- |
| `memory_erase_sweep` | info | One sweep finished: `agents`, `erased`, `failed`. |
| `memory_forgotten_erased` | info | One agent had something due: `erased`, `notes`, and `waiting` (due, and staying for now). |
| `memory_erase_failed` | error | Something stopped: `stage` and the error's name. The next sweep tries again (for a deleted agent, see above). |
| `memory_erase_unavailable` | warn | This host can't erase: `missing` names what it lacks. Forgotten memories stay hidden in the database. Logged at every sweep. |
| `memory_erase_agent_deleted_ignored` | warn | We were told an agent was deleted, but not which one. Nothing was removed. |
| `memory_forgotten_note_unreadable` | warn | A stored note or held name could not be read and was skipped. |
| `memory_held_lift_failed` | warn | A held name stays held, though a yes or a press that failed should have let go of it, or we couldn't see whether it should. After a press that failed: press again, then Undo. If all of it is off the page: Undo on one of its lines under "Recently forgotten". After a yes that failed, the memory is saved and the name stays held: ask the agent to remember something else about it and say yes again, or press Undo on the page within the 30 days. |
| `memory_observer_failed` | warn | The pass that learns after a chat failed: `agentId`, `reason`, and the error's `code`, never its message. `observer-threw` means it learned nothing. After every chat of an agent, its key may be one we can't open (see "If `AX_CREDENTIALS_KEY` is lost or changed"). |
| `memory_pages_unreadable` | warn | Nobody could read an agent's stored Memory pages, so the sweep deleted them: `agentId` and `code`. They are made again. After a release that stores them differently, expect one for each agent that had something to erase. |
| `session_postgres_start_texts_emptied` | info | The text that old sessions were started with is gone: `sessions` says how many. |
| `session_postgres_empty_start_texts_failed` | error | That stopped, with the error's code. The next day tries again. |

`memory_erase_failed` with `stage: snapshot` means a stored "memories used" or
changes list could not be read. We leave it alone, and it may still hold the
words of an erased memory.

No line holds the text of a memory or a key.
