import type { BundleFile, SkillItem, SkillPageData, SkillShare, SkillsPageData } from '@ax/skills';
import { status, type Answers } from '../lib/answers';

const NOOR = 'Noor Haddad';
const DANA = 'Dana Kim';

/** Your own, seen only by your agents. */
export const own = (id: string, title: string, description: string, over: Partial<SkillItem> = {}): SkillItem => ({
  id,
  title,
  description,
  mine: true,
  author: null,
  sharing: 'private',
  worksWith: [],
  ...over,
});
/** Somebody else's, which everyone has. */
export const from = (author: string | null, id: string, title: string, description: string, over: Partial<SkillItem> = {}): SkillItem =>
  own(id, title, description, { mine: false, author, sharing: 'shared', ...over });

const friday = own('friday-client-update', 'Friday client update', 'The week’s shipped work, in a short email.', {
  worksWith: [{ id: 'mail', name: 'Mail' }],
});
export const sharedByNoor = from(NOOR, 'ticket-triage', 'Ticket triage', 'Urgent tickets first, with a reply ready.', {
  worksWith: [{ id: 'help-desk', name: 'Help desk' }, { id: 'mail', name: 'Mail' }],
});

const notes = own('meeting-notes', 'Meeting notes', 'Decisions, owners and dates from a transcript.', { sharing: 'shared' });
const voice = from(DANA, 'brand-voice', 'Brand voice', 'Short sentences, plain words.');

const skills: SkillItem[] = [friday, notes, voice, sharedByNoor];

// As the server sends them: yours A to Z, then your team's.
export const manySkills: SkillItem[] = [
  own('bug-report', 'Bug report', 'What happened, what should have, and how to see it again.'),
  own('expense-summary', 'Expense summary', 'The month’s receipts, by project.'),
  friday,
  notes,
  own('quarterly-review', 'Quarterly review for the leadership team and the board', 'Pull the numbers from the finance sheet, compare them with last quarter and the same quarter last year, and write one page that says what changed, why it changed and what we’ll do about it next.'),
  own('weekly-plan', 'Weekly plan', 'What matters this week, and what can wait.'),
  voice,
  from('Alexandria Konstantinopoulos-Featherstonehaugh', 'contract-summary', 'Contract summary', 'Dates, money and anything unusual.'),
  from(null, 'help-page', 'Help page', 'One question, one short answer.'),
  from(NOOR, 'shift-handover', 'Shift handover', 'Open tickets, and who is waiting on us.'),
  sharedByNoor,
];

const list = (items: SkillItem[]): Answers => ({ 'GET /api/skills': { canTeach: true, skills: items } satisfies SkillsPageData });
/** As an admin gets it, who can stop sharing a colleague's too. */
export const one = (
  item: SkillItem,
  steps: string,
  files: BundleFile[] = [],
  share: SkillShare | null = { state: item.sharing, nameTaken: null },
): Answers => ({
  [`GET /api/skills/${item.id}`]: { ...item, canTeach: true, steps, files: files.map((f) => f.path), revision: 'sample', share } satisfies SkillPageData,
  [`GET /api/skills/${item.id}/files`]: { files },
});

export const skillsAnswers: Answers = {
  ...list(skills),
  ...one(
    friday,
    `1. Collect what shipped this week.
2. Pick the three things the client will notice.
3. Draft the email. Four lines, no exclamation marks.
4. Show it to me before sending.
`,
    [
      { path: 'last-friday.md', contents: 'Hi Mina,\n\nThe new booking page went live on Tuesday. Eleven people have used it so far.\n\nSam\n' },
      { path: 'clients.csv', contents: 'client,first name\nHarbor Dental,Mina\nNorthfield School,Tomas\n' },
    ],
  ),
  ...one(
    sharedByNoor,
    `# Before you start

Read the whole thread. **Never** reply to only the last message.

## Sort

- Outages come first, whoever wrote.
- Then anyone who has waited more than four hours.
- Then everyone else, oldest first.

| Waiting | Do |
| --- | --- |
| Under an hour | Leave it in the queue |
| Over four hours | Draft a reply now |

## Reply

Start with what we know, then when they’ll hear from us again:

\`\`\`
Thanks for flagging this. We can see the bookings that didn’t sync, and we’ll write again by 3 PM today.
\`\`\`
`,
  ),
};

/** The safety check has a warning about the save. */
export const warningAnswers: Answers = {
  ...skillsAnswers,
  'PUT /api/skills/friday-client-update': status(422, {
    error: 'Check this before you save. It seems to send a password or key somewhere.',
    code: 'unsafe',
  }),
};

export const firstDayAnswers = list([]);
export const manySkillsAnswers = list(manySkills);
