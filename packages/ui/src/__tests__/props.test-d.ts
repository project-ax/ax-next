import { createElement, createRef, type ComponentProps, type MemoExoticComponent, type ReactElement } from 'react';
import { describe, expectTypeOf, it } from 'vitest';
import { Copy, Plus } from 'lucide-react';
import { Announcer, AsyncState, Avatar, Card, FileTile, InsetBlock, KeyValueList, List, ListRow, Button, ConfirmAction, FormDialog, Divider, EmptyState, Notice, StatusBadge, StatusMark, Grid, Heading, IconButton, Inline, Stack, Text, Timestamp, Tooltip, CustomSection, defineComposite, Sidebar, AppShell, ListPage, SettingsPage, DetailPage, WorkspacePage, NavTrigger, NavSection, NavItem, Menu, MenuItem, MenuGroup, MenuRadioGroup, MenuSub, Tabs, DataTable, TextField, TextArea, Select, Checkbox, Switch, RadioGroup, Fieldset, Form, FormActions, SaveBar, Combobox, Markdown, type MarkdownProps, Frame, type FrameHandle, Image, Progress, FilePicker, Composer, Thread, Message, CodeBlock, type CodeLine, Disclosure, Popover, TimelineFold, ExternalLink, BulletItem, BulletList, Icon } from '../index.js';

import { BasePage, FocusPage, ToggleGroup, type ToggleGroupItem, type ToggleGroupProps } from '../index.js';
describe('props', () => {
  it('forbid className/style/as and off-scale values', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    expectTypeOf<P<typeof Stack>>().not.toHaveProperty('className');
    const bad: P<typeof Stack>[] = [
      // @ts-expect-error className is not public
      { className: 'x' },
      // @ts-expect-error style is not public
      { style: {} },
      // @ts-expect-error as is not public
      { as: 'section' },
      // @ts-expect-error gap must be a token
      { gap: '4' },
    ];
    // @ts-expect-error className
    const i1: P<typeof Inline> = { className: 'x' };
    // @ts-expect-error style
    const i2: P<typeof Inline> = { style: {} };
    // @ts-expect-error as is not a prop
    const i3: P<typeof Inline> = { as: 'span' };
    // @ts-expect-error gap
    const i4: P<typeof Inline> = { gap: '4' };
    // @ts-expect-error className
    const g1: P<typeof Grid> = { columns: 1, className: 'x' };
    // @ts-expect-error style
    const g2: P<typeof Grid> = { columns: 1, style: {} };
    // @ts-expect-error as is not a prop
    const g3: P<typeof Grid> = { columns: 1, as: 'ul' };
    // @ts-expect-error gap
    const g4: P<typeof Grid> = { columns: 1, gap: '4' };
    // @ts-expect-error className
    const d1: P<typeof Divider> = { className: 'x' };
    // @ts-expect-error style
    const d2: P<typeof Divider> = { style: {} };
    // @ts-expect-error as is not a prop
    const d3: P<typeof Divider> = { as: 'div' };
    // @ts-expect-error className
    const t1: P<typeof Text> = { className: 'x' };
    // @ts-expect-error style
    const t2: P<typeof Text> = { style: {} };
    // @ts-expect-error as is not a prop
    const t3: P<typeof Text> = { as: 'h1' };
    // @ts-expect-error title is a Heading role
    const t4: P<typeof Text> = { role: 'title' };
    // @ts-expect-error wrap is words or lines
    const t5: P<typeof Text> = { wrap: 'pre' };
    // @ts-expect-error className
    const h1: P<typeof Heading> = { className: 'x' };
    // @ts-expect-error style
    const h2: P<typeof Heading> = { style: {} };
    // @ts-expect-error as is not a prop
    const h3: P<typeof Heading> = { as: 'h1' };
    const bAria: P<typeof Button> = { children: 'x', 'aria-expanded': undefined, 'aria-controls': undefined };
    expectTypeOf<P<typeof Button>['aria-expanded']>().toEqualTypeOf<boolean | undefined>();
    void bAria;
    // @ts-expect-error className is not a prop
    const b1: P<typeof Button> = { children: 'x', className: 'x' };
    // @ts-expect-error style is not a prop
    const b2: P<typeof Button> = { children: 'x', style: {} };
    // @ts-expect-error danger is not a public intent
    const b3: P<typeof Button> = { children: 'x', intent: 'danger' };
    // @ts-expect-error className is not a prop
    const ib1: P<typeof IconButton> = { label: 'x', icon: Plus, className: 'x' };
    // @ts-expect-error label required
    const ib2: P<typeof IconButton> = { icon: Plus };
    // @ts-expect-error danger is not an IconButton intent
    const ib3: P<typeof IconButton> = { label: 'x', icon: Plus, intent: 'danger' };
    // @ts-expect-error style is not a prop
    const ibs: P<typeof IconButton> = { label: 'x', icon: Plus, style: {} };
    // @ts-expect-error as is not a prop
    const iba: P<typeof IconButton> = { label: 'x', icon: Plus, as: 'a' };
    // @ts-expect-error label required
    const tt1: P<typeof Tooltip> = { children: createElement('button') };
    // @ts-expect-error className is not a prop
    const tt2: P<typeof Tooltip> = { label: 'x', children: createElement('button'), className: 'x' };
    // @ts-expect-error style is not a prop
    const tt3: P<typeof Tooltip> = { label: 'x', children: createElement('button'), style: {} };
    // @ts-expect-error as is not a prop
    const tt4: P<typeof Tooltip> = { label: 'x', children: createElement('button'), as: 'a' };
    // @ts-expect-error reason is internal to IconButton
    const tt5: P<typeof Tooltip> = { label: 'x', children: createElement('button'), reason: 'x' };
    // @ts-expect-error className is not a prop
    const n1: P<typeof Notice> = { tone: 'info', className: 'x' };
    // @ts-expect-error error is not a tone (use danger)
    const n2: P<typeof Notice> = { tone: 'error' };
    // @ts-expect-error a notice is focusable by code only, never a tab stop
    const n3: P<typeof Notice> = { tone: 'danger', tabIndex: 0 };
    const n4: P<typeof Notice> = { tone: 'danger', id: 'form-problem', tabIndex: -1 };
    // @ts-expect-error className is not a prop
    const sm1: P<typeof StatusMark> = { tone: 'info', className: 'x' };
    // @ts-expect-error not a tone
    const sm2: P<typeof StatusMark> = { tone: 'error' };
    // @ts-expect-error className is not a prop
    const sb1: P<typeof StatusBadge> = { tone: 'info', children: 'x', className: 'x' };
    // @ts-expect-error not a tone
    const sb2: P<typeof StatusBadge> = { tone: 'ok', children: 'x' };
    // @ts-expect-error size is sm or md
    const sb3: P<typeof StatusBadge> = { tone: 'info', children: 'x', size: 'lg' };
    // @ts-expect-error className is not a prop
    const e1: P<typeof EmptyState> = { title: 'x', className: 'x' };
    // @ts-expect-error className is not a prop
    const a1: P<typeof AsyncState> = { status: 'ready', skeleton: 'rows', loadingLabel: 'x', className: 'x' };
    // @ts-expect-error tone of an error is danger or info only
    const a2: P<typeof AsyncState> = { status: 'error', skeleton: 'rows', loadingLabel: 'x', error: { message: 'x', tone: 'warning' } };
    // @ts-expect-error className is not a prop
    const av1: P<typeof Avatar> = { name: 'x', className: 'x' };
    // @ts-expect-error size is xs, sm, md or lg
    const av2: P<typeof Avatar> = { name: 'x', size: 'xl' };
    // @ts-expect-error name is required
    const av3: P<typeof Avatar> = {};
    // @ts-expect-error className is not a prop
    const kv1: P<typeof KeyValueList> = { items: [], className: 'x' };
    // @ts-expect-error layout is rows or stacked
    const kv2: P<typeof KeyValueList> = { items: [], layout: 'grid' };
    // @ts-expect-error className is not a prop
    const cd1: P<typeof Card> = { children: 'x', className: 'x' };
    // @ts-expect-error there is only one Card look, no variant
    const cd2: P<typeof Card> = { children: 'x', variant: 'settings' };
    // @ts-expect-error className is not a prop
    const ib4: P<typeof InsetBlock> = { children: 'x', className: 'x' };
    // @ts-expect-error style is not a prop
    const ib5: P<typeof InsetBlock> = { children: 'x', style: {} };
    const ts1: P<typeof Timestamp> = { value: 'x', format: 'clock' };
    // @ts-expect-error the old name: no `style` prop on Timestamp
    const ts2: P<typeof Timestamp> = { value: 'x', style: 'clock' };
    // @ts-expect-error format is relative | clock
    const ts3: P<typeof Timestamp> = { value: 'x', format: 'full' };
    const confirm = { title: 'x', confirmLabel: 'Remove', onConfirm: () => {} };
    // @ts-expect-error trigger and open together
    const c1: P<typeof ConfirmAction> = { ...confirm, trigger: { label: 'Remove' }, open: true, onOpenChange: () => {} };
    // @ts-expect-error confirmLabel is required
    const c2: P<typeof ConfirmAction> = { title: 'x', onConfirm: () => {}, trigger: { label: 'Remove' } };
    // @ts-expect-error className is not a prop
    const c3: P<typeof ConfirmAction> = { ...confirm, trigger: { label: 'Remove' }, className: 'x' };
    // @ts-expect-error danger is the default tone; the other is neutral, not primary
    const c4: P<typeof ConfirmAction> = { ...confirm, trigger: { label: 'Remove' }, tone: 'primary' };
    // @ts-expect-error controlled needs onOpenChange
    const c5: P<typeof ConfirmAction> = { ...confirm, open: true };
    // @ts-expect-error one of trigger or open is required
    const c6: P<typeof ConfirmAction> = { ...confirm };
    // @ts-expect-error primary is not a trigger intent
    const c7: P<typeof ConfirmAction> = { ...confirm, trigger: { label: 'Remove', intent: 'primary' } };
    const ok1: P<typeof ConfirmAction> = { ...confirm, trigger: { label: 'Remove', intent: 'quiet', size: 'sm', icon: Plus, iconOnly: true } };
    const ok2: P<typeof ConfirmAction> = { ...confirm, tone: 'neutral', open: false, onOpenChange: () => {} };
    // ConfirmAction takes a body, and a quiet failure.
    const ok3: P<typeof ConfirmAction> = {
      ...confirm,
      open: true,
      onOpenChange: () => {},
      children: createElement('p', null, 'body'),
      errorMessage: () => ({ message: 'x', tone: 'info' }),
    };
    // FormDialog: submit or view-only, built-in trigger or controlled.
    const fd = { title: 'x', size: 'md' as const, children: 'body' };
    const fdOk: P<typeof FormDialog>[] = [
      { ...fd, submitLabel: 'Save', onSubmit: () => {}, open: true, onOpenChange: () => {} },
      { ...fd, closeLabel: 'Done', trigger: { label: 'Show', intent: 'quiet', size: 'sm', icon: Plus, iconOnly: true } },
      // `as const`: TypeScript widens a literal an async arrow returns to string unless the contextual return type is a bare Promise.
      { ...fd, submitLabel: 'Save', onSubmit: async () => 'keep-open' as const, open: false, onOpenChange: () => {} },
      { ...fd, submitLabel: 'Save', onSubmit: () => 'keep-open', open: false, onOpenChange: () => {} },
      {
        ...fd,
        submitLabel: 'Pause',
        onSubmit: () => {},
        intent: 'danger',
        submitDisabled: true,
        errorMessage: () => ({ message: 'x', tone: 'info' }),
        failureFocus: createRef<HTMLInputElement>(),
        onClosed: () => {},
        description: 'd',
        open: true,
        onOpenChange: () => {},
      },
    ];
    // @ts-expect-error trigger and open together
    const fd1: P<typeof FormDialog> = { ...fd, closeLabel: 'Done', trigger: { label: 'x' }, open: true, onOpenChange: () => {} };
    // @ts-expect-error submitLabel needs onSubmit
    const fd2: P<typeof FormDialog> = { ...fd, submitLabel: 'Save', open: true, onOpenChange: () => {} };
    // @ts-expect-error closeLabel (view-only) and submitLabel (submit) are two modes
    const fd3: P<typeof FormDialog> = { ...fd, closeLabel: 'Done', submitLabel: 'Save', onSubmit: () => {}, open: true, onOpenChange: () => {} };
    // @ts-expect-error size is required
    const fd4: P<typeof FormDialog> = { title: 'x', children: 'b', closeLabel: 'Done', open: true, onOpenChange: () => {} };
    // @ts-expect-error size is sm | md | lg
    const fd5: P<typeof FormDialog> = { ...fd, size: 'xl', closeLabel: 'Done', open: true, onOpenChange: () => {} };
    // @ts-expect-error intent is primary | danger
    const fd6: P<typeof FormDialog> = { ...fd, submitLabel: 'Save', onSubmit: () => {}, intent: 'secondary', open: true, onOpenChange: () => {} };
    // @ts-expect-error className is not a prop
    const fd7: P<typeof FormDialog> = { ...fd, closeLabel: 'Done', className: 'x', open: true, onOpenChange: () => {} };
    const fd8: P<typeof FormDialog> = {
      ...fd,
      submitLabel: 'Save',
      onSubmit: () => {},
      // @ts-expect-error a quiet failure is info, never another tone
      errorMessage: () => ({ message: 'x', tone: 'danger' }),
      open: true,
      onOpenChange: () => {},
    };
    // @ts-expect-error failureFocus belongs to submit mode
    const fd9: P<typeof FormDialog> = { ...fd, closeLabel: 'Done', failureFocus: createRef<HTMLInputElement>(), open: true, onOpenChange: () => {} };
    void [ok3, fdOk, fd1, fd2, fd3, fd4, fd5, fd6, fd7, fd8, fd9];
    // @ts-expect-error className is not a prop
    const l1: P<typeof List> = { label: 'x', children: null, className: 'x' };
    // @ts-expect-error label is required (it names the ul)
    const l2: P<typeof List> = { children: null };
    // @ts-expect-error density is comfortable | compact
    const l3: P<typeof List> = { label: 'x', children: null, density: 'dense' };
    // @ts-expect-error onOpen and href are mutually exclusive: one primary action per row
    const lr1: P<typeof ListRow> = { title: 'x', onOpen: () => {}, href: '/x' };
    // @ts-expect-error className is not a prop
    const lr2: P<typeof ListRow> = { title: 'x', className: 'x' };
    // @ts-expect-error style is not a prop
    const lr3: P<typeof ListRow> = { title: 'x', onOpen: () => {}, style: {} };
    // @ts-expect-error as is not a prop
    const lr4: P<typeof ListRow> = { title: 'x', href: '/x', as: 'div' };
    // @ts-expect-error the title is a string (it is the accessible name and the title attribute)
    const lr5: P<typeof ListRow> = { title: 1 };
    // @ts-expect-error an openable row's separate expand button needs its label
    const lr6: P<typeof ListRow> = { title: 'x', onOpen: () => {}, expandable: { content: 'y' } };
    // @ts-expect-error a linked row's separate expand button needs its label
    const lr7: P<typeof ListRow> = { title: 'x', href: '/x', expandable: { content: 'y' } };
    // @ts-expect-error an expand-only row is named by its title: no separate label
    const lr8: P<typeof ListRow> = { title: 'x', expandable: { content: 'y', label: 'Show details for x' } };
    // @ts-expect-error onNavigate belongs to a link row: it needs href
    const lr9: P<typeof ListRow> = { title: 'x', onNavigate: () => {} };
    // @ts-expect-error onNavigate is not for an onOpen row
    const lr10: P<typeof ListRow> = { title: 'x', onOpen: () => {}, onNavigate: () => {} };
    const lrOk: P<typeof ListRow>[] = [
      { title: 'x' },
      { title: 'x', onOpen: () => {} },
      { title: 'x', expandable: { content: 'y', defaultOpen: true } },
      { title: 'x', href: '/x', onNavigate: (e) => e.preventDefault() },
      { title: 'x', href: '/x', trailing: 'y', expandable: { content: 'y', label: 'Show details for x', defaultOpen: true } },
    ];
    // @ts-expect-error variant is one of card | row | chip
    const ft1: P<typeof FileTile> = { name: 'a.csv', variant: 'tile' };
    // @ts-expect-error className is not a prop
    const ft2: P<typeof FileTile> = { name: 'a.csv', variant: 'chip', className: 'x' };
    // @ts-expect-error status is an enum, never a color
    const ft3: P<typeof FileTile> = { name: 'a.csv', variant: 'chip', status: 'red' };
    // @ts-expect-error the name is a string (accessible name and title attribute)
    const ft4: P<typeof FileTile> = { name: 1, variant: 'card' };
    // @ts-expect-error style is not a prop
    const ft5: P<typeof FileTile> = { name: 'a.csv', variant: 'row', style: {} };
    const ftOk: P<typeof FileTile>[] = [
      { name: 'a.csv', variant: 'card' },
      { name: 'a.csv', variant: 'chip', size: 1, kind: 'text/csv', detail: 'x', status: 'working', progress: 5, onOpen: () => {}, actionLabel: 'Download', trailing: 'y', previewUrl: '/a' },
    ];
    void [ft1, ft2, ft3, ft4, ft5, ftOk];
    void [l1, l2, l3, lr1, lr2, lr3, lr4, lr5, lr6, lr7, lr8, lr9, lr10, lrOk];
    void [ts1, ts2, ts3, av1, av2, av3, kv1, kv2, cd1, cd2, ib4, ib5, sm1, sm2, sb1, sb2, sb3, b1, b2, b3, ib1, ib2, ib3, ibs, iba, tt1, tt2, tt3, tt4, tt5, n1, n2, n3, n4, e1, a1, a2, c1, c2, c3, c4, c5, c6, c7, ok1, ok2];
    void [bad, i1, i2, i3, i4, g1, g2, g3, g4, d1, d2, d3, t1, t2, t3, t4, t5, h1, h2, h3];
  });
});

