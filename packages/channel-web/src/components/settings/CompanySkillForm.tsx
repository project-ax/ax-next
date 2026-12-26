/**
 * What an admin writes for a company skill, new or not: its name, what it's for, how it's done and its files. A save goes
 * to everyone's agents at once, so what the safety check finds is said first, and so is that it couldn't look.
 *
 * SECURITY: a save names the version it goes over, and is refused when that isn't the one everyone has. When somebody
 * else saved it meanwhile, the page says so, and theirs is replaced only when the admin says so again: by all that is on
 * the page, and nothing else. When it is gone, a save doesn't bring it back: what was typed stays, and can be added as a
 * new skill.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CompanySkill } from '@ax/skills';
import { ExternalLink, Form, FormActions, Notice, SaveBar, TextArea, TextField } from '@project-ax/ui';
import { COPY_IT } from '@/components/skills/SkillEditDialog';
import {
  draftOf, fieldsOf, filesOf, isGuess, isReadable, isWhatEveryoneHas, NEW_SKILL, rawTextOf, skillMdOf, withFields, writesTheSame,
  type Draft, type RawProblem,
} from '@/lib/company-skill-draft';
import { HttpError, isConfirmedRefusal, logRequestFailure } from '@/lib/http';
import { useLeaveGuard } from '@/lib/leave-guard';
import { settingsRoutePath } from '@/lib/settings-route';
import { addSkill, CompanySkillRefused, getSkill, updateSkill } from '@/lib/skills';
import type { Concern } from '@/lib/skills-api';
import { useIsTooSoon } from '@/lib/stray-press';
import { CompanySkillAdvanced } from './CompanySkillAdvanced';
import { CompanySkillFiles, filesNeedWork } from './CompanySkillFiles';

const UNREADABLE =
  'Agents can’t use this skill, because part of it can’t be read. Saving keeps only what you see here. To see all of its text first, choose “Edit the raw text” under Advanced.';
const GONE = 'This skill is gone: someone deleted it or stopped sharing it. Nothing was saved. What you wrote is still here.';
const SOMEONE_ELSE = 'Someone else changed this skill while you had it open, so nothing was saved.';
const MAYBE_YOURS = 'It may be yours, from when we got no answer. Look for it in Admin › Skills.';

type Field = 'title' | 'description' | 'steps';
/** The refusals about one field, shown beside it. */
const FIELD: Partial<Record<string, Field>> = {
  'title-taken': 'title',
  'invalid-title': 'title',
  'invalid-description': 'description',
  'invalid-steps': 'steps',
};

/** Why the last save didn't happen. */
type Trouble =
  | { about: Field; message: string }
  | { about: 'check'; code: Concern; message: string }
  | { about: 'save'; message: string };

interface Props {
  /** As it was when they opened it. Null adds a skill. */
  skill: CompanySkill | null;
  /** Everyone has lost it since. */
  onGone: () => void;
  onSaved: (how: 'added' | 'saved') => void;
  onCancel: () => void;
}

