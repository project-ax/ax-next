/**
 * What an admin writes for a company skill, new or not: its name, what it's for, how it's done and its files. A save goes
 * to everyone's agents at once, so what the safety check finds is said first, and so is that it couldn't look.
 *
 * SECURITY: a save goes over the version this page shows, and no other. When somebody else saved it meanwhile, both are
 * here to compare, whole, before one of them goes out. When it is gone, a save doesn't bring it back: what was typed
 * stays, and can be added as a new skill.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CompanySkill } from '@ax/skills';
import { Form, FormActions, Notice, SaveBar, Section, TextArea, TextField } from '@project-ax/ui';
import { compareAgain, WhatItShares } from '@/components/skills/WhatItShares';
import { COPY_IT } from '@/components/skills/SkillEditDialog';
import {
  compare, draftOf, fieldsOf, filesOf, isGuess, isReadable, isWhatEveryoneHas, NEW_SKILL, onTopOf, rawTextOf, skillMdOf, withFields, writesTheSame,
  type Draft, type RawProblem,
} from '@/lib/company-skill-draft';
import { HttpError, isConfirmedRefusal, logRequestFailure } from '@/lib/http';
import { useLeaveGuard } from '@/lib/leave-guard';
import { addSkill, CompanySkillRefused, getSkill, updateSkill } from '@/lib/skills';
import type { Concern } from '@/lib/skills-api';
import { useIsTooSoon } from '@/lib/stray-press';
import { CompanySkillAdvanced, useConnectorNames } from './CompanySkillAdvanced';
import { CompanySkillFiles, filesNeedWork } from './CompanySkillFiles';

const UNREADABLE =
  'Agents can’t use this skill, because part of it can’t be read. Saving keeps only what you see here. To see all of its text first, choose “Edit the raw text” under Advanced.';
const GONE = 'This skill is gone: someone deleted it or stopped sharing it. Nothing was saved. What you wrote is still here.';
const OTHERS_FIRST =
  'Someone changed this skill while you had it open, so nothing was saved. Compare the two, then choose the one everyone gets.';
const MAYBE_YOURS = 'It may be yours, from when we got no answer. Look for it in Admin › Skills.';
const COULDNT_COMPARE = 'Someone changed this skill while you had it open, so nothing was saved. We couldn’t open everyone’s version just now. Try again.';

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
  /** The version everyone has now. Null adds a skill. */
  skill: CompanySkill | null;
  /** Somebody else has saved this one since. */
  onNewer: (skill: CompanySkill) => void;
  /** Everyone has lost it since. */
  onGone: () => void;
  onSaved: (how: 'added' | 'saved') => void;
  onCancel: () => void;
}

