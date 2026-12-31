import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ReactNode } from 'react';
import { Stack } from '../layout/Stack.js';
import { FileTile } from './FileTile.js';
import { Markdown } from './Markdown.js';
import { Message } from './Message.js';
import { Notice } from './Notice.js';
import { Text } from './Text.js';

const meta = {
  title: 'Components/Message',
} satisfies Meta;

export default meta;
type Story = StoryObj;

// Turns sit in a thread's column with its rhythm between them (Thread's content column is a gap-xl stack).
function Column({ children }: { children: ReactNode }) {
  return <Stack gap="xl">{children}</Stack>;
}

// A fixed instant in another year: the clock then reads the same whatever day the screenshot is taken.
const AT = '2025-10-23T19:13:00.000Z';

export const Person: Story = {
  render: () => (
    <Column>
      <Message from="person" text="Can you deploy the site tonight?" />
      <Message from="person" text={'Three things before you do:\n\n1. run the checks\n2. tell Ana\n   (she is on call)\n3. **not** before 9pm <b>please</b>'} />
    </Column>
  ),
};

export const PersonWithAttachments: Story = {
  render: () => (
    <Column>
      <Message
        from="person"
        text="Here are the notes from Tuesday and the budget."
        attachments={[
          <FileTile key="notes" variant="chip" name="tuesday-notes.txt" kind="text/plain" size={2_310} />,
          <FileTile key="budget" variant="chip" name="budget-2026-final-really-final.xlsx" size={48_213} />,
        ]}
      />
      {/* A file with no words: no empty bubble under it. */}
      <Message from="person" text="" attachments={<FileTile variant="chip" name="photo.png" kind="image/png" />} />
    </Column>
  ),
};

// Phone width: a run with no break opportunity (an id, a URL with a query string) wraps inside the bubble.
export const LongWordPhone: Story = {
  tags: ['phone'],
  render: () => (
    <Column>
      <Message
        from="person"
        text={`Why did agt_RM7T7ZuHsdu32Lu5wAn2FQ_${'x'.repeat(60)} fail? https://ax.example.com/workspace/agents/agt_RM7T7ZuHsdu32Lu5wAn2FQ?tab=activity&find=deploy`}
      />
      <Message from="agent" author="Quill" time={AT}>
        <Markdown text="It ran out of time on the second check. I’ll retry it with a longer limit." />
      </Message>
    </Column>
  ),
};

// Right-to-left words read right to left inside the bubble (dir="auto"), and a mixed line keeps its order.
export const RightToLeft: Story = {
  render: () => (
    <Column>
      <Message from="person" text="هل يمكنك نشر الموقع الليلة؟" />
      <Message from="person" text="שלום, can you check the deploy log?" />
    </Column>
  ),
};

export const AgentWithClock: Story = {
  render: () => (
    <Column>
      <Message from="person" text="What do the checks cover?" />
      <Message from="agent" author="Quill" time={AT}>
        <Markdown text={'Three things:\n\n1. The build passes.\n2. Every page answers.\n3. The forms still send.\n\nThe runbook is [here](https://example.com/runbook).'} />
        <FileTile variant="chip" name="checks.md" kind="text/markdown" size={1_204} />
      </Message>
      {/* A turn that failed: the words are the app's, so nobody is said to speak them. It keeps its clock: when it failed is
          what makes it history. */}
      <Message from="agent" author={null} time={AT}>
        <Notice tone="danger" announce={false}>
          That reply didn’t finish. Send your message again to retry.
        </Notice>
      </Message>
    </Column>
  ),
};

// Still streaming: no committed instant yet, so no clock row under it.
export const AgentStreaming: Story = {
  render: () => (
    <Column>
      <Message from="person" text="And if one fails?" />
      <Message from="agent" author="Quill" time="">
        <Markdown text="Then I stop, tell you which one, and" />
        <Text role="caption">Still working…</Text>
      </Message>
    </Column>
  ),
};