describe('composite props', () => {
  it('defineComposite and CustomSection are strictly typed', () => {
    const Demo = defineComposite({ name: 'Demo', purpose: 'Test demo', render: (p: { label: string }) => p.label });
    expectTypeOf<Parameters<typeof Demo>[0]>().toEqualTypeOf<{ label: string }>();
    const el = createElement(Demo, { label: 'x' });
    // @ts-expect-error reason is required
    const cs1 = createElement(CustomSection, { children: el });
    // @ts-expect-error className is not a prop
    const cs2 = createElement(CustomSection, { reason: 'r', className: 'x', children: el });
    // @ts-expect-error exactly one child
    const cs3 = createElement(CustomSection, { reason: 'r', children: [el, el] });
    // @ts-expect-error children must be an element
    const cs4 = createElement(CustomSection, { reason: 'r', children: 'text' });
    // @ts-expect-error render props may not take className
    const d1 = defineComposite({ name: 'A', purpose: 'p', render: (p: { className: string }) => p.className });
    // @ts-expect-error render props may not take style
    const d2 = defineComposite({ name: 'A', purpose: 'p', render: (p: { style?: object }) => (p.style ? 'a' : 'b') });
    // @ts-expect-error purpose is required
    const d3 = defineComposite({ name: 'A', render: (p: { label: string }) => p.label });
    // @ts-expect-error index-signature props would let a page pass className and style
    const d4 = defineComposite({ name: 'A', purpose: 'p', render: (p: Record<string, string>) => p['label'] });
    // Zero-prop and ordinary composites still type-check.
    const d5 = defineComposite({ name: 'A', purpose: 'p', render: (_p: Record<never, never>) => null });
    const d6 = defineComposite({ name: 'A', purpose: 'p', render: () => null });
    void [cs1, cs2, cs3, cs4, d1, d2, d3, d4, d5, d6];
  });
});

