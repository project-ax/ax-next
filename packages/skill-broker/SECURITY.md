# @ax/skill-broker — security notes

This plugin gives the agent one always-on host tool. `request_connector` lets it ask for a
connector it doesn't have. The tool takes text the **model** wrote, which means we treat its
argument as untrusted from the moment it arrives.

(The name is older than the job. This used to be how an agent looked for skills too. Now every
agent has its people's and the company's skills already, so there's nothing left to broker.)

## What new reach the model actually gets

One **read**: the ids and names of the connectors the person can already see (plus, when a
request is refused, the agent owner's display name or the fact that a shared key is missing,
see below). That's it. The broker adds no filesystem access, no process spawning, no
environment access, and no new network egress. Its tool is `executesIn: 'host'` and rides the
**existing** `tool.execute-host` IPC action — we did not open a new wire surface.

## `request_connector`

This tool asks to add an existing connector to the agent. It adds nothing: it raises
a card, and the person's Add on that card is what attaches.

- It takes one `connectorId`. We re-validate its shape against a strict id pattern here, even
  though the registry checks it too. The id is only compared with the ids on the person's own
  list. It never reaches SQL, a shell, a file path or another prompt as an instruction.
- The model learns connector ids and names, and only the ones the person already sees in
  the Add list (at most 50). Never hosts, URLs, slot names or anything about keys.
- After it has put a card in front of the person, the model gets one fixed message we wrote
  ("not added yet, end your turn"). Nothing from the connector or the model's own input goes
  into it.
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
