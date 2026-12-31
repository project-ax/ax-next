import type { AgentDetail, DecisionsPage, UserFilesAnswer } from '@/lib/workspace-api';
import { shapeSteps } from '@/lib/workspace-steps';
import type { FactMemoryPage } from '@/lib/workspace-types';
import type { Answers, SampleRequest } from '../lib/answers';
import { ago } from '../lib/clock';
import { JUNIPER, quietAgent } from './base';
import { decision } from './workspace';

const steps = shapeSteps([
  { id: 'call-read', name: 'Read', detail: 'launch/customers.csv', intent: 'Checking who asked for updates', status: 'done' },
  { id: 'call-count', name: 'Bash', detail: 'sort customers.csv | uniq -d | wc -l', intent: 'Looking for duplicates', status: 'done' },
  { id: 'call-write', name: 'Write', detail: 'launch/email-draft.md', intent: 'Saving the draft', status: 'done' },
])!;

const reply = `The list is clean and the draft is ready. Three things changed since Friday:

- **The price is out.** It isn't final, so I left it for the follow-up.
- The first line now says what's new instead of thanking people.
- The link goes straight to the scheduling page.

Here is who it goes to:

| Group | People | Last heard from us |
| --- | ---: | --- |
| Asked for updates | 214 | 3 weeks ago |
| Trial, not signed up | 61 | 2 months ago |
| Opted out | 9 | Not included |

I found duplicates with this, in case you want to run it again:

\`\`\`bash
sort customers.csv | uniq -d | wc -l
\`\`\`

I'd send it to the first group today and hold the second until the price is settled.`;

const conversation: AgentDetail = {
  ...quietAgent(JUNIPER),
  conversationId: 'chat-launch',
  thread: [
    {
      kind: 'user',
      id: 'turn-1',
      text: 'Can you check the customer list for duplicates and finish the launch email? My notes are attached.',
      attachments: [
        {
          attachmentId: 'attachment-notes',
          displayName: 'Launch notes from the Tuesday review with everyone’s comments.pdf',
          mediaType: 'application/pdf',
          sizeBytes: 184_320,
        },
      ],
    },
    {
      kind: 'steps',
      id: 'turn-2',
      text: 'I’ll check the list first, then finish the draft.',
      at: ago(21),
      stepsLabel: steps.label,
      steps: steps.steps,
    },
    { kind: 'agent', id: 'turn-3', text: reply, at: ago(19) },
    { kind: 'user', id: 'turn-4', text: 'Looks good. Send it to the first group.' },
    { kind: 'approval', id: 'turn-5', decisionId: decision.id },
  ],
};

/** The live memory stream, open and quiet. */
const quietMemory = (): Response =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"memoryStatus":{"extraction":"ok","conversation":"idle"}}\n\n'),
        );
      },
    }),
    { headers: { 'content-type': 'text/event-stream' } },
  );

const decisions: DecisionsPage = { decisions: [{ ...decision, attendance: 'attended' }] };

export const conversationAnswers: Answers = {
  [`GET /api/workspace/agents/${JUNIPER}`]: conversation,
  'GET /api/workspace/decisions': decisions,
  [`GET /api/workspace/agents/${JUNIPER}/conversations/:conversationId/decisions`]: decisions,
  'GET /api/chat/conversations/:conversationId/memory-events': quietMemory,
  [`POST /api/workspace/agents/${JUNIPER}/memory/recall`]: { statements: [], degraded: [] } satisfies FactMemoryPage,
};

/** The same chat, after memory has picked up a few things from it. */
export const learnedAnswers: Answers = {
  ...conversationAnswers,
  [`POST /api/workspace/agents/${JUNIPER}/memory/recall`]: {
    statements: [
      { id: 'memory-price', about: 'Scheduling page', relation: 'price', value: 'not final yet', when: ago(18), sourceTurnId: 'turn-3' },
      { id: 'memory-notes', about: 'Launch email', relation: 'follows', value: 'the notes from the Tuesday review, with everyone’s comments', when: ago(20), sourceTurnId: 'turn-1' },
      { id: 'memory-first', about: 'Launch email', relation: 'goes_first_to', value: 'people who asked for updates', when: ago(18), sourceTurnId: 'turn-3' },
    ],
    degraded: [],
  } satisfies FactMemoryPage,
};

export const emptyChatAnswers: Answers = {
  [`GET /api/workspace/agents/${JUNIPER}`]: { ...quietAgent(JUNIPER), past: [], latest: null } satisfies AgentDetail,
};

const folder = (path: string, entries: Array<[name: string, kind: 'file' | 'dir']>): UserFilesAnswer => ({
  kind: 'dir',
  path,
  name: path.split('/').at(-1)!,
  entries: entries.map(([name, kind]) => ({ path: path === '' ? name : `${path}/${name}`, name, kind })),
  truncated: false,
});

export const filesAnswers: Answers = {
  [`GET /api/workspace/agents/${JUNIPER}/user-files`]: folder('', [
    ['invoices', 'dir'],
    ['launch', 'dir'],
    ['customers.csv', 'file'],
    ['email-draft.md', 'file'],
    ['Everything we agreed at the offsite, with owners and dates for each item.md', 'file'],
    ['weekly-numbers.xlsx', 'file'],
  ]),
  [`GET /api/workspace/agents/${JUNIPER}/user-files/email-draft.md`]: {
    kind: 'file',
    path: 'email-draft.md',
    name: 'email-draft.md',
    body: `Hi all,

The scheduling page opens on Thursday. Three things to know:

- It shows free times in your own time zone.
- You can move a booking up to an hour before it starts.
- The old form stays up until the end of the month.`,
    clipped: null,
  } satisfies UserFilesAnswer,
};

export const noFilesAnswers: Answers = {
  [`GET /api/workspace/agents/${JUNIPER}/user-files`]: ({ url }: SampleRequest) =>
    folder(url.pathname.split('/user-files/')[1] ?? '', []),
};
