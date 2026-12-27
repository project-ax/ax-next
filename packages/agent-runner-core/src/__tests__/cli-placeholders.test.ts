import { describe, expect, it } from 'vitest';
import { firstHiddenCharacter } from '@ax/core/surface-text';
import { breakUpPlaceholders, mendPlaceholders } from '../cli-placeholders.js';

// What the CLI really replaces is pinned in the Claude runner's skill-text-real-sdk.e2e.test.ts.

const J = '\u2060';

describe('breakUpPlaceholders', () => {
  it.each([
    ['amounts', 'Over $50, up to $1,200, US$5.', `Over $${J}50, up to $${J}1,200, US$${J}5.`],
    ['arguments', '$ARGUMENTS $ARGUMENTS[0] $0', `$${J}ARGUMENTS $${J}ARGUMENTS[0] $${J}0`],
    ['the CLI’s own names', '${CLAUDE_SKILL_DIR} ${CLAUDE_SESSION_ID}', `$${J}{CLAUDE_SKILL_DIR} $${J}{CLAUDE_SESSION_ID}`],
    ['a command', 'Run !`date` now', `Run !${J}\`date\` now`],
    ['a block of commands', '```!\ndate\n```', `\`\`\`${J}!\ndate\n\`\`\``],
  ])('breaks up %s', (_what, text, broken) => {
    expect(breakUpPlaceholders(text)).toBe(broken);
    expect(mendPlaceholders(broken)).toBe(text);
  });

  it.each(['$HOME and $$ and ${1:-none}', 'It costs 50 $.', 'Done! `date`', '```sh\ndate\n```', '€50'])('leaves %j alone', (text) => {
    expect(breakUpPlaceholders(text)).toBe(text);
  });
});

it('mendPlaceholders takes out only what we put in: a hidden character anywhere else is still found', () => {
  expect(mendPlaceholders(`$${J}50 for${J} Dana`)).toBe(`$50 for${J} Dana`);
  expect(firstHiddenCharacter(mendPlaceholders(`$${J}50 for${J} Dana`))).toEqual({ codePoint: 0x2060, index: 7 });
  expect(mendPlaceholders('$\u200B50')).toBe('$\u200B50');
});
