import type { Meta, StoryObj } from '@storybook/react-vite';
import { CalendarDays, CalendarPlus, Info } from 'lucide-react';
import { useState } from 'react';
import { Inline } from '../layout/Inline.js';
import { Stack } from '../layout/Stack.js';
import { Button } from './Button.js';
import { Form } from './Form.js';
import { IconButton } from './IconButton.js';
import { InsetBlock } from './InsetBlock.js';
import { Popover } from './Popover.js';
import { RadioGroup } from './RadioGroup.js';
import { StatusBadge } from './StatusBadge.js';
import { Text } from './Text.js';
import { TextField } from './TextField.js';

const meta = {
  title: 'Components/Popover',
} satisfies Meta;

export default meta;
type Story = StoryObj;

// Opens the popover: until then its trigger is the canvas's one button (the dialog is portalled out of the canvas). A
// story tagged `opens` is checked (axe, screenshot) once its dialog is up.
const openIt: NonNullable<Story['play']> = async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole('button'));
};

// What a connector says one of its tools does: their words, in a quote, between our two lines that say whose they are.
function TheirWords({ who, words }: { who: string; words: string }) {
  return (
    <Stack gap="sm">
      <Text role="meta">{who} describes this tool as:</Text>
      <Text visuallyHidden>This description was written by {who}, not by us, and we have not checked it.</Text>
      <InsetBlock>
        <Text wrap="lines">{words}</Text>
      </InsetBlock>
      <Text role="meta">Those are their words, not ours. We haven&apos;t checked them.</Text>
    </Stack>
  );
}

const LINEAR = 'Searches issues by title, label or assignee.\nReturns at most 50 issues, newest first.';

// Words in a sentence: the trigger is the words themselves, with a dotted underline.
const renderWords = () => (
  <Popover
    summary={
      <Text role="meta" inline>
        What Linear says it does
      </Text>
    }
  >
    <TheirWords who="Linear" words={LINEAR} />
  </Popover>
);

export const Closed: Story = { render: renderWords };

export const Open: Story = { tags: ['opens'], render: renderWords, play: openIt };

// A badge: its two words read as a fragment on their own, so the trigger takes our whole clause as its name.
export const Badge: Story = {
  tags: ['opens'],
  render: () => (
    <Popover
      summary={
        <StatusBadge tone="neutral" size="sm">
          Costs money
        </StatusBadge>
      }
      aria-label="Costs money — every use makes a paid request. Details."
    >
      <Text role="meta">
        Every time the agent does this, it makes a paid request on this AX deployment&apos;s account — so it costs money on
        each use, not just the first.
      </Text>
    </Popover>
  ),
  play: openIt,
};

// An icon in a row of controls: hidden words name it, so a connector's and a tool's names stay text, never a label.
export const Icon: Story = {
  tags: ['opens'],
  render: () => (
    <Popover
      summary={
        <>
          <Info size={16} aria-hidden="true" focusable="false" />
          <Text inline visuallyHidden>
            What Linear says Search issues does
          </Text>
        </>
      }
    >
      <TheirWords who="Linear" words={LINEAR} />
    </Popover>
  ),
  play: openIt,
};

// Phone width: a 60-character name with no break in it (the server's cap on a connector's name) in the trigger, and a
// 120-character run in the dialog. Both wrap (the package's, with no wrap of their own), nothing is cut, and the page
// never scrolls sideways. stories.spec.ts reopens it at 320px.
const LONG_WHO = 'QuarterlyFinanceExportConnector'.repeat(2).slice(0, 60);
const LONG_RUN = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9'.repeat(4).slice(0, 120);

export const LongToken: Story = {
  tags: ['phone', 'opens'],
  render: () => (
    <Popover
      summary={
        <Text role="meta" inline>
          What {LONG_WHO} says it does
        </Text>
      }
    >
      <Stack gap="sm">
        <Text role="meta">{LONG_WHO} describes this tool as:</Text>
        <Text>{LONG_RUN}</Text>
      </Stack>
    </Popover>
  ),
  play: openIt,
};

// The anchored form: the caller draws the trigger and owns `open`. Each story keeps `open` in state, as a caller does.

// A setting's small form under a secondary Button (TaskFinishDate's field). The label names the dialog in our words.
function FinishDate() {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('2026-11-14');
  return (
    <Popover
      trigger={
        <Button intent="secondary" size="sm" icon={CalendarDays}>
          Nov 14
        </Button>
      }
      open={open}
      onOpenChange={setOpen}
      label="Finish date"
    >
      <Form noValidate onSubmit={() => setOpen(false)}>
        <TextField label="Finish by" type="date" value={date} onChange={setDate} description="Juniper will tell you if the steps left won’t fit." />
        <Inline gap="md" wrap>
          <Button type="submit">Save</Button>
          <Button intent="quiet" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </Inline>
      </Form>
    </Popover>
  );
}

export const Anchored: Story = { tags: ['opens'], render: () => <FinishDate />, play: openIt };

// One radio per agent (TaskForm's agent chip): a long list scrolls inside the popover's height cap, and never pushes
// past the viewport.
const AGENTS = Array.from({ length: 30 }, (_, i) => ({ value: `a${i}`, label: `Agent ${i + 1}` }));

function AgentPicker() {
  const [open, setOpen] = useState(false);
  const [agent, setAgent] = useState('a0');
  return (
    <Popover
      trigger={
        <Button intent="secondary" size="sm">
          {AGENTS.find((a) => a.value === agent)?.label ?? 'Agent'}
        </Button>
      }
      open={open}
      onOpenChange={setOpen}
      label="Agent"
    >
      <Stack>
        <RadioGroup label="Agent" hideLabel value={agent} onChange={setAgent} options={AGENTS} />
        <Inline justify="end">
          <Button intent="quiet" size="sm" onClick={() => setOpen(false)}>
            Done
          </Button>
        </Inline>
      </Stack>
    </Popover>
  );
}

export const AnchoredLongList: Story = { tags: ['opens'], render: () => <AgentPicker />, play: openIt };

// An icon-only trigger (TaskFinishDate's "Add a finish date").
function AddFinishDate() {
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState('');
  return (
    <Popover
      trigger={<IconButton icon={CalendarPlus} label="Add a finish date" intent="quiet" size="sm" />}
      open={open}
      onOpenChange={setOpen}
      label="Finish date"
    >
      <Form noValidate onSubmit={() => setOpen(false)}>
        <TextField label="Finish by" type="date" value={date} onChange={setDate} />
        <Inline gap="md" wrap>
          <Button type="submit">Save</Button>
          <Button intent="quiet" onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </Inline>
      </Form>
    </Popover>
  );
}

export const AnchoredIconTrigger: Story = { tags: ['opens'], render: () => <AddFinishDate />, play: openIt };