describe('shell props', () => {
  it('Sidebar takes no className or style, and needs a label', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    // @ts-expect-error className is not a prop
    const sb1: P<typeof Sidebar> = { label: 'Workspace', children: 'x', className: 'x' };
    // @ts-expect-error style is not a prop
    const sb2: P<typeof Sidebar> = { label: 'Workspace', children: 'x', style: {} };
    // @ts-expect-error label is required: it names the nav landmark
    const sb3: P<typeof Sidebar> = { children: 'x' };
    // @ts-expect-error as is not a prop
    const sb4: P<typeof Sidebar> = { label: 'Workspace', children: 'x', as: 'div' };
    // @ts-expect-error `back` takes the header's place: never both
    const sb5: P<typeof Sidebar> = { label: 'Settings', header: 'h', back: { label: 'Workspace', onBack: () => {} }, children: 'x' };
    const sbOk: P<typeof Sidebar>[] = [
      { label: 'Workspace', children: 'x' },
      { label: 'Workspace', header: 'h', footer: 'f', collapsed: true, onCollapsedChange: (c: boolean) => void c, children: 'x' },
      // A caller may compute the handler: undefined means no toggle.
      { label: 'Settings', onCollapsedChange: undefined, children: 'x' },
      { label: 'Settings', back: { label: 'Workspace', onBack: () => {} }, children: 'x' },
    ];
    void [sb1, sb2, sb3, sb4, sb5, sbOk];
  });

  it('AppShell and NavTrigger take no className or style; navLabel and label are required', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const shell = { sidebar: 's', navLabel: 'Navigation', children: 'page' } as const;
    // @ts-expect-error className is not a prop
    const as1: P<typeof AppShell> = { ...shell, className: 'x' };
    // @ts-expect-error style is not a prop
    const as2: P<typeof AppShell> = { ...shell, style: {} };
    // @ts-expect-error navLabel is required: it names the drawer
    const as3: P<typeof AppShell> = { sidebar: 's', children: 'page' };
    // @ts-expect-error as is not a prop
    const as4: P<typeof AppShell> = { ...shell, as: 'div' };
    const asOk: P<typeof AppShell>[] = [
      shell,
      { ...shell, compact: true, navOpen: true, onNavOpenChange: (open: boolean) => void open },
      // A caller may compute these: undefined leaves the drawer to Radix's own state.
      { ...shell, compact: false, navOpen: undefined, onNavOpenChange: undefined },
    ];
    // @ts-expect-error className is not a prop
    const nt1: P<typeof NavTrigger> = { label: 'Open navigation', className: 'x' };
    // @ts-expect-error style is not a prop
    const nt2: P<typeof NavTrigger> = { label: 'Open navigation', style: {} };
    // @ts-expect-error label is required: the trigger is icon-only
    const nt3: P<typeof NavTrigger> = {};
    const ntOk: P<typeof NavTrigger> = { label: 'Open navigation' };
    void [as1, as2, as3, as4, asOk, nt1, nt2, nt3, ntOk];
  });

  it('ListPage and SettingsPage take no className or style; a title is required; optional props take undefined', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    // @ts-expect-error className is not a prop
    const lp1: P<typeof ListPage> = { title: 'x', className: 'y', children: 'b' };
    // @ts-expect-error style is not a prop
    const sp1: P<typeof SettingsPage> = { title: 'x', style: {}, children: 'b' };
    // @ts-expect-error title is required: it is the page's h1
    const lp2: P<typeof ListPage> = { children: 'b' };
    // @ts-expect-error the title is plain text
    const sp2: P<typeof SettingsPage> = { title: createElement('b'), children: 'b' };
    // @ts-expect-error back needs onBack
    const lp3: P<typeof ListPage> = { title: 'x', back: { label: 'chat' }, children: 'b' };
    // @ts-expect-error workspace is the only scope
    const sp3: P<typeof SettingsPage> = { title: 'x', scope: 'agent', children: 'b' };
    // @ts-expect-error the two back forms are exclusive
    const lp4: P<typeof ListPage> = { title: 'x', back: { label: 'x', onBack: () => {}, href: '/x' }, children: 'b' };
    const pageOk: P<typeof ListPage>[] = [
      { title: 'Skills', children: 'b' },
      {
        title: 'Skills',
        description: createElement('b'),
        back: { label: 'chat', onBack: () => {} },
        actions: createElement('button'),
        primaryAction: createElement('button'),
        scope: 'workspace',
        titleRef: createRef<HTMLHeadingElement>(),
        children: 'b',
      },
      { title: 'Ship it', back: { label: 'Tasks', href: '/t', onNavigate: () => {} }, status: createElement('b'), backRef: createRef<HTMLElement>(), children: 'b' },
      // A caller may spread a computed header: undefined fields mean "not shown".
      { title: 'Skills', description: undefined, back: undefined, actions: undefined, primaryAction: undefined, scope: undefined, titleRef: undefined, children: 'b' },
    ];
    const settingsOk: P<typeof SettingsPage>[] = [
      { title: 'Quill settings', nav: createElement('nav'), children: 'b' },
      { title: 'Quill settings', nav: undefined, children: 'b' },
    ];
    // @ts-expect-error only SettingsPage takes a nav
    const lp5: P<typeof ListPage> = { title: 'x', nav: createElement('nav'), children: 'b' };
    void [lp1, sp1, lp2, sp2, lp3, sp3, lp4, pageOk, settingsOk, lp5];
  });

  it('DetailPage needs back; WorkspacePage takes no className or style', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    // @ts-expect-error back is required: a detail page is always reached from somewhere
    const dp1: P<typeof DetailPage> = { title: 'x', children: 'b' };
    // @ts-expect-error className is not a prop
    const wp1: P<typeof WorkspacePage> = { title: 'x', className: 'y', children: 'b' };
    // @ts-expect-error style is not a prop
    const wp2: P<typeof WorkspacePage> = { title: 'x', style: {}, children: 'b' };
    // @ts-expect-error body is scroll or fill
    const wp3: P<typeof WorkspacePage> = { title: 'x', body: 'auto', children: 'b' };
    // @ts-expect-error aside needs a label: it names the landmark
    const wp4: P<typeof WorkspacePage> = { title: 'x', aside: { content: 'x' }, children: 'b' };
    // @ts-expect-error a sheet aside needs onClose: Escape, a click outside and Close report through it
    const wp5: P<typeof WorkspacePage> = { title: 'x', aside: { label: 'Memory', presentation: 'sheet', content: 'x' }, children: 'b' };
    // @ts-expect-error density is a WorkspacePage prop only
    const lpd: P<typeof ListPage> = { title: 'x', density: 'compact', children: 'b' };
    const dpOk: P<typeof DetailPage> = { title: 'x', back: { label: 'Tasks', href: '/t' }, status: createElement('b'), children: 'b' };
    const wpOk: P<typeof WorkspacePage>[] = [
      { title: 'Today', children: 'b' },
      { title: 'Check-in', back: { label: 'Tasks', href: '/t' }, body: 'fill', top: createElement('p'), footer: createElement('p'), children: 'b' },
      { title: 'Today', body: undefined, top: undefined, footer: undefined, children: 'b' },
      { title: 'Quill', density: 'compact', aside: { label: 'Files', size: 'wide', content: 'x' }, children: 'b' },
      { title: 'Quill', density: undefined, aside: undefined, children: 'b' },
      { title: 'Quill', aside: { label: 'Files', presentation: 'column', content: 'x' }, children: 'b' },
      { title: 'Quill', aside: { label: 'Memory', presentation: 'sheet', onClose: () => {}, content: 'x' }, children: 'b' },
      { title: 'Quill', aside: { label: 'Artifacts', size: 'wide', presentation: 'sheet', onClose: () => {}, ownClose: true, content: 'x' }, children: 'b' },
    ];
    void [dp1, wp1, wp2, wp3, wp4, wp5, lpd, dpOk, wpOk];
  });

  it('Menu parts take no className, style or as; an item takes icon or leading, and a string label', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const trigger = createElement('button');
    const menu = { trigger, children: 'x' } as const;
    // @ts-expect-error className is not a prop
    const m1: P<typeof Menu> = { ...menu, className: 'x' };
    // @ts-expect-error style is not a prop
    const m2: P<typeof Menu> = { ...menu, style: {} };
    // @ts-expect-error as is not a prop
    const m3: P<typeof Menu> = { ...menu, as: 'nav' };
    // @ts-expect-error trigger is required
    const m4: P<typeof Menu> = { children: 'x' };
    // @ts-expect-error align is start or end
    const m5: P<typeof Menu> = { ...menu, align: 'center' };
    // @ts-expect-error note is a string, not markup
    const m6: P<typeof Menu> = { ...menu, note: createElement('b') };
    const mOk: P<typeof Menu>[] = [
      menu,
      { ...menu, align: 'start', width: 'trigger', header: createElement('div'), note: 'Managed by an admin' },
      // A caller may compute these: undefined leaves the menu to its own state.
      { ...menu, open: undefined, onOpenChange: undefined, align: undefined, width: undefined, note: undefined },
    ];
    const item = { onSelect: () => {}, children: 'Edit' } as const;
    // @ts-expect-error icon and leading are exclusive
    const i1: P<typeof MenuItem> = { ...item, icon: Plus, leading: createElement('span') };
    // @ts-expect-error the label is a string, not markup
    const i2: P<typeof MenuItem> = { onSelect: () => {}, children: createElement('b') };
    // @ts-expect-error className is not a prop
    const i3: P<typeof MenuItem> = { ...item, className: 'x' };
    // @ts-expect-error style is not a prop
    const i4: P<typeof MenuItem> = { ...item, style: {} };
    // @ts-expect-error as is not a prop
    const i5: P<typeof MenuItem> = { ...item, as: 'a' };
    // @ts-expect-error onSelect is required
    const i6: P<typeof MenuItem> = { children: 'Edit' };
    // @ts-expect-error danger is the only tone
    const i7: P<typeof MenuItem> = { ...item, tone: 'warning' };
    const iOk: P<typeof MenuItem>[] = [
      item,
      { ...item, icon: Plus, description: 'd', tone: 'danger', current: true, disabled: false },
      { ...item, leading: createElement('span') },
      { ...item, icon: undefined, description: undefined, tone: undefined, current: undefined, disabled: undefined },
    ];
    // @ts-expect-error className is not a prop
    const g1: P<typeof MenuGroup> = { children: 'x', className: 'x' };
    // @ts-expect-error style is not a prop
    const g2: P<typeof MenuGroup> = { children: 'x', style: {} };
    // @ts-expect-error as is not a prop
    const g3: P<typeof MenuGroup> = { children: 'x', as: 'ul' };
    const radio = { value: 'a', onValueChange: (v: 'a' | 'b') => void v, options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] } as const;
    // @ts-expect-error className is not a prop
    const r1 = createElement(MenuRadioGroup<'a' | 'b'>, { ...radio, className: 'x' });
    // @ts-expect-error style is not a prop
    const r2 = createElement(MenuRadioGroup<'a' | 'b'>, { ...radio, style: {} });
    // @ts-expect-error as is not a prop
    const r3 = createElement(MenuRadioGroup<'a' | 'b'>, { ...radio, as: 'div' });
    // @ts-expect-error the value must be one of the options' values
    const r4 = createElement(MenuRadioGroup<'a' | 'b'>, { ...radio, value: 'c' });
    const rOk = createElement(MenuRadioGroup<'a' | 'b'>, { ...radio, label: 'Theme', keepOpen: true });
    // @ts-expect-error className is not a prop
    const s1: P<typeof MenuSub> = { label: 'More', children: 'x', className: 'x' };
    // @ts-expect-error style is not a prop
    const s2: P<typeof MenuSub> = { label: 'More', children: 'x', style: {} };
    // @ts-expect-error as is not a prop
    const s3: P<typeof MenuSub> = { label: 'More', children: 'x', as: 'div' };
    // @ts-expect-error label is required: it names the submenu
    const s4: P<typeof MenuSub> = { children: 'x' };
    void [m1, m2, m3, m4, m5, m6, mOk, i1, i2, i3, i4, i5, i6, i7, iOk, g1, g2, g3, r1, r2, r3, r4, rOk, s1, s2, s3, s4];
  });

  it('Tabs take no className, style or as; values are the tabs\' values; labels are strings', () => {
    type V = 'a' | 'b';
    const tabs = [
      { value: 'a', label: 'A', panel: 'x' },
      { value: 'b', label: 'B', panel: createElement('p') },
    ] as const;
    const base = { label: 'Sections', value: 'a', onChange: (v: V) => void v, tabs } as const;
    // @ts-expect-error className is not a prop
    const t1 = createElement(Tabs<V>, { ...base, className: 'x' });
    // @ts-expect-error style is not a prop
    const t2 = createElement(Tabs<V>, { ...base, style: {} });
    // @ts-expect-error as is not a prop
    const t3 = createElement(Tabs<V>, { ...base, as: 'nav' });
    // @ts-expect-error the value must be one of the tabs' values
    const t4 = createElement(Tabs<V>, { ...base, value: 'c' });
    // @ts-expect-error label is required: it names the tab list
    const t5 = createElement(Tabs<V>, { value: 'a', onChange: base.onChange, tabs });
    // @ts-expect-error a tab label is a string, not markup
    const t6 = createElement(Tabs<V>, { ...base, tabs: [{ value: 'a', label: createElement('b'), panel: 'x' }] });
    // @ts-expect-error onChange is required
    const t7 = createElement(Tabs<V>, { label: 'Sections', value: 'a', tabs });
    const tOk = [
      createElement(Tabs<V>, base),
      createElement(Tabs<V>, { ...base, action: createElement('button') }),
      createElement(Tabs<V>, { ...base, action: undefined }),
    ];
    void [t1, t2, t3, t4, t5, t6, t7, tOk];
  });
  it('DataTable takes no className, style or as; empty and error are required', () => {
    type R = { id: string };
    const base = {
      caption: 'Facts',
      columns: [{ key: 'id', header: 'Id', cell: (r: R) => r.id }],
      rows: [{ id: '1' }],
      rowKey: (r: R) => r.id,
      loading: false,
      loadingLabel: 'Loading',
      error: null,
      empty: { title: 'None' },
    } as const;
    // @ts-expect-error className is not a prop
    const d1 = createElement(DataTable<R>, { ...base, className: 'x' });
    // @ts-expect-error style is not a prop
    const d2 = createElement(DataTable<R>, { ...base, style: {} });
    // @ts-expect-error as is not a prop
    const d3 = createElement(DataTable<R>, { ...base, as: 'div' });
    const { empty: _empty, ...noEmpty } = base;
    // @ts-expect-error empty is required
    const d4 = createElement(DataTable<R>, noEmpty);
    const { error: _error, ...noError } = base;
    // @ts-expect-error error is required (null when there is none)
    const d5 = createElement(DataTable<R>, noError);
    // @ts-expect-error a header is a string, not markup
    const d6 = createElement(DataTable<R>, { ...base, columns: [{ key: 'id', header: createElement('b'), cell: (r: R) => r.id }] });
    const dOk = [createElement(DataTable<R>, base), createElement(DataTable<R>, { ...base, hideCaption: true, error: { message: 'x', onRetry: () => {} } })];
    void [d1, d2, d3, d4, d5, d6, dOk, _empty, _error];
  });
});

