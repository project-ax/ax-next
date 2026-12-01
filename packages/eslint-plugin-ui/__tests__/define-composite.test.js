import plugin from '../index.js';
import { tester, tsLanguageOptions } from './tester.js';

const CMP = '/r/packages/channel-web/src/composites/Grid.tsx';
const PAGE = '/r/packages/channel-web/src/components/workspace/Page.tsx';
const DEF = "import { defineComposite } from '@project-ax/ui';\n";
const rule = plugin.rules['define-composite'];

const ok = (code, extra = {}) => ({ code, filename: CMP, ...extra });
const bad = (code, errors, extra = {}) => ({ code, filename: CMP, errors, ...extra });
const ids = (...m) => m.map((messageId) => ({ messageId }));
const def = (props) => `${DEF}export const Grid = defineComposite({ ${props} });`;
const GOOD = "name: 'Grid', purpose: 'Week grid', render: () => null";

tester.run('define-composite', rule, {
  valid: [
    ok(def(GOOD)),
    ok(
      `${def(GOOD)}\nexport type GridProps = { a: string };\nexport const SPARK_W = 96;\n` +
        'export function formatWeek() {}\nexport function useWeek() {}\nfunction Cell() { return null; }',
      { languageOptions: tsLanguageOptions },
    ),
    ok(`${DEF}const Grid = defineComposite({ ${GOOD} });\nexport { Grid };`),
    ok(
      "import { defineComposite as dc } from '@project-ax/ui';\n" +
        "export const Grid = dc({ name: 'Grid', purpose: 'p', render: () => null });",
    ),
    ok(def("name: 'Grid', purpose: `Week grid`, render: () => null")),
    ok(`${def(GOOD)}\nexport type { X } from './x';`, { languageOptions: tsLanguageOptions }),
    ok(`${def(GOOD)}\nexport type * from './x';`, { languageOptions: tsLanguageOptions }),
    // All-caps constants are not components: only a function, class or call initializer makes one (I4).
    ok(`${def(GOOD)}\nexport const SPARK_W = 96;\nexport const TONES = { a: 'ax-text-fg' };\nconst SPARK_H = 24;\nexport { SPARK_H };`),
    ok(`${def(GOOD)}\nexport const TONES = { a: 'ax-text-fg' } as const;\nexport const { width, height } = SIZE;`, {
      languageOptions: tsLanguageOptions,
    }),
    // TypeScript wrappers around the definition or the call are read through (M6 / T4-b).
    ok(`${DEF}export const Grid = defineComposite({ ${GOOD} } as const);`, { languageOptions: tsLanguageOptions }),
    ok(`${DEF}export const Grid = defineComposite({ ${GOOD} } satisfies object);`, { languageOptions: tsLanguageOptions }),
    ok(`${DEF}export const Grid = defineComposite({ ${GOOD} }!);`, { languageOptions: tsLanguageOptions }),
    ok(`${DEF}export const Grid = defineComposite({ ${GOOD} }) as Thing;`, { languageOptions: tsLanguageOptions }),
    { code: 'export const a = 1;', filename: PAGE },
    { code: 'export default function Page() { return null; }', filename: PAGE },
  ],
  invalid: [
    bad('export function Grid() { return null; }', ids('useDefineComposite')),
    bad('export class Grid {}', ids('useDefineComposite')),
    bad('export const Grid = () => null;', ids('useDefineComposite')),
    bad('function Grid() { return null; }\nexport { Grid };', ids('useDefineComposite')),
    bad(def("name: 'Other', purpose: 'p', render: () => null"), [{ messageId: 'nameMismatch', data: { name: 'Grid' } }]),
    bad(def("purpose: 'p', render: () => null"), ids('nameMismatch')),
    bad(`${DEF}const n = 'Grid';\nexport const Grid = defineComposite({ name: n, purpose: 'p', render: () => null });`, ids('nameMismatch')),
    bad(def("name: 'Grid', render: () => null"), ids('missingPurpose')),
    bad(def("name: 'Grid', purpose: '', render: () => null"), ids('missingPurpose')),
    bad(`${DEF}const p = 'x';\nexport const Grid = defineComposite({ name: 'Grid', purpose: p, render: () => null });`, ids('missingPurpose')),
    bad(`${DEF}export const Grid = defineComposite(def);`, ids('staticDefinition')),
    bad(`${DEF}export const Grid = defineComposite({ ...def });`, ids('staticDefinition')),
    bad(`${DEF}export default defineComposite({ ${GOOD} });`, ids('namedExportsOnly')),
    bad("export { Grid } from './Grid';", ids('namedExportsOnly')),
    bad("export * from './Grid';", ids('namedExportsOnly')),
    // An all-caps name is a component when it is declared or initialized as one (I4).
    bad('export const KPI = () => <div className="ax-flex" />;', [{ messageId: 'useDefineComposite', data: { name: 'KPI' } }]),
    bad('export function KPI() { return null; }', ids('useDefineComposite')),
    bad('export class KPI {}', ids('useDefineComposite')),
    bad('export const KPI = class {};', ids('useDefineComposite')),
    bad('export const KPI = function () { return null; };', ids('useDefineComposite')),
    bad("import { memo } from 'react';\nexport const KPI = memo(Inner);", ids('useDefineComposite')),
    bad('const KPI = () => null;\nexport { KPI };', ids('useDefineComposite')),
    bad('function KPI() { return null; }\nexport { KPI };', ids('useDefineComposite')),
    bad("import { KPI } from '../components/KPI';\nexport { KPI };", ids('useDefineComposite')),
    bad('export const KPI = (() => null) as Thing;', ids('useDefineComposite'), { languageOptions: tsLanguageOptions }),
    // A default export by another name is still a default export (T4-a).
    bad('function Grid() { return null; }\nexport { Grid as default };', ids('namedExportsOnly')),
    bad(`${DEF}const Grid = defineComposite({ ${GOOD} });\nexport { Grid as default };`, ids('namedExportsOnly')),
    bad('function Grid() { return null; }\nexport { Grid as "default" };', ids('namedExportsOnly')),
    // A destructured export can't be a defineComposite, so an uppercase name it binds is reported (I4).
    bad('export const { Grid } = parts;', [{ messageId: 'useDefineComposite', data: { name: 'Grid' } }]),
    bad('export const { a: Grid, ...Rest } = parts;', ids('useDefineComposite', 'useDefineComposite')),
    bad('export const [Grid] = parts;', ids('useDefineComposite')),
    bad('export const { SPARK } = parts;', ids('useDefineComposite')),
    // export { X } is checked like export const X (T4-c).
    bad(
      `${DEF}const Grid = defineComposite({ name: 'Other', purpose: 'p', render: () => null });\nexport { Grid };`,
      [{ messageId: 'nameMismatch', data: { name: 'Grid' } }],
    ),
    bad(`${DEF}const X = defineComposite({ name: 'X', purpose: 'p', render: () => null });\nexport { X as Grid };`, [
      { messageId: 'nameMismatch', data: { name: 'Grid' } },
    ]),
    bad(`${DEF}const Grid = defineComposite({ name: 'Grid', render: () => null });\nexport { Grid };`, ids('missingPurpose')),
    bad(`${DEF}export const Grid = defineComposite({ ...def } as const);`, ids('staticDefinition'), {
      languageOptions: tsLanguageOptions,
    }),
    bad(
      `${DEF}const X = defineComposite({ name: 'X', purpose: 'p', render: () => null });`,
      ids('outsideComposites'),
      { filename: PAGE },
    ),
    bad(
      "import { defineComposite as dc } from '@project-ax/ui';\nconst X = dc({});",
      ids('outsideComposites'),
      { filename: PAGE },
    ),
  ],
});
