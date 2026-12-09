import type { Meta, StoryObj } from '@storybook/react-vite';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Inline } from '../layout/Inline.js';
import { Stack } from '../layout/Stack.js';
import { Button } from './Button.js';
import { Composer } from './Composer.js';
import { EmptyState } from './EmptyState.js';
import { Image } from './Image.js';
import { Markdown } from './Markdown.js';
import { Message } from './Message.js';
import { Thread } from './Thread.js';

const meta = {
  title: 'Components/Thread',
} satisfies Meta;

export default meta;
type Story = StoryObj;

// A thread fills the height its page gives it: here a fixed pane, a flex column, as the agent page's body is.
function Pane({ height, children }: { height: number; children: ReactNode }) {
  return <div style={{ display: 'flex', flexDirection: 'column', height }}>{children}</div>;
}

interface Turn {
  from: 'person' | 'agent';
  text: string;
  /** An agent turn's commit instant; '' while it still streams (no clock then). Defaults to a fixed one. */
  time?: string;
}

// A fixed instant in another year: the clock then reads the same whatever day the screenshot is taken.
const AT = '2025-10-23T19:13:00.000Z';

// An agent's reply is markdown, so its links are Tab stops inside the region, as a real conversation's are.
function Row({ turn, children }: { turn: Turn; children?: ReactNode }) {
  if (turn.from === 'person') return <Message from="person" text={turn.text} />;
  return (
    <Message from="agent" author="Quill" time={turn.time ?? AT}>
      <Markdown text={turn.text} />
      {children}
    </Message>
  );
}

const TURNS: Turn[] = [
  { from: 'person', text: 'Can you deploy the site tonight?' },
  { from: 'agent', text: 'Yes. I’ll run the checks first, then deploy at 9pm. The runbook is [here](https://example.com/runbook).' },
  { from: 'person', text: 'What do the checks cover?' },
  { from: 'agent', text: 'Three things:\n\n1. The build passes.\n2. Every page answers.\n3. The forms still send.' },
  { from: 'person', text: 'And if one fails?' },
  { from: 'agent', text: 'Then I stop, tell you which one, and leave the current site as it is.' },
  { from: 'person', text: 'Good. Who gets told when it’s live?' },
  { from: 'agent', text: 'You, and the #launch channel. I’ll post the [release notes](https://example.com/notes) there too.' },
  { from: 'person', text: 'Can you also check the contact form on a phone?' },
  { from: 'agent', text: 'I’ll open it at 390px wide and send a test message. If it lands in the inbox, it works.' },
  { from: 'person', text: 'Perfect, thanks.' },
  { from: 'agent', text: 'The checks passed and the site is live. Here’s how traffic looked in the hour after.' },
];

// A chart an agent made: a data: address, so the story needs no assets. Its height is known only once it has decoded,
// after the thread first pinned itself: the thread has to catch that growth too.
const CHART = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="240" viewBox="0 0 640 240">' +
    '<rect width="640" height="240" fill="#f4efe3"/>' +
    '<polyline points="20,200 120,170 220,180 320,120 420,90 520,60 620,40" fill="none" stroke="#2f5d50" stroke-width="6"/>' +
    '</svg>',
)}`;

const keyOf = (turns: Turn[]): string => turns.map((t) => t.text.length).join(':');

function Conversation({ turns, footer, chart = false }: { turns: Turn[]; footer?: ReactNode; chart?: boolean }) {
  return (
    <Thread
      label="Conversation with Quill"
      conversationKey="c1"
      contentKey={`${keyOf(turns)}#${chart ? 'chart' : ''}`}
      footer={footer}
    >
      {turns.map((turn, i) => (
        <Row key={i} turn={turn}>
          {chart && i === turns.length - 1 ? <Image src={CHART} alt="Visitors per minute, rising through the hour" size="fit" framed /> : null}
        </Row>
      ))}
    </Thread>
  );
}

/** A long conversation opens at its newest line, the chart at its end included. */
export const LongThread: Story = {
  render: () => (
    <Pane height={520}>
      <Conversation turns={TURNS} chart />
    </Pane>
  ),
};

