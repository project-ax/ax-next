import type { Meta, StoryObj } from '@storybook/react-vite';
import { FileText, ListTodo, Sparkles } from 'lucide-react';
import { useId, useState } from 'react';
import { Stack } from '../layout/Stack.js';
import { Fieldset } from './Fieldset.js';
import { Text } from './Text.js';
import { ToggleGroup, type ToggleGroupItem } from './ToggleGroup.js';

const meta = {
  title: 'Components/ToggleGroup',
} satisfies Meta;

export default meta;
type Story = StoryObj;

type Panel = 'files' | 'tasks' | 'learned';

// One open side panel, or none: pressing the open one closes it.
export const Single: Story = {
  render: function Single() {
    const [value, setValue] = useState<Panel | null>('files');
    return (
      <ToggleGroup<Panel>
        type="single"
        label="Side panel"
        items={[
          { value: 'files', label: 'Files' },
          { value: 'tasks', label: 'Tasks' },
          { value: 'learned', label: 'Learned' },
        ]}
        value={value}
        onChange={setValue}
      />
    );
  },
};

type Verdict = 'allow' | 'ask' | 'never';

// A tool verdict: one is always chosen, and one the admin's ceiling forbids stays focusable with its reason.
export const SingleRequiredIcons: Story = {
  render: function SingleRequiredIcons() {
    const [value, setValue] = useState<Verdict | null>('ask');
    const items: ToggleGroupItem<Verdict>[] = [
      { value: 'allow', label: 'Always allow', icon: Sparkles, disabledReason: 'Your admin set this connector to Ask at most.' },
      { value: 'ask', label: 'Ask first', icon: ListTodo },
      { value: 'never', label: 'Never allow', icon: FileText },
    ];
    return <ToggleGroup type="single" required size="sm" label="Permission for Send email" items={items} value={value} onChange={setValue} />;
  },
};

type Day = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
const DAYS: ToggleGroupItem<Day>[] = [
  { value: 'mon', label: 'Mon' },
  { value: 'tue', label: 'Tue' },
  { value: 'wed', label: 'Wed' },
  { value: 'thu', label: 'Thu' },
  { value: 'fri', label: 'Fri' },
  { value: 'sat', label: 'Sat' },
  { value: 'sun', label: 'Sun' },
];

// Seven days, none picked yet: the caller's error rides on aria-invalid and aria-describedby. Wraps at phone width.
export const Multiple: Story = {
  tags: ['phone'],
  render: function Multiple() {
    const [value, setValue] = useState<Day[]>([]);
    const errorId = useId();
    const empty = value.length === 0;
    return (
      <Stack gap="xs">
        <ToggleGroup
          type="multiple"
          label="Active days"
          items={DAYS}
          value={value}
          onChange={setValue}
          invalid={empty}
          aria-describedby={empty ? errorId : undefined}
        />
        {empty ? (
          <Text id={errorId} role="meta">
            Pick at least one day.
          </Text>
        ) : null}
      </Stack>
    );
  },
};

// The unread dot is decoration: the label carries the news.
export const WithDot: Story = {
  render: function WithDot() {
    const [value, setValue] = useState<Panel | null>(null);
    return (
      <ToggleGroup<Panel>
        type="single"
        label="Side panel"
        items={[
          { value: 'files', label: 'Files', icon: FileText },
          { value: 'tasks', label: 'Tasks, new updates', icon: ListTodo, dot: true },
          { value: 'learned', label: 'Learned in this chat', icon: Sparkles },
        ]}
        value={value}
        onChange={setValue}
      />
    );
  },
};

// Inside a Fieldset: the legend names the group once, so the toggle group carries no name of its own.
export const InFieldset: Story = {
  render: function InFieldset() {
    const [value, setValue] = useState<Day[]>(['mon', 'tue']);
    return (
      <Fieldset legend="Active days" description="It only runs on the days you pick.">
        <ToggleGroup type="multiple" inFieldset items={DAYS} value={value} onChange={setValue} />
      </Fieldset>
    );
  },
};
