# Forgotten memories

When someone forgets a memory, it is hidden at once and Undo works. After 30
days we erase it for good. There is no undo after that.

## What is erased, and when

A daily sweep in the host does it. The first one runs about 10 minutes after
the host starts, then every 24 hours.

It erases:

- the forgotten memory;
- its older copies, the earlier rows that said the same thing;
- what "memories used" and the lines under a reply kept of those rows.

Memories forgotten before this release get their 30 days from the first sweep,
not from the day they were forgotten.

Now and then a memory waits longer. If erasing it would change what memory
shows today, the sweep leaves it and looks again the next day. In rare cases it
stays for good, hidden.

Deleting an agent removes its notes, their key and its snapshots right away.

## What stays

- **The chats.** Nothing changes in past conversations, including what the
  agent looked up in them.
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

## Log lines to look for

| Event | Level | Meaning |
| --- | --- | --- |
| `memory_erase_sweep` | info | One sweep finished: `agents`, `erased`, `failed`. |
| `memory_forgotten_erased` | info | One agent had something due: `erased`, `notes`, and `waiting` (due, and staying for now). |
| `memory_erase_failed` | error | Something stopped: `stage` and the error's name. The next sweep tries again. |
| `memory_forgotten_note_unreadable` | warn | A stored note could not be read and was skipped. |

`memory_erase_failed` with `stage: snapshot` means a stored "memories used" or
changes list could not be read. We leave it alone, and it may still hold the
words of an erased memory.

No line holds the text of a memory or a key.
