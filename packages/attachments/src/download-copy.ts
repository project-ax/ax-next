import { createHash } from 'node:crypto';
import { PluginError, type AgentContext, type HookBus } from '@ax/core';
import { ATTACHMENT_FILENAME_MAX } from '@ax/ipc-protocol';
import { MAX_HTML_TRANSFORM_BYTES, type DownloadCopy } from './artifacts/content-origin.js';
import { DownloadCopyOutputSchema, type DownloadCopyInput, type DownloadCopyOutput } from './types.js';

/**
 * `attachments:download-copy` (TASK-1300): the guard-page copy of a web page whose bytes the caller already holds, for a
 * person to take away. Its callers are channel-web's Files tab and chat file-chip downloads (bytes from the sandbox's
 * file read) and `GET /api/files` (bytes from `attachments:download`). channel-web decides which downloads are pages, by
 * the name they are saved under; this hook only makes the copy.
 *
 * The copy is the one `/d/` and `artifacts:read` hand out (content-origin.ts `downloadCopy`), made on the plugin's one
 * page memory, so a page is prepared, or refused, once whoever asks and through whichever door. The bytes are untrusted
 * (an agent's HTML, a person's upload), and so is the name:
 *
 * - The payload is checked before any work: bytes (a Uint8Array; a Buffer is one) and a name of 1-1024 characters.
 * - A page over MAX_HTML_TRANSFORM_BYTES is refused before it is hashed: the cap is what bounds the work, and hashing is
 *   work.
 * - The page's content key is the hook's own sha256 of the bytes, and it takes none from the caller: a key that did not
 *   name these bytes would let another page's copy, or its refusal, answer for them (a cache poisoned across people).
 *   sha256 hex is the blob store's too, so an artifact copied through `artifacts:read` and the same bytes copied here
 *   are one cache entry.
 * - Never the bytes it was given, on any path. A page that can't be copied is `refused` (the page's own refusal,
 *   remembered with it: asking again gets the same answer) or `unavailable` (the moment's: the host busy, a worker that
 *   could not start, the memory closed by shutdown; asking again may work).
 * - It reads nothing stored, so it checks no access: what a person may take is the caller's to decide, and the caller
 *   already holds the bytes. It is not an IPC action, so a runner cannot call it.
 * - The log is codes only (`attachments_download_copy_refused { code, kind }`), and every error's message is fixed:
 *   nothing of the page, its name or its hash.
 */
export const DOWNLOAD_COPY_HOOK = 'attachments:download-copy';

export interface DownloadCopyHookDeps {
  /** Same signature as ArtifactReadDeps['downloadCopy']: the plugin passes the SAME closure to both. */
  downloadCopy: (page: { bytes: Uint8Array; contentKey: string; filename: string }) => Promise<DownloadCopy>;
}

const PLUGIN_NAME = '@ax/attachments';

/** The page's own refusal, in the words `artifacts:read` uses for one. */
const REFUSED_MESSAGE = 'this page cannot be handed out as a file';
/** The moment's. */
const UNAVAILABLE_MESSAGE = 'try again in a moment';

function fail(code: 'invalid-payload' | 'refused' | 'unavailable', message: string): PluginError {
  return new PluginError({ code, plugin: PLUGIN_NAME, hookName: DOWNLOAD_COPY_HOOK, message });
}

export function createDownloadCopyHandler(
  deps: DownloadCopyHookDeps,
): (ctx: AgentContext, input: DownloadCopyInput) => Promise<DownloadCopyOutput> {
  return async (ctx, input) => {
    // The payload crossed the bus unchecked: each field is read once, into a local, and checked before anything uses it.
    const payload: unknown = input;
    const { bytes, filename } = (typeof payload === 'object' && payload !== null ? payload : {}) as {
      bytes?: unknown;
      filename?: unknown;
    };
    if (!(bytes instanceof Uint8Array)) throw fail('invalid-payload', 'bytes must be a Uint8Array');
    if (typeof filename !== 'string' || filename.length === 0 || filename.length > ATTACHMENT_FILENAME_MAX) {
      throw fail('invalid-payload', `filename must be 1-${ATTACHMENT_FILENAME_MAX} characters`);
    }
    if (bytes.byteLength > MAX_HTML_TRANSFORM_BYTES) {
      ctx.logger.warn('attachments_download_copy_refused', { code: 'html_too_large', kind: 'page' });
      throw fail('refused', REFUSED_MESSAGE);
    }
    const contentKey = createHash('sha256').update(bytes).digest('hex');
    const copy = await deps.downloadCopy({ bytes, contentKey, filename });
    if (!copy.ok) {
      // Codes only: the reason and whose it is. Never the name, the bytes or the key.
      ctx.logger.warn('attachments_download_copy_refused', { code: copy.refusal, kind: copy.kind });
      throw copy.kind === 'page' ? fail('refused', REFUSED_MESSAGE) : fail('unavailable', UNAVAILABLE_MESSAGE);
    }
    return { bytes: copy.bytes };
  };
}

/** Registers the hook, with its `returns` schema. */
export function registerDownloadCopyHook(bus: HookBus, pluginName: string, deps: DownloadCopyHookDeps): void {
  bus.registerService(DOWNLOAD_COPY_HOOK, pluginName, createDownloadCopyHandler(deps), {
    returns: DownloadCopyOutputSchema,
  });
}
