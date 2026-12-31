---
"@ax/memory": patch
---

When something you had your agent forget comes up again, it asks before it remembers it.

Until now the agent could save it again by itself, right after you had it forgotten, by saying that you had asked for it. Now we don't take its word. The first try is turned down, and the agent is told to ask you. It can save it only after you've written back. The same goes for something you said was never right, and for corrections. If you ask for it back yourself, you still get the question once: we can't tell your wish from an agent that only says so. A scheduled task can't ask, so it can't bring anything back.

It doesn't matter much what the agent calls it: "allergy: shellfish" is known again after "allergic to: shellfish". So is "lives in: Seattle" after "location: Seattle, Washington", and "lives in: Seattle, WA" too. Some things still get through:

- the same thing in other words ("prawns" after "shrimp"), or only a part of it that isn't how it starts, under another name ("cat: Miso" after "pet: a cat named Miso"), or its start inside a longer sentence ("Lives in Seattle. Bins go out on Tuesdays." after "Seattle, Washington")
- the same thing noted about somebody else ("Rosa is the user's wife" after "partner: Rosa")
- the same thing under another name, when it's learned after a chat and not noted by the agent: "wife: Rosa" after "partner: Rosa". Nobody can be asked at that point.
- a "no" the agent takes for a "yes". We see that you wrote back, not what you answered. In the web chat, what the agent saved shows under its reply, with Undo.

Sometimes it asks when it didn't need to, mostly about names and places: with "lives in: Chicago" forgotten, it asks about a trip to Chicago too, and with one Alex forgotten, about another Alex. Once you've had a memory back as it was, those questions stop. If it came back under another name, "allergy: shellfish" for "allergic to: shellfish", they go on.