export function CompanySkillForm({ skill, onGone, onSaved, onCancel }: Props) {
  const start = useMemo(() => (skill === null ? NEW_SKILL : draftOf(skill)), [skill]);
  const [draft, setDraft] = useState<Draft>(start);
  // The raw text they were given to edit. Until they change it, the fields are still what this is.
  const [givenRaw, setGivenRaw] = useState<string | null>(null);
  /** Why the raw text can't be the fields again. */
  const [rawProblem, setRawProblem] = useState<RawProblem | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  /** What somebody else has saved since. Read anew each time that a save is refused for it. */
  const [latest, setLatest] = useState<CompanySkill | null>(null);
  const [isGone, setIsGone] = useState(false);
  const [busy, setBusy] = useState(false);
  // Set at once: a second press before `busy` is on screen sends nothing.
  const underWay = useRef(false);
  /** The names they tried to add, and what came of the first try. One without an answer may be there by now. */
  const tried = useRef(new Map<string, 'taken' | 'no answer'>());
  const said = useRef<HTMLDivElement>(null);
  const fields = { title: useRef<HTMLInputElement>(null), description: useRef<HTMLTextAreaElement>(null), steps: useRef<HTMLTextAreaElement>(null) };

  /** Null when a save makes a new one. */
  const id = skill === null || isGone ? null : skill.id;
  const isRaw = draft.raw !== null;
  const isDirty = !writesTheSame(isRaw && draft.raw === givenRaw ? { ...draft, raw: null } : draft, start, skill?.id ?? null);
  const cantBeRead = skill !== null && !isReadable(skill);
  const isBlank = isRaw ? draft.raw?.trim() === '' : [draft.title, draft.description, draft.steps].some((written) => written.trim() === '');
  const isBlocked = isBlank || filesNeedWork(draft.files);
  const concern = trouble?.about === 'check' ? trouble : null;
  /** The skill everyone has, and nothing to say about it but Save. */
  const isPlainEdit = skill !== null && !isGone && latest === null && !cantBeRead;
  const hasMore = !isPlainEdit || isDirty;
  // The same button, and another thing to say yes to. Or Discard, where a button for something else was.
  const isTooSoon = useIsTooSoon(JSON.stringify([concern?.message, latest?.revision, isGone]));
  useLeaveGuard(isDirty || busy || isGone);

  // What a save ran into is said above the buttons, and on a phone they are on screen while it is not.
  const isSaid = trouble !== null && trouble.about !== 'title' && trouble.about !== 'description' && trouble.about !== 'steps';
  useEffect(() => {
    if (isSaid) said.current?.focus();
  }, [isSaid, trouble]);
  useEffect(() => {
    if (isGone || latest !== null) said.current?.focus();
  }, [isGone, latest]);

  function change(changes: Partial<Draft>): void {
    setDraft((d) => ({ ...d, ...changes }));
    setRawProblem(null);
    // A warning is about exactly the text that was checked.
    setTrouble((t) => (t === null || t.about === 'check' || t.about in changes ? null : t));
  }

  function showRaw(raw: boolean): void {
    if (raw) {
      const text = rawTextOf(draft, skill, id);
      setGivenRaw(text);
      change({ raw: text });
      return;
    }
    const back = draft.raw === givenRaw ? { ...draft, raw: null } : withFields(draft, id);
    if (typeof back === 'string') setRawProblem(back);
    else change(back);
  }

  function startAgain(): void {
    setDraft(start);
    setGivenRaw(null);
    setRawProblem(null);
    setTrouble(null);
  }

  async function save(): Promise<void> {
    // Enter in a field gets here too.
    if (underWay.current || isBlocked || !hasMore || isTooSoon()) return;
    underWay.current = true;
    setBusy(true);
    if (concern === null) setTrouble(null);
    const sent = { files: filesOf(draft), ...(concern === null ? {} : { anyway: concern.code }) };
    try {
      if (skill === null || id === null) {
        await addSkill(skillMdOf(draft, null), sent);
        onSaved('added');
      } else {
        await updateSkill(id, skillMdOf(draft, id), { ...sent, revision: (latest ?? skill).revision ?? '' });
        onSaved('saved');
      }
    } catch (e) {
      logRequestFailure(e, 'company-skill-save');
      await learnFrom(e);
    } finally {
      underWay.current = false;
      setBusy(false);
    }
  }

  /**
   * Nothing here is about a session that ended: `App` has the sign-in page in the place of this one by then, and what
   * they typed is gone.
   */
  async function learnFrom(e: unknown): Promise<void> {
    const say = (message: string) => setTrouble({ about: 'save', message });
    const code = e instanceof CompanySkillRefused ? e.code : null;
    const title = fieldsOf(draft, id)?.title.trim();
    const came = code === 'title-taken' ? 'taken' : isConfirmedRefusal(e) ? null : 'no answer';
    if (id === null && title !== undefined && came !== null && !tried.current.has(title)) tried.current.set(title, came);
    if (e instanceof CompanySkillRefused && code !== null) {
      if (code === 'unsafe' || code === 'unchecked') return setTrouble({ about: 'check', code, message: e.message });
      if (code === 'changed' && id !== null) return readTheLatest(id);
      const isMaybeYours = code === 'title-taken' && title !== undefined && tried.current.get(title) === 'no answer';
      const message = isMaybeYours ? `${e.message} ${MAYBE_YOURS}` : e.message;
      const field = isRaw ? undefined : FIELD[code];
      if (field === undefined) return say(message);
      setTrouble({ about: field, message });
      return fields[field].current?.focus();
    }
    const status = e instanceof HttpError ? e.status : 0;
    if (status === 404 && id !== null) return itIsGone();
    if (status === 403) return say(`You can’t change the company’s skills any more. ${COPY_IT}`);
    if (status === 413) return say('This skill is too big to save. Shorten the steps or the files.');
    say('We couldn’t save this just now. Try again.');
  }

  function itIsGone(): void {
    setTrouble(null);
    setLatest(null);
    setIsGone(true);
    onGone();
  }

  async function readTheLatest(skillId: string): Promise<void> {
    let now: CompanySkill;
    try {
      now = await getSkill(skillId);
    } catch (e) {
      logRequestFailure(e, 'company-skill');
      if (e instanceof HttpError && e.status === 404) return itIsGone();
      setLatest(null);
      return setTrouble({ about: 'save', message: `${SOMEONE_ELSE} We couldn’t open the latest just now. Try again.` });
    }
    // An earlier save of this did get there, and only its answer was lost. Or they wrote the same.
    if (isWhatEveryoneHas(draft, now)) return onSaved('saved');
    setTrouble(null);
    setLatest(now);
  }

  const field = (name: Field) => ({
    value: draft[name],
    onChange: (value: string) => change({ [name]: value }),
    error: trouble?.about === name ? trouble.message : undefined,
    readOnly: busy,
  });
  const submitLabel =
    concern !== null ? 'Save anyway' : latest !== null ? 'Save mine anyway' : isGone ? 'Add as a new skill' : skill === null ? 'Add skill' : 'Save';

  return (
    <Form onSubmit={() => void save()}>
      {cantBeRead && !isGone && <Notice tone="warning">{UNREADABLE}</Notice>}
      {isRaw ? (
        <TextArea label="Raw text" code rows={18} value={draft.raw ?? ''} onChange={(raw) => change({ raw })} readOnly={busy} />
      ) : (
        <>
          <TextField label="Name" maxLength={60} autoComplete="off" {...field('title')} ref={fields.title} />
          <TextArea label="What it’s for" rows={2} maxLength={240} {...field('description')} ref={fields.description} />
          <TextArea label="How to do it" rows={12} {...field('steps')} ref={fields.steps} />
        </>
      )}
      <CompanySkillFiles files={draft.files} onChange={(files) => change({ files })} busy={busy} />
      <CompanySkillAdvanced
        id={id}
        connectors={isGuess(draft, skill) ? null : draft.connectors}
        onConnectors={(connectors) => change({ connectors })}
        isRaw={isRaw}
        onRaw={showRaw}
        rawProblem={rawProblem}
        busy={busy}
      />

      {latest !== null && (
        <Notice tone="info" tabIndex={-1} ref={trouble === null ? said : null}>
          {SOMEONE_ELSE}{' '}
          <ExternalLink href={window.location.origin + settingsRoutePath({ kind: 'workspace-skill-edit', skillId: latest.id })}>
            Open the latest
          </ExternalLink>
        </Notice>
      )}
      {isGone && (
        <Notice tone="info" tabIndex={-1} ref={trouble === null ? said : null}>
          {GONE}
        </Notice>
      )}
      {trouble !== null && isSaid && (
        <Notice tone={trouble.about === 'check' ? 'warning' : 'danger'} tabIndex={-1} ref={said}>
          {trouble.message}
        </Notice>
      )}

      {!isPlainEdit || concern !== null ? (
        <FormActions submitLabel={submitLabel} busy={busy} disabled={isBlocked} onCancel={onCancel} />
      ) : (
        <SaveBar dirty={isDirty} busy={busy} disabled={isBlocked} onDiscard={() => { if (!isTooSoon()) startAgain(); }} />
      )}
    </Form>
  );
}
