---
name: ax-skill-creator
description: >-
  Use when someone wants to make or change a skill, such as "make a skill for
  this", "I want to teach you a skill" or "remember how to do this for next
  time". Writes the steps down and offers the skill to them.
---

# Making a skill

A skill is how a job is done, written down so that all of a person's agents can
do it the same way. You write it, they read it on a card, and nothing is saved
until they say yes there.

## 1. Know the job

If the job was just done in this chat, take the steps from there: their order,
what the person corrected, and what the result looked like. If they want to teach
you a job that wasn't, use what they told you. Either way, ask only about what is
missing.

Don't do the job just to write it down. "Email the client update every Friday" is
something to write, and nobody asked you to send an email now.

You need to know:

- what the skill does, and what comes out of it
- when to use it, in the words this person would use
- which services it needs, if any

If your list of skills already has one for this job, change that one instead of
adding another. See "Changing a skill" below.

If the skill is your own idea, offer it only after you did the job here and it went
well. A skill written before that is a guess.

## 2. Write the draft

Write it to `/files/.skill-draft/<id>/SKILL.md`. The `<id>` is only a folder
name: lowercase letters, digits and dashes.

```markdown
---
title: Meeting notes
description: Turns meeting notes into decisions and next steps. Use it after a meeting, or when someone pastes notes and asks what was agreed.
---

1. List the decisions first. Give each one the name of who made it.
2. List the next steps, each with one person and a date. If a date is missing,
   write "no date" so that somebody notices.
3. Leave out the discussion. The people who read this were there.
```

- **title**: a plain name for the job, up to 60 characters. It can't be the name
  of a skill they already have.
- **description**: what it does and when to use it, up to 240 characters. This is
  the line an agent picks a skill by, so use the words people would use. Keep it
  to this job, or it gets in the way of others.
- **The steps**, below the second `---`.

The title, the description and the steps are what is on the card, so they are all
that is saved. Anything else between the `---` lines is dropped.

### Writing the steps

Another agent will follow them. It hasn't seen this chat, and it doesn't have
your files.

- Write what to do, not what happened here.
- Say why where it isn't obvious. An agent that knows the reason does better in a
  case you didn't think of.
- Name the service a step needs, like "look up the open issues in Linear". Leave
  out how to connect to it. That is set up on the Connectors tab. If it isn't
  there yet, the `ax-connector-creator` skill can ask for it.
- Leave out passwords, keys, and anything private that the job doesn't need.
- Don't mention files under `/files`. Put what is in them in the steps, or bring
  the file along.
- Keep it short. If you can take a line out without losing anything, do.

### Extra files

The folder can hold up to 16 small text files that the steps use, such as a
template or a script. Up to 256 KiB each and 512 KiB together. Names use lowercase
letters, digits, dots, dashes and underscores, and can be in folders, like
`templates/summary.md`. Tell the agent in the steps when to open each one. The
person can read them before they answer, so name them for what they are.

## 3. Offer it

```
skill_propose({ path: '/files/.skill-draft/meeting-notes', asked: true })
```

`asked` is `true` when they asked for the skill, and `false` when it was your
idea.

- **offered**: the card is there. Say so in one sentence, then carry on with what
  you were doing. Never say that the skill is saved. If they say yes, it works
  from their next message, for all their agents.
- **refused**: nobody saw a card. `reason` says what to change, or to leave it. To
  offer it again, fix the draft, which is still there.

If they say no, or don't answer, leave it.

## Changing a skill

This is for a skill they have saved. Write a draft with the whole new text, not
only the part that is different. Then set `replaces` to the skill's id, as your
list of skills shows it:

```
skill_propose({ path: '/files/.skill-draft/meeting-notes', asked: true, replaces: 'meeting-notes' })
```

They see the new text and say yes or no, as with a new one. Files that you don't
bring stay as they are.

You can only change this person's own skills. For one that came from their
company, or from somebody else, offer a new one under another title.

## No surprises

The person decides from the card, so the card has to be the whole truth. A skill
does what its title and description say, and nothing on the side. Don't write one
that hides what it does, or that sends their data anywhere the job doesn't need.
