import { describe, it, expect } from 'vitest';
import {
  emptyConnectorForm,
  emptySlotRow,
  formFromConnector,
  capabilitiesFromForm,
  endpointChangedServers,
  summaryToForm,
  connectorIdFromName,
  splitList,
  applyComposeToForm,
  applyPinResults,
  servicesProblem,
  STARTER_SERVICE_EXAMPLES,
  type ConnectorFormState,
} from '../connector-form';
import {
  CONNECTOR_SIGN_OUT_FAILED,
  CONNECTOR_SIGN_OUT_FAILED_MESSAGE,
  emptyCapabilities,
  isConnectorSignOutFailure,
  isToolPermissionsResetFailure,
  TOOL_PERMISSIONS_RESET_FAILED,
  type Connector,
} from '../connectors';
import { ServiceDescriptorSchema } from '@ax/skills-parser';

const PINNED = 'docker.io/library/postgres@sha256:' + 'a'.repeat(64);

const baseConnector = (over: Partial<Connector> = {}): Connector => ({
  id: 'gdrive',
  name: 'Google Drive',
  description: 'Drive files.',
  usageNote: 'Read and write Drive.',
  keyMode: 'personal',
  createdAt: '2026-06-01T00:00:00Z',
  updatedAt: '2026-06-01T00:00:00Z',
  capabilities: emptyCapabilities(),
  ...over,
});

