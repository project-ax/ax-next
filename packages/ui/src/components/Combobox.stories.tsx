import type { Meta, StoryObj } from '@storybook/react-vite';
import { useState } from 'react';
import { Stack } from '../layout/Stack.js';
import { AppShell, NavTrigger } from './AppShell.js';
import { Button } from './Button.js';
import { Combobox } from './Combobox.js';
import type { ComboboxGroup, ComboboxOption, ComboboxProps } from './Combobox.js';
import { Sidebar } from './Sidebar.js';
import { Text } from './Text.js';

const noop = () => {};

const MODELS: readonly ComboboxGroup[] = [
  {
    label: 'Anthropic',
    options: [
      { value: 'anthropic/claude-sonnet', label: 'Claude Sonnet' },
      { value: 'anthropic/claude-opus', label: 'Claude Opus' },
      { value: 'anthropic/claude-haiku', label: 'Claude Haiku' },
    ],
  },
  {
    label: 'OpenRouter',
    options: [
      { value: 'openrouter/shared', label: 'Shared model', description: 'OpenRouter' },
      { value: 'openrouter/llama', label: 'Llama 4' },
    ],
  },
];

const base: ComboboxProps = {
  label: 'Model',
  value: 'anthropic/claude-opus',
  onChange: noop,
  placeholder: '— Select a model —',
  searchLabel: 'Search or pick a model',
  emptyText: 'No model matches.',
  options: MODELS,
};

// The story holds the value, as a caller does, so a pick shows on the trigger. stories.spec.ts runs at 800px wide; a
// form column is 480px.
function Controlled(props: ComboboxProps) {
  const [value, setValue] = useState(props.value);
  return (
    <div style={{ maxWidth: 480 }}>
      <Combobox {...props} value={value} onChange={setValue} />
    </div>
  );
}

const meta = {
  title: 'Components/Combobox',
  component: Combobox,
  render: (args) => <Controlled {...args} />,
  args: base,
} satisfies Meta<typeof Combobox>;

export default meta;
type Story = StoryObj<typeof meta>;

// Opens the popover (the search box is portalled out of the canvas, so the trigger is the canvas's one combobox). A
// story tagged `opens` is checked (axe, screenshot) once its listbox is up.
const openIt: NonNullable<Story['play']> = async ({ canvas, userEvent }) => {
  await userEvent.click(canvas.getByRole('combobox'));
};

export const Closed: Story = { args: { description: 'Used for new chats.' } };
export const Placeholder: Story = { args: { value: null } };
// #401: an agent on a model that's no longer offered shows that model, never another option.
export const ValueNotInOptions: Story = { args: { value: 'anthropic/claude-2.1' } };
export const WithError: Story = { args: { value: null, error: 'Pick a model for this agent.' } };
export const Disabled: Story = { args: { disabled: true } };

// Grouped by provider, the current choice checked and highlighted.
export const OpenWithGroups: Story = { tags: ['opens'], play: openIt };

// SkillForm's connector picker: an action picker (value stays null) that offers the typed text when nothing matches.
const CONNECTORS: readonly ComboboxOption[] = [
  { value: 'github', label: 'github' },
  { value: 'linear', label: 'linear' },
];
export const Custom: Story = {
  tags: ['opens'],
  args: {
    label: 'Connectors',
    value: null,
    placeholder: 'Add connector',
    searchLabel: 'Search or type a connector id',
    emptyText: 'No connectors found.',
    options: CONNECTORS,
    custom: (q) => `Add “${q}”`,
  },
  play: async (context) => {
    await openIt(context);
    await context.userEvent.keyboard('my-thing');
  },
};

// PeoplePicker: the fixed choices stay, the people search is remote and says what it's doing.
const FIXED: readonly ComboboxOption[] = [
  { value: 'fixed:me', label: 'Just me', description: 'Only you can use this agent.' },
  { value: 'fixed:everyone', label: 'Everyone', description: 'Everyone in your organization.' },
];
export const RemoteSearchWithNotice: Story = {
  tags: ['opens'],
  args: {
    label: 'Who can use this agent',
    value: null,
    placeholder: 'Add people',
    searchLabel: 'Search people by name or email',
    emptyText: 'No one matches.',
    options: FIXED,
    onQueryChange: noop,
    notice: 'Searching…',
    searchMaxLength: 64,
  },
  play: openIt,
};

// The list is full: the search box is off and the fixed choices can still be picked.
export const SearchDisabled: Story = {
  tags: ['opens'],
  args: { ...RemoteSearchWithNotice.args, notice: undefined, searchDisabled: true },
  play: openIt,
};

// Remote search with nothing to show and nothing pending: the empty text.
export const Empty: Story = {
  tags: ['opens'],
  args: { value: null, options: [], onQueryChange: noop, searchLabel: 'Search models' },
  play: openIt,
};

// Review Focus 4 at phone width: a 200-character name with no spaces, a right-to-left override and markup each show as
// isolated text and wrap inside the popover; nothing scrolls sideways.
const HOSTILE: readonly ComboboxGroup[] = [
  {
    label: '\u202Egnp.exe',
    options: [
      { value: 'long', label: `An agent named ${'x'.repeat(200)}`, description: 'y'.repeat(120) },
      { value: 'rlo', label: '\u202Eevil.exe', description: 'Shared by \u202Enimda' },
    ],
  },
  { label: '<img src=x onerror=alert(1)>', options: [{ value: 'img', label: '<img src=x onerror=alert(1)>' }] },
];
export const LongLabels: Story = {
  tags: ['phone', 'opens'],
  args: { options: HOSTILE, value: 'long', label: 'Model' },
  play: openIt,
};

const AGENTS: readonly ComboboxOption[] = Array.from({ length: 40 }, (_, i) => {
  const name = `Agent ${String(i + 1).padStart(2, '0')}`;
  return { value: name, label: name };
});

// The phone navigation drawer (a modal Dialog) holding a long Combobox. Combobox is never modal, so its content brings
// its own scroll lock: without it the drawer's lock swallows the wheel and touch over the list. Picking closes the popover
// and the drawer, and the page must stay clickable after. The screenshot is the closed page; stories.spec.ts opens both.
function DrawerWithCombobox() {
  const [navOpen, setNavOpen] = useState(false);
  const [agent, setAgent] = useState<string | null>(null);
  const [hellos, setHellos] = useState(0);
  const sidebar = (
    <Sidebar label="Workspace" header={<Text role="body-strong">Acme</Text>} collapsed={false} onCollapsedChange={noop}>
      <Combobox
        label="Agent"
        value={agent}
        onChange={(name) => {
          setAgent(name);
          setNavOpen(false);
        }}
        placeholder="Pick an agent"
        searchLabel="Search agents"
        emptyText="No agent matches."
        options={AGENTS}
      />
    </Sidebar>
  );
  return (
    <AppShell sidebar={sidebar} compact navOpen={navOpen} onNavOpenChange={setNavOpen} navLabel="Navigation">
      <Stack gap="sm">
        <NavTrigger label="Open navigation" />
        <Text>{`Chosen: ${agent ?? 'nobody yet'}`}</Text>
        <Button onClick={() => setHellos((n) => n + 1)}>Say hi</Button>
        <Text>{`Said hi ${hellos} times`}</Text>
      </Stack>
    </AppShell>
  );
}

export const InsideDialog: Story = {
  tags: ['phone'],
  parameters: { layout: 'fullscreen' },
  render: () => <DrawerWithCombobox />,
};
