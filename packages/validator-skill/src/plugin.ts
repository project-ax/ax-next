// ---------------------------------------------------------------------------
// @ax/validator-skill — the `skills:scan` service: the skill content safety
// scan (TASK-74). @ax/skills calls it with the whole text of a skill an agent
// offers (`skills:propose`), and of one a person writes or changes. It returns a
// verdict (clean | hit{reason, category}) and refuses nothing itself. On a hit
// @ax/skills refuses an agent's offer, and warns a person, who can save anyway.
//
// Until TASK-995 it also had a veto on the git workspace's pre-apply event,
// refusing agent writes to the Claude Agent SDK's setting-source paths
// (`.claude/settings.json`, `.claude/agents/`, `CLAUDE.md` and friends). That
// tier is gone, and with it the event. Those names are now ordinary files in
// the agent's home, and nothing loads them as settings: the SDK runner reads
// user settings only (`settingSources: ['user']`), from a CLAUDE_CONFIG_DIR
// it refuses to start without and that may not sit inside the home. The
// runner's own tests pin both, with a real-SDK canary that plants those files.
//
// Capability budget: NO spawn, NO file I/O. Network access is gated behind the
// soft-dep `llm:call:anthropic` which degrades gracefully when unavailable (CLI
// preset). See SECURITY.md for the threat-model walk.
// ---------------------------------------------------------------------------

import type { Plugin } from '@ax/core';
import { createPieceChecks } from './piece-checks.js';
import { regexScan, llmScan, type ScanCategory } from './skill-safety-scan.js';

const PLUGIN_NAME = '@ax/validator-skill';

// `skills:scan` payload/verdict — re-declared locally (I2: the validator must
// not import @ax/skills). Structurally mirrors @ax/skills' SkillsScanInput /
// SkillsScanOutput; if those drift, reconcile here.
interface SkillsScanInput {
  skillId: string;
  manifestYaml: string;
  bodyMd: string;
  files: Array<{ path: string; contents: string }>;
}
interface SkillsScanOutput {
  verdict: 'clean' | 'hit';
  reason?: string;
  category?: ScanCategory;
  /** Only with 'clean': nothing was found, and not all of it was looked at. */
  incomplete?: true;
  /** Only with 'clean': the rules looked at all of it, and nobody has set up a model yet. */
  provisional?: true;
}

export interface ValidatorSkillConfig {
  scan?: {
    /** Fast model for the Layer-2 LLM scan. Default: Claude Haiku 4.5. */
    llmModel?: string;
    /** The most characters the LLM gets at a time. A longer text goes in pieces. Default 16384. */
    pieceChars?: number;
    /** How long an answer to one piece may take (ms). Default 8000. One that comes later still counts for the next scan. */
    llmTimeoutMs?: number;
    /**
     * For all pieces together (ms). Default 20000, so that an agent's `skill_propose`, which
     * waits for the scan, gets its answer before its own 30 s are over.
     */
    budgetMs?: number;
  };
}

export function createValidatorSkillPlugin(cfg: ValidatorSkillConfig = {}): Plugin {
  const llmModel = cfg.scan?.llmModel ?? 'claude-haiku-4-5-20251001';
  const pieceChars = cfg.scan?.pieceChars ?? 16_384;
  const timeoutMs = cfg.scan?.llmTimeoutMs ?? 8_000;
  const budgetMs = cfg.scan?.budgetMs ?? 20_000;

  return {
    manifest: {
      name: PLUGIN_NAME,
      version: '0.0.0',
      // `skills:scan` is the skill content safety scan (TASK-74). @ax/skills
      // calls it before it takes an agent's offer or a person's text. ONE
      // authoritative scanner (a service hook, not a subscriber), so a missing
      // scanner degrades cleanly there (treated as 'clean').
      registers: ['skills:scan'],
      calls: [],
      optionalCalls: [
        {
          hook: 'llm:call:anthropic',
          degradation: 'Layer-2 LLM scan is skipped; the regex layer still runs',
        },
      ],
      subscribes: [],
    },
    init({ bus }) {
      const ask = createPieceChecks({ bus, model: llmModel, timeoutMs });
      // Regex-first (Layer 1); LLM (Layer 2) only when regex is clean AND the
      // soft-dep llm:call:anthropic is loaded. Scans the full bundle TEXT
      // (SKILL.md frontmatter + body + extra-file contents) so an injection
      // hidden in a helper file is caught too. NEVER throws on a hit: returns
      // { verdict: 'hit', reason, category }, and the caller decides. When the LLM
      // couldn't look at all of it, a clean verdict says so: `incomplete`, and the next
      // scan of the same text goes on where this one stopped. Without an LLM, or with one
      // that nobody gave a key, the rules are all there is: what they say is complete, and
      // `provisional`, because a model may be set up later.
      bus.registerService<SkillsScanInput, SkillsScanOutput>(
        'skills:scan',
        PLUGIN_NAME,
        async (ctx, input) => {
          // Concatenate the scannable surfaces. The manifest + body are the
          // primary attack surface; extra files can hide payloads too. Bounded
          // by the caller's validateBundleFiles caps (<=512 KiB total) so this is
          // never a runaway concat.
          const fileText = input.files.map((f) => f.contents).join('\n');
          const text = `${input.manifestYaml}\n${input.bodyMd}\n${fileText}`;

          let scanHit = regexScan(text);
          let incomplete = false;
          let withoutModel = !bus.hasService('llm:call:anthropic');
          if (scanHit === null && !withoutModel) {
            ({ hit: scanHit, incomplete, withoutModel } = await llmScan({ ctx, text, ask, pieceChars, budgetMs }));
            if (incomplete) ctx.logger.warn('skill_scan_incomplete', { skillId: input.skillId });
          }

          if (scanHit !== null) {
            ctx.logger.warn('skill_scan_hit', {
              skillId: input.skillId,
              category: scanHit.category,
            });
            return { verdict: 'hit', reason: scanHit.reason, category: scanHit.category };
          }
          return { verdict: 'clean', ...(incomplete ? { incomplete } : {}), ...(withoutModel ? { provisional: true } : {}) };
        },
      );
    },
  };
}