export function CompanySkillForm({ skill, onNewer, onGone, onSaved, onCancel }: Props) {
  const start = useMemo(() => (skill === null ? NEW_SKILL : draftOf(skill)), [skill]);
  const [draft, setDraft] = useState<Draft>(start);
  // The raw text they were given to edit. Until they change it, the fields are still what this is.
  const [givenRaw, setGivenRaw] = useState<string | null>(null);
  /** Why the raw text can't be the fields again. */
  const [rawProblem, setRawProblem] = useState<RawProblem | null>(null);
  const [trouble, setTrouble] = useState<Trouble | null>(null);
  /** How often somebody else's version has turned up here. */
  const [others, setOthers] = useState(0);
  const [isGone, setIsGone] = useState(false);
  const [busy, setBusy] = useState(false);
  // Set at once: a second press before `busy` is on screen sends nothing.
  const underWay = useRef(false);
  /** The names they tried to add, and what came of the first try. One without an answer may be there by now. */
  const tried = useRef(new Map<string, 'taken' | 'no answer'>());
  const said = useRef<HTMLDivElement>(null);
  const twoVersions = useRef<HTMLHeadingElement>(null);
  const fields = { title: useRef<HTMLInputElement>(null), description: useRef<HTMLTextAreaElement>(null), steps: useRef<HTMLTextAreaElement>(null) };
  const names = useConnectorNames();

  /** Null when a save makes a new one. */
  const id = skill === null || isGone ? null : skill.id;
  const isRaw = draft.raw !== null;
  const isDirty = !writesTheSame(isRaw && draft.raw === givenRaw ? { ...draft, raw: null } : draft, start, skill?.id ?? null);
  const cantBeRead = skill !== null && !isReadable(skill);
  const comparing = others > 0 && !isGone;
  const isBlank = isRaw ? draft.raw?.trim() === '' : [draft.title, draft.description, draft.steps].some((written) => written.trim() === '');
  const isBlocked = isBlank || filesNeedWork(draft.files);
  const concern = trouble?.about === 'check' ? trouble : null;
  /** The skill everyone has, and nothing to say about it but Save. */
  const isPlainEdit = skill !== null && !isGone && !comparing && !cantBeRead;
  const hasMore = !isPlainEdit || isDirty;
  // The same button, and another thing to say yes to.
  const isTooSoon = useIsTooSoon(JSON.stringify([concern?.message, others, isGone]));
  useLeaveGuard(isDirty || busy || isGone);

  // What a save ran into is said above the buttons, and on a phone they are on screen while it is not.
  const isSaid = trouble !== null && trouble.about !== 'title' && trouble.about !== 'description' && trouble.about !== 'steps';
  useEffect(() => {
    if (isSaid) said.current?.focus();
  }, [isSaid, trouble]);
  useEffect(() => {
    if (isGone) said.current?.focus();
    if (isGone || others === 0) return undefined;
    // There is a lot to read, and it begins below the buttons they pressed. The page's title stays in view above it, and
    // has their name in it now: how tall that is, the page knows a frame later.
    said.current?.focus({ preventScroll: true });
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => twoVersions.current?.scrollIntoView({ block: 'start' }));
    });
    return () => cancelAnimationFrame(frame);
  }, [others, isGone]);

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
    setOthers(0);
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
        await updateSkill(id, skillMdOf(draft, id), { ...sent, revision: skill.revision ?? '' });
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
      if (code === 'changed' && id !== null && skill !== null) return compareWithTheirs(skill);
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
    setIsGone(true);
    onGone();
  }

  async function compareWithTheirs(opened: CompanySkill): Promise<void> {
    let theirs: CompanySkill;
    try {
      theirs = await getSkill(opened.id);
    } catch (e) {
      logRequestFailure(e, 'company-skill');
      if (e instanceof HttpError && e.status === 404) return itIsGone();
      return setTrouble({ about: 'save', message: COULDNT_COMPARE });
    }
    const mine = onTopOf(theirs, draft, opened);
    // An earlier save of this did get there, and only its answer was lost. Or they wrote the same.
    if (isWhatEveryoneHas(mine, theirs)) return onSaved('saved');
    setTrouble(null);
    setDraft(mine);
    setOthers((n) => n + 1);
    onNewer(theirs);
  }

  const field = (name: Field) => ({
    value: draft[name],
    onChange: (value: string) => change({ [name]: value }),
    error: trouble?.about === name ? trouble.message : undefined,
    readOnly: busy,
  });
  const both = comparing && skill !== null ? compare(draft, skill, (connector) => names.get(connector) ?? connector) : null;
  const submitLabel =
    concern !== null ? 'Save anyway' : comparing ? 'Save my version' : isGone ? 'Add as a new skill' : skill === null ? 'Add skill' : 'Save';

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
        names={names}
        onConnectors={(connectors) => change({ connectors })}
        isRaw={isRaw}
        onRaw={showRaw}
        rawProblem={rawProblem}
        busy={busy}
      />

      {both !== null && (
        <Section title="Two versions" titleRef={twoVersions}>
          <Notice tone="info" tabIndex={-1} ref={trouble === null ? said : null}>
            {others === 1 ? OTHERS_FIRST : compareAgain(others - 1)}
          </Notice>
          <WhatItShares comparison={both.comparison} texts={both.texts} called="Your version" isChoice />
        </Section>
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
        <FormActions
          submitLabel={submitLabel}
          busy={busy}
          disabled={isBlocked}
          {...(comparing
            ? {
                cancelLabel: 'Use everyone’s version',
                onCancel: () => {
                  if (!isTooSoon()) startAgain();
                },
              }
            : { onCancel })}
        />
      ) : (
        <SaveBar dirty={isDirty} busy={busy} disabled={isBlocked} onDiscard={startAgain} />
      )}
    </Form>
  );
}