describe('nav props', () => {
  it('NavSection takes no className or style, needs a label, and collapsible excludes hideLabel', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const section = { label: 'Chats', children: 'x' } as const;
    // @ts-expect-error className is not a prop
    const ns1: P<typeof NavSection> = { ...section, className: 'x' };
    // @ts-expect-error style is not a prop
    const ns2: P<typeof NavSection> = { ...section, style: {} };
    // @ts-expect-error a collapsible section's label is its toggle: it can't be hidden
    const ns3: P<typeof NavSection> = { ...section, hideLabel: true, collapsible: { open: true, onOpenChange: () => {} } };
    // @ts-expect-error label is required: it names the list or the nav
    const ns4: P<typeof NavSection> = { children: 'x' };
    // @ts-expect-error density is comfortable | compact
    const ns5: P<typeof NavSection> = { ...section, density: 'dense' };
    // @ts-expect-error collapsible is controlled: onOpenChange is required
    const ns6: P<typeof NavSection> = { ...section, collapsible: { open: true } };
    // @ts-expect-error as is not a prop
    const ns7: P<typeof NavSection> = { ...section, as: 'div' };
    const nsOk: P<typeof NavSection>[] = [
      section,
      { ...section, hideLabel: true, density: 'compact', fill: true },
      { ...section, collapsible: { open: false, onOpenChange: (open: boolean) => void open } },
    ];
    void [ns1, ns2, ns3, ns4, ns5, ns6, ns7, nsOk];
  });

  it('NavItem takes no className or style; label and onSelect are required; attention needs its label', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const item = { label: 'Today', onSelect: () => {} };
    // @ts-expect-error className is not a prop
    const ni1: P<typeof NavItem> = { ...item, className: 'x' };
    // @ts-expect-error style is not a prop
    const ni2: P<typeof NavItem> = { ...item, style: {} };
    // @ts-expect-error onSelect is required
    const ni3: P<typeof NavItem> = { label: 'Today' };
    // @ts-expect-error attention needs its label ("waiting on you"): it is part of the name
    const ni4: P<typeof NavItem> = { ...item, attention: { count: 2 } };
    // @ts-expect-error label is required
    const ni5: P<typeof NavItem> = { onSelect: () => {} };
    // @ts-expect-error a row is a button only: no href
    const ni6: P<typeof NavItem> = { ...item, href: '/today' };
    // @ts-expect-error status is a count, never a color
    const ni7: P<typeof NavItem> = { ...item, attention: { count: 2, label: 'waiting on you', tone: 'danger' } };
    const niOk: P<typeof NavItem>[] = [
      item,
      { ...item, icon: Plus, current: true, attention: { count: 2, label: 'waiting on you' }, trailing: 'x', disabled: false },
      // A caller may compute these: undefined means none.
      { ...item, icon: undefined, attention: undefined },
      { ...item, onSelect: (event) => void event.currentTarget.focus() },
    ];
    void [ni1, ni2, ni3, ni4, ni5, ni6, ni7, niOk];
  });
});