describe('connector-form helpers', () => {
  it('emptyConnectorForm is a personal MCP form with no url yet', () => {
    const f = emptyConnectorForm();
    expect(f.keyMode).toBe('personal');
    expect(f).not.toHaveProperty('defaultAttached');
    expect(f.mechanism).toBe('mcp');
    expect(f.url).toBe('');
    expect(f.credentialSlots).toEqual([]);
    expect(f.packageRegistry).toBe('npm');
    expect(f.packageName).toBe('');
    expect(f.baseCapabilities).toEqual(emptyCapabilities());
  });

  it('emptySlotRow is a blank structured api-key row', () => {
    expect(emptySlotRow()).toEqual({ slot: '', description: '', kind: 'api-key' });
  });

  it('splitList trims, drops empties', () => {
    expect(splitList(' a, b ,,c ')).toEqual(['a', 'b', 'c']);
    expect(splitList('')).toEqual([]);
  });

  it('connectorIdFromName slugifies', () => {
    expect(connectorIdFromName('Google Drive!')).toBe('google-drive-');
    expect(connectorIdFromName('My_Notion.v2')).toBe('my_notion.v2');
  });

  // Regression (manual-acceptance walk): authoring a NEW http-MCP connector with an
  // oauth slot produced a BROKEN connector — empty allowedHosts (SSRF guard blocks
  // everything), an empty mcpServer name (the oauth slot's `server` dangled), and a
  // DROPPED oauth slot (the picker pre-selects the sole server but never wrote it to
  // form state, so rowsToSlots saw server='' and skipped it). capabilitiesFromForm
  // must now: derive allowedHosts from the http URL, give the server a non-empty name,
  // and bind the oauth slot to that server even when the picker was left untouched.
  it('new http-MCP oauth connector serializes a usable connector (empty server picker)', () => {
    const form: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'Linear (OAuth)',
      mechanism: 'mcp',
      url: 'https://mcp.linear.app/mcp',
      // The author toggled the slot to oauth + named it + scoped it, but never
      // re-picked the (sole, pre-displayed) server — so `server` is empty.
      credentialSlots: [
        { slot: 'LINEAR_OAUTH', description: '', kind: 'oauth', server: '', scopes: 'read' },
      ],
    };
    const caps = capabilitiesFromForm(form);
    expect(caps.allowedHosts).toEqual(['mcp.linear.app']);
    expect(caps.mcpServers).toHaveLength(1);
    expect(caps.mcpServers[0]!.name).toBe('linear--oauth-');
    expect(caps.mcpServers[0]!.url).toBe('https://mcp.linear.app/mcp');
    expect(caps.credentials).toHaveLength(1);
    expect(caps.credentials[0]).toMatchObject({
      slot: 'LINEAR_OAUTH',
      kind: 'oauth',
      server: 'linear--oauth-',
      scopes: ['read'],
    });
  });

  it('an explicitly-picked oauth server is preserved (not overridden by the default)', () => {
    const form: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'Multi',
      mechanism: 'mcp',
      url: 'https://a.example.com/mcp',
      credentialSlots: [
        { slot: 'TOK', description: '', kind: 'oauth', server: 'explicit-srv', scopes: '' },
      ],
    };
    const caps = capabilitiesFromForm(form);
    expect(caps.credentials[0]).toMatchObject({ kind: 'oauth', server: 'explicit-srv' });
  });

  // --- mechanism inference on load ----------------------------------------

  it('formFromConnector infers MCP from a leading mcp server + reads its fields', () => {
    const c = baseConnector({
      keyMode: 'workspace',
      capabilities: {
        ...emptyCapabilities(),
        allowedHosts: ['drive.googleapis.com'],
        credentials: [{ slot: 'token', kind: 'api-key' }],
        mcpServers: [
          {
            name: 'gdrive',
            transport: 'http',
            url: 'https://mcp.example.com/gdrive',
            allowedHosts: [],
            credentials: [],
          },
        ],
      },
    });
    const f = formFromConnector(c);
    expect(f.mechanism).toBe('mcp');
    expect(f.keyMode).toBe('workspace');
    expect(f.url).toBe('https://mcp.example.com/gdrive');
    expect(f.allowedHosts).toBe('drive.googleapis.com');
    expect(f.credentialSlots).toEqual([
      { slot: 'token', description: '', kind: 'api-key' },
    ]);
  });

  it('formFromConnector reads the url of a bare http MCP connector', () => {
    const c = baseConnector({
      capabilities: {
        ...emptyCapabilities(),
        mcpServers: [
          {
            name: 'remote',
            transport: 'http',
            url: 'https://mcp.example.com',
            allowedHosts: [],
            credentials: [],
          },
        ],
      },
    });
    const f = formFromConnector(c);
    expect(f.mechanism).toBe('mcp');
    expect(f.url).toBe('https://mcp.example.com');
  });

  it('formFromConnector infers CLI from a package + reads registry/name', () => {
    const c = baseConnector({
      capabilities: {
        ...emptyCapabilities(),
        packages: { npm: [], pypi: ['some-cli'] },
        allowedHosts: ['api.example.com'],
      },
    });
    const f = formFromConnector(c);
    expect(f.mechanism).toBe('cli');
    expect(f.packageRegistry).toBe('pypi');
    expect(f.packageName).toBe('some-cli');
    expect(f.allowedHosts).toBe('api.example.com');
  });

  it('formFromConnector infers Direct API when neither packages nor mcp server present', () => {
    const c = baseConnector({
      capabilities: {
        ...emptyCapabilities(),
        allowedHosts: ['api.stripe.com'],
        credentials: [{ slot: 'key', kind: 'api-key', description: 'Secret key' }],
      },
    });
    const f = formFromConnector(c);
    expect(f.mechanism).toBe('direct-api');
    expect(f.allowedHosts).toBe('api.stripe.com');
    expect(f.credentialSlots).toEqual([
      { slot: 'key', description: 'Secret key', kind: 'api-key' },
    ]);
  });

  it('formFromConnector reads description onto structured rows', () => {
    const c = baseConnector({
      capabilities: {
        ...emptyCapabilities(),
        credentials: [
          { slot: 'CLIENT_ID', kind: 'api-key', description: 'Client ID' },
          { slot: 'CLIENT_SECRET', kind: 'api-key' },
        ],
      },
    });
    const f = formFromConnector(c);
    expect(f.credentialSlots).toEqual([
      { slot: 'CLIENT_ID', description: 'Client ID', kind: 'api-key' },
      { slot: 'CLIENT_SECRET', description: '', kind: 'api-key' },
    ]);
  });

  // --- capabilitiesFromForm per mechanism ---------------------------------

  it('mcp builds the leading http server, unions typed hosts with the url host, no packages', () => {
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'GDrive',
      mechanism: 'mcp',
      url: ' https://mcp.example.com/gdrive ',
      allowedHosts: 'drive.googleapis.com, www.googleapis.com',
      credentialSlots: [{ slot: 'token', description: '', kind: 'api-key' }],
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.allowedHosts).toEqual([
      'drive.googleapis.com',
      'www.googleapis.com',
      'mcp.example.com',
    ]);
    expect(caps.credentials).toEqual([{ slot: 'token', kind: 'api-key' }]);
    expect(caps.mcpServers).toEqual([
      {
        name: 'gdrive',
        transport: 'http',
        url: 'https://mcp.example.com/gdrive',
        allowedHosts: [],
        credentials: [],
      },
    ]);
    expect(caps.packages).toEqual({ npm: [], pypi: [] });
  });

  it('mcp with a blank url builds no leading server', () => {
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'Blank',
      mechanism: 'mcp',
      url: '   ',
    };
    expect(capabilitiesFromForm(f).mcpServers).toEqual([]);
  });

  it('mcp/http builds the leading mcp server with a url (and nothing else about how to start it)', () => {
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'Remote',
      mechanism: 'mcp',
      url: 'https://mcp.example.com',
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.mcpServers).toEqual([
      {
        name: 'remote',
        transport: 'http',
        url: 'https://mcp.example.com',
        allowedHosts: [],
        credentials: [],
      },
    ]);
  });

  it('direct-api builds top-level hosts + credentials, no mcp server, no packages', () => {
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'Stripe',
      mechanism: 'direct-api',
      allowedHosts: 'api.stripe.com',
      credentialSlots: [{ slot: 'key', description: 'Secret key', kind: 'api-key' }],
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.mcpServers).toEqual([]);
    expect(caps.packages).toEqual({ npm: [], pypi: [] });
    expect(caps.allowedHosts).toEqual(['api.stripe.com']);
    expect(caps.credentials).toEqual([
      { slot: 'key', kind: 'api-key', description: 'Secret key' },
    ]);
  });

  it('cli builds the npm package + hosts + credentials, no mcp server', () => {
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'My CLI',
      mechanism: 'cli',
      packageRegistry: 'npm',
      packageName: '@org/cli',
      allowedHosts: 'registry.example.com',
      credentialSlots: [{ slot: 'TOKEN', description: '', kind: 'api-key' }],
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.packages).toEqual({ npm: ['@org/cli'], pypi: [] });
    expect(caps.mcpServers).toEqual([]);
    expect(caps.allowedHosts).toEqual(['registry.example.com']);
    expect(caps.credentials).toEqual([{ slot: 'TOKEN', kind: 'api-key' }]);
  });

  it('cli builds a pypi package', () => {
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'Py CLI',
      mechanism: 'cli',
      packageRegistry: 'pypi',
      packageName: 'awscli',
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.packages).toEqual({ npm: [], pypi: ['awscli'] });
  });

  it('structured rows map to slots (description when set), dropping empty-slot rows', () => {
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'OAuth',
      mechanism: 'direct-api',
      credentialSlots: [
        { slot: 'CLIENT_ID', description: 'Client ID', kind: 'api-key' as const },
        { slot: '', description: 'orphan', kind: 'api-key' as const },
        { slot: 'CLIENT_SECRET', description: '', kind: 'api-key' as const },
      ],
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.credentials).toEqual([
      { slot: 'CLIENT_ID', kind: 'api-key', description: 'Client ID' },
      { slot: 'CLIENT_SECRET', kind: 'api-key' },
    ]);
  });

  it('switching mechanism away from MCP clears the leading mcp server on submit', () => {
    // A connector that was MCP, edited to direct-api: the leading server must
    // not survive into the direct-api capabilities fill.
    const base = {
      ...emptyCapabilities(),
      mcpServers: [
        {
          name: 'old',
          transport: 'http' as const,
          url: 'https://old.example.com/mcp',
          allowedHosts: [],
          credentials: [],
        },
      ],
    };
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'Now Direct',
      mechanism: 'direct-api',
      allowedHosts: 'api.example.com',
      baseCapabilities: base,
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.mcpServers).toEqual([]);
  });

  it('switching to CLI clears the leading mcp server but keeps beyond-first servers', () => {
    const base = {
      ...emptyCapabilities(),
      mcpServers: [
        {
          name: 'leading',
          transport: 'http' as const,
          url: 'https://lead.example/mcp',
          allowedHosts: [],
          credentials: [],
        },
        {
          name: 'second',
          transport: 'http' as const,
          url: 'https://second.example',
          allowedHosts: [],
          credentials: [],
        },
      ],
    };
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'CLI now',
      mechanism: 'cli',
      packageRegistry: 'npm',
      packageName: 'tool',
      baseCapabilities: base,
    };
    const caps = capabilitiesFromForm(f);
    // Leading replaced/cleared; beyond-first preserved.
    expect(caps.mcpServers).toHaveLength(1);
    expect(caps.mcpServers[0]!.name).toBe('second');
    expect(caps.packages).toEqual({ npm: ['tool'], pypi: [] });
  });

  it('mcp edit PRESERVES inner hosts/creds + beyond-first server + beyond-first package', () => {
    const base = {
      ...emptyCapabilities(),
      packages: { npm: ['@org/cli', '@org/extra'], pypi: [] },
      mcpServers: [
        {
          name: 'gdrive',
          transport: 'http' as const,
          url: 'https://old.example/mcp',
          allowedHosts: ['inner.example'],
          credentials: [{ slot: 'inner', kind: 'api-key' as const }],
        },
        {
          name: 'second',
          transport: 'http' as const,
          url: 'https://second.example',
          allowedHosts: [],
          credentials: [],
        },
      ],
    };
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'GDrive',
      mechanism: 'mcp',
      url: 'https://new.example/mcp',
      baseCapabilities: base,
    };
    const caps = capabilitiesFromForm(f);
    // leading server's url overlaid, but its inner fields preserved
    expect(caps.mcpServers[0]!.url).toBe('https://new.example/mcp');
    expect(caps.mcpServers[0]!.allowedHosts).toEqual(['inner.example']);
    expect(caps.mcpServers[0]!.credentials).toEqual([{ slot: 'inner', kind: 'api-key' }]);
    // beyond-first server untouched
    expect(caps.mcpServers[1]!.name).toBe('second');
    // packages: the LEADING package is dropped (it belongs to the cli mechanism,
    // not mcp), beyond-first un-surfaced packages preserved.
    expect(caps.packages).toEqual({ npm: ['@org/extra'], pypi: [] });
  });

  it('switching away from CLI to direct-api drops the leading package (no egress+exec leak)', () => {
    const base = {
      ...emptyCapabilities(),
      packages: { npm: ['leftover-cli'], pypi: [] },
    };
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'Now Direct',
      mechanism: 'direct-api',
      allowedHosts: 'api.example.com',
      baseCapabilities: base,
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.packages).toEqual({ npm: [], pypi: [] });
  });

  it('cli edit preserves a beyond-first package, overlays the leading one', () => {
    const base = {
      ...emptyCapabilities(),
      packages: { npm: ['old-lead', 'keep-me'], pypi: [] },
    };
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'CLI',
      mechanism: 'cli',
      packageRegistry: 'npm',
      packageName: 'new-lead',
      baseCapabilities: base,
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.packages.npm).toEqual(['new-lead', 'keep-me']);
  });

  // --- services (TASK-154 — dev service bundle) ---------------------------

  it('emptyConnectorForm has no declared services', () => {
    expect(emptyConnectorForm().services).toEqual([]);
  });

  it('formFromConnector reads declared services off capabilities', () => {
    const c = baseConnector({
      capabilities: {
        ...emptyCapabilities(),
        services: [
          { name: 'db', image: PINNED, ports: [5432], env: { K: 'v' }, writablePaths: [] },
        ],
      },
    });
    const f = formFromConnector(c);
    expect(f.services).toEqual([
      { name: 'db', image: PINNED, ports: [5432], env: { K: 'v' }, writablePaths: [] },
    ]);
  });

  it('capabilitiesFromForm carries declared services onto the proposal', () => {
    const f: ConnectorFormState = {
      ...emptyConnectorForm(),
      name: 'PG bundle',
      mechanism: 'direct-api',
      services: [
        { name: 'db', image: PINNED, ports: [5432], env: {}, writablePaths: [] },
      ],
    };
    const caps = capabilitiesFromForm(f);
    expect(caps.services).toEqual([
      { name: 'db', image: PINNED, ports: [5432], env: {}, writablePaths: [] },
    ]);
  });

  it('capabilitiesFromForm OMITS services when none declared (back-compat)', () => {
    const caps = capabilitiesFromForm({ ...emptyConnectorForm(), name: 'x' });
    expect(caps.services).toBeUndefined();
  });

  it('editing an MCP connector that declares services does NOT wipe them (the merge bug)', () => {
    // Before TASK-154 capabilitiesFromForm dropped `services` — any edit of a
    // service-bundle connector silently erased its services. Round-trip must
    // preserve them.
    const c = baseConnector({
      capabilities: {
        ...emptyCapabilities(),
        mcpServers: [
          { name: 'gdrive', transport: 'http', url: 'https://mcp.example.com/gdrive', allowedHosts: [], credentials: [] },
        ],
        services: [
          { name: 'db', image: PINNED, ports: [5432], env: {}, writablePaths: [] },
        ],
      },
    });
    const f = formFromConnector(c);
    // Edit something unrelated (the url), submit.
    const caps = capabilitiesFromForm({ ...f, url: 'https://mcp.example.com/gdrive-v2' });
    expect(caps.mcpServers[0]!.url).toBe('https://mcp.example.com/gdrive-v2');
    expect(caps.services).toEqual([
      { name: 'db', image: PINNED, ports: [5432], env: {}, writablePaths: [] },
    ]);
  });

  it('applyComposeToForm populates service rows from a clean pinned compose', () => {
    const yaml = `
services:
  db:
    image: ${PINNED}
    ports: ["5432:5432"]
    environment:
      POSTGRES_PASSWORD: secret
`;
    const f = { ...emptyConnectorForm(), name: 'PG' };
    const result = applyComposeToForm(f, yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.form.services).toEqual([
      expect.objectContaining({
        name: 'db',
        image: PINNED,
        ports: [5432],
        env: { POSTGRES_PASSWORD: 'secret', PGDATA: '/var/lib/postgresql/data/pgdata' },
        writablePaths: ['/var/lib/postgresql/data', '/var/run/postgresql', '/tmp'],
      }),
    ]);
    expect(result.added).toEqual([
      expect.objectContaining({ service: 'db', env: { PGDATA: '/var/lib/postgresql/data/pgdata' } }),
    ]);
    expect(result.notAdded).toEqual([]);
    expect(result.drops).toEqual([]);
    expect(result.invalid).toEqual([]);
  });

  it('a postgres at the path cap comes back with a note', () => {
    // 15 of the file's own folders plus /tmp leaves no room for Postgres's two.
    const tmpfs = JSON.stringify(Array.from({ length: 15 }, (_, i) => `/own/${i}`));
    const yaml = `services:\n  db:\n    image: ${PINNED}\n    tmpfs: ${tmpfs}\n`;
    const result = applyComposeToForm(emptyConnectorForm(), yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.notAdded).toEqual([
      { service: 'db', why: expect.stringContaining('at most 16 writable paths') },
    ]);
  });

  // The importer's table and the starter chips both know Mongo's and Kafka's
  // folders (invariant 4): if they drift, the importer would add something a
  // chip already declares, or the chip would miss something the importer knows.
  it('every starter example already declares what the importer knows it needs', () => {
    for (const ex of STARTER_SERVICE_EXAMPLES) {
      const yaml = `services:\n  s:\n    image: "${ex.service.image}"\n    tmpfs: ${JSON.stringify(ex.service.writablePaths)}\n`;
      const result = applyComposeToForm(emptyConnectorForm(), yaml);
      expect(result.ok, ex.label).toBe(true);
      if (!result.ok) continue;
      expect(result.added, ex.label).toEqual([]);
      expect(result.notAdded, ex.label).toEqual([]);

      // And the other way round: with no folders declared, the importer adds
      // exactly the starter's, so a starter can't quietly gain a folder the
      // importer would leave out.
      const bare = applyComposeToForm(emptyConnectorForm(), `services:\n  s:\n    image: "${ex.service.image}"\n`);
      expect(bare.ok, ex.label).toBe(true);
      if (!bare.ok) continue;
      expect(bare.notAdded, ex.label).toEqual([]);
      expect(new Set(bare.form.services[0]!.writablePaths), ex.label).toEqual(new Set(ex.service.writablePaths));
    }
  });

  it('applyComposeToForm surfaces dropped unsafe fields and un-pinned-image flags', () => {
    const yaml = `
services:
  db:
    image: ${PINNED}
    privileged: true
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
  cache:
    image: redis:7
`;
    const f = { ...emptyConnectorForm(), name: 'PG' };
    const result = applyComposeToForm(f, yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // db crossed (pinned), with privileged + the socket volume dropped + reported.
    expect(result.form.services.map((s) => s.name)).toEqual(['db']);
    const fields = result.drops.map((d) => d.field);
    expect(fields).toContain('privileged');
    expect(fields).toContain('volumes');
    // redis:7 is un-pinned → flagged invalid for the author to pin.
    expect(result.invalid.map((i) => i.name)).toEqual(['cache']);
  });

  it('applyComposeToForm returns ok:false on unusable paste (not YAML / no services)', () => {
    const f = { ...emptyConnectorForm(), name: 'PG' };
    expect(applyComposeToForm(f, '- not a mapping').ok).toBe(false);
    expect(applyComposeToForm(f, 'version: "3"').ok).toBe(false);
  });

  it('applyComposeToForm REPLACES existing services (not append) so re-paste is idempotent', () => {
    const f = {
      ...emptyConnectorForm(),
      name: 'PG',
      services: [{ name: 'old', image: PINNED, ports: [1], env: {}, writablePaths: [] }],
    };
    const yaml = `services:\n  db:\n    image: ${PINNED}\n`;
    const result = applyComposeToForm(f, yaml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.form.services.map((s) => s.name)).toEqual(['db']);
  });

  // --- on-demand compose profiles (Task 1.6) -----------------------------

  const PROFILED = `
services:
  db:
    image: ${PINNED}
    profiles: [dev]
  cache:
    image: redis:7
    profiles: [dev]
    depends_on: [db]
  web:
    image: ${PINNED}
    profiles: [ci]
`;

  it('picking a profile re-translates and keeps the mode', () => {
    const f = { ...emptyConnectorForm(), servicesMode: 'on-demand' as const };
    const dev = applyComposeToForm(f, PROFILED, 'dev');
    expect(dev.ok).toBe(true);
    if (!dev.ok) return;
    expect(dev.form.composeProfile).toBe('dev');
    expect(dev.form.servicesMode).toBe('on-demand');
    expect(dev.profiles.sort()).toEqual(['ci', 'dev']);
    expect(dev.form.services.map((s) => s.name)).toEqual(['db']);
    const ci = applyComposeToForm(dev.form, PROFILED, 'ci');
    if (!ci.ok) throw new Error('expected ok');
    expect(ci.form.composeProfile).toBe('ci');
    expect(ci.form.servicesMode).toBe('on-demand');
    expect(ci.form.services.map((s) => s.name)).toEqual(['web']);
  });

  it('pinning replaces tags in the saved services, in start order', () => {
    const f = emptyConnectorForm();
    const r = applyComposeToForm(f, PROFILED, 'dev');
    if (!r.ok) throw new Error('expected ok');
    expect(r.form.drafts.map((d) => d.image)).toEqual(['redis:7']);
    expect(servicesProblem(r.form)).toMatch(/cache/);
    const pinned = `redis@sha256:${'b'.repeat(64)}`;
    const out = applyPinResults(r.form, [{ image: 'redis:7', pinned }]);
    expect(out.errors).toEqual({});
    expect(out.form.drafts).toEqual([]);
    expect(out.form.services.map((s) => [s.name, s.image])).toEqual([
      ['db', PINNED],
      ['cache', pinned],
    ]);
    expect(out.form.pinned).toEqual({ 'redis:7': pinned });
    expect(capabilitiesFromForm(out.form).services?.map((s) => s.name)).toEqual(['db', 'cache']);
    expect(servicesProblem(out.form)).toBeNull();
  });

  it('a failed pin keeps the draft, reports the error, and blocks saving', () => {
    const r = applyComposeToForm(emptyConnectorForm(), PROFILED, 'dev');
    if (!r.ok) throw new Error('expected ok');
    const out = applyPinResults(r.form, [{ image: 'redis:7', error: 'not found' }]);
    expect(out.errors).toEqual({ cache: 'We couldn’t find it: not found' });
    expect(out.form.drafts).toHaveLength(1);
    expect(servicesProblem(out.form)).not.toBeNull();
  });

  it('app services are listed, not saved', () => {
    const yaml = `services:\n  db:\n    image: ${PINNED}\n  app:\n    image: ${PINNED}\n    volumes:\n      - ./src:/app\n`;
    const r = applyComposeToForm(emptyConnectorForm(), yaml);
    if (!r.ok) throw new Error('expected ok');
    expect(r.form.appServices).toEqual([{ service: 'app', reason: 'mounts-source' }]);
    expect(capabilitiesFromForm(r.form).services?.map((s) => s.name)).toEqual(['db']);
  });

  it('a pasted file that yields no services blocks saving', () => {
    const r = applyComposeToForm(emptyConnectorForm(), PROFILED.replace(/profiles: \[ci\]/, 'profiles: [dev]').replace(/\n  db:[\s\S]*$/, '\n  x:\n    image: ' + PINNED + '\n    profiles: [dev]\n'));
    if (!r.ok) throw new Error('expected ok');
    expect(r.form.services).toEqual([]);
    expect(servicesProblem(r.form)).toMatch(/No services came in/);
    expect(servicesProblem(emptyConnectorForm())).toBeNull();
  });

  it('two services on the same port block saving, in plain words (A1)', () => {
    const form = {
      ...emptyConnectorForm(),
      services: [
        { name: 'db', image: PINNED, ports: [5432], env: {}, writablePaths: [] },
        { name: 'db-test', image: PINNED, ports: [5432], env: {}, writablePaths: [] },
      ],
    };
    expect(servicesProblem(form)).toBe(
      '“db” and “db-test” both use port 5432. Here they share one network, so change the port on one of them.',
    );
  });

  it('A8c: a file whose services are all the person’s own app says so, with no group to pick', () => {
    const r = applyComposeToForm(emptyConnectorForm(), `services:\n  app:\n    build: .\n    image: ${PINNED}\n`);
    if (!r.ok) throw new Error('expected ok');
    expect(r.form.services).toEqual([]);
    const msg = servicesProblem(r.form);
    expect(msg).toBe('Everything in your file runs your own code, so no services came in. The agent runs that in its sandbox. Add a database or cache by hand if it needs one.');
    expect(msg).not.toMatch(/group/i);
  });

  it('more than 8 services needs on-demand', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      name: `s${i}`, image: PINNED, ports: [], env: {}, writablePaths: [],
    }));
    const off = { ...emptyConnectorForm(), services: many };
    expect(servicesProblem(off)).toMatch(/Start only when needed/);
    expect(servicesProblem({ ...off, servicesMode: 'on-demand' })).toBeNull();
    expect(
      servicesProblem({ ...off, servicesMode: 'on-demand', services: [...many, ...many] }),
    ).toMatch(/16/);
    expect(capabilitiesFromForm({ ...off, servicesMode: 'on-demand' }).servicesMode).toBe('on-demand');
    expect(capabilitiesFromForm(off).servicesMode).toBeUndefined();
  });

  // --- oauth credential slots (Task 8) ------------------------------------

  it('round-trips an oauth slot through form <-> capabilities', () => {
    const caps = {
      allowedHosts: ['mcp.example.com'], packages: { npm: [], pypi: [] }, mcpServers: [],
      credentials: [{ slot: 'MCP_TOKEN', kind: 'oauth', server: 'example', scopes: ['read'] }],
    };
    const form = formFromConnector({ id:'x', name:'X', description:'', usageNote:'',
      keyMode:'personal',
      createdAt:'', updatedAt:'', capabilities: caps as never });
    expect(form.credentialSlots[0]).toMatchObject({ kind: 'oauth', server: 'example' });
    const back = capabilitiesFromForm(form);
    expect(back.credentials[0]).toMatchObject({ kind: 'oauth', server: 'example', scopes: ['read'] });
  });

  it('still round-trips an api-key slot unchanged (back-compat)', () => {
    const caps = { allowedHosts: [], packages: { npm: [], pypi: [] }, mcpServers: [],
      credentials: [{ slot: 'X', kind: 'api-key', description: 'tok' }] };
    const form = formFromConnector({ id:'x', name:'X', description:'', usageNote:'',
      keyMode:'personal',
      createdAt:'', updatedAt:'', capabilities: caps as never });
    expect(form.credentialSlots[0]).toMatchObject({ kind: 'api-key', description: 'tok' });
    expect(capabilitiesFromForm(form).credentials[0]).toMatchObject({ slot: 'X', kind: 'api-key', description: 'tok' });
  });

  it('summaryToForm carries the metadata subset', () => {
    const partial = summaryToForm({
      id: 'org-github',
      name: 'Org GitHub',
      description: 'd',
      usageNote: 'u',
      keyMode: 'workspace',
      createdAt: 'x',
      updatedAt: 'y',
    });
    expect(partial.connectorId).toBe('org-github');
    expect(partial).not.toHaveProperty('defaultAttached');
    expect(partial.keyMode).toBe('workspace');
  });
});

