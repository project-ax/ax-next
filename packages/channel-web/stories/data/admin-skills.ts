import type { CompanySkill, CompanySkillItem } from '@ax/skills';
// What the server writes a manifest with.
// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { editSkillManifest } from '@ax/skills/manifest';
import { status, type Answers } from '../lib/answers';
import { ago, DAY } from '../lib/clock';
import { connectors } from './admin';
import { long as longOffer } from './skill-offers';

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
/** Somebody else has saved this version by the time they press Save, or has deleted it. */
function meanwhile(theirs: Partial<CompanySkill> | null): Answers {
  let now: CompanySkill | null = skill();
  const gone = status(404, { error: 'not-found' });
  return {
    ...base,
    [`GET ${at}`]: () => now ?? gone,
    [`PUT ${at}`]: () => {
      now = theirs === null ? null : skill(theirs);
      return now === null ? gone : CHANGED;
    },
  };
}
export const changedMeanwhile = meanwhile({ revision: 'two', title: 'Ticket triage and first reply' });
export const goneMeanwhile = meanwhile(null);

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