describe('field props', () => {
  it('TextField takes no className, style or as; needs a label; type is a text-like input type', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const field = { label: 'Name' } as const;
    // @ts-expect-error label is required: it names the control
    const t1: P<typeof TextField> = { placeholder: 'Name' };
    // @ts-expect-error className is not a prop
    const t2: P<typeof TextField> = { ...field, className: 'x' };
    // @ts-expect-error style is not a prop
    const t3: P<typeof TextField> = { ...field, style: {} };
    // @ts-expect-error as is not a prop
    const t4: P<typeof TextField> = { ...field, as: 'textarea' };
    // @ts-expect-error a color picker is not a text field
    const t5: P<typeof TextField> = { ...field, type: 'color' };
    // @ts-expect-error onChange gets the value first, not the event
    const t6: P<typeof TextField> = { ...field, onChange: (e: { target: unknown }) => void e };
    // @ts-expect-error an action needs a label: it is an icon-only button
    const t7: P<typeof TextField> = { ...field, action: { icon: Copy } };
    const tOk: P<typeof TextField>[] = [
      field,
      { ...field, hideLabel: true, type: 'search', icon: Copy, action: { label: 'Copy', icon: Copy, onClick: () => {}, type: 'submit', disabled: true } },
      // A caller may compute these: undefined means none.
      { ...field, description: undefined, error: undefined, 'aria-describedby': undefined },
      { ...field, invalid: true, code: true, onChange: (value: string) => void value },
    ];
    void [t1, t2, t3, t4, t5, t6, t7, tOk];
  });

  it('TextArea takes no className, style or as; needs a label', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const area = { label: 'Notes' } as const;
    // @ts-expect-error label is required: it names the control
    const a1: P<typeof TextArea> = { rows: 4 };
    // @ts-expect-error className is not a prop
    const a2: P<typeof TextArea> = { ...area, className: 'x' };
    // @ts-expect-error style is not a prop
    const a3: P<typeof TextArea> = { ...area, style: {} };
    // @ts-expect-error as is not a prop
    const a4: P<typeof TextArea> = { ...area, as: 'input' };
    // @ts-expect-error a text area has no type
    const a5: P<typeof TextArea> = { ...area, type: 'text' };
    const aOk: P<typeof TextArea>[] = [area, { ...area, rows: 8, code: true, description: undefined, error: 'Too long.', invalid: true }];
    void [a1, a2, a3, a4, a5, aOk];
  });

  it('Select takes no className, style or as; needs a label, a value, onChange and options', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const select = { label: 'Model', value: '', onChange: (value: string) => void value, options: [{ value: 'a', label: 'A' }] } as const;
    const { label: _label, ...unlabelled } = select;
    // @ts-expect-error label is required: it names the control
    const s1: P<typeof Select> = unlabelled;
    // @ts-expect-error className is not a prop
    const s2: P<typeof Select> = { ...select, className: 'x' };
    // @ts-expect-error style is not a prop
    const s3: P<typeof Select> = { ...select, style: {} };
    // @ts-expect-error as is not a prop
    const s4: P<typeof Select> = { ...select, as: 'input' };
    // @ts-expect-error onChange gets the value, not the event
    const s5: P<typeof Select> = { ...select, onChange: (e: { target: unknown }) => void e };
    // @ts-expect-error a select is controlled: value is required
    const s6: P<typeof Select> = { label: 'Model', onChange: select.onChange, options: select.options };
    // @ts-expect-error an option needs a label
    const s7: P<typeof Select> = { ...select, options: [{ value: 'a' }] };
    const sOk: P<typeof Select>[] = [
      select,
      { ...select, placeholder: 'Choose a model', name: 'model', required: true, disabled: true, autoFocus: true },
      { ...select, options: [{ value: 'a', label: 'A', disabled: true }], description: 'Used for new chats.', error: 'Pick one.' },
    ];
    void [s1, s2, s3, s4, s5, s6, s7, sOk];
  });

  it('every field takes computed base props: undefined means not set', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const cond = Math.random() > 0.5;
    const computed = {
      label: 'Name',
      id: cond ? 'routine-name' : undefined,
      hideLabel: cond ? true : undefined,
      invalid: cond ? true : undefined,
    };
    const select = { value: '', onChange: (value: string) => void value, options: [] } as const;
    const ok: [P<typeof TextField>, P<typeof TextArea>, P<typeof Select>, P<typeof Select>] = [
      computed,
      computed,
      { ...computed, ...select },
      { label: 'Model', invalid: undefined, hideLabel: undefined, id: undefined, ...select },
    ];
    void ok;
  });

  it('Checkbox and Switch take no className, style or as; need a label, checked and onChange(checked)', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const box = { label: 'Remember me', checked: false, onChange: (checked: boolean) => void checked } as const;
    // @ts-expect-error label is required: it names the control
    const c1: P<typeof Checkbox> = { checked: false, onChange: box.onChange };
    // @ts-expect-error className is not a prop
    const c2: P<typeof Checkbox> = { ...box, className: 'x' };
    // @ts-expect-error style is not a prop
    const c3: P<typeof Checkbox> = { ...box, style: {} };
    // @ts-expect-error as is not a prop
    const c4: P<typeof Checkbox> = { ...box, as: 'button' };
    // @ts-expect-error onChange gets the checked state, not the event
    const c5: P<typeof Checkbox> = { ...box, onChange: (e: { target: unknown }) => void e };
    // @ts-expect-error controlled: checked is required
    const c6: P<typeof Checkbox> = { label: 'Remember me', onChange: box.onChange };
    // @ts-expect-error className is not a prop
    const w1: P<typeof Switch> = { ...box, className: 'x' };
    // @ts-expect-error style is not a prop
    const w2: P<typeof Switch> = { ...box, style: {} };
    // @ts-expect-error as is not a prop
    const w3: P<typeof Switch> = { ...box, as: 'button' };
    // @ts-expect-error label is required: it names the control
    const w4: P<typeof Switch> = { checked: true, onChange: box.onChange };
    const ok: [P<typeof Checkbox>, P<typeof Switch>, P<typeof Switch>] = [
      { ...box, busy: true, disabled: false, name: 'remember', hideLabel: true },
      { ...box, description: undefined, error: undefined, invalid: undefined, id: undefined, 'aria-describedby': 'x' },
      { ...box, description: 'Only on weekdays.', error: 'Pick a day.' },
    ];
    void [c1, c2, c3, c4, c5, c6, w1, w2, w3, w4, ok];
  });

  it('RadioGroup takes no className, style, as or id; needs a label; appearance is list or segmented; onChange gets a value', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    type Kind = 'once' | 'schedule';
    const group = {
      label: 'Kind of task',
      value: 'once' as Kind | null,
      onChange: (value: Kind) => void value,
      options: [
        { value: 'once', label: 'Once' },
        { value: 'schedule', label: 'On a schedule', icon: Plus, description: 'Every hour.', disabled: true },
      ] as const,
    };
    const { label: _label, ...unlabelled } = group;
    // @ts-expect-error label is required: it names the group
    const r1: P<typeof RadioGroup<Kind>> = unlabelled;
    // @ts-expect-error appearance is list or segmented
    const r2: P<typeof RadioGroup<Kind>> = { ...group, appearance: 'pills' };
    // @ts-expect-error className is not a prop
    const r3: P<typeof RadioGroup<Kind>> = { ...group, className: 'x' };
    // @ts-expect-error style is not a prop
    const r4: P<typeof RadioGroup<Kind>> = { ...group, style: {} };
    // @ts-expect-error as is not a prop
    const r5: P<typeof RadioGroup<Kind>> = { ...group, as: 'div' };
    // @ts-expect-error a group has no single control id
    const r6: P<typeof RadioGroup<Kind>> = { ...group, id: 'kind' };
    // @ts-expect-error an option's value must be one of the group's values
    const r7: P<typeof RadioGroup<Kind>> = { ...group, options: [{ value: 'webhook', label: 'Webhook' }] };
    // @ts-expect-error onChange gets a value, not the event
    const r8: P<typeof RadioGroup<Kind>> = { ...group, onChange: (e: { target: unknown }) => void e };
    const rOk: P<typeof RadioGroup<Kind>>[] = [
      group,
      { ...group, value: null, appearance: 'segmented', disabled: true, required: true, name: 'kind', hideLabel: true },
      { ...group, description: undefined, error: 'Pick one.', invalid: true, onKeyDown: (e) => void e.key },
    ];
    void [r1, r2, r3, r4, r5, r6, r7, r8, rOk];
  });

  it('Fieldset takes no className, style or as; needs a legend and children', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const set = { legend: 'When to run', children: 'x' } as const;
    // @ts-expect-error legend is required: it names the group
    const f1: P<typeof Fieldset> = { children: 'x' };
    // @ts-expect-error className is not a prop
    const f2: P<typeof Fieldset> = { ...set, className: 'x' };
    // @ts-expect-error style is not a prop
    const f3: P<typeof Fieldset> = { ...set, style: {} };
    // @ts-expect-error as is not a prop
    const f4: P<typeof Fieldset> = { ...set, as: 'div' };
    const fOk: P<typeof Fieldset>[] = [set, { ...set, hideLegend: true, description: undefined, error: undefined, disabled: true }];
    void [f1, f2, f3, f4, fOk];
  });

  it('Form and FormActions take no className, style or as; FormActions needs a submitLabel', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const form = { onSubmit: () => {}, children: 'x' } as const;
    // @ts-expect-error onSubmit is required: a Form always handles its submit
    const fm1: P<typeof Form> = { children: 'x' };
    // @ts-expect-error className is not a prop
    const fm2: P<typeof Form> = { ...form, className: 'x' };
    // @ts-expect-error style is not a prop
    const fm3: P<typeof Form> = { ...form, style: {} };
    // @ts-expect-error as is not a prop
    const fm4: P<typeof Form> = { ...form, as: 'div' };
    // @ts-expect-error action is not a prop: a Form never navigates
    const fm5: P<typeof Form> = { ...form, action: '/save' };
    const fmOk: P<typeof Form>[] = [
      form,
      { ...form, id: 'f', noValidate: true, hidden: true, onKeyDown: (e) => void e.key, onSubmit: (e) => void e.currentTarget },
    ];
    const actions = { submitLabel: 'Save' } as const;
    // @ts-expect-error submitLabel is required
    const fa1: P<typeof FormActions> = { onCancel: () => {} };
    // @ts-expect-error className is not a prop
    const fa2: P<typeof FormActions> = { ...actions, className: 'x' };
    // @ts-expect-error style is not a prop
    const fa3: P<typeof FormActions> = { ...actions, style: {} };
    // @ts-expect-error as is not a prop
    const fa4: P<typeof FormActions> = { ...actions, as: 'footer' };
    // @ts-expect-error the actions are fixed: no extra buttons
    const fa5: P<typeof FormActions> = { ...actions, children: 'x' };
    // @ts-expect-error intent is primary or danger only
    const fa6: P<typeof FormActions> = { ...actions, intent: 'secondary' };
    // @ts-expect-error cancelLabel is text, not an element: the button's name is its text node
    const fa7: P<typeof FormActions> = { ...actions, cancelLabel: { label: 'x' } };
    const faOk: P<typeof FormActions>[] = [
      actions,
      { ...actions, busy: true, disabled: true, onCancel: () => {}, form: 'f' },
      { ...actions, onCancel: () => {}, cancelLabel: 'Skip for now' },
      { ...actions, cancelLabel: undefined },
      { ...actions, intent: 'danger' },
      { ...actions, intent: 'primary' },
      { ...actions, intent: undefined },
    ];
    void [fm1, fm2, fm3, fm4, fm5, fmOk, fa1, fa2, fa3, fa4, fa5, fa6, fa7, faOk];
  });

  it('SaveBar takes dirty and onDiscard, an optional onSave, busy and disabled; its words and look are fixed', () => {
    type P = Parameters<typeof SaveBar>[0];
    const f = () => {};
    // <SaveBar dirty onDiscard={f} />, and <SaveBar dirty onDiscard={f} onSave={f} busy disabled />
    const sOk: P[] = [
      { dirty: true, onDiscard: f },
      { dirty: true, onDiscard: f, onSave: f, busy: true, disabled: true },
      { dirty: false, onDiscard: f, onSave: undefined, busy: undefined, disabled: undefined, warning: undefined },
      { dirty: true, onDiscard: f, warning: 'Saving cancels updates.' },
      { dirty: true, onDiscard: f, fallbackFocus: { current: null }, warning: undefined },
      { dirty: true, onDiscard: f, fallbackFocus: undefined },
    ];
    // @ts-expect-error dirty is required
    const s1: P = { onDiscard: f };
    // @ts-expect-error onDiscard is required: a bar always offers Discard
    const s2: P = { dirty: true };
    // @ts-expect-error className is not a prop
    const s3: P = { dirty: true, onDiscard: f, className: 'x' };
    // @ts-expect-error the words are fixed: no saveLabel
    const s4: P = { dirty: true, onDiscard: f, saveLabel: 'Save changes' };
    // @ts-expect-error busy is a boolean
    const s5: P = { dirty: true, onDiscard: f, busy: 'yes' };
    // @ts-expect-error warning is a string
    const s6: P = { dirty: true, onDiscard: f, warning: true };
    // @ts-expect-error fallbackFocus is a ref, read when the bar hides, not an element
    const s7: P = { dirty: true, onDiscard: f, fallbackFocus: document.body };
    void [sOk, s1, s2, s3, s4, s5, s6, s7];
  });

  it('Combobox takes no className, style or as; needs a searchLabel and an emptyText; custom may return null', () => {
    type P<T extends (props: never) => unknown> = Parameters<T>[0];
    const box = {
      label: 'Model',
      value: null as string | null,
      onChange: (value: string) => void value,
      placeholder: '— Select a model —',
      searchLabel: 'Search models',
      emptyText: 'No model matches.',
      options: [{ value: 'a', label: 'A', description: 'Anthropic' }],
    };
    const { searchLabel: _s, ...noSearchLabel } = box;
    const { emptyText: _e, ...noEmptyText } = box;
    // @ts-expect-error searchLabel is required: it names the search box
    const cb1: P<typeof Combobox> = noSearchLabel;
    // @ts-expect-error emptyText is required
    const cb2: P<typeof Combobox> = noEmptyText;
    // @ts-expect-error className is not a prop
    const cb3: P<typeof Combobox> = { ...box, className: 'x' };
    // @ts-expect-error style is not a prop
    const cb4: P<typeof Combobox> = { ...box, style: {} };
    // @ts-expect-error as is not a prop
    const cb5: P<typeof Combobox> = { ...box, as: 'div' };
    // @ts-expect-error onChange gets the value, not the event
    const cb6: P<typeof Combobox> = { ...box, onChange: (e: { target: unknown }) => void e };
    // @ts-expect-error a group needs a label (its heading)
    const cb7: P<typeof Combobox> = { ...box, options: [{ options: box.options }] };
    // @ts-expect-error custom returns the choice's label (or null), not a node
    const cb8: P<typeof Combobox> = { ...box, custom: () => createElement('b') };
    const cbOk: P<typeof Combobox>[] = [
      box,
      { ...box, value: 'a', options: [{ label: 'Anthropic', options: box.options }], disabled: true, hideLabel: true },
      {
        ...box,
        custom: (q) => (q === 'x' ? null : `Add “${q}”`),
        onQueryChange: (q) => void q,
        notice: undefined,
        searchMaxLength: 64,
        searchDisabled: true,
        description: undefined,
        error: 'Pick one.',
        invalid: undefined,
        id: undefined,
      },
    ];
    void [cb1, cb2, cb3, cb4, cb5, cb6, cb7, cb8, cbOk];
  });

  it('Markdown takes no className, style, as or size; needs its text; hideLink judges a url; is memoized', () => {
    // Markdown is a memo component, which isn't callable as a function: read its props as JSX does.
    type P = ComponentProps<typeof Markdown>;
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<P>().not.toHaveProperty('size');
    expectTypeOf<typeof Markdown>().toEqualTypeOf<MemoExoticComponent<(props: MarkdownProps) => ReactElement>>();
    // @ts-expect-error text is required
    const md1: P = {};
    // @ts-expect-error className is not a prop
    const md2: P = { text: 'x', className: 'x' };
    // @ts-expect-error style is not a prop
    const md3: P = { text: 'x', style: {} };
    // @ts-expect-error as is not a prop
    const md4: P = { text: 'x', as: 'article' };
    // @ts-expect-error size is not a prop: one reading size, the body text's
    const md5: P = { text: 'x', size: 'sm' };
    // @ts-expect-error hideLink takes the url string
    const md6: P = { text: 'x', hideLink: (url: number) => url > 0 };
    // @ts-expect-error hideLink answers yes or no
    const md7: P = { text: 'x', hideLink: (url: string) => url };
    // @ts-expect-error the text is a string, not markup
    const md8: P = { text: createElement('b') };
    const mdOk: P[] = [{ text: '# Hi' }, { text: 'x', hideLink: (url) => url.startsWith('ax://') }];
    void [md1, md2, md3, md4, md5, md6, md7, md8, mdOk];
  });

  it('Frame takes one source (srcdoc with an optional height, or a url that fills its box), a title, and no styling or sandbox knobs', () => {
    type P = Parameters<typeof Frame>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<FrameHandle>().toEqualTypeOf<{ post(message: unknown): void }>();
    // @ts-expect-error srcdoc and url together: a frame has one source
    const fr1: P = { title: 'Chart', srcdoc: '<p>x</p>', url: 'https://x.test/v/t' };
    // @ts-expect-error height belongs to a srcdoc frame; a url frame fills its container
    const fr2: P = { title: 'Report', url: 'https://x.test/v/t', height: 300 };
    // @ts-expect-error className is not a prop
    const fr3: P = { title: 'Chart', srcdoc: '<p>x</p>', className: 'x' };
    // @ts-expect-error style is not a prop
    const fr4: P = { title: 'Chart', srcdoc: '<p>x</p>', style: {} };
    // @ts-expect-error as is not a prop
    const fr5: P = { title: 'Chart', srcdoc: '<p>x</p>', as: 'object' };
    // @ts-expect-error title is required: it names the frame
    const fr6: P = { srcdoc: '<p>x</p>' };
    // @ts-expect-error one source is required
    const fr7: P = { title: 'Chart' };
    // @ts-expect-error the sandbox is the package's, not the caller's
    const fr8: P = { title: 'Chart', srcdoc: '<p>x</p>', sandbox: 'allow-scripts allow-popups' };
    // @ts-expect-error so is the permissions policy
    const fr9: P = { title: 'Report', url: 'https://x.test/v/t', allow: 'camera' };
    // @ts-expect-error and the referrer policy
    const fr10: P = { title: 'Report', url: 'https://x.test/v/t', referrerPolicy: 'unsafe-url' };
    // @ts-expect-error onMessage gets the data only; the event (its source and origin) stays behind the gate
    const fr11: P = { title: 'Chart', srcdoc: '<p>x</p>', onMessage: (event: MessageEvent) => void event };
    // @ts-expect-error height is a number of pixels
    const fr12: P = { title: 'Chart', srcdoc: '<p>x</p>', height: '300px' };
    const frOk: P[] = [
      { title: 'Chart', srcdoc: '<p>x</p>' },
      {
        title: 'Chart',
        srcdoc: '<p>x</p>',
        height: 400,
        description: 'Down 12%.',
        loading: true,
        loadingLabel: 'Loading visual',
        onLoad: () => {},
        onMessage: (data) => void data,
        ref: createRef<FrameHandle>(),
      },
      { title: 'Report', url: 'https://x.test/v/t', loading: false, onMessage: (data: unknown) => void data },
    ];
    void [fr1, fr2, fr3, fr4, fr5, fr6, fr7, fr8, fr9, fr10, fr11, fr12, frOk];
  });

  it('Image takes a src, an alt and a size from a closed set, with no styling knobs and no referrer choice', () => {
    type P = Parameters<typeof Image>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<P>().not.toHaveProperty('width');
    expectTypeOf<P>().not.toHaveProperty('height');
    expectTypeOf<P>().not.toHaveProperty('referrerPolicy');
    expectTypeOf<P['size']>().toEqualTypeOf<'sm' | 'md' | 'lg' | 'fit'>();
    // @ts-expect-error className is not a prop
    const im1: P = { src: 'a.svg', alt: '', size: 'sm', className: 'x' };
    // @ts-expect-error style is not a prop
    const im2: P = { src: 'a.svg', alt: '', size: 'sm', style: {} };
    // @ts-expect-error alt is required: an empty string says decorative on purpose
    const im3: P = { src: 'a.svg', size: 'sm' };
    // @ts-expect-error size is required
    const im4: P = { src: 'a.svg', alt: '' };
    // @ts-expect-error a size is one of the four, not a number of pixels
    const im5: P = { src: 'a.svg', alt: '', size: 24 };
    // @ts-expect-error the referrer policy is the package's
    const im6: P = { src: 'a.svg', alt: '', size: 'sm', referrerPolicy: 'unsafe-url' };
    // @ts-expect-error a shape is square or wide
    const im7: P = { src: 'a.svg', alt: '', size: 'sm', shape: 'round' };
    const imOk: P[] = [
      { src: 'a.svg', alt: '', size: 'sm' },
      { src: 'a.svg', alt: 'Logo', size: 'md', shape: 'wide', invert: true },
      { src: 'data:image/png;base64,AAAA', alt: 'The new picture', size: 'lg', framed: true },
      { src: 'a.png', alt: 'Chart', size: 'fit' },
    ];
    void [im1, im2, im3, im4, im5, im6, im7, imOk];
  });

  it('Card takes a ref to its root element', () => {
    type P = Parameters<typeof Card>[0];
    const cr1: P = { children: 'x', ref: createRef<HTMLElement>() };
    const cr2: P = { children: 'x', label: 'Details', ref: createRef<HTMLDivElement>() };
    const cr3: P = { children: 'x', ref: (el: HTMLElement | null) => void el };
    // @ts-expect-error the ref is to an element
    const cr4: P = { children: 'x', ref: 'card' };
    void [cr1, cr2, cr3, cr4];
  });

  it('Text takes landing, a flag, and a ref to its element in every shape', () => {
    type P = Parameters<typeof Text>[0];
    const tx1: P = { landing: true, ref: createRef<HTMLElement>(), children: 'x' };
    const tx2: P = { role: 'code', inline: true, ref: (el: HTMLElement | null) => void el, children: 'x' };
    const tx3: P = { landing: false, visuallyHidden: true, children: 'x' };
    // @ts-expect-error landing is a flag
    const tx4: P = { landing: 'yes', children: 'x' };
    // @ts-expect-error the ref is to an element
    const tx5: P = { ref: 'answer', children: 'x' };
    void [tx1, tx2, tx3, tx4, tx5];
  });

  it('Announcer says one string, politely or interrupting, with no styling knobs, markup or attribute passthrough', () => {
    type P = Parameters<typeof Announcer>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<P>().not.toHaveProperty('ref');
    // @ts-expect-error live words are a string, never markup
    const an1: P = { children: createElement('b', null, 'x') };
    // @ts-expect-error one string, so one text node: `Waiting for {name}` in JSX is a list of parts, so pass a template string
    const an2: P = { children: ['Waiting for ', 'Quill'] };
    // @ts-expect-error no className
    const an3: P = { className: 'x', children: 'w' };
    // @ts-expect-error interrupt is a flag
    const an4: P = { interrupt: 'assertive', children: 'w' };
    // @ts-expect-error no role or politeness knob: interrupt is the one choice
    const an5: P = { role: 'log', children: 'w' };
    // @ts-expect-error no data-* prop in object form (JSX compiles hyphenated attributes, and the component drops them): a test finds the region by its role or its politeness
    const an6: P = { 'data-consent-said': 'receipt', children: 'w' };
    const anOk: P[] = [{ interrupt: true, children: 'w' }, { children: 'w' }, { children: '' }, {}, { interrupt: false }];
    void [an1, an2, an3, an4, an5, an6, anOk];
  });

  it('Progress takes a label and a number, with no styling knobs and no way to be indeterminate', () => {
    type P = Parameters<typeof Progress>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<P['value']>().toEqualTypeOf<number>();
    // @ts-expect-error className is not a prop
    const pg1: P = { label: 'Upload', value: 1, className: 'x' };
    // @ts-expect-error style is not a prop
    const pg2: P = { label: 'Upload', value: 1, style: {} };
    // @ts-expect-error a progress bar is named
    const pg3: P = { value: 1 };
    // @ts-expect-error a value is required: the bar is never indeterminate
    const pg4: P = { label: 'Upload' };
    // @ts-expect-error the value is a number, not a percent string
    const pg5: P = { label: 'Upload', value: '40%' };
    const pgOk: P[] = [
      { label: 'Upload', value: 40 },
      { label: 'Storage used', value: 2, max: 5, valueText: '2 GB of 5 GB used' },
    ];
    void [pg1, pg2, pg3, pg4, pg5, pgOk];
  });
  it('FilePicker has no styling knobs, needs an icon to hide its label, and says what it takes', () => {
    type P = Parameters<typeof FilePicker>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    // @ts-expect-error className is not a prop
    const fp1: P = { label: 'Upload', accept: 'image/png', onFiles: () => {}, className: 'x' };
    // @ts-expect-error style is not a prop
    const fp2: P = { label: 'Upload', accept: 'image/png', onFiles: () => {}, style: {} };
    // @ts-expect-error a picker says which files it takes
    const fp3: P = { label: 'Upload', onFiles: () => {} };
    // @ts-expect-error a picker with no handler does nothing
    const fp4: P = { label: 'Upload', accept: 'image/png' };
    // @ts-expect-error an icon-only picker needs its icon
    const fp5: P = { label: 'Attach a file', accept: 'image/png', onFiles: () => {}, hideLabel: true };
    // @ts-expect-error the handler gets the files, not the event
    const fp6: P = { label: 'Upload', accept: 'image/png', onFiles: (e: Event) => void e };
    const fpOk: P[] = [
      { label: 'Upload', accept: 'image/png', onFiles: (files: File[]) => void files },
      { label: 'Replace', 'aria-label': 'Replace logo', accept: 'image/png', multiple: true, disabled: true, intent: 'primary', size: 'sm', onFiles: () => {} },
      { label: 'Attach a file', accept: 'image/png', onFiles: () => {}, hideLabel: true, icon: Copy },
    ];
    void [fp1, fp2, fp3, fp4, fp5, fp6, fpOk];
  });
  it('Composer has no styling knobs, needs a value, an onChange and an onSend, and says what Attach takes', () => {
    type P = Parameters<typeof Composer>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    const base = { label: 'Message Quill', value: '', onChange: (v: string) => void v, onSend: () => {} };
    // @ts-expect-error className is not a prop
    const c1: P = { ...base, className: 'x' };
    // @ts-expect-error style is not a prop
    const c2: P = { ...base, style: {} };
    // @ts-expect-error as is not a prop
    const c3: P = { ...base, as: 'form' };
    // @ts-expect-error onSend is required: Enter and Send call it
    const c4: P = { label: 'Message Quill', value: '', onChange: () => {} };
    // @ts-expect-error the composer is controlled: value is required
    const c5: P = { label: 'Message Quill', onChange: () => {}, onSend: () => {} };
    // @ts-expect-error label is required: it names the group and the textarea
    const c6: P = { value: '', onChange: () => {}, onSend: () => {} };
    // @ts-expect-error onChange gets the value, not the event
    const c7: P = { ...base, onChange: (e: Event) => void e };
    // @ts-expect-error Attach says which files it takes
    const c8: P = { ...base, attach: { onFiles: () => {} } };
    // @ts-expect-error Attach hands over files
    const c9: P = { ...base, attach: { accept: 'image/*' } };
    // @ts-expect-error the field ref is a textarea's
    const c10: P = { ...base, fieldRef: createRef<HTMLInputElement>() };
    // @ts-expect-error one message box: there is no taller one
    const c11: P = { ...base, spacious: true };
    // @ts-expect-error nothing goes before the buttons: no mark in the box
    const c12: P = { ...base, leading: createElement('span', null, '*') };
    const cOk: P[] = [
      base,
      {
        ...base,
        hideLabel: true,
        id: 'reply',
        placeholder: 'Reply…',
        busy: true,
        sendDisabled: true,
        sendDisabledReason: 'Write a reply first.',
        description: undefined,
        error: 'Too long.',
        invalid: false,
        'aria-describedby': 'helper',
        fieldRef: createRef<HTMLTextAreaElement>(),
        actionRef: createRef<HTMLButtonElement>(),
      },
      {
        ...base,
        disabled: true,
        onStop: () => {},
        stopping: true,
        attach: { accept: 'image/*', multiple: true, disabled: true, onFiles: (files: File[]) => void files },
        tools: createElement('span', null, 'Auto'),
      },
    ];
    void [c1, c2, c3, c4, c5, c6, c7, c8, c9, c10, c11, c12, cOk];
  });
  it('Thread has no styling knobs or ref, needs a label, both keys and its children, and takes an id and a footer', () => {
    type P = Parameters<typeof Thread>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<P>().not.toHaveProperty('ref');
    const base = { label: 'Conversation with Quill', conversationKey: 'c1', contentKey: '1', children: createElement('p', null, 'hi') };
    // @ts-expect-error className is not a prop
    const t1: P = { ...base, className: 'x' };
    // @ts-expect-error style is not a prop
    const t2: P = { ...base, style: {} };
    // @ts-expect-error as is not a prop
    const t3: P = { ...base, as: 'section' };
    // @ts-expect-error the region is named: label is required
    const t4: P = { conversationKey: 'c1', contentKey: '1', children: 'hi' };
    // @ts-expect-error which conversation is on screen is required
    const t5: P = { label: 'Conversation with Quill', contentKey: '1', children: 'hi' };
    // @ts-expect-error the growth signal is required
    const t6: P = { label: 'Conversation with Quill', conversationKey: 'c1', children: 'hi' };
    // @ts-expect-error the growth key is a string built from what was drawn, not a count
    const t7: P = { ...base, contentKey: 3 };
    // @ts-expect-error a thread holds its messages: children are required
    const t8: P = { label: 'Conversation with Quill', conversationKey: 'c1', contentKey: '1' };
    // @ts-expect-error nothing reaches into the region: no ref
    const t9: P = { ...base, ref: createRef<HTMLDivElement>() };
    // @ts-expect-error no attribute passthrough: data-thread is the component's own marker
    const t10: P = { ...base, 'data-consent-region': '' };
    // @ts-expect-error centered is a switch
    const t11: P = { ...base, centered: 'yes' };
    const tOk: P[] = [
      base,
      { ...base, id: 'agent-conversation-a-quill', centered: true, footer: createElement('p', null, 'composer') },
      { ...base, id: undefined, centered: undefined, footer: undefined },
    ];
    void [t1, t2, t3, t4, t5, t6, t7, t8, t9, t10, t11, tOk];
  });
  it('Message is a person’s text or an agent’s turn, with no styling knobs or markup input; only an agent’s turn takes a ref', () => {
    type P = Parameters<typeof Message>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    // keyof a union is only the keys every arm shares, so each arm is checked on its own.
    expectTypeOf<Extract<P, { from: 'person' }>>().not.toHaveProperty('ref');
    expectTypeOf<Extract<P, { from: 'agent' }>>().toHaveProperty('ref');
    const reply = createElement('p', null, 'Done.');
    // @ts-expect-error className is not a prop
    const m1: P = { from: 'person', text: 'hi', className: 'x' };
    // @ts-expect-error style is not a prop
    const m2: P = { from: 'agent', author: 'Quill', children: reply, style: {} };
    // @ts-expect-error as is not a prop
    const m3: P = { from: 'person', text: 'hi', as: 'li' };
    // @ts-expect-error a person's words are a string, never markup or an element
    const m4: P = { from: 'person', text: reply };
    // @ts-expect-error a person's message has no children: its words are `text`
    const m5: P = { from: 'person', text: 'hi', children: reply };
    // @ts-expect-error a person's message has no author or clock
    const m6: P = { from: 'person', text: 'hi', author: 'Ana', time: '2026-12-08T09:00:00Z' };
    // @ts-expect-error a person's message needs its text (empty for a file-only turn)
    const m7: P = { from: 'person', attachments: reply };
    // @ts-expect-error an agent's turn needs its author (the avatar)
    const m8: P = { from: 'agent', children: reply };
    // @ts-expect-error an agent's turn holds its content: children are required
    const m9: P = { from: 'agent', author: 'Quill' };
    // @ts-expect-error an agent's turn has no text prop: its content is a slot
    const m10: P = { from: 'agent', author: 'Quill', text: 'hi', children: reply };
    // @ts-expect-error the clock takes the instant as a string
    const m11: P = { from: 'agent', author: 'Quill', time: new Date(), children: reply };
    // @ts-expect-error from is 'person' or 'agent'
    const m12: P = { from: 'system', text: 'hi' };
    // @ts-expect-error no attribute passthrough: callers wrap a turn (TurnAnchor) for ids
    const m13: P = { from: 'person', text: 'hi', 'data-turn-id': 't1' };
    // @ts-expect-error a person's turn takes no ref
    const m14: P = { from: 'person', text: 'x', ref: createRef<HTMLDivElement>() };
    // @ts-expect-error an agent turn's ref reaches its root, a div
    const m15: P = { from: 'agent', author: 'Q', ref: createRef<HTMLButtonElement>(), children: 'x' };
    const mOk: P[] = [
      { from: 'person', text: 'hi' },
      { from: 'person', text: '', attachments: [reply] },
      { from: 'person', text: 'hi', attachments: undefined },
      { from: 'agent', author: 'Quill', children: reply },
      { from: 'agent', author: 'Quill', time: '2026-12-08T09:00:00Z', children: reply },
      { from: 'agent', author: 'Quill', time: undefined, children: [reply, 'more'] },
      { from: 'agent', author: 'Q', ref: createRef<HTMLDivElement>(), children: 'x' },
      { from: 'agent', author: 'Q', ref: (el: HTMLDivElement | null) => void el, children: 'x' },
      { from: 'agent', author: 'Q', ref: undefined, children: 'x' },
    ];
    void [m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11, m12, m13, m14, m15, mOk];
  });
  it('CodeBlock draws text or lines, never both, with a bounded switch and no styling knobs or attribute passthrough', () => {
    type P = Parameters<typeof CodeBlock>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<CodeLine>().toEqualTypeOf<{ text: string; change?: 'added' | 'removed' }>();
    // @ts-expect-error className is not a prop
    const cb1: P = { text: 'x', className: 'x' };
    // @ts-expect-error style is not a prop
    const cb2: P = { text: 'x', style: {} };
    // @ts-expect-error as is not a prop
    const cb3: P = { text: 'x', as: 'div' };
    // @ts-expect-error text and lines together: a block draws one or the other
    const cb4: P = { text: 'x', lines: [{ text: 'x' }] };
    // @ts-expect-error one of them is required
    const cb5: P = {};
    // @ts-expect-error bounded alone draws nothing
    const cb6: P = { bounded: true };
    // @ts-expect-error a line is added, removed, or unchanged (no change)
    const cb7: P = { lines: [{ text: 'x', change: 'modified' }] };
    // @ts-expect-error the text is a string, never markup
    const cb8: P = { text: createElement('b') };
    // @ts-expect-error so is a line's
    const cb9: P = { lines: [{ text: createElement('b') }] };
    // @ts-expect-error lines are a list, not one string to split
    const cb10: P = { lines: 'a\nb' };
    // @ts-expect-error code reads left to right: dir is the package's
    const cb11: P = { text: 'x', dir: 'rtl' };
    // @ts-expect-error no attribute passthrough: nothing (a title, a label) is built from the text
    const cb12: P = { text: 'x', title: 'x' };
    // @ts-expect-error bounded is a switch
    const cb13: P = { text: 'x', bounded: 'yes' };
    const cbOk: P[] = [
      { text: '' },
      { text: '{\n  "a": 1\n}', bounded: true },
      { lines: [] },
      { lines: [{ text: 'a', change: 'removed' }, { text: 'b', change: 'added' }, { text: '' }], bounded: false },
      { lines: [{ text: 'a' }] as const },
    ];
    void [cb1, cb2, cb3, cb4, cb5, cb6, cb7, cb8, cb9, cb10, cb11, cb12, cb13, cbOk];
  });
  it('Disclosure takes a summary, its children, a summaryRef, heading, a note and open state (both halves or neither), with no styling knobs or root ref', () => {
    type P = Parameters<typeof Disclosure>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<P>().not.toHaveProperty('ref');
    expectTypeOf<P>().not.toHaveProperty('defaultOpen');
    const base = { summary: createElement(Text, { inline: true }, 'Ran 2 commands'), children: createElement('p', null, 'ls -la') };
    // @ts-expect-error className is not a prop
    const d1: P = { ...base, className: 'x' };
    // @ts-expect-error style is not a prop
    const d2: P = { ...base, style: {} };
    // @ts-expect-error as is not a prop
    const d3: P = { ...base, as: 'details' };
    // @ts-expect-error open without onOpenChange: the summary could never change it
    const d4: P = { ...base, open: true };
    // @ts-expect-error the summary is required: it names the button
    const d5: P = { children: 'x' };
    // @ts-expect-error no attribute passthrough: a caller that needs the button takes summaryRef
    const d6: P = { ...base, 'data-memory-heading': '' };
    // @ts-expect-error onOpenChange without open: the caller would follow a state it doesn't hold
    const d7: P = { ...base, onOpenChange: () => {} };
    // @ts-expect-error no defaultOpen: a caller that starts it open also reads the state, so it holds it
    const d8: P = { ...base, defaultOpen: true };
    // @ts-expect-error no root ref: summaryRef reaches the button
    const d9: P = { ...base, ref: createRef<HTMLDivElement>() };
    // @ts-expect-error heading is a switch: the level comes from the surrounding Section
    const d10: P = { ...base, heading: 3 };
    const dOk: P[] = [
      base,
      { ...base, summaryRef: createRef<HTMLButtonElement>() },
      { summary: 'Ran 2 commands', children: [createElement('p', { key: 'a' }, 'ls'), 'more'] },
      { ...base, open: false, onOpenChange: (open: boolean) => void open },
      { ...base, heading: true },
      { ...base, note: createElement('p', { role: 'status' }, 'Memory is paused') },
      { ...base, note: 'Memory is paused' },
      {
        ...base,
        open: true,
        onOpenChange: () => {},
        summaryRef: createRef<HTMLButtonElement>(),
        heading: false,
        note: createElement('p', { role: 'status' }, 'Memory is paused'),
      },
    ];
    void [d1, d2, d3, d4, d5, d6, d7, d8, d9, d10, dOk];
  });
  it('Popover takes a summary, children and an aria-label, with no styling knobs, ref or open state', () => {
    type P = Parameters<typeof Popover>[0];
    expectTypeOf<P>().not.toHaveProperty('className');
    expectTypeOf<P>().not.toHaveProperty('style');
    expectTypeOf<P>().not.toHaveProperty('as');
    expectTypeOf<P>().not.toHaveProperty('ref');
    expectTypeOf<P>().not.toHaveProperty('open');
    expectTypeOf<P>().not.toHaveProperty('onOpenChange');
    const base = {
      summary: createElement(Text, { inline: true }, 'What Linear says it does'),
      children: createElement(Text, null, 'Finds issues.'),
    };
    // @ts-expect-error className is not a prop
    const p1: P = { ...base, className: 'x' };
    // @ts-expect-error style is not a prop
    const p2: P = { ...base, style: {} };
    // @ts-expect-error as is not a prop
    const p3: P = { ...base, as: 'div' };
    // @ts-expect-error no ref: the package draws the trigger, and Escape returns focus to it
    const p4: P = { ...base, ref: createRef<HTMLButtonElement>() };
    // @ts-expect-error it opens itself: open is not a prop
    const p5: P = { ...base, open: true };
    // @ts-expect-error nor is onOpenChange
    const p6: P = { ...base, onOpenChange: () => {} };
    // @ts-expect-error the summary is required: it names the trigger, and so the dialog
    const p7: P = { children: 'x' };
    // @ts-expect-error the children are required: they are what the dialog shows
    const p8: P = { summary: 'x' };
    // @ts-expect-error no attribute passthrough: nothing is built from the summary
    const p9: P = { ...base, 'data-x': '' };
    const pOk: P[] = [base, { ...base, 'aria-label': 'x' }, { summary: 'What Linear says it does', children: ['a', 'b'] }];
    void [p1, p2, p3, p4, p5, p6, p7, p8, p9, pOk];
  });
  it('Popover\'s anchored form takes a trigger, open, onOpenChange and a label, and never mixes with the summary form', () => {
    type P = Parameters<typeof Popover>[0];
    const trigger = createElement(Button, null, 'Change finish date');
    const anchored = { trigger, open: false, onOpenChange: (_open: boolean) => {}, label: 'Finish date', children: 'x' };
    // @ts-expect-error one form or the other: a summary and a trigger never mix
    const a1: P = { ...anchored, summary: 'x' };
    // @ts-expect-error the anchored form is named by its label, not an aria-label
    const a2: P = { ...anchored, 'aria-label': 'x' };
    // @ts-expect-error the label is required: it names the dialog
    const a3: P = { trigger, open: false, onOpenChange: () => {}, children: 'x' };
    // @ts-expect-error the caller owns open: onOpenChange is required
    const a4: P = { trigger, open: false, label: 'Finish date', children: 'x' };
    // @ts-expect-error no styling knobs
    const a5: P = { ...anchored, className: 'x' };
    const aOk: P[] = [
      anchored,
      { ...anchored, initialFocus: createRef<HTMLInputElement>(), returnFocus: false, locked: true },
      { ...anchored, initialFocus: undefined, returnFocus: undefined, locked: undefined },
    ];
    void [a1, a2, a3, a4, a5, aOk];
  });
});

