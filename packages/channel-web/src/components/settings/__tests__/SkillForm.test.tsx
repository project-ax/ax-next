import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { SkillForm } from '../SkillForm';
import type { SkillDetail } from '@ax/skills';

// Mock the wire clients.
vi.mock('@/lib/skills', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/skills')>()),
  getSkill: vi.fn(),
  addSkill: vi.fn(),
  updateSkill: vi.fn(),
}));
// The connectors multi-select pulls owned-connector suggestions. Default to a
// small fixed set; individual tests override as needed.
vi.mock('@/lib/connectors', () => ({
  listConnectors: vi.fn(),
}));

import { HttpError } from '@/lib/http';
import { addSkill, CompanySkillRefused, getSkill, updateSkill } from '@/lib/skills';
import { listConnectors } from '@/lib/connectors';

const mockGetSkill = vi.mocked(getSkill);
const mockAddSkill = vi.mocked(addSkill);
const mockUpdateSkill = vi.mocked(updateSkill);
const mockListConnectors = vi.mocked(listConnectors);

const DETAIL: SkillDetail = {
  id: 'github-api',
  description: 'Interacts with the GitHub REST API.',
  version: 1,
  scope: 'global',
  connectors: ['github'],
  defaultAttached: false,
  updatedAt: '2026-05-18T10:00:00.000Z',
  bodyMd: '# GitHub API\n\nUsage details here.\n',
  manifestYaml: [
    'name: github-api',
    'description: Interacts with the GitHub REST API.',
    'version: 1',
    'connectors:',
    '  - github',
  ].join('\n'),
  files: [],
  revision: 'r1',
};

beforeEach(() => {
  vi.resetAllMocks();
  mockAddSkill.mockResolvedValue(undefined);
  mockUpdateSkill.mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // A connector summary only needs `id` for the suggestions; cast through unknown
  // so the test fixture stays terse.
  mockListConnectors.mockResolvedValue([
    { id: 'github' },
    { id: 'salesforce' },
  ] as unknown as Awaited<ReturnType<typeof listConnectors>>);
});

/** Fill the form's required fields with a valid skill. */
async function fillValidForm(name = 'my-skill', description = 'Does something useful.') {
  const nameInput = await screen.findByLabelText('Name');
  fireEvent.change(nameInput, { target: { value: name } });
  fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Do useful work.' } });
  fireEvent.change(screen.getByLabelText('Description'), {
    target: { value: description },
  });
}

