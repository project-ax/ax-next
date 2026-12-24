# @ax/skill-broker — security notes

This plugin gives the agent three always-on host tools. `search_catalog` and
`request_capability` let the model discover skills in the capability catalog and ask for
one to be connected. `request_connector` lets it ask for a connector. All three take text
the **model** wrote, which means we treat every argument as untrusted from the moment it
arrives.

## What new reach the model actually gets

Two **reads**: the skill catalog, and the ids and names of the connectors the person can
already see (plus, when a request is refused, the agent owner's display name or the fact
that a shared key is missing, see below). That's it. The broker adds no filesystem access, no process spawning, no environment
access, and no new network egress. Its three tools are `executesIn: 'host'` and ride the
**existing** `tool.execute-host` IPC action — we did not open a new wire surface.

## The untrusted-intent surface (the one we stay paranoid about)

`search_catalog` takes a free-text `intent`. We match it **in memory** over the
catalog list — it never reaches SQL, a shell, a file path, or another model prompt as
an instruction. So an intent like `'; DROP TABLE skills; --` is just a string that
fails to match anything. We closed the injection surface by construction, not by
escaping (which is the kind of thing that's easy to get subtly wrong).

`request_capability` takes a `skillId`. Before we hand it to the catalog we re-validate
its shape against a strict id pattern at the broker boundary — defense in depth, even
though the catalog also binds it as a query parameter. A malformed id (e.g. `../evil`)
is rejected before it touches anything.

## Minimal by design

`request_capability` returns the bare minimum: a status, the skill id and, when it put
an approval card in front of the person, one fixed message we wrote on the host ("not
connected yet, end your turn"). That message is a constant. Nothing from the catalog,
a connector or the model's own input goes into it. The tool deliberately does **not**
echo back hosts, credential slot names, packages or keys to the model. The human
approval card is the surface that shows those; the model has nothing sensitive to be
steered into narrating or exfiltrating.

The candidate summaries `search_catalog` returns (descriptions, hosts, slots) come from
**admin-vetted** catalog skills, and the human is the ultimate backstop at the approval
step. We don't let the model self-approve anything.

## `request_connector`

This tool asks to add an existing connector to the agent. It adds nothing: it raises
a card, and the person's Add on that card is what attaches.

- The model learns connector ids and names, and only the ones the person already sees in
  the Add list (at most 50). Never hosts, URLs, slot names or anything about keys.
- Connector, agent and owner names are outside text. We strip control and invisible
  characters and cap them at 60 before the model or the card sees them.
- An outsider's turn isn't offered this tool. That is what keeps it off the owner's Today:
  a call on a turn nobody attends is held for a yes before this code runs. If a call gets
  here without being held, it gets one fixed sentence, and nothing is read for it.
- Someone who can't change the agent's connectors gets no card. The message names the
  owner by display name, never by email. For a team agent it says "an admin of this
  agent's team".
- A connector that runs on one shared key gets a card only if an admin has saved that key.
  We ask the vault "is it there?" and get a yes or no, never the key. No, or no answer,
  means no card. The model learns that the key is missing, not what it's called.

## Supply chain

`@ax/skill-broker` has **no** third-party dependency — its only runtime dependency is
`@ax/core` (a workspace package). Nothing to pin, nothing to audit, no install-time
scripts.