describe('full-screen page props', () => {
  it('FocusPage and BasePage take a title and a few slots, nothing else', () => {
    type FP = ComponentProps<typeof FocusPage>;
    type BP = ComponentProps<typeof BasePage>;
    // @ts-expect-error title is required
    const f1: FP = {};
    // @ts-expect-error title is required, not undefined
    const f2: FP = { title: undefined };
    // @ts-expect-error step is a { current, total } pair
    const f3: FP = { title: 'x', step: 2 };
    // @ts-expect-error a full-screen page has no back button
    const f4: FP = { title: 'x', back: { label: 'chat', onBack: () => {} } };
    // @ts-expect-error no className passthrough
    const f5: FP = { title: 'x', className: 'y' };
    const fOk: FP[] = [
      { title: 'Sign in' },
      { title: 'Sign in', brand: createElement('span'), description: 'd', step: { current: 1, total: 3 }, children: 'x' },
      { title: createElement('span', null, 'rich'), description: undefined, brand: undefined, step: undefined },
    ];
    // @ts-expect-error no back button
    const b1: BP = { title: 'x', children: 'b', back: { label: 'chat', onBack: () => {} } };
    // @ts-expect-error no secondary actions
    const b2: BP = { title: 'x', children: 'b', actions: createElement('span') };
    // @ts-expect-error no scope marker
    const b3: BP = { title: 'x', children: 'b', scope: 'workspace' };
    // @ts-expect-error the title is text
    const b4: BP = { title: createElement('span'), children: 'b' };
    const bOk: BP[] = [
      { title: 'Q3 pipeline', children: 'b' },
      { title: 'Q3 pipeline', description: 'd', primaryAction: createElement('button'), children: 'b' },
    ];
    void [f1, f2, f3, f4, f5, fOk, b1, b2, b3, b4, bOk];
  });
});

