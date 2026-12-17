// Guard: the @project-ax/eslint-plugin-ui rules are wired into the repo lint
// for packages/channel-web, with today's violations frozen in
// eslint-suppressions.json (ESLint bulk suppressions).
//
// The Node API (`ESLint#lintText`) does NOT apply suppressions, so the
// lintText tests lint NEW file paths and see the raw rule behaviour. The last one
// drives the real CLI, which is where suppressions (and the "unused
// suppression" failure that keeps the ratchet one-way) live.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { beforeAll, describe, it, expect } from 'vitest';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('ui lint wiring', () => {
  let eslint;
  beforeAll(() => {
    eslint = new ESLint({ cwd: REPO_ROOT });
  }, 120_000);

  async function lint(code, filePath) {
    const [res] = await eslint.lintText(code, { filePath: join(REPO_ROOT, filePath) });
    return res.messages;
  }

  it('new channel-web file with an arbitrary value errors', async () => {
    const messages = await lint(
      'export const X = () => <div className="p-[3px]" />;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    const hit = messages.find((m) => m.ruleId === 'ax-ui/no-arbitrary-values');
    expect(hit).toBeDefined();
    expect(hit.severity).toBe(2);
  });

  it('new channel-web file with a style prop errors', async () => {
    const messages = await lint(
      'export const X = () => <p style={{ margin: 0 }} />;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    const hit = messages.find((m) => m.ruleId === 'ax-ui/no-style-prop');
    expect(hit).toBeDefined();
    expect(hit.severity).toBe(2);
  });

  // Ruling R15 (2026-11-24): className and raw elements are errors (S2a).
  // Shadcn imports were banned per area as S3-S8 replaced each primitive; S8-1 banned the last six
  // (button, separator, spinner, toggle, toggle-group; alert was already listed) and deleted
  // src/components/ui/.
  it('new file with className and a raw element errors', async () => {
    const messages = await lint(
      'export const X = () => <div className="flex gap-2" />;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    for (const id of ['ax-ui/no-classname', 'ax-ui/no-raw-elements']) {
      const hit = messages.find((m) => m.ruleId === id);
      expect(hit, id).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  // S8-1: the package Button, IconButton, ToggleGroup, Divider and Notice replace the last shadcn modules.
  it('a new channel-web file importing the shadcn button, separator, spinner, toggle, toggle-group or alert errors', async () => {
    for (const mod of ['button', 'separator', 'spinner', 'toggle', 'toggle-group', 'alert']) {
      const messages = await lint(
        `import * as M from '@/components/ui/${mod}';\nexport const X = M;\n`,
        'packages/channel-web/src/components/NewThing.tsx',
      );
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-internal-imports');
      expect(hit, mod).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  // S8-1 review: a relative import is the shape Task 5's census missed (ErrorBoundary and UserMenu imported
  // './ui/button'), so the ban is pinned on relative paths too, from beside the directory and from another folder.
  it('a new channel-web file importing a shadcn module by a relative path errors', async () => {
    const cases = [];
    for (const mod of ['button', 'separator', 'spinner', 'toggle', 'toggle-group', 'alert']) {
      cases.push([`./ui/${mod}`, 'packages/channel-web/src/components/NewThing.tsx']);
      cases.push([`../components/ui/${mod}`, 'packages/channel-web/src/lib/NewThing.tsx']);
      cases.push([`../../components/ui/${mod}`, 'packages/channel-web/src/components/workspace/NewThing.tsx']);
    }
    for (const [spec, file] of cases) {
      const messages = await lint(`import * as M from '${spec}';\nexport const X = M;\n`, file);
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-internal-imports');
      expect(hit, `${spec} from ${file}`).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  // S8-1 final review: the page side bans every shadcn module, not a name list, so one re-added under
  // src/components/ui/ (components.json is deleted) can't be imported on a page either.
  it('a new channel-web page importing any shadcn module, listed or not, errors', async () => {
    const cases = [
      ['@/components/ui/accordion', 'packages/channel-web/src/components/NewThing.tsx'],
      ['./ui/accordion', 'packages/channel-web/src/components/NewThing.tsx'],
      ['../components/ui/scroll-area', 'packages/channel-web/src/lib/NewThing.tsx'],
    ];
    for (const [spec, file] of cases) {
      const messages = await lint(`import * as M from '${spec}';\nexport const X = M;\n`, file);
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-internal-imports');
      expect(hit, `${spec} from ${file}`).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  // The control: the full ban is about components/ui, so a page's ordinary imports still pass.
  it('a new channel-web page importing the package or its own modules passes the import ban', async () => {
    const cases = [
      ["import { Button } from '@project-ax/ui';\nexport const X = Button;\n", 'packages/channel-web/src/components/NewThing.tsx'],
      ["import * as M from '@/lib/focus-after-removal';\nexport const X = M;\n", 'packages/channel-web/src/components/NewThing.tsx'],
      ["import * as M from './ui-helpers';\nexport const X = M;\n", 'packages/channel-web/src/components/NewThing.tsx'],
    ];
    for (const [code, file] of cases) {
      const messages = await lint(code, file);
      expect(messages.map((m) => m.ruleId), code).not.toContain('ax-ui/no-internal-imports');
    }
  });

  // S5a: the frame and its rows. AppShell renders the page's one <main>, and Sidebar its <aside> and <nav>; a footer
  // goes in Sidebar's footer slot, and a NavSection on its own is a <nav>.
  it('a new channel-web file with a raw <main>, <aside>, <footer> or <nav> errors', async () => {
    const messages = await lint(
      'export const X = () => <><aside /><main /><footer /><nav /></>;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    for (const tag of ['main', 'aside', 'footer', 'nav']) {
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-raw-elements' && m.message.includes(`<${tag}>`));
      expect(hit, tag).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  // S6a-1: Menu, Tooltip, Tabs and DataTable replace the shadcn modules and the raw table parts.
  it('a new channel-web file importing the shadcn menu, tooltip, tabs or table errors', async () => {
    for (const mod of ['dropdown-menu', 'tooltip', 'tabs', 'table']) {
      const messages = await lint(
        `import * as M from '@/components/ui/${mod}';\nexport const X = M;\n`,
        'packages/channel-web/src/components/NewThing.tsx',
      );
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-internal-imports');
      expect(hit, mod).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  it('a new channel-web file with a raw <table>, <tr> or <td> errors', async () => {
    const messages = await lint(
      'export const X = () => <table><tbody><tr><td /></tr></tbody></table>;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    for (const tag of ['table', 'tr', 'td']) {
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-raw-elements' && m.message.includes(`<${tag}>`));
      expect(hit, tag).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  // S6a-2: the field components, Form and Fieldset replace the shadcn field modules and the raw form tags.
  it('a new channel-web file importing the shadcn input, field or command errors', async () => {
    for (const mod of ['input', 'field', 'command']) {
      const messages = await lint(
        `import * as M from '@/components/ui/${mod}';\nexport const X = M;\n`,
        'packages/channel-web/src/components/NewThing.tsx',
      );
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-internal-imports');
      expect(hit, mod).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  it('a new channel-web file with a raw <form> errors', async () => {
    const messages = await lint(
      'export const X = () => <form />;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    const hit = messages.find((m) => m.ruleId === 'ax-ui/no-raw-elements' && m.message.includes('<form>'));
    expect(hit).toBeDefined();
    expect(hit.severity).toBe(2);
  });

  // S7-2: Image, Frame and Progress replace the raw media tags and the shadcn progress module. Frame owns the
  // sandbox, permissions and referrer policy, so a raw <iframe> in a page is a frame without them.
  it('a new channel-web file with a raw <img>, <iframe> or <progress> errors', async () => {
    const messages = await lint(
      'export const X = () => <><img src="x" alt="" /><iframe title="x" /><progress value={1} /></>;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    for (const tag of ['img', 'iframe', 'progress']) {
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-raw-elements' && m.message.includes(`<${tag}>`));
      expect(hit, tag).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  // S7b-1: CodeBlock replaces the raw <pre>. It draws tool input, file text and bundle diffs as text nodes,
  // ltr and translate="no", so a raw <pre> in a page is code without those.
  it('a new channel-web file with a raw <pre> errors', async () => {
    const messages = await lint(
      'export const X = () => <pre>x</pre>;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    const hit = messages.find((m) => m.ruleId === 'ax-ui/no-raw-elements' && m.message.includes('<pre>'));
    expect(hit).toBeDefined();
    expect(hit.severity).toBe(2);
  });

  // S5b-2b: the files trail is Inline + Button + Text, so the shadcn breadcrumb module is gone, and a raw <header>
  // is a page header without PageHeader's single h1 and focus rules.
  it('a new channel-web file with a raw <header> errors', async () => {
    const messages = await lint(
      'export const X = () => <header>x</header>;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    const hit = messages.find((m) => m.ruleId === 'ax-ui/no-raw-elements' && m.message.includes('<header>'));
    expect(hit).toBeDefined();
    expect(hit.severity).toBe(2);
  });

  it('a new channel-web file importing the shadcn breadcrumb errors', async () => {
    const messages = await lint(
      "import * as M from '@/components/ui/breadcrumb';\nexport const X = M;\n",
      'packages/channel-web/src/components/NewThing.tsx',
    );
    const hit = messages.find((m) => m.ruleId === 'ax-ui/no-internal-imports');
    expect(hit).toBeDefined();
    expect(hit.severity).toBe(2);
  });

  it('a new channel-web file importing the shadcn progress errors', async () => {
    const messages = await lint(
      "import * as M from '@/components/ui/progress';\nexport const X = M;\n",
      'packages/channel-web/src/components/NewThing.tsx',
    );
    const hit = messages.find((m) => m.ruleId === 'ax-ui/no-internal-imports');
    expect(hit).toBeDefined();
    expect(hit.severity).toBe(2);
  });

  // S8-6: src/components/ui/ no longer exists and nothing can recreate it, so a file there is linted like any page.
  it('a file under src/components/ui is linted like any page', async () => {
    const messages = await lint(
      'export const X = () => <div className="p-[3px]"/>;',
      'packages/channel-web/src/components/ui/button.tsx',
    );
    const ids = messages.map((m) => m.ruleId);
    for (const id of ['ax-ui/no-arbitrary-values', 'ax-ui/no-classname', 'ax-ui/no-raw-elements']) {
      expect(ids, id).toContain(id);
    }
  });

  it('S8-6: the page rules run at full scope', async () => {
    const config = await eslint.calculateConfigForFile(join(REPO_ROOT, 'packages/channel-web/src/components/NewThing.tsx'));
    for (const id of ['ax-ui/no-classname', 'ax-ui/no-raw-elements']) {
      const v = config.rules[id];
      expect(v === 'error' || v === 2 || (Array.isArray(v) && v.length === 1 && (v[0] === 'error' || v[0] === 2)), id).toBe(true);
    }
    const probe = async (code) => (await lint(code, 'packages/channel-web/src/components/NewThing.tsx')).map((m) => m.ruleId);
    const bad = await probe(
      "import { Check } from 'lucide-react';\nexport const X = () => <><section /><button /><a href=\"x\" /><Check className=\"x\" /></>;\n",
    );
    expect(bad.filter((r) => r === 'ax-ui/no-raw-elements')).toHaveLength(3);
    expect(bad.filter((r) => r === 'ax-ui/no-classname')).toHaveLength(1);
    const p = await probe("import { Text } from '@project-ax/ui';\nexport const X = () => <><p /></>;\n");
    expect(p).toContain('ax-ui/no-raw-elements');
    const ok = await probe(
      "import { Text } from '@project-ax/ui';\nexport const X = () => <Text><strong>a</strong><bdi>b</bdi><s>c</s><q>d</q></Text>;\n",
    );
    expect(ok.filter((r) => r?.startsWith('ax-ui/'))).toEqual([]);
  });

  // S8-6 final review F1: with no options the rule is default-deny, so a tag outside its table
  // (an unsandboxed <object>, a page-wide <style>) errors too, with the generic message.
  it('S8-6: a page can\'t use a raw <object> or <style>', async () => {
    const messages = await lint(
      'export const X = () => <><object data="x" /><style>{"p{}"}</style></>;',
      'packages/channel-web/src/components/NewThing.tsx',
    );
    for (const tag of ['object', 'style']) {
      const hit = messages.find((m) => m.ruleId === 'ax-ui/no-raw-elements' && m.message.startsWith(`<${tag}> is not a page element`));
      expect(hit, tag).toBeDefined();
      expect(hit.severity).toBe(2);
      expect(hit.message).toContain('ax-ui skill');
    }
  });

  it('cross-plugin import still errors in channel-web', async () => {
    const messages = await lint(
      "import x from '@ax/agents/src/x';\nexport const y = x;\n",
      'packages/channel-web/src/components/NewThing.tsx',
    );
    expect(
      messages.some(
        (m) => m.ruleId === '@typescript-eslint/no-restricted-imports' && m.severity === 2,
      ),
    ).toBe(true);
  });

  // S2c: the composites escape hatch. src/composites/ has its own block; pages
  // reach a composite only through CustomSection.
  const COMPOSITE = 'packages/channel-web/src/composites/Probe.tsx';
  const PAGE = 'packages/channel-web/src/components/NewThing.tsx';
  const probe = (jsx, imports = '') =>
    `import { defineComposite } from '@project-ax/ui';\n${imports}` +
    `export const Probe = defineComposite({ name: 'Probe', purpose: 'Wiring probe', render: () => ${jsx} });\n`;
  const axUiIds = (messages) => messages.map((m) => m.ruleId).filter((id) => id?.startsWith('ax-ui/'));

  it('a composite may use ax- classes and raw elements', async () => {
    const messages = await lint(probe('<section className="ax-flex ax-gap-sm"><p>x</p></section>'), COMPOSITE);
    expect(axUiIds(messages)).toEqual([]);
  });

  it("a composite can't use legacy Tailwind, style, arbitrary values or shadcn", async () => {
    const cases = [
      [probe('<section className="flex" />'), 'ax-ui/composites-only-preset'],
      [probe('<section style={{}} />'), 'ax-ui/no-style-prop'],
      [probe('<section className="ax-p-[3px]" />'), 'ax-ui/no-arbitrary-values'],
      // `accordion` was never a channel-web module: any components/ui import is banned here.
      [probe('<Accordion />', "import { Accordion } from '@/components/ui/accordion';\n"), 'ax-ui/no-internal-imports'],
    ];
    for (const [code, id] of cases) {
      const hit = (await lint(code, COMPOSITE)).find((m) => m.ruleId === id);
      expect(hit, id).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  it('a composite is defined with defineComposite', async () => {
    const messages = await lint('export function Probe() { return null; }\n', COMPOSITE);
    const hit = messages.find((m) => m.ruleId === 'ax-ui/define-composite');
    expect(hit).toBeDefined();
    expect(hit.severity).toBe(2);
  });

  it('Tailwind outside composites fails', async () => {
    const cases = [
      ['export const X = () => <div className="flex" />;\n', 'ax-ui/no-classname'],
      [
        "import { Button } from '@project-ax/ui';\nexport const X = () => <Button className=\"ax-mt-md\" />;\n",
        'ax-ui/composites-only-preset',
      ],
    ];
    for (const [code, id] of cases) {
      const hit = (await lint(code, PAGE)).find((m) => m.ruleId === id);
      expect(hit, id).toBeDefined();
      expect(hit.severity).toBe(2);
    }
  });

  it('CustomSection needs a reason and one composite', async () => {
    const page = (jsx) =>
      "import { CustomSection } from '@project-ax/ui';\nimport { Probe } from '@/composites/Probe';\n" +
      `export const X = () => ${jsx};\n`;
    for (const jsx of ['<CustomSection><Probe /></CustomSection>', '<CustomSection reason="x"><div /></CustomSection>']) {
      const hit = (await lint(page(jsx), PAGE)).find((m) => m.ruleId === 'ax-ui/custom-section');
      expect(hit, jsx).toBeDefined();
      expect(hit.severity).toBe(2);
    }
    const ok = await lint(page('<CustomSection reason="No pattern for a probe."><Probe /></CustomSection>'), PAGE);
    expect(ok.map((m) => m.ruleId)).not.toContain('ax-ui/custom-section');
  });

  it('the composites block keeps every inherited rule', async () => {
    const config = await eslint.calculateConfigForFile(join(REPO_ROOT, COMPOSITE));
    const severity = (id) => {
      const v = config.rules[id];
      const s = Array.isArray(v) ? v[0] : v;
      return typeof s === 'number' ? s : { off: 0, warn: 1, error: 2 }[s];
    };
    for (const name of [
      'no-style-prop',
      'no-arbitrary-values',
      'custom-section',
      'composites-only-preset',
      'define-composite',
      'no-internal-imports',
    ]) {
      expect(severity(`ax-ui/${name}`), name).toBe(2);
    }
    expect(config.rules['ax-ui/no-internal-imports'][1]).toEqual({});
    for (const name of ['no-classname', 'no-raw-elements']) {
      expect(severity(`ax-ui/${name}`), name).toBe(0);
    }
  });

  it('unpruned suppressions fail lint', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ui-suppress-'));
    const loc = join(dir, 'eslint-suppressions.json');
    // A real channel-web file with no ax-ui violations, so the suppression can never occur.
    // The count is absurdly high on purpose: a future real violation in main.tsx (or
    // several) must not be able to "use up" the fake entry and turn this test green
    // for the wrong reason.
    const file = 'packages/channel-web/src/main.tsx';
    writeFileSync(loc, JSON.stringify({ [file]: { 'ax-ui/no-arbitrary-values': { count: 100000 } } }));
    const r = spawnSync(
      'pnpm',
      ['exec', 'eslint', file, '--suppressions-location', loc],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    expect(r.status).not.toBe(0);
    expect(`${r.stdout}${r.stderr}`).toContain('There are suppressions left that do not occur anymore');
  }, 120_000);
});