const REPLY = [
  'Deploying now. ',
  'The build passed, ',
  'so I’m copying the new pages up. ',
  'All 48 pages answer. ',
  'The contact form sends from a desktop browser, ',
  'and from a phone at 390px. ',
  'I’ve posted the release notes to #launch. ',
  'Traffic is normal: ',
  'about 40 visitors a minute, ',
  'the same as before the deploy. ',
  'Nothing in the error log. ',
  'I’ll keep watching for the next hour ',
  'and tell you if anything changes. ',
  'That’s everything for tonight.',
];

// Each chunk is drawn as its own paragraph line of the one reply, so the reply grows taller as it streams.
const streamed = (n: number): string => REPLY.slice(0, n).join('\n\n');

/**
 * A reply that streams in: press "Stream a reply". At the end, the thread follows each chunk. Scroll up while it
 * streams and it stays where you are; scroll back down to the end and it follows again.
 */
function StreamingThread() {
  const [chunks, setChunks] = useState(1);
  const [running, setRunning] = useState(false);
  const done = chunks >= REPLY.length;
  useEffect(() => {
    if (!running || done) return;
    const timer = setInterval(() => setChunks((n) => Math.min(n + 1, REPLY.length)), 400);
    return () => clearInterval(timer);
  }, [running, done]);
  const turns: Turn[] = [...TURNS.slice(0, 10), { from: 'agent', text: streamed(chunks), time: done ? AT : '' }];
  return (
    <Conversation
      turns={turns}
      footer={
        <Inline gap="sm" align="center">
          <Button intent="secondary" size="sm" disabled={running || done} onClick={() => setRunning(true)}>
            {done ? 'Reply finished' : running ? 'Streaming…' : 'Stream a reply'}
          </Button>
        </Inline>
      }
    />
  );
}

export const Streaming: Story = {
  render: () => (
    <Pane height={520}>
      <StreamingThread />
    </Pane>
  ),
};

function WithComposer() {
  const [turns, setTurns] = useState<Turn[]>(TURNS.slice(0, 8));
  const [draft, setDraft] = useState('');
  return (
    <Conversation
      turns={turns}
      footer={
        <Composer
          label="Message Quill"
          hideLabel
          placeholder="Message Quill"
          value={draft}
          onChange={setDraft}
          onSend={() => {
            const text = draft.trim();
            if (text === '') return;
            setTurns((all) => [...all, { from: 'person', text }]);
            setDraft('');
          }}
        />
      }
    />
  );
}

/** The composer sits under the thread, in the same column, and never scrolls away. Sending follows your message down. */
export const WithFooter: Story = {
  render: () => (
    <Pane height={520}>
      <WithComposer />
    </Pane>
  ),
};

// The welcome orb's stand-in: a soft disc.
const ORB = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">' +
    '<circle cx="64" cy="64" r="56" fill="#dfe8e3"/><circle cx="52" cy="50" r="18" fill="#f7f4ec"/></svg>',
)}`;

function Welcome() {
  const [draft, setDraft] = useState('');
  return (
    <Thread
      label="Conversation with Quill"
      conversationKey="c1"
      contentKey="welcome"
      centered
      footer={
        <Composer
          label="Message Quill"
          hideLabel
          placeholder="Message Quill"
          value={draft}
          onChange={setDraft}
          onSend={() => setDraft('')}
          attach={{ accept: 'image/*,.pdf,.txt', multiple: true, onFiles: () => {} }}
          spacious
        />
      }
    >
      <Stack gap="md" align="center">
        <Image src={ORB} alt="" size="lg" />
        <EmptyState
          title="Nothing here yet"
          description="This is where you and Quill talk. Send something below — Quill picks it up from there."
        />
      </Stack>
    </Thread>
  );
}

/** A new conversation: the welcome and the composer, centred together. */
export const Centered: Story = {
  render: () => (
    <Pane height={560}>
      <Welcome />
    </Pane>
  ),
};

/**
 * The welcome on a phone, in a pane shorter than it: it starts at the top (nothing cut off above) and the whole column,
 * composer included, scrolls.
 */
export const CenteredPhone: Story = {
  tags: ['phone'],
  render: () => (
    <Pane height={400}>
      <Welcome />
    </Pane>
  ),
};