describe('Button link form and ToggleGroup props', () => {
  it('the link form takes no type, form or onClick; the button form takes no href', () => {
    type B = ComponentProps<typeof Button>;
    type IB = ComponentProps<typeof IconButton>;
    const ok: B[] = [
      { href: '/x', children: 'x' },
      { href: '/x', onNavigate: (e) => e.preventDefault(), download: true, busy: true, children: 'x' },
      { href: '/x', download: 'report.csv', ref: createRef<HTMLAnchorElement>(), children: 'x' },
      { type: 'submit', form: 'f', onClick: () => {}, ref: createRef<HTMLButtonElement>(), children: 'x' },
    ];
    // @ts-expect-error a link is not a submit button
    const l1: B = { href: '/x', type: 'submit', children: 'x' };
    // @ts-expect-error a link navigates through onNavigate, not onClick
    const l2: B = { href: '/x', onClick: () => {}, children: 'x' };
    // @ts-expect-error a link submits no form
    const l3: B = { href: '/x', form: 'f', children: 'x' };
    // @ts-expect-error onNavigate needs href
    const l4: B = { onNavigate: () => {}, children: 'x' };
    // @ts-expect-error download needs href
    const l5: B = { download: true, children: 'x' };
    // @ts-expect-error a link's ref is an anchor
    const l6: B = { href: '/x', ref: createRef<HTMLButtonElement>(), children: 'x' };
    const ibOk: IB[] = [
      { label: 'x', icon: Plus, href: '/x', onNavigate: () => {} },
      { label: 'x', icon: Plus, href: '/x', download: 'f.txt' },
    ];
    // @ts-expect-error a link is not a submit button
    const il1: IB = { label: 'x', icon: Plus, href: '/x', type: 'submit' };
    // @ts-expect-error a link navigates through onNavigate, not onClick
    const il2: IB = { label: 'x', icon: Plus, href: '/x', onClick: () => {} };
    void [ok, l1, l2, l3, l4, l5, l6, ibOk, il1, il2];
  });

  it('ToggleGroup: the value matches the type', () => {
    type TG = ToggleGroupProps<'a' | 'b'>;
    const items: ToggleGroupItem<'a' | 'b'>[] = [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B', icon: Plus, disabledReason: 'No.', dot: true },
    ];
    const ok: TG[] = [
      { type: 'single', required: true, label: 'L', items, value: null, onChange: () => {} },
      { type: 'single', label: 'L', items, value: 'a', onChange: (v) => void v },
      { type: 'multiple', label: 'L', items, value: [], onChange: (v) => void v, invalid: true, 'aria-describedby': 'e' },
      { type: 'multiple', label: 'L', items, value: ['a', 'b'], onChange: () => {}, busy: true, disabled: false, size: 'sm' },
    ];
    // @ts-expect-error a multiple group's value is a list
    const t1: TG = { type: 'multiple', label: 'L', items, value: 'a', onChange: () => {} };
    // @ts-expect-error a single group's value is one value or null
    const t2: TG = { type: 'single', label: 'L', items, value: ['a'], onChange: () => {} };
    // @ts-expect-error required is single-only
    const t3: TG = { type: 'multiple', required: true, label: 'L', items, value: [], onChange: () => {} };
    // @ts-expect-error not an item value
    const t4: TG = { type: 'single', label: 'L', items, value: 'c', onChange: () => {} };
    // @ts-expect-error the group needs a label
    const t5: TG = { type: 'single', items, value: null, onChange: () => {} };
    // @ts-expect-error className is not a prop
    const t6: TG = { type: 'single', label: 'L', items, value: null, onChange: () => {}, className: 'x' };
    // @ts-expect-error size is a token
    const t7: TG = { type: 'single', label: 'L', items, value: null, onChange: () => {}, size: 'lg' };
    expectTypeOf<Parameters<Extract<TG, { type: 'multiple' }>['onChange']>[0]>().toEqualTypeOf<('a' | 'b')[]>();
    expectTypeOf<Parameters<Extract<TG, { type: 'single' }>['onChange']>[0]>().toEqualTypeOf<'a' | 'b' | null>();
    void [ok, t1, t2, t3, t4, t5, t6, t7, ToggleGroup];
  });
});