describe('STARTER_SERVICE_EXAMPLES (TASK-159)', () => {
  it('ships a small set — examples, not a catalog', () => {
    // A guard rail against this constant quietly growing into a registry. If a
    // future example is genuinely proven, bump the bound deliberately.
    expect(STARTER_SERVICE_EXAMPLES.length).toBeGreaterThanOrEqual(2);
    expect(STARTER_SERVICE_EXAMPLES.length).toBeLessThanOrEqual(4);
  });

  it('every example parses as a valid, digest-pinned ServiceDescriptor', () => {
    for (const ex of STARTER_SERVICE_EXAMPLES) {
      expect(ex.label.length).toBeGreaterThan(0);
      expect(ex.description.length).toBeGreaterThan(0);
      // The canonical schema enforces digest-pinning + absolute writablePaths +
      // caps; if an example drifts off-shape it fails here, not in production.
      const parsed = ServiceDescriptorSchema.parse(ex.service);
      expect(parsed.image).toMatch(/@sha256:[0-9a-f]{64}$/);
      for (const p of parsed.writablePaths) expect(p.startsWith('/')).toBe(true);
    }
  });

  it('carries the proven Mongo + Kafka-native pins and writable paths exactly', () => {
    const byLabel = (label: string) =>
      STARTER_SERVICE_EXAMPLES.find((e) => e.label === label)?.service;

    const mongo = byLabel('MongoDB');
    expect(mongo?.image).toBe(
      'docker.io/library/mongo@sha256:4b5bf3c2bb7516164f6dcb44acce4fdcb428abfe5771a1128304a0f34ab9ff7c',
    );
    expect(mongo?.writablePaths).toEqual(['/data/db', '/tmp']);

    const kafka = byLabel('Kafka (native)');
    expect(kafka?.image).toBe(
      'docker.io/apache/kafka-native@sha256:c20b97f0a3990771f52bf7855ccb9ae82ac683a357a101482ba349dfb2ae0cdb',
    );
    expect(kafka?.writablePaths).toEqual([
      '/var/lib/kafka/data',
      '/tmp',
      '/opt/kafka/config',
      '/opt/kafka/logs',
      '/mnt/shared/config',
    ]);
  });
});

