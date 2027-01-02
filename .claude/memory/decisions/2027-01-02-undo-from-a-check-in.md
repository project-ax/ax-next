# Decisions: an app's action approved from a background task can be undone

| Date | Decision | Why |
|---|---|---|
| 2027-01-02 | Every connector call the host makes after a yes waits out the undo window, whatever `irreversible` says. Replaces TASK-1046's "no undo window for connector calls". | Product owner's ruling. The host can't tell a read from a send. `irreversible` stays the rule's word; `replayDueAt` is what says a row waits. |
| 2027-01-02 | The web row carries `outcomePending`: `executed`, and the host still holds the call (`replayDueAt` or `replayClaimedAt`, no `replayedAt`). The card says "done" only once it is false, and the queue re-reads the row until then. | `pendingUntil` is a forecast. Once a non-routine call could be deferred, the clock alone turned "about to go ahead" into the approved sentence about 250 ms before the call was even made, and nothing read the row again, so a refused or failed send stayed "done". |
| 2027-01-02 | `claimDueReplays` asks `replay_due_at <= now` again in its UPDATE, as `claimDueDeliveries` does. | Undo and a new yes between the pass's read and its claim leave the row due LATER. `is not null` claimed it inside the new window. |
| 2027-01-02 | Left alone: an identical card raised inside the window, and approved after the first call has gone out, sends a second one. | Two questions, two yeses. TASK-286 considered exactly this pair and ruled it outside its check. |
