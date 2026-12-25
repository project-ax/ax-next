/**
 * The rules for an agent's offers: what may be offered (`skills:propose`), and
 * what a person's answer does (`skills:answer-offer`). offers-store.ts keeps them.
 *
 * A draft is hostile until its person has read it: a web page may have talked
 * the agent into it. So what the card doesn't show is dropped, and a yes saves
 * exactly what the card showed.
 */
import { randomUUID } from 'node:crypto';
import { audienceOf, isOutsiderTurn, isOwnerlessId, PluginError, type AgentContext, type HookBus } from '@ax/core';
import { hiddenCharacters } from '@ax/core/surface-text';
import { isReservedTitle, loadAsWritten, titleOf } from '@ax/skills-parser';
import type { BlobBundleStore } from './blob-bundle-store.js';
import { compareFiles, validateBundleFiles } from './bundle-files.js';
import type { NotWaiting, OfferLimit, OffersStore, WaitingOffer } from './offers-store.js';
import {
  asScanned,
  checkText,
  concernWarning,
  COULDNT_CHECK,
  COULDNT_SAVE,
  rewordManifest,
  scanSkill,
  tidyText,
  titleTakenError,
  type Concern,
  type Found,
} from './skill-text.js';
import { goesOutAtOnce } from './share-requests-store.js';
import { stillAdmin } from './still-admin.js';
import { findByTitle, sharedCopy, type StoredSkill, type TurnListEntry } from './turn-list.js';
import type {
  BundleFile,
  Offer,
  OfferRefusal,
  SkillsAnswerOfferInput,
  SkillsAnswerOfferOutput,
  SkillsOfferedEvent,
  SkillsProposeInput,
  SkillsProposeOutput,
  SkillText,
} from './types.js';
import { addSkill, editSkill, type UserSkillsStore } from './user-store.js';

const PLUGIN_NAME = '@ax/skills';

export interface OffersDeps {
  bus: HookBus;
  /** Whether people may teach skills here. Off means no offers and no saves. */
  canTeach: boolean;
  offers: OffersStore;
  userStore: UserSkillsStore;
  bundleStore: BlobBundleStore;
  /** The list this person's own turn has, as `skills:open` works it out. */
  turnList(userId: string): Promise<TurnListEntry[]>;
  companySkills(): Promise<StoredSkill[]>;
}

export interface Offers {
  propose(ctx: AgentContext, input: SkillsProposeInput): Promise<SkillsProposeOutput>;
  list(ownerUserId: string): Promise<Offer[]>;
  /** What is in the files of an offer that waits for this person: exactly what a yes saves. */
  files(ownerUserId: string, offerId: string): Promise<BundleFile[]>;
  answer(ctx: AgentContext, input: SkillsAnswerOfferInput): Promise<SkillsAnswerOfferOutput>;
}

/** What the agent is told when a draft won't do: what is wrong, then what to do about it. */
const refused = (reason: string): SkillsProposeOutput => ({ status: 'refused', reason });

const NOBODY = 'There is nobody here to offer a skill to. Carry on without it.';
const CANT_TEACH = 'People can’t add skills here. Carry on without offering one.';
/** An idea of the agent's own would tell everyone there something about one person. */
const NOT_ASKED = 'Other people read this chat. Offer a skill here only when the person asks for one. Don’t mention this one, and carry on.';
/** What the agent is told once the person has the offer. It must not say, or think, that the skill is saved. */
const MEANWHILE =
  'Don’t wait for the answer, don’t offer it again unless they want it different, and don’t say the skill is saved.';