describe('S8-2 props', () => {
  it('Text spoken is a string and live is polite or off', () => {
    // @ts-expect-error spoken is a string
    const a: ComponentProps<typeof Text> = { spoken: 1 };
    // @ts-expect-error spoken is a string, never an element
    const b: ComponentProps<typeof Text> = { spoken: createElement('b') };
    // @ts-expect-error live is polite or off
    const c: ComponentProps<typeof Text> = { live: 'assertive' };
    // @ts-expect-error live is polite or off
    const d: ComponentProps<typeof Text> = { live: true };
    const ok: ComponentProps<typeof Text>[] = [{ spoken: 'x' }, { spoken: '' }, { live: 'polite' }, { live: 'off' }];
    void [a, b, c, d, ok];
  });

  it('ToggleGroup names itself by label or inFieldset, never both or neither; TimelineFold; IconButton description', () => {
    const base = { type: 'multiple', items: [{ value: 'a', label: 'A' }], value: [], onChange: () => {} } as const;
    // @ts-expect-error label and inFieldset are exclusive
    const a: ToggleGroupProps<'a'> = { ...base, label: 'x', inFieldset: true };
    // @ts-expect-error a group needs a name: label or inFieldset
    const b: ToggleGroupProps<'a'> = { ...base };
    const ok: ToggleGroupProps<'a'>[] = [
      { ...base, label: 'x' },
      { ...base, inFieldset: true },
    ];
    // @ts-expect-error TimelineFold needs summary, label and children
    const f1: ComponentProps<typeof TimelineFold> = { label: 'x', children: 'y' };
    // @ts-expect-error TimelineFold needs a label
    const f2: ComponentProps<typeof TimelineFold> = { summary: 'x', children: 'y' };
    // @ts-expect-error TimelineFold needs children
    const f3: ComponentProps<typeof TimelineFold> = { summary: 'x', label: 'y' };
    const fOk: ComponentProps<typeof TimelineFold> = { summary: 'x', label: 'y', children: 'z' };
    // @ts-expect-error description is a string
    const d1: ComponentProps<typeof IconButton> = { label: 'x', icon: Plus, description: 1 };
    // @ts-expect-error description is a string, never an element
    const d2: ComponentProps<typeof IconButton> = { label: 'x', icon: Plus, description: createElement('b') };
    const dOk: ComponentProps<typeof IconButton> = { label: 'x', icon: Plus, description: 'x' };
    void [a, b, ok, f1, f2, f3, fOk, d1, d2, dOk];
  });
});

describe('S8-3 props', () => {
  type P<T extends (props: never) => unknown> = Parameters<T>[0];
  it('WorkspacePage aside title and meta are strings', () => {
    const ok: P<typeof WorkspacePage> = {
      title: 'Quill',
      children: null,
      aside: { label: 'Files', title: 'Files', meta: '3 files', content: null },
    };
    // @ts-expect-error the title is one string, not an element
    const bad1: P<typeof WorkspacePage> = { title: 'Quill', children: null, aside: { label: 'Files', title: {} as ReactElement, content: null } };
    // @ts-expect-error the meta is a string, not a number
    const bad2: P<typeof WorkspacePage> = { title: 'Quill', children: null, aside: { label: 'Files', title: 'Files', meta: 3, content: null } };
    void [ok, bad1, bad2];
  });

  it('Announcer sequence is a number or a string', () => {
    const a: P<typeof Announcer> = { sequence: 1 };
    const b: P<typeof Announcer> = { sequence: 'a' };
    // @ts-expect-error a sequence is a number or a string
    const bad: P<typeof Announcer> = { sequence: {} };
    void [a, b, bad];
  });
});

describe('S8-4 props', () => {
  type P<T extends (props: never) => unknown> = Parameters<T>[0];
  it('Button tone, EmptyState action.ref, Switch hideDescription', () => {
    const ok1: P<typeof Button> = { children: 'Remove', tone: 'danger' };
    const ok2: P<typeof Button> = { children: 'Remove', tone: 'danger', intent: 'quiet' };
    // @ts-expect-error a danger tone is quiet or secondary only
    const bad1: P<typeof Button> = { children: 'Remove', tone: 'danger', intent: 'primary' };
    // @ts-expect-error the link form has no tone
    const bad2: P<typeof Button> = { children: 'Remove', href: '/x', tone: 'danger' };
    // @ts-expect-error only danger exists
    const bad3: P<typeof Button> = { children: 'Remove', tone: 'warning' };
    const e: P<typeof EmptyState> = { title: 't', action: { label: 'Go', onClick: () => {}, ref: createRef<HTMLButtonElement>() } };
    const s: P<typeof Switch> = { label: 'l', checked: true, onChange: () => {}, hideDescription: true };
    void [ok1, ok2, bad1, bad2, bad3, e, s];
  });

  it('ExternalLink: a URL and one string of words', () => {
    const ok: P<typeof ExternalLink> = { href: 'https://example.com', children: 'Example' };
    // @ts-expect-error the words are one string, not an element
    const bad1: P<typeof ExternalLink> = { href: 'https://example.com', children: createElement('b', null, 'x') };
    // @ts-expect-error no className: the look is the package's
    const bad2: P<typeof ExternalLink> = { href: 'https://example.com', children: 'x', className: 'x' };
    // @ts-expect-error href is required
    const bad3: P<typeof ExternalLink> = { children: 'x' };
    void [ok, bad1, bad2, bad3];
  });
});

describe('S8-5 props', () => {
  type P<T extends (props: never) => unknown> = Parameters<T>[0];
  it('BulletList: a label that names it, and items; no className', () => {
    const ok: P<typeof BulletList> = { label: 'Items', children: null };
    // @ts-expect-error the label is required: it names the list
    const bad1: P<typeof BulletList> = { children: null };
    // @ts-expect-error no className: the look is the package's
    const bad2: P<typeof BulletList> = { label: 'Items', children: null, className: 'x' };
    const item: P<typeof BulletItem> = { children: 'One' };
    // @ts-expect-error no className on an item either
    const bad3: P<typeof BulletItem> = { children: 'One', className: 'x' };
    void [ok, bad1, bad2, item, bad3];
  });
});

describe('S8-6 props', () => {
  type P<T extends (props: never) => unknown> = Parameters<T>[0];
  it('Icon: a glyph, an optional label and tone; no className, style or size', () => {
    const ok: P<typeof Icon> = { icon: Copy };
    const ok2: P<typeof Icon> = { icon: Copy, label: undefined, tone: 'accent' };
    const ok3: P<typeof Icon> = { icon: Copy, label: 'Allowed', tone: 'danger' };
    expectTypeOf<P<typeof Icon>>().not.toHaveProperty('className');
    expectTypeOf<P<typeof Icon>>().not.toHaveProperty('style');
    expectTypeOf<P<typeof Icon>>().not.toHaveProperty('size');
    // @ts-expect-error the glyph is required
    const bad1: P<typeof Icon> = { label: 'x' };
    // @ts-expect-error 'primary' is not an icon tone
    const bad2: P<typeof Icon> = { icon: Copy, tone: 'primary' };
    void [ok, ok2, ok3, bad1, bad2];
  });
});
