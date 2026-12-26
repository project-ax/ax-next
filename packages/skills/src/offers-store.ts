/**
 * The skills agents have offered their people (`skills_v1_offers`): what waits,
 * and how many may. offers.ts has the rules for what goes in.
 *
 * A row's text never changes. The same skill offered again is a new row that
 * takes the old one's place, so a yes always saves the text the person read.
 */
import { createHash } from 'node:crypto';
import { withoutHiddenCharacters } from '@ax/core/surface-text';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import { lockPersonsSkills } from './locks.js';
import type { OfferRow, SkillsDatabase } from './migrations.js';
import { titleKey } from './turn-list.js';
import type { OfferFile, OfferKind } from './types.js';
import { readPersonsSkills } from './user-store.js';

/** How many offers may wait in one chat. `asked` is only the agent's word, so it counts too. */
const WAITING_MAX = 5;

/** How many suggestions may wait for one person, over all their agents. */
const SUGGESTED_MAX = 3;

/**
 * An offer the agent came up with itself runs out after 30 days. One the person
 * asked for stays until they answer it.
 */
const ranOut = sql<boolean>`(kind <> 'asked' AND created_at <= now() - interval '30 days')`;
export const stillWaiting = sql<boolean>`(status = 'waiting' AND NOT ${ranOut})`;

/** What can stay of a text when the text itself goes: enough to know it again. */
const fingerprint = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * Steps that read the same are the same, whatever their capitals, list marks and
 * spaces: the words and numbers in their order, as a fingerprint. What stands
 * between two digits is part of the number: `1.5` isn't `15`, and neither is
 * `1-5`. Null when there are none.
 */
export function stepsKey(steps: string): string | null {
  const words = withoutHiddenCharacters(steps.normalize('NFKC'))
    .toLowerCase()
    .replace(/^[ \t]*\d+[.)][ \t]/gm, '')
    // Marks too: in some scripts they are the vowels.
    .replace(/(?<=\p{N})([^\p{L}\p{M}\p{N}]+)(?=\p{N})|[^\p{L}\p{M}\p{N}]+/gu, (_all, between?: string) =>
      between === undefined ? '' : betweenDigits(between),
    );
  return words === '' ? null : fingerprint(words);
}

/** Without its spaces, and with one kind of dash. Only spaces, or a new line, is one space: two numbers. */
function betweenDigits(text: string): string {
  if (text.includes('\n')) return ' ';
  return text.replace(/\s+/g, '').replace(/\p{Pd}/gu, '-') || ' ';
}

/** The text and files go once an offer stops waiting. The title stays, as in the row's own comment. */
export const DROP_CONTENT = { description: '', body_md: '', files: '[]', bundle_tree_sha: null };

export interface NewOffer {
  offerId: string;
  ownerUserId: string;
  agentId: string;
  conversationId: string | null;
  /** The run that suggests it, which may do that once. Null for what an agent offers in a chat. */
  sessionId: string | null;
  kind: OfferKind;
  title: string;
  description: string;
  steps: string;
  /** All the files the skill will have, by path. */
  files: OfferFile[];
  /** Where they are stored, or null for none. */
  filesRef: string | null;
  /** The skill it changes, and the version of it (`StoredSkill.contentKey`). Null for a new one. */
  replaces: { skillId: string; contentKey: string } | null;
}

/** An offer that waits for its answer. Pages read these, so the run it came from isn't in it. */
export interface WaitingOffer extends Omit<NewOffer, 'sessionId'> {
  createdAt: Date;
}

/**
 * `once`: this chat has had its one offer of the agent's own accord. `full`: too
 * many are waiting in it. `crossed`: it adds a skill, but would take the place of
 * a card that changes one ({@link OffersStore.changedByCard}). `repeat`: they were
 * offered this one before, or one that waits is about the same skill. The others are
 * only about suggestions. `done`: this run has made its one. `enough`: three wait
 * for this person already.
 */
export type OfferLimit = 'once' | 'full' | 'crossed' | 'done' | 'enough' | 'repeat';

type Place = Pick<NewOffer, 'ownerUserId' | 'agentId' | 'conversationId' | 'title'>;

/** Why there is nothing to answer. `none` also stands for one that ran out or was replaced. */
export type NotWaiting = 'none' | 'answered';

export interface OffersStore {
  /**
   * The skill of theirs that a waiting card with this title changes, or null. The
   * next version of that card changes it too, though the agent may not say so.
   */
  changedByCard(place: Place): Promise<string | null>;
  /** Whether there is room for it. {@link add} looks again, with the lock. */
  limitFor(offer: Place & Pick<NewOffer, 'sessionId' | 'kind' | 'replaces' | 'steps'>): Promise<OfferLimit | null>;
  /**
   * Make it wait, in the place of an older version if there is one. A card the
   * person asked for stays one, so `kind` is what this offer became.
   */
  add(offer: NewOffer): Promise<{ limit: OfferLimit } | { limit: null; kind: OfferKind }>;
  /** The newest first. */
  list(ownerUserId: string): Promise<WaitingOffer[]>;
  get(ownerUserId: string, offerId: string): Promise<WaitingOffer | NotWaiting>;
  decline(ownerUserId: string, offerId: string): Promise<'declined' | NotWaiting>;
  /**
   * Answer it with a yes. `write` saves the skill in the same transaction, with
   * the person's skills locked. Unless it says `saved`, the offer keeps waiting.
   */
  accept<R extends { status: string }>(
    ownerUserId: string,
    offerId: string,
    write: (tx: Transaction<SkillsDatabase>) => Promise<R>,
  ): Promise<R | NotWaiting>;
}

