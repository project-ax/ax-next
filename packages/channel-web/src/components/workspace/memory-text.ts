/**
 * A stored memory as a person reads it: the words we stored, tidied, and no model asked.
 *
 * It answers with text, to be drawn as text. A value came out of a conversation, can be 8,192 characters long, and is read
 * again at every draw, so every pattern here is anchored and has one way to match.
 */

/** What "User ___" becomes after "You". Any other word leaves the memory as it was stored: "User stories live in Orbit". */
const YOURS = new Map(
  Object.entries({
    is: 'are', has: 'have', was: 'were', does: 'do', goes: 'go',
    "isn't": 'aren’t', "hasn't": 'haven’t', "wasn't": 'weren’t', "doesn't": 'don’t',
    prefers: 'prefer', wants: 'want', likes: 'like', works: 'work', lives: 'live', uses: 'use', knows: 'know', thinks: 'think',
    said: 'said', told: 'told', asked: 'asked', had: 'had', went: 'went', got: 'got', made: 'made', decided: 'decided', wanted: 'wanted',
  }),
);
/** A capital, or "the": "user is a table name" is about a table. */
const USER = /^(?:User|[Tt]he user)(?=['’\s])/;
const YOU = /^Your?\b/;
/** The agent's own rows, as the server's `isAgentSubject` knows them. */
const AGENT = /^(?:the )?(?:ai )?(?:assistant|agent)$/i;
/** "I live in Denver", "My manager is Ines". Not a title: "My Fair Lady". */
const ME = /^(?:I(?:['’](?:m|ve|ll|d))?|My)\s+[^\s\p{Lu}]/u;
/** "Worked at: Acme". */
const OWN_LABEL = /^.{1,40}?:\s/u;

const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const words = (s: string): string => s.replace(/_/g, ' ');

/** "The user has a dog" reads "You have a dog", to the one it is about. */
function toYou(value: string): string {
  const user = USER.exec(value)?.[0];
  if (user === undefined) return value;
  const rest = value.slice(user.length);
  if (/^['’]s\s+\S/.test(rest)) return `Your${rest.slice(2)}`;
  const verb = /^\s([a-z]+(?:['’]t)?)(?![^\s.,;!?])/.exec(rest)?.[1];
  const yours = verb === undefined ? undefined : YOURS.get(verb.replace('’', "'"));
  return yours === undefined ? value : `You ${yours}${rest.slice(1 + verb!.length)}`;
}

const NEEDS_OBJECT = /\b(?:about|as|at|by|for|from|in|of|on|to|with)$/i;
const SAYS_NO =
  /\b(?:(?:can)?not|no|never|against|allergic|quit|lost)\b|\b(?:dislik|hate|avoid|refus|reject|declin|veto|cancel|stop|oppos|block|exclud|remov|miss|doubt)/i;

/**
 * Whether a value says it all without its relation. Only a sentence does: "public-facing dashboards" is what Neil vetoed.
 * And not even that when the relation needs what follows it ("answers to"), or says no: without "dislikes" the line would
 * say the opposite. A label that wasn't needed only reads a little stiff, so these go by the words alone.
 */
function isSentence(value: string, relation: string): boolean {
  if (NEEDS_OBJECT.test(relation) || SAYS_NO.test(relation)) return false;
  const all = value.trim().split(/\s+/);
  return all.length >= 5 && /^\p{Lu}/u.test(all[0]!) && all.filter((word) => /^\p{Ll}/u.test(word)).length >= 3;
}

function startsWith(value: string, subject: string): boolean {
  return value.slice(0, subject.length).toLowerCase() === subject.toLowerCase() && !/^[\p{L}\p{N}]/u.test(value.slice(subject.length, subject.length + 2));
}

/**
 * One memory in words: "Lives in: Boston", "You prefer short answers.", "Priya prefers: craft beer".
 *
 * What we put before a colon is only ever the memory's own subject and relation. Somebody who corrects it may leave that
 * where it is, and the server takes exactly those words off again (`withoutLabel` in `@ax/memory`). Whoever writes another
 * label there means that one: it is saved with the value, and gets none of ours before it.
 */
export function memoryText(row: { aboutText?: string; relation: string; value: string; savedBy?: 'person' | 'agent' }): string {
  const { aboutText: subject = '', value } = row;
  const relation = words(row.relation);
  if (AGENT.test(subject) || (row.savedBy === 'person' && OWN_LABEL.test(value))) return upper(value);
  if (subject === '') return `${upper(relation)}: ${value}`;
  if (subject === 'you') {
    const text = toYou(value);
    const isWhole = text !== value || YOU.test(text) || ME.test(text) || isSentence(text, relation);
    return isWhole ? upper(text) : `${upper(relation)}: ${text}`;
  }
  if (startsWith(value, subject)) return upper(value);
  // In "You live in Denver." about Bob, "you" is Bob, so that name stays before it. It is a sentence, however short.
  const isWhole = YOU.test(value) || isSentence(value, relation);
  return `${upper(subject)}${isWhole ? '' : ` ${relation}`}: ${value}`;
}

/** As many whole words as fit, then "…". */
export function clip(text: string, at = 150): string {
  if (text.length <= at) return text;
  const head = text.slice(0, at + 1);
  const whole = /\s/.test(head) ? head.slice(0, head.search(/\s\S*$/)).trimEnd() : '';
  // One word longer than all the room there is: cut it, but not through a character.
  return `${whole !== '' ? whole : text.slice(0, at).replace(/[\uD800-\uDBFF]$/, '')}…`;
}