describe('SkillForm (form-first)', () => {
  it('renders the form surface (not raw) by default, with empty fields on create', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    const nameInput = await screen.findByLabelText('Name');
    expect((nameInput as HTMLInputElement).value).toBe('');
    expect(screen.getByLabelText('Description')).toBeTruthy();
    expect(screen.getByLabelText('Instructions')).toBeTruthy();
    // Raw editor is NOT shown by default.
    expect(screen.queryByLabelText('Raw SKILL.md')).toBeNull();
  });

  it('loads an existing skill into the form fields', async () => {
    mockGetSkill.mockResolvedValueOnce(DETAIL);
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByRole('status')).toHaveTextContent('Loading skill');

    await waitFor(() => {
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('github-api');
    });
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe(
      'Interacts with the GitHub REST API.',
    );
    expect((screen.getByLabelText('Instructions') as HTMLTextAreaElement).value).toContain(
      'Usage details here.',
    );
    // The connector reference loads as a removable chip.
    expect(screen.getByLabelText('Remove connector github')).toBeTruthy();
  });

  it('disables Save when the name is empty (manifest does not parse)', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByLabelText('Name');
    // No name → invalid-name → Save disabled.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create skill' }).hasAttribute('disabled')).toBe(
        true,
      );
    });
  });

  it('assembles a SKILL.md from the form and calls addSkill', async () => {
    const onSaved = vi.fn();
    render(<SkillForm onSaved={onSaved} onCancel={vi.fn()} />);
    await fillValidForm();
    fireEvent.change(screen.getByLabelText('Instructions'), {
      target: { value: '# Body\n\nDo the thing.\n' },
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Create skill' }).hasAttribute('disabled')).toBe(
        false,
      );
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));

    await waitFor(() => {
      expect(mockAddSkill).toHaveBeenCalledTimes(1);
    });
    const [skillMd, opts] = mockAddSkill.mock.calls[0]!;
    expect(skillMd).toContain('name: my-skill');
    expect(skillMd).toContain('description: Does something useful.');
    expect(skillMd).toContain('Do the thing.');
    expect(opts).toEqual({ files: [] });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('while it saves, Create skill keeps its name and says it is busy, and Cancel waits', async () => {
    let finish!: () => void;
    mockAddSkill.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const onSaved = vi.fn();
    render(<SkillForm onSaved={onSaved} onCancel={vi.fn()} />);
    await fillValidForm();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create skill' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Create skill' })).toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    finish();
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
  });

  it('arrowing through the connector picker adds nothing; only a pick adds that connector', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();
    const trigger = screen.getByRole('combobox', { name: 'Add a connector' });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(screen.queryByLabelText(/^Remove connector/)).toBeNull();
    fireEvent.click(trigger);
    const search = await screen.findByRole('combobox', { name: 'Search or type a connector id…' });
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'ArrowUp' });
    expect(screen.queryByLabelText(/^Remove connector/)).toBeNull();
    fireEvent.click(await screen.findByRole('option', { name: 'salesforce' }));
    expect(await screen.findByLabelText('Remove connector salesforce')).toBeTruthy();
    expect(screen.queryByLabelText('Remove connector github')).toBeNull();
  });

  it('adds a connector via the multi-select and writes it into connectors: []', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();

    fireEvent.click(screen.getByRole('combobox', { name: 'Add a connector' }));
    // Pick the suggested "salesforce" connector.
    const option = await screen.findByText('salesforce');
    fireEvent.click(option);

    expect(await screen.findByLabelText('Remove connector salesforce')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));
    await waitFor(() => expect(mockAddSkill).toHaveBeenCalled());
    const [skillMd] = mockAddSkill.mock.calls[0]!;
    expect(skillMd).toContain('connectors:');
    expect(skillMd).toContain('salesforce');
  });

  it('allows free-entry of a connector id not in the owned list', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();

    fireEvent.click(screen.getByRole('combobox', { name: 'Add a connector' }));
    const input = await screen.findByPlaceholderText('Search or type a connector id…');
    fireEvent.change(input, { target: { value: 'my-custom-connector' } });
    // The "Custom" affordance offers to add the typed id.
    const addCustom = await screen.findByText('Add “my-custom-connector”');
    fireEvent.click(addCustom);

    expect(await screen.findByLabelText('Remove connector my-custom-connector')).toBeTruthy();
  });

  it('the raw editor previews what it parsed: the name, the description and the connectors', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm('greeter', 'A friendly skill.');
    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    const preview = (await screen.findByText('Parsed preview')).parentElement as HTMLElement;
    expect(within(preview).getByText('Name')).toBeInTheDocument();
    expect(within(preview).getByText('greeter')).toBeInTheDocument();
    expect(within(preview).getByText('Description')).toBeInTheDocument();
    expect(within(preview).getByText('A friendly skill.')).toBeInTheDocument();
    expect(within(preview).getByText('Connectors')).toBeInTheDocument();
    expect(within(preview).getByText('none')).toBeInTheDocument();
  });

  it('removes a connector chip', async () => {
    mockGetSkill.mockResolvedValueOnce(DETAIL);
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);
    const removeBtn = await screen.findByLabelText('Remove connector github');
    fireEvent.click(removeBtn);
    expect(screen.queryByLabelText('Remove connector github')).toBeNull();
  });

  // ── Advanced raw toggle ──────────────────────────────────────────────────

  it('toggles to the raw SKILL.md editor seeded from the form, and back', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm('greeter', 'A friendly skill.');

    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    const raw = (await screen.findByLabelText('Raw SKILL.md')) as HTMLTextAreaElement;
    expect(raw.value).toContain('name: greeter');
    expect(raw.value).toContain('description: A friendly skill.');

    // Toggle back to the form — fields are reconstructed from the raw text.
    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    await waitFor(() => {
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('greeter');
    });
  });

  it('syncs raw → form: an edit in raw is reflected in the form on toggle-back', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm('greeter', 'A friendly skill.');

    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    const raw = await screen.findByLabelText('Raw SKILL.md');
    fireEvent.change(raw, {
      target: {
        value: '---\nname: renamed\ndescription: Edited in raw.\n---\n# New body\n',
      },
    });

    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    await waitFor(() => {
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('renamed');
    });
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe(
      'Edited in raw.',
    );
    expect((screen.getByLabelText('Instructions') as HTMLTextAreaElement).value).toContain(
      'New body',
    );
  });

  it('stays in raw mode (and shows the error) when the raw text does not parse', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();

    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    const raw = await screen.findByLabelText('Raw SKILL.md');
    fireEvent.change(raw, { target: { value: 'no frontmatter at all' } });

    // Attempt to toggle back — it must refuse and stay in raw.
    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    await waitFor(() => {
      expect(screen.getByLabelText('Raw SKILL.md')).toBeTruthy();
    });
    expect(screen.getByText(/Missing frontmatter fence/)).toBeTruthy();
    // (TASK-343/D8) the parser's `code` prefix no longer rides the message.
    expect(screen.queryByText(/no-fence/)).toBeNull();
    // Save is disabled while the raw manifest is invalid.
    expect(screen.getByRole('button', { name: 'Create skill' }).hasAttribute('disabled')).toBe(true);
  });

  it('round-trips the title and UNKNOWN frontmatter keys through the form (TASK-133)', async () => {
    // A stored skill with a title and a custom `license:` key, neither of which
    // the form surfaces.
    mockGetSkill.mockResolvedValueOnce({
      ...DETAIL,
      manifestYaml: [
        'name: github-api',
        'description: Interacts with the GitHub REST API.',
        'version: 1',
        'connectors:',
        '  - github',
        'title: GitHub helper',
        'license: MIT',
      ].join('\n'),
    });
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);

    // Load into the FORM (license is not a form field).
    await waitFor(() => {
      expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('github-api');
    });

    // Loaded as it is stored (connectors, the unknown key): nothing to save yet.
    expect(screen.queryByText('Unsaved changes')).toBeNull();

    // Edit a form field, then save. The unknown key must survive.
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Updated description.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockUpdateSkill).toHaveBeenCalled());
    const [, skillMd] = mockUpdateSkill.mock.calls[0]!;
    expect(skillMd).toContain('description: Updated description.');
    // The unknown key was preserved by the form's structured round-trip.
    expect(skillMd).toContain('license: MIT');
    expect(skillMd).toContain('title: GitHub helper');
  });

  it('leaves every number and date it has no field for as it was written, in the form and through raw', async () => {
    // Read and written back plainly, these become `1`, `12345678901234567000` and a UTC timestamp.
    const rest = 'spec: 1.0\nsheetId: 12345678901234567890\nsince: 2024-01-01\nversion: 1\n';
    const manifest = (description: string) => `name: github-api\ndescription: ${description}\n${rest}`;
    mockGetSkill.mockResolvedValueOnce({ ...DETAIL, connectors: [], manifestYaml: manifest('Old.') });
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('Description'), { target: { value: 'New.' } });
    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    const written = `---\n${manifest('New.')}---\n${DETAIL.bodyMd}`;
    expect(await screen.findByLabelText('Raw SKILL.md')).toHaveValue(written);
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mockUpdateSkill).toHaveBeenCalledWith('github-api', written, { files: [], revision: 'r1' }));
  });

  it.each([
    [
      'when somebody changed it meanwhile',
      () => new CompanySkillRefused('/admin/skills', 409, 'changed', 'the skill changed after it was read'),
      'Someone changed this skill after you opened it, so nothing was saved. Copy what you wrote if you want to keep it. Then open it again.',
    ],
    ['when it is gone', () => new HttpError('/admin/skills', 404), 'This skill was removed after you opened it. Copy what you wrote if you want to keep it.'],
  ])('%s, says so in plain words and keeps what was typed', async (_when, refusal, words) => {
    mockGetSkill.mockResolvedValueOnce(DETAIL);
    mockUpdateSkill.mockRejectedValue(refusal());
    const onSaved = vi.fn();
    render(<SkillForm skillId="github-api" onSaved={onSaved} onCancel={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('Instructions'), { target: { value: 'My long rewrite.' } });
    const save = async () => fireEvent.click(await screen.findByRole('button', { name: 'Save' }));
    await save();
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.getByLabelText('Instructions')).toHaveValue('My long rewrite.');
    // It is still the version this page was opened with, so another try doesn't get past it either.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    await save();
    await waitFor(() => expect(mockUpdateSkill).toHaveBeenCalledTimes(2));
    expect(mockUpdateSkill.mock.calls.map(([, , sent]) => sent.revision)).toEqual(['r1', 'r1']);
    expect(onSaved).not.toHaveBeenCalled();
  });

  const taken = () => new CompanySkillRefused('/admin/skills', 409, 'skill-exists', "the company already has a skill 'ticket-triage'");
  const create = () => fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));

  it('a name that is taken is said beside the name, until it changes', async () => {
    mockAddSkill.mockRejectedValueOnce(taken());
    const onSaved = vi.fn();
    render(<SkillForm onSaved={onSaved} onCancel={vi.fn()} />);
    await fillValidForm('ticket-triage');
    create();
    const name = screen.getByLabelText('Name');
    await waitFor(() => expect(name).toBeInvalid());
    expect(name).toHaveAccessibleDescription(expect.stringContaining('There is already a skill called “Ticket triage”.'));
    // The button is a long way below the name on a phone, so the person is taken back up to it.
    expect(name).toHaveFocus();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(onSaved).not.toHaveBeenCalled();

    fireEvent.change(name, { target: { value: 'ticket-triage-2' } });
    expect(name).toBeValid();
    expect(screen.queryByText(/There is already a skill/)).toBeNull();
    create();
    await waitFor(() => expect(onSaved).toHaveBeenCalledOnce());
  });

  it('a name that is taken is said in the raw editor too', async () => {
    mockAddSkill.mockRejectedValueOnce(taken());
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm('ticket-triage');
    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    create();
    expect(await screen.findByText('There is already a skill called “Ticket triage”.')).toBeVisible();
  });

  it('a name the server would refuse is refused as it is typed, in words and once', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm('1password-help');
    const name = screen.getByLabelText('Name');
    expect(name).toBeInvalid();
    expect(name).toHaveAccessibleDescription(expect.stringContaining('starts with a letter'));
    expect(screen.getAllByText(/starts with a letter/)).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Create skill' })).toBeDisabled();
    fireEvent.change(name, { target: { value: 'password-help' } });
    expect(name).toBeValid();
    expect(screen.getByRole('button', { name: 'Create skill' })).toBeEnabled();
  });

  it.each([
    ['anything unexpected', new HttpError('/admin/skills', 500), 'We couldn’t save this skill just now. Try again.'],
    ['no answer', new TypeError('Failed to fetch'), 'We couldn’t save this skill just now. Try again.'],
    ['too much text', new HttpError('/admin/skills', 413), 'This skill is too big to save. Shorten the instructions or the extra files.'],
    ['no longer an admin', new HttpError('/admin/skills', 403), 'You can’t change the company’s skills any more. Copy what you wrote if you want to keep it.'],
    ['an ended session', new HttpError('/admin/skills', 401), 'Your session has ended. Sign in again to pick up where you left off.'],
    ['a reason we can act on', new CompanySkillRefused('/admin/skills', 413, 'storage-full', 'There’s no room left.'), 'There’s no room left.'],
  ])('a save that fails says so plainly: %s', async (_what, failure, sentence) => {
    mockAddSkill.mockRejectedValueOnce(failure);
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();
    create();
    expect(await screen.findByText(sentence)).toBeVisible();
    expect(screen.getByLabelText('Instructions')).toHaveValue('Do useful work.');
  });

  it.each([
    [500, 'We couldn’t load this skill just now. Nothing was lost.', true],
    [404, 'We couldn’t find this skill. It may have been removed.', false],
  ])('a skill that doesn’t load says so plainly: %s', async (status, sentence, retry) => {
    mockGetSkill.mockRejectedValueOnce(new HttpError('/admin/skills/github-api', status));
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);
    expect(await screen.findByText(sentence)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Try again' }) !== null).toBe(retry);
  });

  // ── Additional files (preserved behaviour) ───────────────────────────────

  it('loads an existing skill\'s additional files into the editor', async () => {
    mockGetSkill.mockResolvedValueOnce({
      ...DETAIL,
      files: [
        { path: 'scripts/run.py', contents: 'print("hi")\n' },
        { path: 'reference.md', contents: '# Ref\n' },
      ],
    });
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);

    await openOptions();
    const pathInput = await screen.findByLabelText('Bundle file path 1');
    expect((pathInput as HTMLInputElement).value).toBe('scripts/run.py');
    expect((screen.getByLabelText('Bundle file contents 1') as HTMLTextAreaElement).value).toBe(
      'print("hi")\n',
    );
    expect((screen.getByLabelText('Bundle file path 2') as HTMLInputElement).value).toBe(
      'reference.md',
    );
    // Loaded files are what's saved: nothing to save yet.
    expect(screen.queryByText('Unsaved changes')).toBeNull();
  });

  it('adds an additional file and forwards it through addSkill', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();

    await openOptions();
    fireEvent.click(screen.getByRole('button', { name: /add file/i }));
    fireEvent.change(await screen.findByLabelText('Bundle file path 1'), {
      target: { value: 'scripts/run.py' },
    });
    fireEvent.change(screen.getByLabelText('Bundle file contents 1'), {
      target: { value: 'print(1)\n' },
    });

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create skill' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Create skill' }));

    await waitFor(() => expect(mockAddSkill).toHaveBeenCalled());
    const [, opts] = mockAddSkill.mock.calls[0]!;
    expect(opts).toEqual({
      files: [{ path: 'scripts/run.py', contents: 'print(1)\n' }],
    });
  });

  it('round-trips loaded additional files on a body-only edit', async () => {
    mockGetSkill.mockResolvedValueOnce({
      ...DETAIL,
      files: [{ path: 'helper.md', contents: 'help\n' }],
    });
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);

    await openOptions();
    await screen.findByLabelText('Bundle file path 1');
    // A body-only edit: the files aren't touched, and still go with the save.
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: '# GitHub API\n\nNew usage.\n' } });
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockUpdateSkill).toHaveBeenCalled());
    const [, , opts] = mockUpdateSkill.mock.calls[0]!;
    expect(opts).toEqual({
      files: [{ path: 'helper.md', contents: 'help\n' }],
      revision: 'r1',
    });
  });

  it('disables Save when an additional-file path is a traversal', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();

    await openOptions();
    fireEvent.click(screen.getByRole('button', { name: /add file/i }));
    fireEvent.change(await screen.findByLabelText('Bundle file path 1'), {
      target: { value: '../escape.md' },
    });

    await waitFor(() => {
      expect(screen.getByText(/may not contain ".."/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Create skill' }).hasAttribute('disabled')).toBe(true);
    });
  });

  it('flags the reserved .mcp.json additional-file path', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();

    await openOptions();
    fireEvent.click(screen.getByRole('button', { name: /add file/i }));
    fireEvent.change(await screen.findByLabelText('Bundle file path 1'), {
      target: { value: '.mcp.json' },
    });

    await waitFor(() => {
      expect(screen.getByText(/reserved path/i)).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Create skill' }).hasAttribute('disabled')).toBe(true);
    });
  });

  it('removes an additional file so it is no longer sent', async () => {
    mockGetSkill.mockResolvedValueOnce({
      ...DETAIL,
      files: [
        { path: 'a.md', contents: 'a\n' },
        { path: 'b.md', contents: 'b\n' },
      ],
    });
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);

    await openOptions();
    fireEvent.click(await screen.findByLabelText(/remove bundle file a\.md/i));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(mockUpdateSkill).toHaveBeenCalled());
    const [, , opts] = mockUpdateSkill.mock.calls[0]!;
    expect(opts).toEqual({ files: [{ path: 'b.md', contents: 'b\n' }], revision: 'r1' });
  });

  it('falls back to raw mode when the stored manifest does not parse', async () => {
    mockGetSkill.mockResolvedValueOnce({
      ...DETAIL,
      // A manifest the parser rejects (capabilities block is forbidden).
      manifestYaml: 'name: broken\ndescription: x\ncapabilities:\n  allowedHosts:\n    - api.x.com\n',
    });
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);

    // Opens straight into the raw editor so the author can fix it.
    const raw = (await screen.findByLabelText('Raw SKILL.md')) as HTMLTextAreaElement;
    expect(raw.value).toContain('name: broken');
    // The Advanced toggle reflects raw mode.
    await openOptions();
    expect(screen.getByLabelText(/Advanced — edit raw/i)).toBeChecked();
  });

  it('resets drafts, connectors, advanced options and files when changing skills or modes', async () => {
    mockGetSkill.mockResolvedValueOnce(DETAIL).mockResolvedValueOnce({ ...DETAIL, id: 'second', manifestYaml: 'name: second\ndescription: Second skill', bodyMd: 'Second instructions', connectors: [] });
    const handlers = { onSaved: vi.fn(), onCancel: vi.fn() };
    const { rerender } = render(<SkillForm skillId="github-api" {...handlers} />);
    await screen.findByDisplayValue('github-api');
    await openOptions();
    fireEvent.click(screen.getByRole('button', { name: /add file/i }));
    fireEvent.change(screen.getByLabelText('Bundle file path 1'), { target: { value: 'draft.md' } });
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: 'Unsaved draft' } });
    rerender(<SkillForm skillId="second" {...handlers} />);
    await screen.findByDisplayValue('second');
    expect(screen.getByLabelText('Instructions')).toHaveValue('Second instructions');
    expect(screen.queryByLabelText('Bundle file path 1')).toBeNull();
    expect(screen.queryByLabelText('Remove connector github')).toBeNull();
    expect(screen.getByLabelText('Name')).toHaveAttribute('readonly');
    rerender(<SkillForm {...handlers} />);
    expect(await screen.findByLabelText('Name')).toHaveValue('');
    expect(screen.getByLabelText('Instructions')).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Create skill' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(handlers.onCancel).toHaveBeenCalledOnce();
    expect(mockUpdateSkill).not.toHaveBeenCalled();
    expect(mockAddSkill).not.toHaveBeenCalled();
  });

  it('blocks a raw edit from changing the existing skill identity', async () => {
    mockGetSkill.mockResolvedValueOnce(DETAIL);
    render(<SkillForm skillId="github-api" onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByDisplayValue('github-api');
    await openOptions();
    fireEvent.click(screen.getByLabelText(/Advanced — edit raw/i));
    const raw = screen.getByLabelText('Raw SKILL.md') as HTMLTextAreaElement;
    fireEvent.change(raw, { target: { value: raw.value.replace('name: github-api', 'name: other-name') } });
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(mockUpdateSkill).not.toHaveBeenCalled();
  });

  it('requires nonempty instructions', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();
    fireEvent.change(screen.getByLabelText('Instructions'), { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: 'Create skill' })).toBeDisabled();
  });

  it('loads connector suggestions', async () => {
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await screen.findByLabelText('Name');
    await waitFor(() => expect(mockListConnectors).toHaveBeenCalled());
    expect(mockListConnectors).toHaveBeenCalledWith('/settings/connectors');
  });

  it('keeps working when the connector list fails to load (free-entry still works)', async () => {
    mockListConnectors.mockRejectedValueOnce(new Error('offline'));
    render(<SkillForm onSaved={vi.fn()} onCancel={vi.fn()} />);
    await fillValidForm();

    fireEvent.click(screen.getByRole('combobox', { name: 'Add a connector' }));
    const input = await screen.findByPlaceholderText('Search or type a connector id…');
    fireEvent.change(input, { target: { value: 'lonely-connector' } });
    fireEvent.click(await screen.findByText('Add “lonely-connector”'));
    expect(await screen.findByLabelText('Remove connector lonely-connector')).toBeTruthy();
  });
});

async function openOptions() {
  await screen.findByRole('button', { name: 'Advanced' });
  if (!screen.queryByLabelText(/Advanced — edit raw/i)) fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
}