const NEXT = {
  private: `The person has a card with the skill in full. Nothing is saved unless they say yes there. Say in one sentence that the card is there, then carry on. ${MEANWHILE}`,
  shared: `Other people read this chat. Don’t name the skill here or say what its steps are: the person has it privately, and nothing is saved unless they say yes to it. Carry on. ${MEANWHILE}`,
};
const LIMITS: Record<OfferLimit, string> = {
  once: 'You already offered a skill in this chat.',
  full: 'Five skills are already waiting for an answer in this chat.',
  crossed: 'Another version of this skill was offered just now. Offer yours again.',
  done: 'You already suggested a skill this time, and one is enough. Finish now, without suggesting another.',
  enough: 'Three suggestions are already waiting for this person. Stop for this time: don’t suggest anything else.',
  repeat:
    'This person was already offered this skill, or one with the same steps. Leave it, and don’t offer it again under another name.',
};
const TEXT_PROBLEMS = {
  'invalid-title':
    'The skill needs a `title` of up to 60 characters, on one line. Fix that, then offer it again.',
  'invalid-description':
    'The skill needs a `description` of up to 240 characters that says what it does and when to use it. Fix that, then offer it again.',
  'invalid-steps':
    'The skill needs its steps below the frontmatter, as plain text of up to 500,000 characters. Fix that, then offer it again.',
} as const;
/** The scanner's own reason is never passed on: it can quote the text, and it says how to get round it. */
const REWORD: Record<Concern, string> = {
  'instruction-override':
    'Part of it reads as if it tells an agent to ignore its rules. Reword that part, then offer it again.',
  'credential-exfiltration':
    'Part of it reads as if it sends a password or key somewhere. Reword that part or leave it out, then offer it again.',
  obfuscation:
    'Part of it is scrambled, like a long run of encoded text. Write it as plain text or leave it out, then offer it again.',
  llm: 'Part of it could make an agent do something nobody asked for. Make those steps plain and exact, then offer it again.',
  other: 'Part of it could make an agent do something nobody asked for. Make those steps plain and exact, then offer it again.',
};

