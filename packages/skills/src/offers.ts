/**
 * The rules for an agent's offers: what may be offered (`skills:propose`), and
 * what a person's answer does (`skills:answer-offer`). offers-store.ts keeps them.
 *
 * A draft is hostile until its person has read it: a web page may have talked
 * the agent into it. So what the card doesn't show is dropped, and a yes saves
 * exactly what the card showed.
 */
import { randomUUID } from 'node:crypto';
import { isOutsiderTurn, isOwnerlessId, PluginError, type AgentContext, type HookBus } from '@ax/core';
import {
  buildSkillManifestYaml,
  editSkillManifest,
  isReservedTitle,
  loadAsWritten,
  skillIdFromTitle,
  titleOf,
} from '@ax/skills-parser';
import type { BlobBundleStore } from './blob-bundle-store.js';
import { validateBundleFiles } from './bundle-files.js';
import type { OfferLimit, OffersStore, WaitingOffer } from './offers-store.js';
import { checkText, concernWarning, scanSkill, tidyText, titleTakenError, type Concern } from './skill-text.js';
import type { TurnListEntry } from './turn-list.js';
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
import { addSkill, editSkill, findByTitle, type UserSkillsStore } from './user-store.js';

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
}

export interface Offers {
  propose(ctx: AgentContext, input: SkillsProposeInput): Promise<SkillsProposeOutput>;
  list(ownerUserId: string): Promise<Offer[]>;
  answer(ctx: AgentContext, input: SkillsAnswerOfferInput): Promise<SkillsAnswerOfferOutput>;
}

/** What the agent is told when a draft won't do: what is wrong, then what to do about it. */
const refused = (reason: string): SkillsProposeOutput => ({ status: 'refused', reason });

const NOBODY = 'There is nobody here to offer a skill to. Carry on without it.';
const CANT_TEACH = 'People can’t add skills here. Carry on without offering one.';
const LIMITS: Record<OfferLimit, string> = {
  once: 'You already offered a skill in this chat.',
  full: 'Five skills are already waiting for an answer in this chat.',
};
const TEXT_PROBLEMS = {
  'invalid-title':
    'The skill needs a `title` of up to 60 characters, on one line, with no hidden characters. Fix that, then offer it again.',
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
    'Part of it is hidden or scrambled, like encoded text or invisible characters. Write it as plain text, then offer it again.',
  llm: 'Part of it could make an agent do something nobody asked for. Make those steps plain and exact, then offer it again.',
  other: 'Part of it could make an agent do something nobody asked for. Make those steps plain and exact, then offer it again.',
};

