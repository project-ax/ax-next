---
'@ax/routines': patch
---

A background run always gets to finish, also when the database hiccups at that very moment.

Until now we wrote down a run's end once. If the database couldn't take it, the run stayed "running" until the host restarted. A task then got no more check-ins, and "Check now" was refused. A repeat job lost one of its three places each time.

Now the host holds on to the end and tries again: after a second, then after two, four and so on, up to every 30 seconds. The run keeps its own result and its report, and nothing is counted twice. Until the end is saved, a task starts no second run beside it, and a repeat job counts it as one of its three.

We don't try for ever. Once an end is 15 minutes old it gets one last try. When many wait they take turns, so for the last of them that can be much later. If that fails too, or more than 200 ends are waiting, or the host stops, we let go: soon after, the run is recorded as interrupted instead, and the next one can start. The same now goes for a run that was accepted but never started: its host used to keep it open for good.

In the logs, look for `routines_run_end_not_saved` (we'll try again) and `routines_run_end_given_up` (we won't). Both have the run's id, the first also an error code, and neither has what the run said. Until now it was `recording failed fire …` or `routines_turn_end_handler_failed`.