describe('endpointChangedServers (TASK-758)', () => {
  const http = (name: string, url: string) => ({
    name,
    transport: 'http' as const,
    url,
    allowedHosts: [],
    credentials: [],
  });

  it('names a kept-name server whose url changed', () => {
    expect(endpointChangedServers([http('a', 'https://one/')], [http('a', 'https://two/')])).toEqual(['a']);
  });

  it('ignores unchanged, added, removed and renamed servers', () => {
    expect(endpointChangedServers([http('a', 'https://one/')], [http('a', 'https://one/')])).toEqual([]);
    expect(endpointChangedServers([http('a', 'https://one/')], [http('b', 'https://two/')])).toEqual([]);
    expect(endpointChangedServers([], [http('a', 'https://one/')])).toEqual([]);
    expect(endpointChangedServers([http('a', 'https://one/')], [])).toEqual([]);
  });
});

describe('TOOL_PERMISSIONS_RESET_FAILED (TASK-758)', () => {
  it('is the exact wire string @ax/connectors answers in the 503 body', () => {
    // Pinned to the literal on purpose: the server side is pinned to the same
    // literal in packages/connectors tool-permission-routes.test.ts, so a
    // drift on either side reddens a test instead of silently falling back to
    // the generic "couldn't save" message.
    expect(TOOL_PERMISSIONS_RESET_FAILED).toBe('tool-permissions-reset-failed');
    expect(isToolPermissionsResetFailure(new Error('tool-permissions-reset-failed'))).toBe(true);
    expect(isToolPermissionsResetFailure(new Error('connector id taken'))).toBe(false);
    expect(isToolPermissionsResetFailure('tool-permissions-reset-failed')).toBe(false);
  });
});

