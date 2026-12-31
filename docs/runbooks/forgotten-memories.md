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

Deleting an agent removes its notes, their key, its snapshots, its Memory pages
and its `/memory` folder right away.

## If cleaning up after a deleted agent fails

The next sweep tries again, until it works. The host only remembers this while
it is running. **A restart forgets it**, and nothing tries again. So look for
`memory_erase_failed` with a `stage` starting `deleted-`. It names the agent.
Remove by hand whatever that agent still has:

| Stage | What to remove |
| --- | --- |
| `deleted-notes` | the stored keys starting `memory:forgotten:<agent id>:`, and `memory:forgotten-key:<agent id>` |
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

A hash is not magic. Someone who has both the database and
`AX_CREDENTIALS_KEY` could still guess common words and check their guesses.

## If `AX_CREDENTIALS_KEY` is lost or changed

Each agent with notes has its own key for them, sealed with
`AX_CREDENTIALS_KEY`. If we can't open that key, then for that agent:

- the pass that learns after a chat can learn forgotten things again;
- the agent saves no notes of its own;
- nothing more is erased.

What a person asks for still works: saving, fixing, forgetting and Undo.

So whoever changes `AX_CREDENTIALS_KEY` also encrypts the values stored under
`memory:forgotten-key:` again with the new key.

If the old key is gone, those values can't be opened by anyone. Delete them,
and delete the values under `memory:forgotten:` as well. The notes are lost
with them, so those agents can learn old forgotten things again.

## Going back to the release before this one

The older version works with the same data, but it knows nothing of the erase:

- nothing more is erased, and what is forgotten stays hidden in the database;
- it doesn't read the notes, so an agent can learn an erased thing again from a
  later chat;
- an older value can come back. If the row that ended it was erased, and the one
  after that is then forgotten, the older version opens it again. It stays open
  when this release returns;
- the text sessions were started with is kept again until the agent is deleted.

What was erased stays erased.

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
| `memory_forgotten_note_unreadable` | warn | A stored note could not be read and was skipped. |
| `memory_pages_unreadable` | warn | Nobody could read an agent's stored Memory pages, so the sweep deleted them: `agentId` and `code`. They are made again. After a release that stores them differently, expect one for each agent that had something to erase. |
| `session_postgres_start_texts_emptied` | info | The text that old sessions were started with is gone: `sessions` says how many. |
| `session_postgres_empty_start_texts_failed` | error | That stopped, with the error's code. The next day tries again. |

`memory_erase_failed` with `stage: snapshot` means a stored "memories used" or
changes list could not be read. We leave it alone, and it may still hold the
words of an erased memory.

No line holds the text of a memory or a key.
