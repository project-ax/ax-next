import { PluginError, type AgentContext, type HookBus } from '@ax/core';

import { memoryReadScope, resolveMemoryAccess } from './access.js';
import { buildFactsExport, validateExportRows } from './export-render.js';
import { removeAgentFiles, removeFilesHolding, syncFactsVolume, type MemoryVolumeConfig } from './export-volume.js';
import { scanFacts } from './facts-scan.js';
import { memberLabels } from './member-names.js';
import { PLUGIN_NAME } from './plugin-name.js';
import { inWriteOrder } from './write-order.js';

export const MEMORY_EXPORT_FLUSH_HOOK = 'memory:export:flush';
export const MEMORY_EXPORT_FAILED_EVENT = 'memory_export_failed';

const DEFAULT_DEBOUNCE_MS = 250;

export interface MemoryExportConfig {
  debounceMs?: number;
  /**
   * Required: the volume is the only place the export is written (TASK-991).
   * There is no copy in the agent's workspace.
   */
  volume: MemoryVolumeConfig;
}

interface AgentExportState {
  key: string;
  ctx: AgentContext;
  dirty: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
  running: Promise<void> | undefined;
  drainedChanged: boolean;
  lastError: unknown;
}

export function createMemoryExporter(bus: HookBus, config: MemoryExportConfig) {
  const debounceMs = config.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  if (!Number.isFinite(debounceMs) || debounceMs < 0) {
    throw new PluginError({
      code: 'invalid-payload',
      plugin: PLUGIN_NAME,
      message: `export debounceMs must be a non-negative finite number (got ${String(config.debounceMs)})`,
    });
  }

  const states = new Map<string, AgentExportState>();
  let stopped = false;

  /** One agent's files are written or removed by one at a time. */
  const inTurn = <T>(agentId: string, work: () => Promise<T>): Promise<T> =>
    inWriteOrder(bus, JSON.stringify(['memory:export-files', agentId]), work);

  function stateFor(ctx: AgentContext): AgentExportState {
    const key = JSON.stringify([ctx.agentId]);
    let state = states.get(key);
    if (state === undefined) {
      state = {
        key,
        ctx,
        dirty: false,
        timer: undefined,
        running: undefined,
        drainedChanged: false,
        lastError: undefined,
      };
      states.set(key, state);
    }
    return state;
  }

  function maybeDrop(state: AgentExportState): void {
    if (!state.dirty && state.timer === undefined && state.running === undefined) {
      states.delete(state.key);
    }
  }

  function fail(ctx: AgentContext, err: unknown): void {
    try {
      const code = err instanceof PluginError ? err.code : 'unknown';
      // A volume sync failure is a plain Node error, so `code` alone says only
      // 'unknown'. Its Node error code (EACCES, ENOSPC, …) says what went
      // wrong without the message, which carries the full path. Only an
      // errno-shaped string is logged: anything else under `code` is not ours
      // to echo.
      const errorCode = nodeErrorCodeOf(err);
      ctx.logger.warn(MEMORY_EXPORT_FAILED_EVENT, {
        agentId: ctx.agentId,
        code,
        ...(errorCode === undefined ? {} : { errorCode }),
      });
    } catch {
    }
  }

  // One pass, no retry: a failure is logged by `fail()` and the next schedule
  // or flush tries again. The volume sync works out what changed by itself.
  async function runPass(ctx: AgentContext): Promise<{ changed: boolean }> {
    const access = await resolveMemoryAccess(bus, ctx);
    const rows = await scanFacts(bus, ctx, memoryReadScope(access));
    // An unreadable row is refused by code before a subject is read below.
    validateExportRows(rows);
    // How each member's key reads in the file (TASK-1213): the names recall
    // and the block show (`memberLabels`: an agent whose memory is shared
    // only, people who can use it now only, cleaned, collision-checked, 2 s
    // at most), decided by this pass's own turn. No `self`: one file per
    // agent serves every session that mounts it, so nobody in it reads
    // "you". Empty on a Just-me agent.
    const labels = await memberLabels(bus, ctx, access, rows.map((row) => row.about), undefined);
    const desired = buildFactsExport(rows, access, labels);
    // Again before publishing: access can be revoked while the scan runs.
    await resolveMemoryAccess(bus, ctx);
    return syncFactsVolume(config.volume, ctx.agentId, desired);
  }

  function ensureRunning(state: AgentExportState): Promise<void> {
    if (state.running === undefined) {
      state.running = (async () => {
        let anyChanged = false;
        while (state.dirty) {
          state.dirty = false;
          const passCtx = state.ctx;
          try {
            const result = await inTurn(passCtx.agentId, () => runPass(passCtx));
            anyChanged = anyChanged || result.changed;
            state.lastError = undefined;
          } catch (err) {
            state.lastError = err;
            fail(passCtx, err);
          }
        }
        state.drainedChanged = anyChanged;
      })()
        .catch(() => undefined)
        .finally(() => {
          state.running = undefined;
          maybeDrop(state);
        });
    }
    return state.running;
  }

  function kick(state: AgentExportState): void {
    state.timer = undefined;
    void ensureRunning(state);
  }

  return {
    /**
     * Delete the agent's files that still hold one of these values, then run
     * `then` before anything else may write them. An export that read the memory
     * while the rows were being erased could write an older copy back.
     * `then` must not wait for an export: it would wait for itself.
     */
    clearing<T>(agentId: string, values: readonly string[], then: () => Promise<T>): Promise<T> {
      return inTurn(agentId, async () => {
        await removeFilesHolding(config.volume, agentId, values);
        return then();
      });
    },

    /** Delete the files of an agent that is gone, and drop an export that is waiting for it. */
    removeAgent(agentId: string): Promise<void> {
      const state = states.get(JSON.stringify([agentId]));
      if (state !== undefined) {
        clearTimeout(state.timer);
        state.timer = undefined;
        state.dirty = false;
        maybeDrop(state);
      }
      return inTurn(agentId, () => removeAgentFiles(config.volume, agentId));
    },

    schedule(ctx: AgentContext): void {
      if (stopped) {
        fail(
          ctx,
          new PluginError({
            code: 'unavailable',
            plugin: PLUGIN_NAME,
            message: 'memory exporter is shut down',
          }),
        );
        return;
      }
      const state = stateFor(ctx);
      state.ctx = ctx;
      state.dirty = true;
      if (state.timer !== undefined) clearTimeout(state.timer);
      const timer = setTimeout(() => kick(state), debounceMs);
      (timer as { unref?: () => void }).unref?.();
      state.timer = timer;
    },

    async flush(ctx: AgentContext): Promise<{ changed: boolean }> {
      if (stopped) {
        throw new PluginError({
          code: 'unavailable',
          plugin: PLUGIN_NAME,
          hookName: MEMORY_EXPORT_FLUSH_HOOK,
          message: 'memory exporter is shut down',
        });
      }
      await resolveMemoryAccess(bus, ctx);
      if (stopped) {
        throw new PluginError({
          code: 'unavailable',
          plugin: PLUGIN_NAME,
          hookName: MEMORY_EXPORT_FLUSH_HOOK,
          message: 'memory exporter is shut down',
        });
      }
      const state = stateFor(ctx);
      state.ctx = ctx;
      state.dirty = true;
      if (state.timer !== undefined) {
        clearTimeout(state.timer);
        state.timer = undefined;
      }
      let changed = false;
      do {
        await ensureRunning(state);
        changed = changed || state.drainedChanged;
      } while (state.dirty && !stopped);
      await resolveMemoryAccess(bus, ctx);
      if (state.lastError !== undefined) throw state.lastError;
      return { changed };
    },

    async shutdown(): Promise<void> {
      stopped = true;
      for (const state of states.values()) {
        if (state.timer !== undefined) {
          clearTimeout(state.timer);
          state.timer = undefined;
        }
      }
      for (;;) {
        const pending = [...states.values()].filter(
          (state) => state.dirty || state.running !== undefined,
        );
        if (pending.length === 0) return;
        await Promise.all(pending.map((state) => ensureRunning(state)));
      }
    },
  };
}

const ERRNO_RE = /^E[A-Z0-9]{1,31}$/;

function nodeErrorCodeOf(err: unknown): string | undefined {
  if (err instanceof PluginError || typeof err !== 'object' || err === null) return undefined;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && ERRNO_RE.test(code) ? code : undefined;
}