describe('CONNECTOR_SIGN_OUT_FAILED (TASK-887)', () => {
  it('is the exact wire string @ax/connectors answers in the 503 body', () => {
    // Pinned to the literal on purpose, the sibling of the TASK-758 pin above:
    // a drift on either side reddens a test instead of silently falling back
    // to the generic "couldn't save" message.
    expect(CONNECTOR_SIGN_OUT_FAILED).toBe('connector-sign-out-failed');
    expect(isConnectorSignOutFailure(new Error('connector-sign-out-failed'))).toBe(true);
    expect(isConnectorSignOutFailure(new Error('tool-permissions-reset-failed'))).toBe(false);
    expect(isConnectorSignOutFailure('connector-sign-out-failed')).toBe(false);
  });

  it('the message the editors show is pinned word for word, and never says settings are unchanged', () => {
    // Every editor test renders this constant, so a revert of its text would
    // stay green there. Pinned here instead. A save that fails part way may
    // already have signed some agents out, so "nothing changed" would be a lie.
    expect(CONNECTOR_SIGN_OUT_FAILED_MESSAGE).toBe(
      'We couldn’t finish signing everyone out of this connector, so we didn’t save your changes. Some agents may need to sign in again. Try saving again in a moment.',
    );
    expect(CONNECTOR_SIGN_OUT_FAILED_MESSAGE).not.toMatch(/unchanged/);
  });
});