export function createOffersStore(db: Kysely<SkillsDatabase>): OffersStore {
  /** One person's and one agent's, so that nobody learns what a colleague was offered. */
  const inChat = (q: Kysely<SkillsDatabase>, { ownerUserId, agentId, conversationId }: Omit<Place, 'title'>) =>
    q
      .selectFrom('skills_v1_offers')
      .select(['offer_id', 'title', 'replaces_id', 'kind', stillWaiting.as('waiting')])
      .where('owner_user_id', '=', ownerUserId)
      .where('agent_id', '=', agentId)
      .where(sql<boolean>`conversation_id IS NOT DISTINCT FROM ${conversationId}`)
      .execute();

  async function changedByCard(q: Kysely<SkillsDatabase>, place: Place): Promise<string | null> {
    const changes = (await inChat(q, place)).find(
      (o) => o.waiting && o.replaces_id !== null && titleKey(o.title) === titleKey(place.title),
    )?.replaces_id;
    // It may be gone since. Then there is nothing to change, and the next version adds a skill.
    const there = changes != null && (await readPersonsSkills(q, place.ownerUserId)).some((s) => s.id === changes);
    return there ? changes : null;
  }

  /**
   * What this person was offered, by all their agents and in all their chats,
   * because the answer they gave to one is an answer to all of them. Without `not`,
   * such as the cards that this offer takes the place of.
   */
  async function offeredBefore(q: Kysely<SkillsDatabase>, ownerUserId: string, not: string[]) {
    const theirs = await q
      .selectFrom('skills_v1_offers')
      .select(['offer_id', 'session_id', 'title_key', 'steps_key', 'replaces_id', 'kind', 'status', stillWaiting.as('waiting')])
      .where('owner_user_id', '=', ownerUserId)
      // The newer version is the one they saw.
      .where('status', '<>', 'replaced')
      .execute();
    return theirs.filter((o) => !not.includes(o.offer_id));
  }
  type Before = Awaited<ReturnType<typeof offeredBefore>>;

  /** Whether they were offered this one already. What they asked for counts too. */
  function isRepeat(others: Before, { title, steps, replaces }: Pick<NewOffer, 'title' | 'steps' | 'replaces'>): boolean {
    const key = { title: fingerprint(titleKey(title)), steps: stepsKey(steps) };
    const sameTitle = (o: Before[number]) => o.title_key === key.title;
    const sameSteps = (o: Before[number]) => key.steps !== null && o.steps_key === key.steps;
    return replaces === null
      ? others.some((o) => sameTitle(o) || sameSteps(o))
      : // A skill they have may be changed more than once, just not in a way they
        // didn't want, nor while they still have a card about it to answer.
        others.some(
          (o) => (o.status !== 'saved' && sameSteps(o)) || (o.waiting && (sameTitle(o) || o.replaces_id === replaces.skillId)),
        );
  }

  /** Why an agent may not suggest this while nobody is there, or null. */
  function suggestionLimit(others: Before, offer: Parameters<OffersStore['limitFor']>[0]): 'done' | 'enough' | 'repeat' | null {
    if (offer.sessionId !== null && others.some((o) => o.session_id === offer.sessionId)) return 'done';
    if (others.filter((o) => o.waiting && o.kind === 'suggested').length >= SUGGESTED_MAX) return 'enough';
    return isRepeat(others, offer) ? 'repeat' : null;
  }

  /** The waiting offers this one takes the place of, or the limit it would pass. */
  async function room(
    q: Kysely<SkillsDatabase>,
    offer: Parameters<OffersStore['limitFor']>[0],
  ): Promise<{ limit: OfferLimit } | { limit: null; takesPlaceOf: string[]; kind: OfferKind }> {
    const { kind, title, replaces } = offer;
    if (replaces === null && (await changedByCard(q, offer)) !== null) return { limit: 'crossed' };
    const all = await inChat(q, offer);
    const waiting = all.filter((o) => o.waiting);
    const same = waiting.filter(
      (o) => titleKey(o.title) === titleKey(title) || (replaces !== null && o.replaces_id === replaces.skillId),
    );
    // One that takes another's place adds no card, so neither limit is about it.
    if (same.length === 0) {
      if (kind === 'offered' && all.some((o) => o.kind === 'offered')) return { limit: 'once' };
      if (waiting.length >= WAITING_MAX) return { limit: 'full' };
    }
    const takesPlaceOf = same.map((o) => o.offer_id);
    if (kind === 'suggested') {
      const limit = suggestionLimit(await offeredBefore(q, offer.ownerUserId, takesPlaceOf), offer);
      if (limit !== null) return { limit };
    }
    // An idea of the agent's own in a chat. The job comes back in other chats, and the idea with it. What was
    // offered in this one doesn't count: they're talking about it, and may have said more since. Nor does a no to
    // what an agent suggested while nobody was there: here they just did the job together, and it went well.
    if (kind === 'offered' && same.length === 0) {
      const others = await offeredBefore(q, offer.ownerUserId, all.map((o) => o.offer_id));
      if (isRepeat(others.filter((o) => o.waiting || o.kind !== 'suggested'), offer)) return { limit: 'repeat' };
    }
    return {
      limit: null,
      takesPlaceOf,
      kind: same.some((o) => o.kind === 'asked') ? 'asked' : kind,
    };
  }

  async function read(q: Kysely<SkillsDatabase>, ownerUserId: string, offerId: string): Promise<WaitingOffer | NotWaiting> {
    const row = await q
      .selectFrom('skills_v1_offers')
      .selectAll()
      .select(stillWaiting.as('waiting'))
      .where('owner_user_id', '=', ownerUserId)
      .where('offer_id', '=', offerId)
      .executeTakeFirst();
    if (row === undefined) return 'none';
    if (row.waiting) return toOffer(row);
    return row.status === 'saved' || row.status === 'declined' ? 'answered' : 'none';
  }

  const close = (q: Kysely<SkillsDatabase>, status: 'saved' | 'declined' | 'replaced' | 'expired') =>
    q.updateTable('skills_v1_offers').set({ status, ...DROP_CONTENT });

  /**
   * Everyone's, whenever anyone's are read or written, so that the text of one
   * doesn't wait for its own person to come back. A statement of its own, which
   * waits for nobody: a row that something else has now is taken the next time.
   */
  async function dropTheOld(): Promise<void> {
    await close(db, 'expired')
      .where('offer_id', 'in', (eb) =>
        eb.selectFrom('skills_v1_offers').select('offer_id').where('status', '=', 'waiting').where(ranOut).forUpdate().skipLocked(),
      )
      .execute();
  }

  return {
    changedByCard: (place) => changedByCard(db, place),

    async limitFor(offer) {
      return (await room(db, offer)).limit;
    },

    async add(offer) {
      await dropTheOld();
      return db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, offer.ownerUserId);
        const found = await room(tx, offer);
        if (found.limit !== null) return { limit: found.limit };
        if (found.takesPlaceOf.length > 0) {
          await close(tx, 'replaced').where('offer_id', 'in', found.takesPlaceOf).execute();
        }
        await tx
          .insertInto('skills_v1_offers')
          .values({
            offer_id: offer.offerId,
            owner_user_id: offer.ownerUserId,
            agent_id: offer.agentId,
            conversation_id: offer.conversationId,
            session_id: offer.sessionId,
            kind: found.kind,
            title: offer.title,
            description: offer.description,
            body_md: offer.steps,
            files: JSON.stringify(offer.files),
            bundle_tree_sha: offer.filesRef,
            replaces_id: offer.replaces?.skillId ?? null,
            replaces_key: offer.replaces?.contentKey ?? null,
            steps_key: stepsKey(offer.steps),
            title_key: fingerprint(titleKey(offer.title)),
          })
          .execute();
        return { limit: null, kind: found.kind };
      });
    },

    async list(ownerUserId) {
      await dropTheOld();
      const rows = await db
        .selectFrom('skills_v1_offers')
        .selectAll()
        .where('owner_user_id', '=', ownerUserId)
        .where(stillWaiting)
        .orderBy('created_at', 'desc')
        .orderBy('offer_id')
        .execute();
      return rows.map(toOffer);
    },

    get: (ownerUserId, offerId) => read(db, ownerUserId, offerId),

    decline: (ownerUserId, offerId) =>
      db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, ownerUserId);
        const offer = await read(tx, ownerUserId, offerId);
        if (typeof offer === 'string') return offer;
        await close(tx, 'declined').where('offer_id', '=', offerId).execute();
        return 'declined';
      }),

    accept: (ownerUserId, offerId, write) =>
      db.transaction().execute(async (tx) => {
        await lockPersonsSkills(tx, ownerUserId);
        const offer = await read(tx, ownerUserId, offerId);
        if (typeof offer === 'string') return offer;
        const result = await write(tx);
        if (result.status === 'saved') await close(tx, 'saved').where('offer_id', '=', offerId).execute();
        return result;
      }),
  };
}

function toOffer(row: Selectable<OfferRow>): WaitingOffer {
  return {
    offerId: row.offer_id,
    ownerUserId: row.owner_user_id,
    agentId: row.agent_id,
    conversationId: row.conversation_id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    steps: row.body_md,
    files: row.files,
    filesRef: row.bundle_tree_sha,
    replaces:
      row.replaces_id === null || row.replaces_key === null
        ? null
        : { skillId: row.replaces_id, contentKey: row.replaces_key },
    createdAt: row.created_at,
  };
}
