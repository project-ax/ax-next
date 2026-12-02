import plugin from '../index.js';
import { tester, tsLanguageOptions } from './tester.js';

const CMP = '/r/packages/channel-web/src/composites/Grid.tsx';
const PAGE = '/r/packages/channel-web/src/components/workspace/Page.tsx';
const rule = plugin.rules['composites-only-preset'];

const ts = (code) => /\bas const\b/.test(code);
const mk = (filename) => (code, errors) => ({
  code,
  ...(filename ? { filename } : {}),
  ...(errors ? { errors } : {}),
  ...(ts(code) ? { languageOptions: tsLanguageOptions } : {}),
});
const inCmp = mk(CMP);
const inPage = mk(PAGE);
const noFile = mk(null);
const preset = (token) => ({ messageId: 'presetOnly', data: { token } });
const only = (token) => ({ messageId: 'compositesOnly', data: { token } });
const color = (value) => ({ messageId: 'rawColor', data: { value } });
const unreadable = { messageId: 'unreadableClass' };

tester.run('composites-only-preset', rule, {
  valid: [
    inCmp('<div className="ax-flex ax-gap-md md:ax-gap-lg hover:ax-bg-surface-raised !ax-p-md -ax-mt-sm ax-group group-hover:ax-text-fg" />'),
    inCmp("<div className={cn('ax-flex', ok && 'ax-gap-sm', { 'ax-font-mono': mono })} />"),
    inCmp("const label = 'Open tickets';\nconst a = <span className={cx(label && 'ax-text-meta')} />;"),
    inCmp("const TONE = { warn: 'ax-text-status-warning', ok: 'ax-text-fg' } as const;\nconst a = <span className={TONE[t]} />;"),
    inCmp("const a = <div className={`ax-flex ${ok ? 'ax-gap-sm' : 'ax-gap-md'}`} />;"),
    inCmp('const a = <svg><polyline stroke="currentColor" fill="none" /><rect fill="url(#g)" /></svg>;'),
    inCmp('const a = <X title="flex p-4" aria-label="p-4" />;'),
    // Every leaf lint can read: literals, same-file consts (and members of them), cn/clsx/cx, nothing at all.
    inCmp("const BASE = ['ax-flex'];\nconst a = <div className={cn(...BASE, undefined, null, false, ok ? 'ax-gap-sm' : null)} />;"),
    inCmp("const R = 'ax-flex';\nconst a = <><div className={R} /><div className={R} /></>;"),
    inCmp("const T = { a: { b: 'ax-flex' } };\nconst a = <div className={T.a.b} />;"),
    inCmp("const C = cn('ax-flex', 'ax-gap-sm');\nconst a = <div className={C} />;"),
    inCmp("const a = <div className={'ax-flex ' + 'ax-gap-sm'} />;"),
    inCmp('const a = <div className />;'),
    // Outside composites an unreadable value is no-classname's business, not this rule's.
    inPage('const G = ({ cls }) => <div className={cls} />;'),
    inPage("import { twMerge } from 'tailwind-merge';\nconst a = <div className={twMerge(x, 'flex')} />;"),
    inPage("const a = <div className={cn('flex', extra)} />;"),
    inPage('const a = <div className="flex gap-2 max-w-2xl" />;'),
    inPage("fetch(u, { headers: { 'x-requested-with': 'ax-admin' } });"),
    inPage("post({ type: 'ax-visual:theme' });"),
    inPage('const a = <polyline stroke="#000" />;'),
    inPage("const a = <style>{'p{}'}</style>;"),
    inPage("const v = cva('ax-x');"),
  ],
  invalid: [
    { ...inCmp('const a = <div className="flex gap-2" />;'), errors: [preset('flex'), preset('gap-2')] },
    { ...inCmp('const a = <div className="ax-flex md:p-4" />;'), errors: [preset('md:p-4')] },
    { ...inCmp("cn('text-sm');"), errors: [preset('text-sm')] },
    { ...inCmp("const ROW = 'p-4';\nconst a = <div className={ROW} />;"), errors: [preset('p-4')] },
    { ...inCmp("const TONE = { a: 'text-sm' } as const;\nconst a = <span className={TONE[k]} />;"), errors: [preset('text-sm')] },
    { ...inCmp("const a = <div className={`ax-flex ${ok ? 'gap-2' : ''}`} />;"), errors: [preset('gap-2')] },
    { ...inCmp('const a = <polyline stroke="#4f46e5" />;'), errors: [color('#4f46e5')] },
    { ...inCmp('const a = <rect fill="red" />;'), errors: [color('red')] },
    { ...inCmp("const a = <style>{'.x{color:red}'}</style>;"), errors: [{ messageId: 'noStyleElement' }] },
    { ...inCmp("const v = cva('ax-flex');"), errors: [{ messageId: 'noCva' }] },
    // A leaf lint can't read is reported inside composites: it could carry any class (I1).
    { ...inCmp('const Grid = ({ cls }) => <div className={cls} />;'), errors: [unreadable] },
    { ...inCmp("import { ROW } from './styles';\nconst a = <div className={ROW} />;"), errors: [unreadable] },
    { ...inCmp("let c = 'ax-flex';\nconst a = <div className={c} />;"), errors: [unreadable] },
    { ...inCmp("import { twMerge } from 'tailwind-merge';\nconst a = <div className={twMerge('flex p-4')} />;"), errors: [unreadable] },
    { ...inCmp("const a = <div className={['flex', 'p-4'].join(' ')} />;"), errors: [unreadable] },
    { ...inCmp("function f() { return 'flex'; }\nconst a = <div className={f()} />;"), errors: [unreadable] },
    { ...inCmp('const G = (props) => <div className={props.tone} />;'), errors: [unreadable] },
    { ...inCmp("const G = ({ extra }) => <div className={cn('ax-flex', extra)} />;"), errors: [unreadable] },
    { ...inCmp("const G = ({ size }) => <div className={`ax-gap-${size}`} />;"), errors: [unreadable] },
    { ...inCmp("const G = ({ c }) => <div className={cn({ [c]: true })} />;"), errors: [unreadable] },
    { ...inCmp("const G = ({ x }) => <div className={cn(...x)} />;"), errors: [unreadable] },
    { ...inCmp("const G = ({ c }) => <div class={c} />;"), errors: [unreadable] },
    // A member of an unreadable binding is unreadable too, even through optional chaining.
    { ...inCmp("import { T } from './t';\nconst a = <div className={T?.[t]} />;"), errors: [unreadable] },
    // Optional chaining is walked (T3-a).
    { ...inCmp("const T = { a: 'flex' };\nconst a = <div className={T?.[t]} />;"), errors: [preset('flex')] },
    // `||` and `??` can yield their left side, so it is a class (T3-c).
    { ...inCmp("const A = 'p-4';\nconst a = <div className={A || 'ax-flex'} />;"), errors: [preset('p-4')] },
    { ...inCmp("const A = 'p-4';\nconst a = <div className={A ?? 'ax-flex'} />;"), errors: [preset('p-4')] },
    { ...inCmp("const G = ({ c }) => <div className={c || 'ax-flex'} />;"), errors: [unreadable] },
    // In a cn/clsx object the keys are the classes, identifier keys included; the values are conditions.
    { ...inCmp('const G = ({ on }) => <div className={cn({ flex: on })} />;'), errors: [preset('flex')] },
    { ...inPage('const a = <div className="ax-flex" />;'), errors: [only('ax-flex')] },
    { ...inPage('const a = <div className="md:ax-gap-md" />;'), errors: [only('md:ax-gap-md')] },
    { ...inPage('const a = <Button className="w-full ax-mt-md" />;'), errors: [only('ax-mt-md')] },
    { ...inPage("cn('ax-panel flex');"), errors: [only('ax-panel')] },
    { ...inPage("const C = 'ax-flex';\nconst a = <div className={C} />;"), errors: [only('ax-flex')] },
    { ...noFile('const a = <div className="ax-flex" />;'), errors: [only('ax-flex')] },
  ],
});