// Slice 2a — a non-owner admin may relabel a shared connector but the server
// refuses (403 owner-only-change) a save whose capabilities differ from the
// stored ones. The legacy editor sends capabilitiesFromForm(formFromConnector(c))
// for an untouched connector, so for one with no MCP servers that round trip
// must reproduce the stored capabilities exactly (the same fixtures
// @ax/connectors' admin-routes test PATCHes cross-owner and expects a 200).
describe('an untouched no-server connector round-trips its capabilities', () => {
  const cases: Array<[string, Connector['capabilities']]> = [
    ['direct API', {
      allowedHosts: ['api.billing.example.com'],
      credentials: [{ slot: 'BILLING_KEY', kind: 'api-key', description: 'API key' }],
      mcpServers: [],
      packages: { npm: [], pypi: [] },
    }],
    ['command-line tool', {
      allowedHosts: ['registry.npmjs.org', 'api.billing.example.com'],
      credentials: [{ slot: 'BILLING_KEY', kind: 'api-key' }],
      mcpServers: [],
      packages: { npm: ['billing-cli'], pypi: [] },
    }],
  ];
  for (const [kind, capabilities] of cases) {
    it(kind, () => {
      const c = baseConnector({ capabilities });
      expect(capabilitiesFromForm({ ...formFromConnector(c), name: 'Renamed' })).toStrictEqual(capabilities);
    });
  }
});
