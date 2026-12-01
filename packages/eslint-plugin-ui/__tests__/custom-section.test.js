import plugin from '../index.js';
import { tester, tsLanguageOptions } from './tester.js';

const PAGE = '/r/packages/channel-web/src/components/workspace/Page.tsx';
const IMP = "import { CustomSection } from '@project-ax/ui';\nimport { Grid } from '@/composites/Grid';\n";
const rule = plugin.rules['custom-section'];

const ok = (code, extra = {}) => ({ code, filename: PAGE, ...extra });
const bad = (code, errors, extra = {}) => ({ code, filename: PAGE, errors, ...extra });
const ids = (...m) => m.map((messageId) => ({ messageId }));
const notComposite = (name) => [{ messageId: 'notComposite', data: { name } }];
const wrap = (attrs, kids) => `${IMP}const a = <CustomSection ${attrs}>${kids}</CustomSection>;`;

tester.run('custom-section', rule, {
  valid: [
    ok(wrap('reason="No pattern for a week grid."', '<Grid weeks={w} />')),
    ok(
      "import { CustomSection } from '@project-ax/ui';\nimport { Grid } from '../../composites/Grid';\n" +
        'const a = <CustomSection reason="x"><Grid /></CustomSection>;',
    ),
    ok(wrap('reason="x"', '\n  {/* why */}\n  <Grid />\n')),
    ok(wrap("reason={'No pattern.'}", '<Grid />')),
    ok(wrap('reason={`No pattern.`}', '<Grid />')),
    ok(
      "import { CustomSection as CS } from '@project-ax/ui';\nimport { Grid } from '@/composites/Grid';\n" +
        'const a = <CS reason="x"><Grid /></CS>;',
    ),
    ok(
      "import { CustomSection } from '@project-ax/ui';\nimport Grid from '@/composites/Grid';\n" +
        'const a = <CustomSection reason="x"><Grid /></CustomSection>;',
    ),
    ok(wrap('reason="x"', '<Grid>text</Grid>')),
    ok('const a = <div />;'),
    ok(
      "import * as UI from '@project-ax/ui';\nimport { Grid } from '@/composites/Grid';\n" +
        'const a = <UI.CustomSection reason="x"><Grid /></UI.CustomSection>;',
    ),
    // Another module's CustomSection is not the design system's.
    ok("import * as Other from './other';\nconst a = <Other.CustomSection><div /></Other.CustomSection>;"),
    {
      code: "import { CustomSection } from '@project-ax/ui';\nimport { Grid } from './Grid';\n" +
        'const a = <CustomSection reason="x"><Grid /></CustomSection>;',
      filename: '/r/packages/channel-web/src/composites/Week.tsx',
    },
  ],
  invalid: [
    bad(wrap('', '<Grid />'), ids('missingReason')),
    bad(wrap('reason=""', '<Grid />'), ids('missingReason')),
    bad(wrap('reason="   "', '<Grid />'), ids('missingReason')),
    bad(wrap('reason={why}', '<Grid />'), ids('staticReason')),
    bad(wrap('reason={`No ${x}`}', '<Grid />'), ids('staticReason')),
    bad(wrap('reason', '<Grid />'), ids('staticReason')),
    bad(wrap('reason="x"', '<Grid /><Grid />'), ids('oneComposite')),
    bad(wrap('reason="x"', 'Hello'), ids('oneComposite')),
    bad(wrap('reason="x"', '<div />'), ids('oneComposite')),
    bad(wrap('reason="x"', '<><Grid /></>'), ids('oneComposite')),
    bad(wrap('reason="x"', '{grid}'), ids('oneComposite')),
    bad(wrap('reason="x"', '{ok && <Grid />}'), ids('oneComposite')),
    bad(`${IMP}const a = <CustomSection reason="x" />;`, ids('oneComposite')),
    bad(
      "import { CustomSection, Card } from '@project-ax/ui';\nconst a = <CustomSection reason=\"x\"><Card /></CustomSection>;",
      notComposite('Card'),
    ),
    bad(
      "import { CustomSection } from '@project-ax/ui';\nimport { X } from '@/components/workspace/X';\n" +
        'const a = <CustomSection reason="x"><X /></CustomSection>;',
      notComposite('X'),
    ),
    bad(
      "import { CustomSection } from '@project-ax/ui';\nfunction Local() { return null; }\n" +
        'const a = <CustomSection reason="x"><Local /></CustomSection>;',
      notComposite('Local'),
    ),
    bad(
      "import { CustomSection } from '@project-ax/ui';\nimport * as C from '@/composites/Grid';\n" +
        'const a = <CustomSection reason="x"><C.Grid /></CustomSection>;',
      notComposite('C.Grid'),
    ),
    bad(
      "import { CustomSection } from '@project-ax/ui';\nimport type { Grid } from '@/composites/Grid';\n" +
        'const a = <CustomSection reason="x"><Grid /></CustomSection>;',
      notComposite('Grid'),
      { languageOptions: tsLanguageOptions },
    ),
    bad(
      "import { CustomSection } from '@project-ax/ui';\nimport { Grid } from './composites/Grid';\n" +
        'const a = <CustomSection reason="x"><Grid /></CustomSection>;',
      notComposite('Grid'),
    ),
    {
      code:
        "import { CustomSection } from '@project-ax/ui';\nimport { Grid } from '../composites/Grid';\n" +
        'const a = <CustomSection reason="x"><Grid /></CustomSection>;',
      errors: notComposite('Grid'),
    },
    bad(wrap('{...p}', '<Grid />'), ids('directProps', 'missingReason')),
    bad(`${IMP}const a = <CustomSection reason="x" children={<Grid />} />;`, ids('directProps', 'oneComposite')),
    bad(
      "import { CustomSection as CS } from '@project-ax/ui';\nimport { Grid } from '@/composites/Grid';\n" +
        'const a = <CS><Grid /></CS>;',
      ids('missingReason'),
    ),
    // A namespace import is the same CustomSection (M1).
    bad(
      "import * as UI from '@project-ax/ui';\nconst a = <UI.CustomSection reason={why}><div /></UI.CustomSection>;",
      ids('staticReason', 'oneComposite'),
    ),
    bad(
      "import * as UI from '@project-ax/ui';\nconst a = <UI.CustomSection reason=\"x\"><UI.Card /></UI.CustomSection>;",
      notComposite('UI.Card'),
    ),
  ],
});