export function createOffers(deps: OffersDeps): Offers {
  const { bus, canTeach, offers, userStore, bundleStore } = deps;

  const filesAt = async (ref: string | null): Promise<BundleFile[]> => (ref === null ? [] : bundleStore.readTree(ref));

  /** The offer, if it waits for this person. Anything but a UUID isn't an id of ours, and may be text Postgres can't take. */
  const find = async (ownerUserId: string, offerId: string): Promise<WaitingOffer | NotWaiting> =>
    isUuid(offerId) ? offers.get(ownerUserId, offerId) : 'none';

  /** The skill of theirs that `replaces` names, or what to tell the agent. */
  async function toReplace(ownerUserId: string, id: string) {
    const entry = (await deps.turnList(ownerUserId)).find((e) => e.skill.id === id);
    if (entry?.skill.from === 'company') {
      return 'That skill is the company’s, and an offer can only change one of this person’s own. Offer a new one, with another title and without `replaces`.';
    }
    const target = entry === undefined ? null : await userStore.getForChange(ownerUserId, entry.storedId);
    // The same words for one that doesn't exist and one that is someone else's.
    return target ?? '`replaces` has to be the id of one of this person’s own skills, as your list of skills shows it. Fix it, or leave it out to offer a new skill.';
  }

  async function propose(ctx: AgentContext, input: SkillsProposeInput): Promise<SkillsProposeOutput> {
    const { userId: ownerUserId, agentId } = ctx;
    const ownerless = [ownerUserId, agentId].some((id) => id === '' || isOwnerlessId(id));
    if (ownerless || isOutsiderTurn(ctx)) return refused(NOBODY);
    if (!canTeach) return refused(CANT_TEACH);
    const audience = audienceOf(ctx);
    if (audience === 'shared' && !input.asked) return refused(NOT_ASKED);

    const text = readDraft(input);
    if (text === null) {
      return refused('The frontmatter of SKILL.md isn’t valid YAML. Write a `title` and a `description` there, then offer it again.');
    }
    const wrongFiles = problemWithFiles(input.files);
    if (wrongFiles !== null) return refused(`Something is wrong with the extra files: ${wrongFiles}. Fix that, then offer it again.`);
    // Some editors start a file with a byte order mark. It means nothing.
    const brought = input.files.map(({ path, contents }) => ({ path, contents: contents.replace(/^\uFEFF/, '') }));
    const hidden = whatNobodySees(text, brought);
    if (hidden !== null) return refused(hidden);
    const problem = checkText(text);
    if (problem !== null) return refused(TEXT_PROBLEMS[problem.code]);

    const conversationId = ctx.conversationId ?? null;
    let target: Awaited<ReturnType<typeof toReplace>> | null;
    if (input.replaces !== undefined) {
      target = await toReplace(ownerUserId, input.replaces);
    } else {
      // It may be the next version of a card that changes a skill, with nothing said about that.
      const id = await offers.changedByCard({ ownerUserId, agentId, conversationId, title: text.title });
      target = id === null ? null : await userStore.getForChange(ownerUserId, id);
    }
    if (typeof target === 'string') return refused(target);
    if (text.title !== target?.skill.title) {
      if (isReservedTitle(text.title)) {
        return refused(`“${text.title}” is the name of a command that agents already have. Give the skill another title, then offer it again.`);
      }
      const taken = findByTitle(await userStore.listForTurn(ownerUserId), text.title, target?.skill.id);
      if (taken !== undefined) {
        return refused(
          `This person already has a skill called “${taken.title}”. To change that one, offer it again with \`replaces\` set to \`${taken.id}\`. For a new one, use another title.`,
        );
      }
    }

    // Whether a routine is running is the host's to say. `asked` is only the agent's word.
    const kind = ctx.source === 'routine' ? 'suggested' : input.asked ? 'asked' : 'offered';
    const replaces = target === null ? null : { skillId: target.skill.id, contentKey: target.skill.contentKey };
    // Each run of a routine has a session of its own, also where the runs share a conversation.
    // Only one that starts there while another is still busy joins that one's session, and shares its one suggestion.
    const sessionId = kind === 'suggested' ? ctx.sessionId : null;
    const place = { ownerUserId, agentId, conversationId, sessionId, kind, title: text.title, replaces } as const;
    // Now, so that nobody rewords a draft there is no room for. `add` looks again.
    const limit = await offers.limitFor({ ...place, steps: text.steps });
    if (limit !== null) return refused(LIMITS[limit]);

    const mentions = privateMention(text, brought);
    if (mentions !== null) {
      return refused(
        `The ${mentions.where} mentions \`${mentions.folder}\`, and this person’s other agents don’t have your files. Say in words what is needed, or bring the file along as an extra file, then offer it again.`,
      );
    }

    const existing = await filesAt(target?.filesRef ?? null);
    const files = [...existing.filter((e) => !brought.some((b) => b.path === e.path)), ...brought];
    const tooMuch = problemWithFiles(files);
    if (tooMuch !== null) return refused(`With the files the skill has already, this won’t fit: ${tooMuch}. Fix that, then offer it again.`);

    // Only what the agent wrote. The files the skill has already are the person's.
    const offerId = randomUUID();
    const concern = await scanSkill(bus, ctx, { ...asScanned(offerId, text), files: brought });
    if (concern !== null && concern !== 'unchecked') return refused(REWORD[concern]);

    let filesRef = target?.filesRef ?? null;
    if (brought.length > 0) {
      try {
        filesRef = await bundleStore.writeTree(files, ownerUserId);
      } catch (err) {
        if (!(err instanceof PluginError) || err.code !== 'rejected') throw err;
        return refused(
          err.reasonCode === 'storage-full'
            ? 'This person’s storage is full, so the extra files don’t fit. Offer the skill without them, or tell the person to make room first.'
            : 'We couldn’t store the extra files just now. Offer it again in a moment.',
        );
      }
    }
    const added = await offers.add({ ...place, ...text, offerId, files: compareFiles(files, existing), filesRef });
    if (added.limit !== null) return refused(LIMITS[added.limit]);
    await bus.fire('skills:offered', ctx, { offerId, ownerUserId, agentId, conversationId, kind: added.kind } satisfies SkillsOfferedEvent);
    return { status: 'offered', offerId, next: NEXT[audience] };
  }

  async function save(
    ctx: AgentContext,
    offer: WaitingOffer,
    { edit, anyway, isAdmin = false }: SkillsAnswerOfferInput,
  ): Promise<SkillsAnswerOfferOutput> {
    const { ownerUserId, offerId, filesRef, replaces } = offer;
    const no = (code: OfferRefusal, reason: string, category?: Concern): SkillsAnswerOfferOutput => ({
      status: 'refused',
      code,
      reason,
      ...(category === undefined ? {} : { category }),
    });
    const takenBy = (title: string) => no('title-taken', titleTakenError(title));
    const changed = () => no('changed', 'This skill changed after your agent wrote this.');
    if (!canTeach) return no('forbidden', 'You can’t add skills here.');

    const shown: SkillText = { title: offer.title, description: offer.description, steps: offer.steps };
    const text = edit === undefined ? shown : tidyText(edit, shown);
    const edited = text.title !== shown.title || text.description !== shown.description || text.steps !== shown.steps;
    const problem = edited ? checkText(text) : null;
    if (problem !== null) return no(problem.code, problem.error);

    const target = replaces === null ? null : await userStore.getForChange(ownerUserId, replaces.skillId);
    if (replaces !== null && target?.skill.contentKey !== replaces.contentKey) return changed();
    if (text.title !== target?.skill.title) {
      const taken = findByTitle(await userStore.listForTurn(ownerUserId), text.title, replaces?.skillId);
      if (taken !== undefined) return takenBy(taken.title);
    }
    // Null for a new skill: `addSkill` writes that one's.
    const manifestYaml = target === null ? null : rewordManifest(target.manifestYaml, target.skill, text);
    if (target !== null && manifestYaml === null) return no('invalid-payload', COULDNT_SAVE);

    // The text as it was offered was scanned then, and what the person wrote wasn't. Nobody kept what that scan
    // said, so if everyone gets this at once, it is made again.
    const forEveryone =
      target !== null &&
      goesOutAtOnce(sharedCopy(await deps.companySkills(), ownerUserId, target.skill.id), { isAdmin, before: target.skill });
    let found: Found = 'unchecked';
    if (edited || forEveryone) {
      found = await scanSkill(bus, ctx, { ...asScanned(offerId, text), files: await filesAt(filesRef) });
      if (found !== null && found !== 'unchecked' && anyway !== 'unsafe') return no('unsafe', concernWarning(found), found);
    }
    const asAdmin = isAdmin && (await stillAdmin(bus, ctx, ownerUserId));
    const checked = found !== 'unchecked' || anyway !== undefined;

    // Looks at the version and the title again, now with the lock: the scan can take seconds.
    const { title, description, steps: bodyMd } = text;
    const result = await offers.accept(ownerUserId, offerId, async (tx) => {
      if (replaces === null || manifestYaml === null) return addSkill(tx, { ownerUserId, title, description, bodyMd, filesRef });
      const change = await editSkill(tx, { ownerUserId, ...replaces, title, description, manifestYaml, bodyMd, filesRef, isAdmin: asAdmin, checked });
      return change.status === 'saved' ? { status: 'saved' as const, skillId: replaces.skillId } : change;
    });
    if (typeof result === 'string') return notWaiting(result);
    if (result.status === 'taken') return takenBy(result.title);
    if (result.status === 'untold') return no('unchecked', COULDNT_CHECK);
    if (result.status !== 'saved') return changed();
    if (found !== null && anyway !== undefined) ctx.logger.warn('skills_offer_saved_after_warning', { offerId, category: found });
    return { status: 'saved', skillId: result.skillId };
  }

  return {
    propose,

    async list(ownerUserId) {
      // One nobody can say yes to isn't worth showing.
      if (!canTeach) return [];
      const waiting = await offers.list(ownerUserId);
      const changes = waiting.some((o) => o.replaces !== null);
      const [theirs, company] = changes
        ? await Promise.all([userStore.listForTurn(ownerUserId), deps.companySkills()])
        : [[], []];
      return waiting.map((offer) => toShow(offer, theirs, company));
    },

    async files(ownerUserId, offerId) {
      const offer = canTeach ? await find(ownerUserId, offerId) : 'none';
      if (typeof offer === 'string') throw notThere();
      return filesAt(offer.filesRef);
    },

    async answer(ctx, input) {
      const { ownerUserId, offerId, answer } = input;
      const offer = await find(ownerUserId, offerId);
      if (typeof offer === 'string') return notWaiting(offer);
      if (answer === 'save') return save(ctx, offer, input);
      const result = await offers.decline(ownerUserId, offerId);
      return result === 'declined' ? { status: 'declined' } : notWaiting(result);
    },
  };
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const isUuid = (id: string): boolean => UUID.test(id);

const notThere = () => new PluginError({ code: 'not-found', plugin: PLUGIN_NAME, message: 'no such offer' });

function notWaiting(why: NotWaiting): SkillsAnswerOfferOutput {
  if (why === 'answered') return { status: 'already-answered' };
  throw notThere();
}

function toShow(
  { filesRef: _filesRef, replaces, createdAt, ...offer }: WaitingOffer,
  theirs: readonly StoredSkill[],
  company: readonly StoredSkill[],
): Offer {
  const id = replaces?.skillId ?? null;
  const mine = theirs.find((s) => s.id === id);
  const everyones = id === null ? undefined : sharedCopy(company, offer.ownerUserId, id);
  return {
    ...offer,
    replaces: id,
    replacesTitle: mine?.title ?? null,
    everyoneHas: everyones === undefined ? null : everyones.readsKey === mine?.readsKey ? 'this' : 'another',
    createdAt: createdAt.toISOString(),
  };
}

/**
 * The three things a card shows, out of a draft's SKILL.md. Every other key is
 * dropped here: nobody would see it, so nobody could agree to it. Null when the
 * frontmatter can't be read.
 */
function readDraft({ manifestYaml, bodyMd }: SkillsProposeInput): SkillText | null {
  let doc: unknown;
  try {
    doc = loadAsWritten(manifestYaml);
  } catch {
    return null;
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const { title, name, description } = doc as Record<string, unknown>;
  const fromName = title === undefined && typeof name === 'string' ? titleOf({ id: name }) : '';
  return {
    title: (typeof title === 'string' ? title : fromName).trim(),
    description: typeof description === 'string' ? description.trim() : '',
    steps: bodyMd,
  };
}

function problemWithFiles(files: BundleFile[]): string | null {
  try {
    validateBundleFiles(files);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : 'they can’t be read';
  }
}

/** Everything a person reads of a draft, and what to call each part. */
const partsOf = (text: SkillText, files: BundleFile[]): Array<[where: string, contents: string]> => [
  ['title', text.title],
  ['description', text.description],
  ['steps', text.steps],
  ...files.map((f): [string, string] => [`file \`${f.path}\``, f.contents]),
];

/** How many of the characters nobody can see an agent hears the places of. */
const PLACES_MAX = 5;

/**
 * What to tell the agent about the characters a person couldn't see on the card,
 * or null when there are none. Each one named by its place, as `U+200B in the
 * steps, on line 2, character 5`, because the same character may belong elsewhere
 * on that line.
 */
function whatNobodySees(text: SkillText, files: BundleFile[]): string | null {
  const places: string[] = [];
  let count = 0;
  for (const [where, contents] of partsOf(text, files)) {
    for (const { codePoint, index } of hiddenCharacters(contents)) {
      count += 1;
      if (places.length === PLACES_MAX) continue;
      const name = `U+${codePoint.toString(16).toUpperCase().padStart(4, '0')}`;
      const before = contents.slice(0, index).split('\n');
      const line = contents.trimEnd().includes('\n') ? `, on line ${before.length}` : '';
      places.push(`${name} in the ${where}${line}, character ${[...before.at(-1)!].length + 1}`);
    }
  }
  if (count === 0) return null;
  if (count === 1) return `There is a character that nobody can see, ${places[0]}. Take out that one, then offer it again.`;
  const which = count > PLACES_MAX ? `. The first five: ${places.join('; ')}` : `: ${places.join('; ')}`;
  return `There are ${count} characters that nobody can see${which}. Take out just those, then offer it again.`;
}

/** `/files/x` as a path, but not `https://example.com/files/x`, `src/files` or `./agent`. */
const PRIVATE_FOLDER = /(?:(?<![\w.~/}*-])|(?<=file:\/\/))(\/(?:files|agent|workspace))(?![\w-])/;

/** The first mention of a folder that only the agent who wrote this has, and which part it is in. */
function privateMention(text: SkillText, files: BundleFile[]): { where: string; folder: string } | null {
  for (const [where, contents] of partsOf(text, files)) {
    const folder = PRIVATE_FOLDER.exec(contents)?.[1];
    if (folder !== undefined) return { where, folder };
  }
  return null;
}