export function createOffers(deps: OffersDeps): Offers {
  const { bus, canTeach, offers, userStore, bundleStore } = deps;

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

    const text = readDraft(input);
    if (text === null) {
      return refused('The frontmatter of SKILL.md isn’t valid YAML. Write a `title` and a `description` there, then offer it again.');
    }
    const problem = checkText(text);
    if (problem !== null) return refused(TEXT_PROBLEMS[problem.code]);
    const wrongFiles = problemWithFiles(input.files);
    if (wrongFiles !== null) return refused(`Something is wrong with the extra files: ${wrongFiles}. Fix that, then offer it again.`);

    const target = input.replaces === undefined ? null : await toReplace(ownerUserId, input.replaces);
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

    const conversationId = ctx.conversationId ?? null;
    // Whether a routine is running is the host's to say. `asked` is only the agent's word.
    const kind = ctx.source === 'routine' ? 'suggested' : input.asked ? 'asked' : 'offered';
    const replaces = target === null ? null : { skillId: target.skill.id, contentKey: target.skill.contentKey };
    const place = { ownerUserId, agentId, conversationId, kind, title: text.title, replaces } as const;
    // Now, so that nobody rewords a draft there is no room for. `add` looks again.
    const limit = await offers.limitFor(place);
    if (limit !== null) return refused(LIMITS[limit]);

    const mentions = privateMention(text, input.files);
    if (mentions !== null) {
      return refused(
        `The ${mentions.where} mentions \`${mentions.folder}\`, and this person’s other agents don’t have your files. Say in words what is needed, or bring the file along as an extra file, then offer it again.`,
      );
    }

    const kept = target?.filesRef == null ? [] : await bundleStore.readTree(target.filesRef);
    const files = [...kept.filter((k) => !input.files.some((f) => f.path === k.path)), ...input.files];
    const tooMuch = problemWithFiles(files);
    if (tooMuch !== null) return refused(`With the files the skill has already, this won’t fit: ${tooMuch}. Fix that, then offer it again.`);

    // Only what the agent wrote. The files the skill has already are the person's.
    const offerId = randomUUID();
    const concern = await scanSkill(bus, ctx, { ...asScanned(offerId, text), files: input.files });
    if (concern !== null) return refused(REWORD[concern]);

    let filesRef = target?.filesRef ?? null;
    if (input.files.length > 0) {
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
    const tooLate = await offers.add({ ...place, ...text, offerId, files: files.map((f) => f.path).sort(), filesRef });
    if (tooLate !== null) return refused(LIMITS[tooLate]);
    await bus.fire('skills:offered', ctx, { offerId, ownerUserId, agentId, conversationId, kind } satisfies SkillsOfferedEvent);
    return { status: 'offered', offerId };
  }

  async function save(
    ctx: AgentContext,
    offer: WaitingOffer,
    { edit, anyway }: SkillsAnswerOfferInput,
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

    // The text as it was offered was scanned then. What the person wrote wasn't.
    let concern: Concern | null = null;
    if (edited) {
      const files = filesRef === null ? [] : await bundleStore.readTree(filesRef);
      concern = await scanSkill(bus, ctx, { ...asScanned(offerId, text), files });
      if (concern !== null && anyway !== true) return no('unsafe', concernWarning(concern), concern);
    }

    // Looks at the version and the title again, now with the lock: the scan can take seconds.
    const { title, description, steps: bodyMd } = text;
    const result = await offers.accept(ownerUserId, offerId, async (tx) => {
      if (replaces === null || target === null) return addSkill(tx, { ownerUserId, title, description, bodyMd, filesRef });
      const manifestYaml = editSkillManifest(target.manifestYaml, {
        // A title worked out from the id isn't in the manifest, and needn't be.
        ...(title === target.skill.title ? {} : { title }),
        description,
      });
      const change = await editSkill(tx, { ownerUserId, ...replaces, title, description, manifestYaml, bodyMd, filesRef });
      return change.status === 'saved' ? { status: 'saved' as const, skillId: replaces.skillId } : change;
    });
    if (typeof result === 'string') return notWaiting(result);
    if (result.status === 'taken') return takenBy(result.title);
    if (result.status !== 'saved') return changed();
    if (concern !== null) ctx.logger.warn('skills_offer_saved_after_warning', { offerId, category: concern });
    return { status: 'saved', skillId: result.skillId };
  }

  return {
    propose,

    async list(ownerUserId) {
      // One nobody can say yes to isn't worth showing.
      return canTeach ? (await offers.list(ownerUserId)).map(toShow) : [];
    },

    async answer(ctx, input) {
      const { ownerUserId, offerId, answer } = input;
      // Anything else isn't an id of ours, and may be text Postgres can't take.
      if (!UUID.test(offerId)) return notWaiting('none');
      if (answer === 'no') {
        const result = await offers.decline(ownerUserId, offerId);
        return result === 'declined' ? { status: 'declined' } : notWaiting(result);
      }
      const offer = await offers.get(ownerUserId, offerId);
      return typeof offer === 'string' ? notWaiting(offer) : save(ctx, offer, input);
    },
  };
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function notWaiting(why: 'none' | 'answered'): SkillsAnswerOfferOutput {
  if (why === 'answered') return { status: 'already-answered' };
  throw new PluginError({ code: 'not-found', plugin: PLUGIN_NAME, message: 'no such offer' });
}

function toShow({ filesRef: _filesRef, replaces, createdAt, ...offer }: WaitingOffer): Offer {
  return { ...offer, replaces: replaces?.skillId ?? null, createdAt: createdAt.toISOString() };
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

/** What the scanner reads. Named by the offer: an id made from the title would put the title in its log. */
function asScanned(offerId: string, { title, description, steps }: SkillText) {
  return {
    skillId: offerId,
    manifestYaml: buildSkillManifestYaml({ id: skillIdFromTitle(title, new Set()), title, description, version: 1 }),
    bodyMd: steps,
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

/** `/files/x` as a path, but not `https://example.com/files/x`, `src/files` or `./agent`. */
const PRIVATE_FOLDER = /(?:(?<![\w.~/}*-])|(?<=file:\/\/))(\/(?:files|agent|workspace))(?![\w-])/;

/** The first mention of a folder that only the agent who wrote this has, and which part it is in. */
function privateMention(text: SkillText, files: BundleFile[]): { where: string; folder: string } | null {
  const parts: [where: string, contents: string][] = [
    ['title', text.title],
    ['description', text.description],
    ['steps', text.steps],
    ...files.map((f): [string, string] => [`file \`${f.path}\``, f.contents]),
  ];
  for (const [where, contents] of parts) {
    const folder = PRIVATE_FOLDER.exec(contents)?.[1];
    if (folder !== undefined) return { where, folder };
  }
  return null;
}
