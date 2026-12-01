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
