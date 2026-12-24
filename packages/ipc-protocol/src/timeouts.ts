/**
 * Per-action timeout ceilings for host-side RPC dispatch (milliseconds).
 *
 * Frozen at module load so callers can't mutate them at runtime. Body-size
 * policing lives elsewhere (see `@ax/core/src/ipc/framing.ts` `MAX_FRAME`,
 * 4 MiB) — this map is strictly about how long a single in-flight RPC is
 * allowed to take.
 *
 * The keyset is the authoritative list of sandbox→host action names.
 * (TASK-995 removed the git workspace tier's actions and the save-refused
 * drain; a runner that still calls one gets the host's 404 for an unknown
 * path.)
 */
export const IPC_TIMEOUTS_MS = Object.freeze({
  'tool.pre-call': 10_000,
  'tool.execute-host': 30_000,
  'tool.list': 5_000,
  'session.next-message': 30_000,
  // Runner-boot config fetch. Synchronous, small payload (a few KiB at
  // most). 5 s is generous; if the host can't answer this fast something
  // bigger is wrong and the runner should fail-fast rather than retry.
  'session.get-config': 5_000,
  // Phase C: runner stamps the SDK's session_id onto the conversation row
  // so the next boot can resume() instead of replay. Tiny payload, single
  // indexed UPDATE host-side. 5 s is generous — fail-fast beats retry.
  'conversation.store-runner-session': 5_000,
  // TASK-68 (out-of-git Part C): runner-side blob store callers.
  //
  // `blob.put` — the runner streams an artifact's bytes (up to 100 MiB) to the
  // host's content-addressed store as a raw octet-stream REQUEST body (the
  // REQUEST-direction binary channel). Duration scales with the artifact size,
  // so the per-attempt ceiling is 120 s, the ceiling every unbounded transfer
  // on this wire shares — capping it lower would relocate a large-artifact
  // transfer into a timeout. Idempotent (content-addressed), so a retry
  // re-stores identical bytes harmlessly.
  'blob.put': 120_000,
  // `blob.get` — the runner fetches a stored blob's bytes back as a raw
  // octet-stream RESPONSE body (drained to a temp file), to copy the
  // conversation's uploads into its scratch uploads directory. Scales with the
  // blob size; shares the 120 s ceiling.
  'blob.get': 120_000,
  // `artifact.publish` — after `blob.put` succeeds the runner posts the small
  // metadata envelope so the host inserts the artifact row. Tiny JSON payload,
  // single indexed insert host-side. 10 s is generous.
  'artifact.publish': 10_000,
  // `attachments.list` — runner-boot enumerate of the bound conversation's
  // uploads (id + sha256 + display metadata) so it can pull each blob into its
  // own working copy. Small JSON response (one row per upload). 10 s is
  // generous for a single conversation's upload set.
  'attachments.list': 10_000,
  // TASK-67 (out-of-git Part B / B2): resume-transcript callers.
  //
  // `session.append-transcript` — the per-turn delta: the new jsonl lines as a
  // raw octet-stream REQUEST body + a `fromSeq`/`prefixHash` integrity hint in
  // the query. USUALLY a few small lines, but a single turn that Reads a large
  // attachment writes one jsonl line carrying base64 image/document blocks — so
  // the delta can be multi-MB. Shares replace/get's 120 s ceiling: the duration
  // scales with delta size, and capping lower would relocate a large-Read
  // transfer into a timeout (the very failure mode that moved append off the
  // 4 MiB JSON channel). Idempotent on `(fromSeq, prefixHash)`.
  'session.append-transcript': 120_000,
  // `session.replace-transcript` — the rare resync path: the runner streams the
  // WHOLE jsonl as a raw octet-stream REQUEST body (the SDK rewrote earlier
  // bytes). Duration scales with the transcript size, so it shares the 120 s
  // ceiling — capping it lower would relocate a large-transcript transfer into
  // a timeout. Idempotent (whole-file replace).
  'session.replace-transcript': 120_000,
  // `session.get-transcript` — resume read: the host joins the rows and streams
  // the reconstructed jsonl back as a raw octet-stream RESPONSE body (drained to
  // a temp file, same path as `blob.get`). Scales with transcript size; shares
  // the 120 s ceiling.
  'session.get-transcript': 120_000,
  // `session.get-display-history` — cross-runner history reconstruction. One
  // indexed read of the display log plus a host-side filter, and the RESPONSE is
  // bounded by construction (newest-N turns inside a character budget), so this
  // is a small, fast JSON call rather than a transcript-sized stream. It is also
  // strictly best-effort: on timeout the runner starts fresh, exactly as it did
  // before the action existed, so a tight bound costs nothing.
  'session.get-display-history': 15_000,
  // TASK-74 (out-of-git Part D): `skill.propose` — the runner posts a structurally
  // validated skill bundle (manifest + body + ≤512 KiB of extra files) as a small
  // JSON envelope; the host gates + stores it (DB row + blob). Bounded payload, a
  // few indexed writes + a blob put host-side. 30 s covers the optional LLM safety
  // scan the `skills:scan` subscriber may run before the gate classifies.
  'skill.propose': 30_000,
  // `skill.list` / `skill.open`: the runner fetches its turn's skills at startup,
  // while a person waits. Both are a few database reads; `skill.open` also reads
  // up to 512 KiB of files. The runner bounds the whole fetch on top of this and
  // starts without what didn't arrive.
  'skill.list': 5_000,
  'skill.open': 5_000,
  // `proxy.drain-egress-blocks` — the runner drains its session's allowlist-
  // blocked hosts at PostToolUse (empty request, a small string array back).
  // Single in-memory map read host-side. 5 s is generous; this rides the hot
  // tool-loop path, so fail-fast (and skip the note) beats stalling a turn.
  'proxy.drain-egress-blocks': 5_000,
  // TASK-1199: `proxy.drain-allowed-hosts` — the runner drains at the start of
  // each person's turn; fail fast and skip the line. Same shape as the egress
  // drain above (empty request, a small string array back, one in-memory map
  // read host-side).
  'proxy.drain-allowed-hosts': 5_000,
});

/** The closed set of sandbox→host RPC action names. */
export type IpcActionName = keyof typeof IPC_TIMEOUTS_MS;
