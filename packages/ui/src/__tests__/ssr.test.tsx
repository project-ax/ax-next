import { renderToString } from 'react-dom/server';
import { createRef } from 'react';
import { describe, expect, it } from 'vitest';
import { Copy, Paperclip, Plus, Search } from 'lucide-react';
import { Announcer, AppShell, Button, Checkbox, CodeBlock, Combobox, Composer, DetailPage, Disclosure, Divider, Fieldset, FilePicker, Form, FormActions, SaveBar, Frame, Image, Progress, RadioGroup, Switch, Grid, Heading, IconButton, Inline, List, ListPage, ListRow, Markdown, Menu, MenuGroup, MenuItem, MenuRadioGroup, MenuSub, DataTable, Notice, Popover, Section, Select, SettingsPage, Stack, StatusBadge, Tabs, Text, TextArea, TextField, Thread, Message, Tooltip, WorkspacePage, FormDialog } from '../index.js';
import type { SpaceToken } from '../index.js';
import { BasePage, FocusPage } from '../index.js';

const gaps: SpaceToken[] = ['none', 'xs', 'sm', 'md', 'lg', 'xl', 'section'];

describe('SSR', () => {
  it('no component emits inline style', () => {
    const out: string[] = [];
    for (const gap of gaps) {
      for (const align of ['start', 'center', 'end', 'stretch'] as const) out.push(renderToString(<Stack gap={gap} align={align}>x</Stack>));
      for (const align of ['start', 'center', 'end', 'baseline'] as const)
        for (const justify of ['start', 'between', 'end'] as const)
          out.push(renderToString(<Inline gap={gap} align={align} justify={justify} wrap>x</Inline>));
      for (const c of [1, 2, 3, 4, 5, 6, 7] as const) out.push(renderToString(<Grid columns={c} gap={gap}>x</Grid>));
    }
    out.push(renderToString(<Grid columns={{ base: 1, md: 2, lg: 3 }}>x</Grid>));
    out.push(renderToString(<Divider />), renderToString(<Divider orientation="vertical" />));
    for (const role of ['body', 'body-strong', 'meta', 'caption', 'code'] as const)
      out.push(renderToString(<Text role={role}>x</Text>), renderToString(<Text role={role} inline truncate>x</Text>));
    for (const role of ['display', 'title', 'heading', 'subheading'] as const) out.push(renderToString(<Heading role={role}>x</Heading>));
    out.push(renderToString(<Heading>x</Heading>));
    out.push(
      renderToString(<Section title="x">y</Section>),
      renderToString(
        <Section title="x" titleHidden scope="workspace" description="d" action={<button>a</button>}>
          y
        </Section>,
      ),
    );
    const header = {
      description: 'd',
      back: { label: 'chat', onBack: () => {} },
      actions: <button>a</button>,
      primaryAction: <button>p</button>,
      scope: 'workspace',
    } as const;
    out.push(
      renderToString(<ListPage title="x">y</ListPage>),
      renderToString(<ListPage title="x" {...header}>y</ListPage>),
      renderToString(<SettingsPage title="x">y</SettingsPage>),
      renderToString(<SettingsPage title="x" {...header}>y</SettingsPage>),
      renderToString(<DetailPage title="x" {...header}>y</DetailPage>),
      renderToString(<DetailPage title="x" {...header} back={{ label: 'Tasks', href: '/t' }} status={<b>s</b>}>y</DetailPage>),
    );
    for (const body of ['scroll', 'fill'] as const)
      out.push(
        renderToString(<WorkspacePage title="x" body={body}>y</WorkspacePage>),
        renderToString(<WorkspacePage title="x" body={body} {...header} top={<p>t</p>} footer={<p>f</p>}>y</WorkspacePage>),
      );
    for (const compact of [false, true])
      out.push(
        renderToString(
          <AppShell sidebar={<div />} compact={compact} navLabel="Navigation">
            <ListPage title="x" {...header}>y</ListPage>
          </AppShell>,
        ),
        renderToString(
          <AppShell sidebar={<div />} compact={compact} navLabel="Navigation">
            <WorkspacePage title="x" {...header} top={<p>t</p>} footer={<p>f</p>}>y</WorkspacePage>
          </AppShell>,
        ),
      );
    expect(out.length).toBeGreaterThan(50);
    for (const html of out) expect(html).not.toContain('style=');
  });
  it('visuallyHidden renders the bare ax-sr-only class on the server', () => {
    expect(renderToString(<Text visuallyHidden>x</Text>)).toBe('<p class="ax-sr-only">x</p>');
    expect(renderToString(<Heading visuallyHidden>x</Heading>)).toBe('<h2 class="ax-sr-only">x</h2>');
  });
  it('a Text landing and a focusable Notice are an attribute and classes on the server, never an inline style', () => {
    for (const shape of [{}, { inline: true }, { role: 'code' }] as const) {
      const html = renderToString(
        <Text {...shape} landing>
          x
        </Text>,
      );
      expect(html, JSON.stringify(shape)).toContain('tabindex="-1"');
      expect(html, JSON.stringify(shape)).toContain('focus-visible:ax-outline-line-ring');
      expect(html, JSON.stringify(shape)).not.toContain('style=');
    }
    const notice = renderToString(
      <Notice tone="danger" tabIndex={-1}>
        x
      </Notice>,
    );
    expect(notice).toContain('tabindex="-1"');
    expect(notice).toContain('focus-visible:ax-outline-line-ring');
    expect(notice).not.toContain('style=');
  });
  it('a plain ListRow title given titleRef is a landing on the server: an attribute and classes, never an inline style', () => {
    const html = renderToString(
      <List label="L">
        <ListRow title="t" titleRef={createRef<HTMLElement>()} />
      </List>,
    );
    expect(html).toMatch(/<span [^>]*tabindex="-1"[^>]*>t<\/span>/);
    expect(html).toContain('focus-visible:ax-outline-line-ring');
    expect(html).not.toContain('style=');
  });
  it('an Announcer is one span on the server, polite or interrupting, with words or empty, never an inline style', () => {
    expect(renderToString(<Announcer>x</Announcer>)).toBe('<span role="status" aria-live="polite" class="ax-sr-only">x</span>');
    expect(renderToString(<Announcer interrupt>x</Announcer>)).toBe('<span role="alert" aria-live="assertive" class="ax-sr-only">x</span>');
    expect(renderToString(<Announcer />)).toBe('<span role="status" aria-live="polite" class="ax-sr-only"></span>');
  });

  it('Tooltip and IconButton states emit no inline style', () => {
    const out = [
      renderToString(<Tooltip label="x"><button>Go</button></Tooltip>),
      renderToString(<IconButton label="More" icon={Plus} disabled disabledReason="Not yours." />),
      renderToString(<IconButton label="Send" icon={Plus} intent="primary" />),
      renderToString(<IconButton label="Send" icon={Plus} busy />),
    ];
    for (const html of out) expect(html).not.toContain('style=');
    expect(out[1]).toContain('Not yours.');
  });

  it('a Menu renders only its trigger, with no inline style, closed or open', () => {
    const items = (
      <>
        <MenuGroup label="Task">
          <MenuItem icon={Plus} description="d" current onSelect={() => {}}>
            Edit
          </MenuItem>
          <MenuItem tone="danger" disabled onSelect={() => {}}>
            Delete
          </MenuItem>
        </MenuGroup>
        <MenuRadioGroup label="Theme" value="a" options={[{ value: 'a', label: 'A' }]} onValueChange={() => {}} />
        <MenuSub label="More">
          <MenuItem onSelect={() => {}}>Inner</MenuItem>
        </MenuSub>
      </>
    );
    const out = [
      renderToString(<Menu trigger={<Button>Options</Button>}>{items}</Menu>),
      renderToString(<Menu trigger={<IconButton label="More" icon={Plus} disabled disabledReason="Not yours." />} width="trigger" header="h" note="n">{items}</Menu>),
      renderToString(<Menu trigger={<Button>Options</Button>} open onOpenChange={() => {}}>{items}</Menu>),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      expect(html).not.toContain('role="menu"');
      expect(html).not.toContain('Edit');
    }
    expect(out[0]).toContain('aria-haspopup="menu"');
    expect(out[0]).toContain('>Options</button>');
  });

  it('Tabs render their own panels, with no inline style and exactly one visible panel', () => {
    const tabs = [
      { value: 'a', label: 'Skills', panel: 'Skill list' },
      { value: 'b', label: 'Models', panel: 'Model list' },
      { value: 'c', label: 'Routines', panel: 'Routine list' },
    ] as const;
    const out = [
      renderToString(<Tabs label="Sections" value="b" onChange={() => {}} tabs={tabs} />),
      renderToString(<Tabs label="Sections" value="a" onChange={() => {}} tabs={tabs} action={<Button>Pick</Button>} />),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      expect(html.match(/role="tabpanel"/g)).toHaveLength(3);
      // Every panel is in the server HTML; all but the selected one carry `hidden`.
      expect(html.match(/<div role="tabpanel"[^>]*\shidden=""/g)).toHaveLength(2);
      expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
      for (const text of ['Skill list', 'Model list', 'Routine list']) expect(html).toContain(text);
    }
    expect(out[0]).toMatch(/aria-selected="true"[^>]*>(<!-- -->)?<bdi[^>]*>Models<\/bdi>/);
    expect(out[1]).toContain('>Pick</button>');
  });
  it('DataTable renders no inline style in any state', () => {
    const cols = [
      { key: 'n', header: 'Name', cell: (r: { n: string }) => r.n, grow: true },
      { key: 'a', header: 'Actions', cell: () => 'x', hideHeader: true, align: 'end' as const },
    ];
    const base = { caption: 'Facts', columns: cols, rowKey: (r: { n: string }) => r.n, loadingLabel: 'Loading', empty: { title: 'None' } };
    const rows = [{ n: 'A' }];
    const out = [
      renderToString(<DataTable {...base} rows={rows} loading={false} error={null} />),
      renderToString(<DataTable {...base} rows={rows} loading error={null} hideCaption />),
      renderToString(<DataTable {...base} rows={[]} loading error={null} />),
      renderToString(<DataTable {...base} rows={[]} loading={false} error={null} />),
      renderToString(<DataTable {...base} rows={rows} loading={false} error={{ message: 'Bad', onRetry: () => {} }} />),
    ];
    for (const html of out) expect(html).not.toContain('style=');
    expect(out[0]).toContain('<caption');
  });

  it('TextField and TextArea render no inline style in any state', () => {
    const states = [
      {},
      { hideLabel: true },
      { description: 'Shown to your team.' },
      { error: 'Required.', description: 'Shown to your team.', 'aria-describedby': 'x' },
      { invalid: true },
      { disabled: true, value: 'v', readOnly: true },
      { code: true, defaultValue: 'ls -la' },
      { required: true, placeholder: 'Name' },
    ] as const;
    const out: string[] = [];
    for (const s of states) {
      out.push(renderToString(<TextField label="Name" {...s} />), renderToString(<TextArea label="Notes" {...s} />));
    }
    out.push(
      renderToString(<TextField label="Search" type="search" hideLabel icon={Search} action={{ label: 'Close search', icon: Plus }} />),
      renderToString(<TextField label="Address" readOnly icon={Search} action={{ label: 'Copy', icon: Copy, disabled: true }} />),
      renderToString(<TextField label="Bot token" type="password" autoComplete="off" />),
    );
    for (const html of out) expect(html).not.toContain('style=');
    expect(out[0]).toMatch(/<label for="[^"]+"[^>]*><bdi[^>]*>Name<\/bdi><\/label>/);
    expect(out[6]).toContain('role="alert"');
    expect(out[out.length - 1]).toContain('data-lpignore="true"');
  });

  it('Select renders no inline style in any state', () => {
    const options = [
      { value: 'sonnet', label: 'Claude Sonnet' },
      { value: 'retired', label: 'Retired model', disabled: true },
    ];
    const base = { label: 'Model', onChange: () => {}, options };
    const out = [
      renderToString(<Select {...base} value="sonnet" />),
      renderToString(<Select {...base} value="" placeholder="Choose a model" required />),
      renderToString(<Select {...base} value="anthropic/old-model" />),
      renderToString(<Select {...base} value="sonnet" hideLabel description="Used for new chats." error="Pick a model." aria-describedby="x" />),
      renderToString(<Select {...base} value="sonnet" invalid disabled name="model" />),
    ];
    for (const html of out) expect(html).not.toContain('style=');
    // The selected option is chosen on the server too: the stand-in for a value no option holds.
    expect(out[2]).toMatch(/<option value="anthropic\/old-model" disabled="" selected="">anthropic\/old-model<\/option>/);
    expect(out[3]).toContain('role="alert"');
  });

  it('Checkbox, Switch, RadioGroup and Fieldset render no inline style, and no hidden inputs: one <input per control', () => {
    const options = [
      { value: 'once', label: 'Once', description: 'Runs one time.' },
      { value: 'schedule', label: 'On a schedule', icon: Search },
      { value: 'webhook', label: 'From a webhook', disabled: true },
    ] as const;
    const radios = { label: 'Kind of task', onChange: () => {}, options };
    const cases: [html: string, inputs: number][] = [
      [renderToString(<Checkbox label="Remember me" checked onChange={() => {}} />), 1],
      [renderToString(<Checkbox label="Remember me" checked={false} onChange={() => {}} hideLabel busy description="d" error="e" />), 1],
      [renderToString(<Switch label="Active hours" checked onChange={() => {}} />), 1],
      [renderToString(<Switch label="Active hours" checked={false} onChange={() => {}} disabled invalid />), 1],
      [renderToString(<RadioGroup {...radios} value="schedule" />), 3],
      [renderToString(<RadioGroup {...radios} value="schedule" appearance="segmented" />), 3],
      [renderToString(<RadioGroup {...radios} value={null} hideLabel disabled required description="d" error="e" />), 3],
      [
        renderToString(
          <Fieldset legend="When to run" description="d" error="e" disabled>
            <Checkbox label="On a schedule" checked onChange={() => {}} />
            <Switch label="Active hours" checked onChange={() => {}} />
          </Fieldset>,
        ),
        2,
      ],
      [renderToString(<Fieldset legend="Connector details" hideLegend>x</Fieldset>), 0],
    ];
    for (const [html, inputs] of cases) {
      expect(html).not.toContain('style=');
      expect(html.match(/<input/g) ?? []).toHaveLength(inputs);
    }
    // Checked on the server too: the native attribute, no data-state.
    expect(cases[0]![0]).toMatch(/<input[^>]*type="checkbox"[^>]*checked=""/);
    expect(cases[2]![0]).toMatch(/<input[^>]*role="switch"[^>]*checked=""|<input[^>]*checked=""[^>]*role="switch"/);
    expect(cases[4]![0].match(/checked=""/g)).toHaveLength(1);
    expect(cases[4]![0]).toContain('role="radiogroup"');
    expect(cases[6]![0]).toContain('role="alert"');
  });

  it('Form and FormActions render no inline style in any state', () => {
    const out = [
      renderToString(
        <Form onSubmit={() => {}}>
          <TextField label="Name" required />
          <FormActions submitLabel="Save" onCancel={() => {}} />
        </Form>,
      ),
      renderToString(
        <Form onSubmit={() => {}} id="rename-form" noValidate hidden>
          x
        </Form>,
      ),
      renderToString(<FormActions submitLabel="Save" busy />),
      renderToString(<FormActions submitLabel="Rename" disabled onCancel={() => {}} form="rename-form" />),
    ];
    for (const html of out) expect(html).not.toContain('style=');
    expect(out[0]).toMatch(/<form[^>]*>/);
    // React writes the camelCase name; HTML attribute names are case-insensitive.
    expect(out[1]).toMatch(/<form[^>]*novalidate=""/i);
    expect(out[1]).toMatch(/<form[^>]*hidden=""/);
    expect(out[2]).toContain('aria-busy="true"');
    expect(out[3]).toContain('form="rename-form"');
  });

  it('a Combobox renders only its closed trigger, with no inline style, in every state', () => {
    const base = {
      label: 'Model',
      onChange: () => {},
      placeholder: '— Select a model —',
      searchLabel: 'Search models',
      emptyText: 'No model matches.',
      options: [{ value: 'a/sonnet', label: 'Claude Sonnet', description: 'Anthropic' }],
    } as const;
    const groups = [{ label: 'OpenRouter', options: [{ value: 'or/llama', label: 'Llama' }] }];
    const out = [
      renderToString(<Combobox {...base} value={null} />),
      renderToString(<Combobox {...base} value="a/sonnet" />),
      renderToString(<Combobox {...base} value="a/retired" description="Used for new chats." error="Pick a model." aria-describedby="x" />),
      renderToString(<Combobox {...base} value="" hideLabel invalid disabled />),
      renderToString(
        <Combobox
          {...base}
          options={groups}
          value={null}
          custom={(q) => `Add “${q}”`}
          onQueryChange={() => {}}
          notice="Searching…"
          searchMaxLength={64}
          searchDisabled
        />,
      ),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      // Closed: no popover, no search box, no options (cmdk's styled label renders only on the client, in the portal).
      expect(html).not.toContain('role="listbox"');
      expect(html).not.toContain('role="option"');
      expect(html).not.toContain('Search models');
      expect(html).toMatch(/<button[^>]*role="combobox"/);
      expect(html).toContain('aria-expanded="false"');
    }
    expect(out[0]).toContain('— Select a model —');
    expect(out[1]).toContain('Claude Sonnet');
    expect(out[2]).toContain('a/retired');
    expect(out[2]).toContain('role="alert"');
    expect(out[3]).toContain('disabled=""');
    expect(out[3]).toContain('aria-invalid="true"');
  });

  it('Frame renders no inline style in either mode, loading or not; its height is an attribute', () => {
    const doc = '<!doctype html><p>chart</p>';
    const address = 'https://content.example/v/tok';
    const out = [
      renderToString(<Frame srcdoc={doc} title="Chart" />),
      renderToString(<Frame srcdoc={doc} title="Chart" height={50_000} description="Down 12%." loading loadingLabel="Loading visual" onMessage={() => {}} />),
      renderToString(<Frame url={address} title="Report" />),
      renderToString(<Frame url={address} title="Report" description="The Q3 numbers." loading onLoad={() => {}} />),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      expect(html).not.toContain('allow-same-origin');
      // React writes the camelCase name on the server; HTML attribute names are case-insensitive.
      expect(html).toMatch(/<iframe[^>]*referrerpolicy="no-referrer"/i);
      expect(html).toContain(`allow="camera &#x27;none&#x27;; microphone &#x27;none&#x27;; display-capture &#x27;none&#x27;; geolocation &#x27;none&#x27;"`);
    }
    expect(out[0]).toMatch(/<iframe[^>]*sandbox="allow-scripts"[^>]*height="280"|<iframe[^>]*height="280"[^>]*sandbox="allow-scripts"/);
    expect(out[1]).toMatch(/<iframe[^>]*height="1200"/);
    expect(out[1]).toContain('role="status"');
    expect(out[2]).toMatch(/<iframe[^>]*sandbox="allow-scripts allow-downloads"/);
    expect(out[2]).not.toMatch(/<iframe[^>]*height=/);
    // A refused address renders nothing on the server either.
    expect(renderToString(<Frame url="javascript:alert(1)" title="Report" />)).toBe('');
  });

  it('Image renders no inline style in any size, shape or state; it sends no referrer', () => {
    const src = 'data:image/png;base64,AAAA';
    const out = [
      renderToString(<Image src={src} alt="" size="sm" />),
      renderToString(<Image src={src} alt="Logo" size="md" shape="wide" invert />),
      renderToString(<Image src={src} alt="The new picture" size="lg" framed />),
      renderToString(<Image src={src} alt="Chart" size="fit" />),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      expect(html).not.toMatch(/\s(width|height)=/);
      expect(html).toMatch(/referrerpolicy="no-referrer"/i);
    }
    expect(out[0]).toContain('aria-hidden="true"');
    expect(out[1]).toContain('ax-invert');
  });

  it('Progress renders no inline style, empty, partial, full or over its max; the value is an attribute', () => {
    const out = [
      renderToString(<Progress label="Upload" value={0} />),
      renderToString(<Progress label="Upload" value={50} />),
      renderToString(<Progress label="Upload" value={100} />),
      renderToString(<Progress label="Storage used" value={9} max={5} valueText="9 GB of 5 GB used" />),
    ];
    for (const html of out) expect(html).not.toContain('style=');
    expect(out[1]).toMatch(/<progress[^>]*value="50"/);
    expect(out[3]).toMatch(/<progress[^>]*max="5"/);
    expect(out[3]).toMatch(/<progress[^>]*value="5"/);
    expect(out[3]).toContain('aria-valuetext="9 GB of 5 GB used"');
  });

  it('FilePicker renders no inline style, labelled, icon-only or disabled; the input is hidden from assistive technology', () => {
    const out = [
      renderToString(<FilePicker label="Upload" accept="image/png" onFiles={() => {}} />),
      renderToString(<FilePicker label="Replace" aria-label="Replace logo" accept="image/png" intent="primary" size="sm" multiple onFiles={() => {}} />),
      renderToString(<FilePicker label="Attach a file" hideLabel icon={Paperclip} accept="image/png" onFiles={() => {}} />),
      renderToString(<FilePicker label="Upload" accept="image/png" disabled onFiles={() => {}} />),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      expect(html).toMatch(/<input[^>]*type="file"/);
      expect(html).toMatch(/<input[^>]*aria-hidden="true"/);
    }
  });

  it('Composer renders no inline style: default, spacious, busy, Stop, stopping, a reason, with an error', () => {
    const base = { label: 'Message Quill', value: '', onChange: () => {}, onSend: () => {} };
    const attach = { accept: 'image/*', multiple: true, onFiles: () => {} };
    const out = [
      renderToString(<Composer {...base} />),
      renderToString(<Composer {...base} hideLabel spacious attach={attach} tools={<span>Auto</span>} leading={<span>*</span>} />),
      renderToString(<Composer {...base} value={'one\ntwo'} busy sendDisabled />),
      renderToString(<Composer {...base} disabled attach={attach} onStop={() => {}} />),
      renderToString(<Composer {...base} onStop={() => {}} stopping />),
      renderToString(<Composer {...base} sendDisabled sendDisabledReason="Write a reply first." />),
      renderToString(<Composer {...base} description="It’s paused." error="Too long." aria-describedby="x" />),
      renderToString(<Composer {...base} error="We couldn’t send that." invalid={false} />),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      expect(html).toMatch(/<div[^>]*role="group"[^>]*aria-label="Message Quill"/);
      expect(html).toMatch(/<textarea[^>]*class="[^"]*ax-field-sizing-content/);
    }
    // Growing without a measured height: a row per line is an attribute, never a style.
    expect(out[0]).toMatch(/<textarea[^>]*rows="1"/);
    expect(out[2]).toMatch(/<textarea[^>]*rows="2"/);
    expect(out[2]).toMatch(/<textarea[^>]*readOnly=""/);
    const stop = out[4]!.match(/<button[^>]*aria-label="Stop"[^>]*>/)?.[0] ?? '';
    expect(stop).toContain('aria-busy="true"');
    expect(stop).not.toMatch(/ disabled=""/);
    expect(out[6]).toContain('role="alert"');
  });

  it('Markdown renders no inline style: aligned cells, a footnote, code, a link and a task list', () => {
    const doc = [
      '| left | center | right |',
      '|:--|:-:|--:|',
      '| a | b | c |',
      '',
      'See [the docs](https://x.test "Docs"), run `ls`[^1] and ![a chart](https://tracker.example/p.png).',
      '',
      '```js',
      'const a = 1;',
      '```',
      '',
      '- [x] done',
      '',
      '[^1]: A note.',
    ].join('\n');
    const out = [
      renderToString(<Markdown text={doc} />),
      renderToString(<Markdown text={doc} hideLink={(url) => url.startsWith('ax://')} />),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      // A scrolling box is a Tab stop only once the browser has measured that it overflows.
      expect(html).not.toContain('tabindex');
      expect(html).toContain('<table');
      expect(html).toContain('ax-text-center');
      expect(html).toContain('href="#user-content-fn-1"');
      expect(html).toMatch(/<a [^>]*target="_blank"/);
      expect(html).toMatch(/<a [^>]*rel="noopener noreferrer"/);
      expect(html).not.toContain('<img');
      expect(html).not.toContain('tracker.example');
    }
  });

  it('Thread renders no inline style, centered or not, with or without a footer; the region is named, focusable by code and marked', () => {
    const base = { label: 'Conversation with Quill', conversationKey: 'c1', contentKey: '1' };
    const out = [
      renderToString(<Thread {...base}><p>hi</p></Thread>),
      renderToString(<Thread {...base} id="agent-conversation-a-quill" footer={<p>composer</p>}><p>hi</p></Thread>),
      renderToString(<Thread {...base} centered footer={<p>composer</p>}><p>hi</p></Thread>),
      renderToString(<Thread {...base} centered><p>hi</p></Thread>),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      const region = html.match(/<div[^>]*role="region"[^>]*>/)?.[0] ?? '';
      expect(region).toContain('aria-label="Conversation with Quill"');
      expect(region).toContain('tabindex="0"');
      expect(region).toContain('data-thread=""');
      // Nothing the server can't know: no live or busy state on the transcript.
      expect(region).not.toMatch(/aria-(live|busy)/);
    }
    expect(out[0]).not.toContain(' id=');
    expect(out[1]).toMatch(/<div[^>]*role="region"[^>]*id="agent-conversation-a-quill"|<div[^>]*id="agent-conversation-a-quill"[^>]*role="region"/);
    expect(out[1]).toContain('composer');
  });

  it('Message renders no inline style in any state; a person’s words reach the HTML escaped, in a dir=auto bubble', () => {
    const at = '2025-10-23T19:13:00.000Z';
    const out = [
      renderToString(<Message from="person" text={'**b** <img src=x>\nsecond line'} />),
      renderToString(<Message from="person" text="" attachments={<span>notes.txt</span>} />),
      renderToString(<Message from="person" text="See attached" attachments={[<span key="a">a.txt</span>, <span key="b">b.txt</span>]} />),
      renderToString(<Message from="agent" author="Quill" time={at}><p>Done.</p></Message>),
      renderToString(<Message from="agent" author="Quill" time=""><p>Working</p></Message>),
      renderToString(<Message from="agent" author="Quill" time="nope"><p>Working</p></Message>),
      renderToString(<Message from="agent" author="Quill"><p>Working</p></Message>),
    ];
    for (const html of out) expect(html).not.toContain('style=');
    // Escaped text, never a tag; the line break is kept as a character.
    expect(out[0]).toContain('**b** &lt;img src=x&gt;\nsecond line');
    expect(out[0]).not.toContain('<img');
    expect(out[0]).not.toContain('<strong');
    expect(out[0]).toMatch(/<div[^>]*dir="auto"[^>]*>\*\*b\*\*/);
    // A file-only turn draws no bubble.
    expect(out[1]).not.toContain('dir="auto"');
    expect(out[1]).toContain('notes.txt');
    // The clock only for a parseable instant.
    expect(out[3]).toContain('<time');
    for (const html of out.slice(4)) expect(html).not.toContain('<time');
  });

  it('CodeBlock renders no inline style and no tabindex, text or lines, bounded or not; its text reaches the HTML escaped', () => {
    const lines = [{ text: 'a', change: 'removed' }, { text: 'b', change: 'added' }, { text: '' }] as const;
    const out = [
      renderToString(<CodeBlock text="x" />),
      renderToString(<CodeBlock text="x" bounded />),
      renderToString(<CodeBlock lines={lines} />),
      renderToString(<CodeBlock lines={lines} bounded />),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      // A bounded block is a Tab stop only once the browser has measured that it overflows.
      expect(html).not.toContain('tabindex');
      expect(html).toMatch(/^<pre[^>]*dir="ltr"/);
      // A static attribute, so page translation never rewrites the code, before or after hydration.
      expect(html).toMatch(/^<pre[^>]*translate="no"/);
    }
    const hostile = renderToString(<CodeBlock text={'<img src=x onerror=alert(1)>'} />);
    expect(hostile).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(hostile).not.toContain('<img');
  });

  it('Disclosure renders closed on the server: its summary button, no content and no inline style', () => {
    const html = renderToString(
      <Disclosure summary={<Text inline>s</Text>}>
        <p>inside</p>
      </Disclosure>,
    );
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('style=');
    expect(html).not.toContain('inside');
  });

  it('Disclosure renders its heading and note closed, and its content when the caller holds it open, with no inline style', () => {
    const closed = renderToString(
      <Disclosure heading summary={<Text inline>s</Text>} note={<p role="status">Memory is paused</p>}>
        <p>inside</p>
      </Disclosure>,
    );
    expect(closed).toContain('<h2');
    expect(closed).toMatch(/<h2[^>]*><button/);
    expect(closed).toContain('<p role="status">Memory is paused</p>');
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain('inside');
    expect(closed).not.toContain('style=');

    const open = renderToString(
      <Disclosure summary={<Text inline>s</Text>} open onOpenChange={() => {}}>
        <p>inside</p>
      </Disclosure>,
    );
    expect(open).toContain('inside');
    expect(open).toContain('aria-expanded="true"');
    expect(open).not.toContain('style=');
  });

  it('Popover renders closed on the server: its trigger, no dialog, no content and no inline style', () => {
    const out = [
      renderToString(
        <Popover summary={<Text inline>s</Text>}>
          <p>inside</p>
        </Popover>,
      ),
      renderToString(
        <Popover summary={<StatusBadge tone="neutral" size="sm">Costs money</StatusBadge>} aria-label="Costs money. Details.">
          <p>inside</p>
        </Popover>,
      ),
    ];
    for (const html of out) {
      expect(html).toContain('aria-expanded="false"');
      expect(html).toContain('aria-haspopup="dialog"');
      expect(html).not.toContain('style=');
      expect(html).not.toContain('role="dialog"');
      expect(html).not.toContain('inside');
    }
  });

  it('Text working is classes on the server, in every role, never an inline style', () => {
    for (const role of ['body', 'body-strong', 'meta', 'caption', 'code'] as const) {
      const html = renderToString(
        <Text role={role} working>
          Thinking…
        </Text>,
      );
      expect(html, role).toContain('motion-safe:ax-text-working');
      expect(html, role).not.toContain('style=');
    }
  });

  it('SaveBar renders its words and buttons with no inline style while dirty, and nothing while not', () => {
    const html = renderToString(<SaveBar dirty onDiscard={() => {}} />);
    expect(html).toContain('Unsaved changes');
    expect(html).toContain('>Discard<');
    expect(html).toContain('>Save<');
    expect(html).not.toContain('style=');
    for (const props of [{ onSave: () => {} }, { busy: true }, { disabled: true }])
      expect(renderToString(<SaveBar dirty onDiscard={() => {}} {...props} />)).not.toContain('style=');
    expect(renderToString(<SaveBar dirty={false} onDiscard={() => {}} />)).toBe('');
  });

  it('FormDialog renders no inline style on the server, closed with its trigger or controlled', () => {
    const withTrigger = renderToString(
      <FormDialog title="Rename agent" size="md" submitLabel="Save" onSubmit={() => {}} trigger={{ label: 'Rename' }}>
        <TextField label="Name" />
      </FormDialog>,
    );
    const controlled = renderToString(
      <FormDialog title="Share link" size="sm" closeLabel="Done" open={false} onOpenChange={() => {}}>
        <TextField label="Link" readOnly value="x" />
      </FormDialog>,
    );
    expect(withTrigger).toContain('Rename');
    for (const html of [withTrigger, controlled]) expect(html).not.toContain('style=');
  });

  it('FocusPage and BasePage render no inline style, one main and one h1, on the server', () => {
    const out = [
      renderToString(
        <FocusPage title="Create your admin account" brand={<span>Acme</span>} step={{ current: 2, total: 3 }} description="d">
          <Section title="More">y</Section>
        </FocusPage>,
      ),
      renderToString(
        <FocusPage
          title={
            <>
              <strong>
                <bdi>Deal Board</bdi>
              </strong>{' '}
              wants to use <bdi>Linear</bdi>
            </>
          }
        />,
      ),
      renderToString(
        <BasePage title="Q3 pipeline" description="d" primaryAction={<button>p</button>}>
          <Section title="Plan">y</Section>
        </BasePage>,
      ),
    ];
    for (const html of out) {
      expect(html).not.toContain('style=');
      expect(html.match(/<main/g)).toHaveLength(1);
      expect(html.match(/<h1/g)).toHaveLength(1);
    }
  });
});
