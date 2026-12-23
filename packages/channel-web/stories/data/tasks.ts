import type { TaskDetail, TaskRow, TasksResponse } from '@/lib/workspace-types';
import type { Answers } from '../lib/answers';
import { ago, DAY, HOUR } from '../lib/clock';
import { FERN, HAZEL, JUNIPER } from './base';

export const LAUNCH_TASK = 'task-launch';

const day = (minutesAgo: number): string => ago(minutesAgo).slice(0, 10);

const row: Omit<TaskRow, 'routineId' | 'name'> = {
  agentId: JUNIPER,
  agentName: 'Juniper',
  enabled: true,
  kind: 'stay-on-top',
  steps: null,
  finishBy: null,
  task: null,
  noRecentUpdate: null,
  doneAt: null,
  canMarkDone: true,
};

const tasks: TaskRow[] = [
  {
    ...row,
    agentId: FERN,
    agentName: 'Fern',
    routineId: 'task-invoices',
    name: 'Chase overdue invoices',
    task: {
      status: 'needs-you',
      update: 'Two invoices are more than 60 days late.',
      ask: 'Should I offer the Lakeside account a payment plan, or call them first?',
      reading: { label: 'Overdue invoices', value: 7 },
      doneClaimed: false,
      reportedAt: ago(40),
    },
  },
  {
    ...row,
    routineId: LAUNCH_TASK,
    name: 'Launch the new scheduling page',
    kind: 'get-done',
    steps: { done: 3, total: 5 },
    finishBy: { date: day(-3 * DAY), daysLeft: 3 },
    task: {
      status: 'on-track',
      update: 'The email is written. The help page is next.',
      ask: null,
      reading: null,
      doneClaimed: false,
      reportedAt: ago(2 * HOUR),
    },
  },
  {
    ...row,
    routineId: 'task-inbox',
    name: 'Watch the support inbox and tell me when a customer has waited more than four hours for an answer',
    task: {
      status: 'on-track',
      update: 'Nobody has waited longer than 90 minutes today.',
      ask: null,
      reading: { label: 'Longest wait in minutes', value: 90 },
      doneClaimed: false,
      reportedAt: ago(25),
    },
  },
  {
    ...row,
    agentId: HAZEL,
    agentName: 'Hazel',
    routineId: 'task-digest',
    name: 'Monday numbers',
    kind: 'repeat',
    canMarkDone: false,
    repeat: {
      lastRunAt: ago(DAY),
      status: 'ok',
      error: null,
      warning: null,
      active: 0,
      waiting: 0,
      sharedThread: false,
      appUpdates: false,
    },
  },
  {
    ...row,
    routineId: 'task-reviews',
    name: 'Keep an eye on new reviews',
    enabled: false,
    task: {
      status: 'on-track',
      update: 'Four new reviews, all good.',
      ask: null,
      reading: null,
      doneClaimed: false,
      reportedAt: ago(6 * DAY),
    },
  },
  {
    ...row,
    agentId: FERN,
    agentName: 'Fern',
    routineId: 'task-offsite',
    name: 'Book the offsite venue',
    kind: 'get-done',
    steps: { done: 4, total: 4 },
    doneAt: ago(2 * DAY),
    canMarkDone: false,
  },
];

export const tasksAnswers: Answers = {
  'GET /api/workspace/tasks': { tasks, unavailableAgents: [] } satisfies TasksResponse,
};

const launch: TaskDetail = {
  agentName: 'Juniper',
  name: 'Launch the new scheduling page',
  kind: 'get-done',
  enabled: true,
  revision: 'revision-7',
  permissions: { fire: true, stop: true, edit: true },
  schedule: 'every day at 9:00 AM (America/New_York)',
  nextCheckAt: ago(-4 * HOUR),
  brief: {
    promptBody:
      'Get the new scheduling page ready for customers. Work through the steps in order, and check with me before anything goes out.',
    goodWhen: 'The page is live, the email has gone out and the help page answers the five most common questions.',
  },
  task: {
    status: 'on-track',
    update: 'The email is written and the list is checked. The help page is next, and I expect to finish it tomorrow.',
    ask: null,
    agentNotes: 'Sam wants the price left out until it is final.',
    reading: null,
    doneClaimed: false,
    reportedAt: ago(2 * HOUR),
  },
  steps: [
    { id: 'step-list', text: 'Collect everyone who asked for updates', done: true, byAgent: true },
    { id: 'step-duplicates', text: 'Check the list for duplicates', done: true, byAgent: true },
    { id: 'step-email', text: 'Write the launch email', done: true, byAgent: true },
    {
      id: 'step-help',
      text: 'Update the help page with answers to the five questions customers asked most during the trial',
      done: false,
      byAgent: false,
    },
    { id: 'step-send', text: 'Send the email', done: false, byAgent: true },
  ],
  finishBy: { date: day(-3 * DAY), daysLeft: 3 },
  noRecentUpdate: null,
  doneAt: null,
  updates: [
    {
      firedAt: ago(2 * HOUR),
      status: 'ok',
      error: null,
      report: {
        status: 'on-track',
        update: 'The email is written and the list is checked. The help page is next, and I expect to finish it tomorrow.',
        reading: null,
      },
      conversationId: 'checkin-3',
    },
    {
      firedAt: ago(DAY),
      status: 'ok',
      error: null,
      report: { status: 'needs-you', update: 'The draft mentions a price that isn’t final yet.', reading: null },
      conversationId: 'checkin-2',
    },
    {
      firedAt: ago(2 * DAY),
      status: 'ok',
      error: null,
      report: { status: 'on-track', update: 'I have the list: 214 people asked for updates.', reading: null },
      conversationId: 'checkin-1',
    },
  ],
  replies: [{ sentAt: ago(DAY - HOUR), text: 'Leave the price out. We can send it in a follow-up.', byYou: true }],
};

export const launchTaskAnswers: Answers = {
  ...tasksAnswers,
  [`GET /api/workspace/tasks/${JUNIPER}/${LAUNCH_TASK}`]: launch,
};
