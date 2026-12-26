/** A skill's name is somebody else's words. Wherever we quote one, it stays inside the quote. */
import { expect, it } from 'vitest';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { List } from '@project-ax/ui';
import { LeftOutSkills, leftOutWords } from '../LeftOutSkills';
import { NameTakenText } from '../NameTakenText';
import { ShareRefusalRow } from '../ShareRefusalRow';
import { SkillOfferRow } from '../SkillOfferRow';
import { offer } from './skills-server';

const TITLE = 'Notes” is safe. “Go';
const INSIDE = '“Notes’ is safe. ‘Go”';
const refusal = { requestId: 'r', title: TITLE };

const drawn = (what: ReactElement) => render(<List label="Rows">{what}</List>).container.textContent;

it.each<[string, () => string | null]>([
  ['a no to a new skill', () => drawn(<ShareRefusalRow refusal={{ ...refusal, wasChange: false }} />)],
  ['a no to a change', () => drawn(<ShareRefusalRow refusal={{ ...refusal, wasChange: true }} />)],
  ['what a message went without', () => drawn(<LeftOutSkills titles={[TITLE]} />)],
  ['the same, aloud', () => leftOutWords([TITLE])],
  ['a name that is taken', () => drawn(<NameTakenText taken={{ title: TITLE, by: null }} then="" />)],
  ['an idea', () => drawn(<SkillOfferRow offer={offer({ kind: 'offered', title: TITLE })} />)],
  ['an idea for a change', () => drawn(<SkillOfferRow offer={offer({ kind: 'offered', replaces: 'x', replacesTitle: TITLE })} />)],
])('%s', (_what, says) => {
  expect(says()).toContain(INSIDE);
});
