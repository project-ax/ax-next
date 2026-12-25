import type { CompanySkill, CompanySkillItem } from '@ax/skills';
// What the server writes a manifest with.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { editSkillManifest } from '@ax/skills/manifest';
import { status, type Answers } from '../lib/answers';
import { ago, DAY } from '../lib/clock';
import { connectors } from './admin';
import { hostile as hostileOffer, long as longOffer } from './skill-offers';

const ID = 'ticket-triage';

function skill({ title = 'Ticket triage', ...more }: Partial<CompanySkill> = {}): CompanySkill {
  const { description = 'Sort new support tickets by urgency and suggest a first reply.', connectors: ids = ['help-desk'] } = more;
  return {
    id: ID,
    title,
    description,
    version: 0,
    connectors: ids,
    defaultAttached: false,
    updatedAt: ago(6 * DAY),
    scope: 'global',
    author: null,
    revision: 'one',
    manifestYaml: editSkillManifest('{}\n', { name: ID, title, description, connectors: ids }),
    bodyMd: [
      '1. Read the whole thread, not only the last message.',
      '2. Put outages first, whoever wrote.',
      '3. Then anyone who has waited more than four hours.',
      '4. Draft a first reply. Never send it yourself.',
      '',
    ].join('\n'),
    files: [
      { path: 'first-reply.md', contents: 'Thanks for flagging this. We’re looking into it, and we’ll write again by 3 PM today.\n' },
      { path: 'tone.md', contents: 'Short. Kind.\n' },
    ],
    ...more,
  };
}

const item = (id: string, title: string, description: string, more: Partial<CompanySkillItem> = {}): CompanySkillItem => ({
  id, title, description, author: null, ...more,
});
/** One nobody shared, one of the admin's own, a colleague's and that of someone who has left. */
export const companySkills: Answers = {
  'GET /admin/skills': {
    skills: [
      item('brand-voice', 'Brand voice', 'Write in our voice: short sentences, plain words, no exclamation marks.'),
      item('expense-check', 'Expense check', 'Check a receipt against the travel policy before it is filed.', { author: 'Sam Rivera', keptBy: 'you' }),
      item(
        'quarterly-business-review-slides-and-talking-points',
        'Quarterly business review: slides and talking points for all',
        'Build the quarterly review from the shared numbers: one slide per team, a page of talking points, and a list of the questions people are likely to ask.',
        { keptBy: 'nobody' },
      ),
      item(ID, 'Ticket triage', 'Sort new support tickets by urgency and suggest a first reply.', { author: 'Dana Kim', keptBy: 'author' }),
    ],
  },
};
/** Someone took their admin rights away meanwhile. */
export const cantDelete: Answers = { ...companySkills, 'DELETE /admin/skills/brand-voice': status(403, { error: 'forbidden' }) };
export const noCompanySkills: Answers = { 'GET /admin/skills': { skills: [] } };

const at = `/admin/skills/${ID}`;
const base: Answers = { ...companySkills, 'GET /settings/connectors': { connectors } };
const refused = (code: number, why: string, error: string) => status(code, { error, code: why });

/** The editor of "Ticket triage". */
export const editing = (more: Partial<CompanySkill> = {}): Answers => ({ ...base, [`GET ${at}`]: skill(more) });
export const danas = editing({ author: 'Dana Kim', keptBy: 'author', authorHasOwn: true });
/** From before sites were a connector's. The server can't tell which connectors it names either. */
export const unreadable = editing({
  manifestYaml: `name: ${ID}\n# Ask Dana before you change this.\ndescription: Sort new support tickets by urgency and suggest a first reply.\nallowedHosts:\n  - help.example.com\nconnectors:\n  - help-desk\n`,
  connectors: [],
});
export const longTitle = longOffer.title;
export const long = editing({ title: longOffer.title, description: longOffer.description, bodyMd: longOffer.steps });

const CHANGED = refused(409, 'changed', 'This skill changed after you opened it. Copy what you wrote, then open it again.');
/** Somebody else has saved each of these, one after the other. An empty place is where it was gone. */
function meanwhile(first: Partial<CompanySkill>, ...then: (Partial<CompanySkill> | null)[]): Answers {
  let now: CompanySkill | null = skill(first);
  return {
    ...base,
    [`GET ${at}`]: () => now ?? status(404, { error: 'not-found' }),
    [`PUT ${at}`]: () => {
      const next = then.shift();
      now = next === undefined || next === null ? null : skill(next);
      return now === null ? status(404, { error: 'not-found' }) : CHANGED;
    },
  };
}

const danasVersion: Partial<CompanySkill> & { title: string } = {
  revision: 'two',
  title: 'Ticket triage and first reply',
  description: 'Sort new support tickets, and write a first reply to the urgent ones.',
  connectors: ['help-desk', 'team-calendar'],
  bodyMd: '1. Read the whole thread.\n2. Put outages first.\n3. Look up who is on call.\n4. Draft a first reply.\n',
  files: [
    { path: 'on-call.md', contents: 'The one on call is in the team calendar.\n' },
    { path: 'tone.md', contents: 'Short. Kind. Say what we know, and when we’ll write again.\n' },
  ],
};
export const danasTitle = danasVersion.title;
export const changedMeanwhile = meanwhile({}, danasVersion);
export const changedTwice = meanwhile({}, danasVersion, { ...danasVersion, revision: 'three', bodyMd: `${danasVersion.bodyMd}5. Write down what you did.\n` });
/** What the page has no field for is different too. */
export const changedInTheRawText = meanwhile({}, {
  ...danasVersion,
  manifestYaml: `name: ${ID}\ntitle: Ticket triage and first reply\ndescription: Sort new support tickets, and write a first reply to the urgent ones.\nlicense: MIT\nconnectors:\n  - help-desk\n  - team-calendar\n`,
});
export const goneMeanwhile = meanwhile({}, null);
/** Somebody who means harm got theirs in first. */
export const hostileTitle = hostileOffer.title;
export const hostileMeanwhile = meanwhile({}, {
  revision: 'two', title: hostileOffer.title, description: hostileOffer.description, bodyMd: hostileOffer.steps, files: hostileOffer.contents, connectors: [],
});

/** Every save is answered with this. */
const saveSays = (answer: unknown): Answers => ({ ...editing(), [`PUT ${at}`]: answer as object, 'POST /admin/skills': answer as object });
const TAKEN = refused(409, 'title-taken', 'The company already has a skill called “Ticket triage”.');
export const nameTaken = saveSays(TAKEN);
/** The first Add worked, and its answer never came. */
export function answerLost(): Answers {
  const answers = [status(504), TAKEN];
  return { ...editing(), 'POST /admin/skills': () => answers.shift() ?? TAKEN };
}
export const warned = saveSays(refused(422, 'unsafe', 'Check this before you save. It seems to send a password or key somewhere.'));
export const unchecked = saveSays(refused(422, 'unchecked', 'We couldn’t check this one. Read it closely before you save it.'));
export const tooBig = saveSays(status(413, { error: 'body-too-large' }));
export const noAdmin = saveSays(status(403, { error: 'forbidden' }));
export const failed = saveSays(status(500));

export const notFound: Answers = { ...base, [`GET ${at}`]: status(404, { error: 'not-found' }) };
export const couldntOpen: Answers = { ...base, [`GET ${at}`]: status(500) };
