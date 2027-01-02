{{/*
Expand the name of the chart.
*/}}
{{- define "ax-next.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Create a default fully qualified app name.
We allow it to be overridden via `fullnameOverride`. Truncated to 63 chars
because some Kubernetes name fields are limited to that length.
*/}}
{{- define "ax-next.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{/*
ax-next.bool — the chart's one boolean gate (TASK-504).

Go templates treat ANY non-empty string as true, so a quoted boolean in a
values file — `enabled: "false"`, or anything arriving through
`helm --set-string` or an env-var-derived templating layer — turns a gate ON
while the operator reading their own values file believes it is off. Several
of this chart's gates are capability boundaries (`/admin/credentials*`, the
Ingress, the TCP credential proxy), so
that failure lands in the OPEN direction: the accident GRANTS reach. That is
CLAUDE.md invariant 5, not a style nit.

`values.schema.json` is the first line of defence — it rejects a quoted
boolean at install time with helm's own error, before anything renders. This
helper is the second: it keeps the RENDER honest wherever the schema is
bypassed (helm 3.14+ `--skip-schema-validation`, or a third-party renderer
that ignores schemas entirely).

Returns the string "true" (truthy in a template `if`) or "" (falsy):
  - a real YAML boolean            → unchanged semantics
  - the string "true" (any case)   → on   — what the operator plainly meant
  - the string "false" (any case)  → off  — the bug this exists to kill
  - any other non-boolean          → off  — see "which way is closed" below
  - nil / absent                   → off

Which way is closed depends on the gate, and "off" is NOT always the safe
answer. For the other 12 gates (the Ingress, `/admin/credentials*`, the TCP
credential proxy, MinIO, …) off withholds reach or keeps a guard on (for
skipKubeVersionCheck, off keeps the 1.29+ check running), so an unrecognised
string failing to off fails CLOSED. For the two ENFORCEMENT
gates, `networkPolicies.enabled` and `ingress.tls`, off is the OPEN posture:
`networkPolicies.enabled=maybe` renders 1 NetworkPolicy instead of 3 and
`ingress.tls=maybe` drops the `tls:` block, where before this helper the same
garbage was truthy and happened to enforce. The helper does not know which
kind of gate it is serving, so it cannot pick per gate; values.schema.json is
the real defence for those two (it rejects every non-boolean at install
time), and this row only matters once the schema has been bypassed.
render.test.ts pins both halves of that ("enforcement gates" block).

Every value passed to this helper needs a boolean default in values.yaml.
render.test.ts derives its gate list from values.yaml, so a gate with no
default would be invisible to the schema-drift and rejection guards; a test
there fails if a template calls this helper on a path values.yaml does not
define as a boolean. Pass the path as `.Values.<path>` inside parentheses,
as every call below does; the test fails on any other shape rather than
skipping it.

Usage: {{- if (include "ax-next.bool" .Values.some.flag) }} … {{- end }}
`not`, `and` and `or` compose with it as usual. `ternary` demands a real
bool, so compare there: (eq (include "ax-next.bool" .Values.x) "true").
*/}}
{{- define "ax-next.bool" -}}
{{- if kindIs "string" . -}}
{{- if eq (lower (trim .)) "true" -}}true{{- end -}}
{{- else if . -}}true{{- end -}}
{{- end -}}

{{/*
Chart name and version label value.
*/}}
{{- define "ax-next.chart" -}}
{{- printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Common labels applied to every resource in the chart.
*/}}
{{- define "ax-next.labels" -}}
helm.sh/chart: {{ include "ax-next.chart" . }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: ax-next
{{- if .Chart.AppVersion }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
{{- end }}
{{- end }}

{{/*
Per-component labels — call with (dict "component" "host" "context" $)
*/}}
{{- define "ax-next.componentLabels" -}}
{{ include "ax-next.labels" .context }}
app.kubernetes.io/name: {{ printf "%s-%s" (include "ax-next.fullname" .context) .component | trunc 63 | trimSuffix "-" }}
app.kubernetes.io/component: {{ .component }}
{{- end }}

{{/*
Per-component selector labels — stable across upgrades.
Call with (dict "component" "host" "context" $).
*/}}
{{- define "ax-next.selectorLabels" -}}
app.kubernetes.io/name: {{ printf "%s-%s" (include "ax-next.fullname" .context) .component | trunc 63 | trimSuffix "-" }}
{{- end }}

{{/*
Namespace — chart-installed resources land in Release.Namespace.
Runner pods land in .Values.namespace.runner (created out-of-band today).
*/}}
{{- define "ax-next.hostNamespace" -}}
{{- .Release.Namespace -}}
{{- end }}

{{- define "ax-next.runnerNamespace" -}}
{{- .Values.namespace.runner | default .Release.Namespace -}}
{{- end }}

{{/*
Container image string for the host/runner pod.
*/}}
{{- define "ax-next.image" -}}
{{- $repo := .Values.image.repository -}}
{{- $tag := .Values.image.tag | default .Chart.AppVersion -}}
{{- printf "%s:%s" $repo $tag -}}
{{- end }}

{{/*
Host-component name. ax-next.fullname truncates to 63 chars; appending
"-host" can push the label past the DNS limit for long release names.
This helper produces the truncated, DNS-safe host name and is the source
of truth for every host-side resource (Service, Deployment, etc).
*/}}
{{- define "ax-next.hostComponentName" -}}
{{- printf "%s-host" (include "ax-next.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
BackendConfig name (TASK-168). <host-component-name>-bc, truncation-safe.

The GKE `BackendConfig` (cloud.google.com/v1) that raises the GCE LB backend
`timeoutSec` so long-lived SSE chat streams don't get cut at the LB's 30s
default. The host Service's `cloud.google.com/backend-config` annotation binds
the LB backend to this object by name, so the two MUST agree — both derive from
this helper.

Reserve the `-bc` suffix BEFORE the 63-char truncation (like
credentialProxyComponentName) so a long release name can't drop the suffix and
collide with the host Service name.
*/}}
{{- define "ax-next.backendConfigName" -}}
{{- $base := include "ax-next.hostComponentName" . | trunc 60 | trimSuffix "-" -}}
{{- printf "%s-bc" $base | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Cluster-internal URL the runner pods use to reach the host's IPC listener
(@ax/ipc-http). Computed from the host Service's name + namespace + port.
@ax/sandbox-k8s reads this via the preset's hostIpcUrl config and stamps
it onto every runner pod's AX_RUNNER_ENDPOINT env var so the runner knows
where to phone home.

NOTE the TRAILING DOT on `svc.cluster.local.` — it makes this an absolute
(fully-qualified) name so the resolver does NOT walk the pod's `search`
domains first. Without it, a 4-dot name under the default `ndots:5` is
treated as relative: every search-domain permutation is queried before the
real name, and on GKE Sandbox (gVisor) those search-miss lookups go over
gVisor's UDP netstack to kube-dns and can take ~1s each (~6s total). That
exceeds the runner's 5s `session.get-config` IPC timeout, so the runner
dies at boot with `session.get-config failed: timeout` — even though the
name itself resolves fine. The trailing dot collapses resolution to a
single fast query. (Harmless everywhere else; absolute names resolve
identically on Autopilot / kind.)
*/}}
{{- define "ax-next.hostIpcUrl" -}}
{{- $port := .Values.host.ipcServicePort | default 80 -}}
{{- printf "http://%s.%s.svc.cluster.local.:%d" (include "ax-next.hostComponentName" .) (include "ax-next.hostNamespace" .) (int $port) -}}
{{- end }}

{{/*
Credential-proxy Service component name (TASK-149). <release>-<chart>-proxy,
truncated to 63 chars. The ClusterIP Service that fronts the proxy's TCP
listener in production-gVisor mode. Selects the HOST pod (the proxy listens
inside the host container).
*/}}
{{- define "ax-next.credentialProxyComponentName" -}}
{{- $base := include "ax-next.fullname" . | trunc 57 | trimSuffix "-" -}}
{{- printf "%s-proxy" $base | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Cluster-internal `tcp://host:port` URL the credential-proxy advertises to
runner pods in TCP mode. Computed from the proxy Service name + namespace +
TCP port. The proxy plugin returns this from proxy:open-session so runner
pods (in another namespace) get a dialable address — the bind address
0.0.0.0:<port> isn't reachable cross-pod. Analogous to ax-next.hostIpcUrl.
Trailing dot on `svc.cluster.local.` for the same reason as ax-next.hostIpcUrl
(absolute name → no ndots search-domain walk; matters on gVisor).
*/}}
{{- define "ax-next.credentialProxyAdvertisedEndpoint" -}}
{{- $port := .Values.credentialProxy.tcp.port | default 8888 -}}
{{- printf "tcp://%s.%s.svc.cluster.local.:%d" (include "ax-next.credentialProxyComponentName" .) (include "ax-next.hostNamespace" .) (int $port) -}}
{{- end }}

{{/*
Same proxy Service URL with an `http://` scheme — what the sandbox plugin
stamps as K8S_PROXY_ENDPOINT (the orchestrator routes HTTPS_PROXY through it).
Trailing dot on `svc.cluster.local.` for the same reason as ax-next.hostIpcUrl
(absolute name → no ndots search-domain walk; matters on gVisor).
*/}}
{{- define "ax-next.credentialProxyServiceUrl" -}}
{{- $port := .Values.credentialProxy.tcp.port | default 8888 -}}
{{- printf "http://%s.%s.svc.cluster.local.:%d" (include "ax-next.credentialProxyComponentName" .) (include "ax-next.hostNamespace" .) (int $port) -}}
{{- end }}

{{/*
Fail-fast guard (TASK-149): the two proxy transports are mutually exclusive.
hostPath (sandbox.proxySocketHostPath) is the kind / single-node Unix-socket
posture; TCP (credentialProxy.tcp.enabled) is the production-gVisor Service
posture. Setting both is a config error — the runner can't key off an
ambiguous transport.
*/}}
{{- define "ax-next.validateSharedPool" -}}
{{- $pool := .Values.sandbox.sharedPool -}}
{{- if (include "ax-next.bool" .Values.sandbox.sharedPool.enabled) -}}
{{- if or (ne .Values.sandbox.backend "agent-sandbox") (ne .Values.sandbox.agentSandboxApiVersion "v1beta1") (ne .Values.sandbox.runtimeClassName "gvisor") -}}
{{- fail "shared pools require v1beta1 Agent Sandbox and gvisor" -}}
{{- end -}}
{{- if not (semverCompare ">=1.36.0-gke.3302001" .Capabilities.KubeVersion.Version) -}}
{{- fail "shared pools require GKE 1.36.0-gke.3302001 or newer for force-shared emptyDir" -}}
{{- end -}}
{{- if or (not .Values.sandbox.filestore.server) (ne .Values.sandbox.filestore.mountPath "/files") (not (include "ax-next.bool" .Values.networkPolicies.enabled)) -}}
{{- fail "shared pools require Filestore at /files and NetworkPolicies" -}}
{{- end -}}
{{- if or (not $pool.clientTlsSecret) (not $pool.serverTlsSecret) (not $pool.serverName) (not (regexMatch "^[a-z][a-z0-9-]{0,29}$" $pool.prefix)) -}}
{{- fail "shared pools require dedicated client/server TLS Secrets, serverName, and a valid prefix" -}}
{{- end -}}
{{- if or (eq $pool.storageNamespace (include "ax-next.hostNamespace" .)) (eq $pool.storageNamespace (include "ax-next.runnerNamespace" .)) -}}
{{- fail "shared storage helpers require a dedicated administrator namespace" -}}
{{- end -}}
{{- if or (lt (int $pool.replicas) 1) (gt (int $pool.replicas) 100) -}}
{{- fail "shared pool replicas must be between 1 and 100" -}}
{{- end -}}
{{- if or (ne $pool.kubeletPodsPath "/var/lib/kubelet/pods") (not (regexMatch "^/var/lib/ax-shared-storage(/[-a-zA-Z0-9_]+)?$" $pool.ledgerPath)) -}}
{{- fail "shared storage host paths must stay within kubelet pods and the private storage ledger" -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "ax-next.validateProxyTransport" -}}
{{- if and .Values.sandbox.proxySocketHostPath (include "ax-next.bool" .Values.credentialProxy.tcp.enabled) -}}
{{- fail "credential-proxy: sandbox.proxySocketHostPath (hostPath) and credentialProxy.tcp.enabled (TCP Service) are mutually exclusive — pick exactly one proxy transport. hostPath is kind/single-node; TCP is the production-gVisor posture (GKE Sandbox bans hostPath)." -}}
{{- end -}}
{{- end -}}

{{/*
Fail-fast guard (TASK-157): dev-services in the runner sandbox require k8s 1.29+.

The dev-services feature (TASK-149..155) renders each declared service (a DB, a
broker) as a NATIVE k8s sidecar — an `initContainer` with `restartPolicy: Always`.
That restartPolicy-on-an-init-container shape is the SidecarContainers feature,
which only went GA (on by default) in Kubernetes 1.29.

On an older kubelet the `restartPolicy: Always` is SILENTLY IGNORED. The service
then runs as a plain, BLOCKING init container: the kubelet waits for it to finish
before starting the runner — but a database never finishes. The pod hangs in
`Init` until `activeDeadlineSeconds` (6h) reaps it, and the session never starts.
No error, no event, just a runner that never comes up. A genuine production
footgun, so we'd rather catch it at `helm install` than at 3am.

So: when an operator declares intent to run dev-services on this cluster
(`sandbox.devServices.enabled=true`), we check the cluster's reported version
and fail the render/install if it can't be confirmed 1.29+.

IMPORTANT — what `.Capabilities.KubeVersion` actually reflects:
  - `helm install` / `helm upgrade` (live cluster): the REAL apiserver version.
    This is where the guard does its job — it blocks a bad install.
  - `helm template` (no cluster): helm's BUILT-IN stub version, NOT your cluster.
    So a bare `helm template` with devServices.enabled can fail on a perfectly
    fine cluster (and vice versa). Pass `--kube-version <your-cluster-version>`
    to template the way the cluster will see it.

Escape hatch: `sandbox.devServices.skipKubeVersionCheck=true` bypasses the gate
for operators who've confirmed 1.29+ out of band (or who run a vendor distro
whose reported version doesn't sort cleanly under semver). Use it deliberately —
it turns a hard stop back into the silent-hang footgun above.

The `-0` suffix on the constraint makes pre-release versions (e.g. a `1.29.0-rc.1`
kubelet) satisfy `>=1.29.0`; without it semver excludes pre-releases.

Invoked from host/deployment.yaml, which always renders.
*/}}
{{- define "ax-next.validateDevServicesKubeVersion" -}}
{{- if (include "ax-next.bool" .Values.sandbox.devServices.enabled) -}}
{{- if not (include "ax-next.bool" .Values.sandbox.devServices.skipKubeVersionCheck) -}}
{{- if not (semverCompare ">=1.29.0-0" .Capabilities.KubeVersion.Version) -}}
{{- fail (printf "sandbox.devServices.enabled=true requires Kubernetes 1.29+ (SidecarContainers GA), but this cluster reports %s. On older kubelets the service sidecar's `restartPolicy: Always` is ignored, so the service runs as a BLOCKING init container and the runner pod hangs in Init until the 6h deadline reaps it — silently. Upgrade the cluster to 1.29+, or (if you've confirmed 1.29+ another way) set sandbox.devServices.skipKubeVersionCheck=true. NOTE: `helm template` reports helm's built-in stub version, not your cluster — pass --kube-version <your-cluster-version> to template as the cluster sees it." .Capabilities.KubeVersion.Version) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
ax-next.validateTurnCap — the GCE load balancer cuts a streamed response at
ingress.backendConfig.timeoutSec, so a turn allowed to run longer than that
would be cut mid-answer. Fail the render when backend config is on and
timeoutSec is not above chat.maxTurnMinutes * 60.

Invoked from host/deployment.yaml, which always renders.
*/}}
{{- define "ax-next.validateTurnCap" -}}
{{- if (include "ax-next.bool" .Values.ingress.backendConfig.enabled) -}}
{{- $cap := mul (int .Values.chat.maxTurnMinutes) 60 -}}
{{- if le (int .Values.ingress.backendConfig.timeoutSec) $cap -}}
{{- fail (printf "ingress.backendConfig.timeoutSec (%v) must be above chat.maxTurnMinutes * 60 (%d): the load balancer would cut a long turn mid-answer. Raise timeoutSec (for a 120-minute cap, 7500 works) or lower chat.maxTurnMinutes." .Values.ingress.backendConfig.timeoutSec $cap) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "ax-next.memoryFactsRoot" -}}
/var/lib/ax-next/memory-facts
{{- end -}}
{{- define "ax-next.memoryExportsRoot" -}}
/var/lib/ax-next/memory-exports
{{- end -}}
{{/* "true" when host.preset=memory AND memory.exports is configured — the
     only case that stamps AX_MEMORY_EXPORT_* and the host NFS export mount.
     validatePreset has already rejected the one-of-two case. */}}
{{- define "ax-next.memoryExportsEnabled" -}}
{{- $mem := .Values.memory | default dict -}}
{{- if and (eq (.Values.host.preset | default "memory") "memory") (dig "exports" "server" "" $mem) (dig "exports" "exportPath" "" $mem) -}}
true
{{- end -}}
{{- end -}}

{{- define "ax-next.validatePreset" -}}
{{- if hasKey .Values.host "preset" -}}
{{- if not (kindIs "string" .Values.host.preset) -}}
{{- fail "host.preset must be a string, \"memory\"" -}}
{{- end -}}
{{- if eq .Values.host.preset "k8s" -}}
{{- fail "host.preset=k8s (the legacy Strata memory) was removed in TASK-608. Use host.preset: memory (the default) and follow deploy/README.md \"Switching an existing deployment to facts memory\" to reset the old memory." -}}
{{- end -}}
{{- if ne .Values.host.preset "memory" -}}
{{- fail "host.preset must be \"memory\"" -}}
{{- end -}}
{{- end -}}
{{- $preset := .Values.host.preset | default "memory" -}}
{{- if eq $preset "memory" -}}
{{- $mem := .Values.memory | default dict -}}
{{/* memory.exports is OPTIONAL (TASK-576): both empty is a supported install
     (runners get no /memory mount; recall and the Memory tab still work).
     Exactly one set is a half-configured export and fails. */}}
{{- $hasServer := ne (dig "exports" "server" "" $mem) "" -}}
{{- $hasPath := ne (dig "exports" "exportPath" "" $mem) "" -}}
{{- if ne $hasServer $hasPath -}}
{{- fail "memory.exports.server and memory.exports.exportPath must be set together (both-or-neither). Set both to give runners a read-only /memory mount, or leave both empty to run facts memory without it." -}}
{{- end -}}
{{- $sandboxFs := .Values.sandbox | default dict -}}
{{- $fsServer := dig "filestore" "server" "" $sandboxFs -}}
{{- $fsExportPath := dig "filestore" "exportPath" "" $sandboxFs -}}
{{- $memExportPath := dig "exports" "exportPath" "" $mem -}}
{{- $memServer := dig "exports" "server" "" $mem -}}
{{/* Checked symmetrically: whichever of memory.exports / sandbox.filestore was
     configured last, the same (server, exportPath) pair on both is the same
     overlap and fails the same way. Only applies when memory.exports is set:
     the $memServer/$memExportPath guards below make it a no-op otherwise. */}}
{{- if and $fsServer $memServer $fsExportPath $memExportPath (eq $fsServer $memServer) (eq $fsExportPath $memExportPath) -}}
{{- fail "memory.exports and sandbox.filestore point at the same NFS export (server+exportPath) — memory and the sandbox filestore need separate exports." -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
ax-next.validateHostReplicas — fail-fast guard for the single-replica chat
constraint (ARCH-1).

The web chat surface is single-replica-only: @ax/channel-web streams SSE over
an IN-PROCESS per-reqId chunk ring buffer (packages/channel-web/src/server/
chunk-buffer.ts), and the chat:stream-chunk fan-in is replica-local. With
replicas > 1, an SSE reconnect can land on a replica that never buffered the
turn, and the live chunk subscriber on a different replica never fires — chat
silently breaks. The host PVC (blob.backend=fs) is also RWO and the
Deployment strategy is Recreate, so multi-replica isn't supported at the
storage tier either.

The chat stream is not the only replica-local state this guard protects. Lifting
it also needs, at minimum (each is in-process today and says so at its site):
  - @ax/chat-orchestrator's warm-session map and its `respawnSessions` /
    augment-generation maps. A Rules save fires
    `system-prompt:augment-changed` in-process only on the replica that
    handled it (@ax/memory rules.ts), so a session warm on another replica
    would keep its stale Rules (TASK-617).
  - @ax/memory's per-user "extraction paused" status (`memory:status`).
  - @ax/memory's record of what the agent asked about before a forgotten
    memory comes back (ask-first.ts): an answer that reaches a replica that
    never asked is no answer, and the agent asks again.
  - @ax/memory's daily erase of forgotten memories (erase.ts), and the key that
    it or "Forget all of" makes for an agent (forgotten-notes.ts `makeKey`):
    two replicas could each make a key, and the notes and held names made with
    the one that was not kept would match nothing. Two sweeps at once can also take
    back each other's note and leave a row gone without one.
  - @ax/memory's page sorting (pages-worker.ts): one pass per agent and per
    person, and the calls a person has left today, are kept in the process,
    so two replicas could sort the same agent twice.
  - @ax/memory's per-conversation recall-receipt write chain (TASK-628,
    recall-receipts.ts): two replicas could each append a receipt to the
    same conversation and one would be lost.
  - @ax/ipc-core's per-session record of `blob.put` shas
    (handlers/session-blob-puts.ts, TASK-1010): `artifact.publish` landing on
    another replica than its `blob.put` would be refused as not-found.
  - @ax/attachments' artifact view-token key (artifacts/content-origin.ts):
    32 random bytes made at start and held only in memory, so a token minted
    on one replica is refused by the content origin on another.
  - @ax/channel-slack's event-id dedupe set (events.ts): Slack retries an
    event against whichever replica answers, and one that never saw the
    first delivery would run the turn a second time. Also its
    per-conversation turn queue and active-turn registry (turn-queue.ts,
    turn-registry.ts): two replicas could each run a turn in one Slack
    thread at once, and a turn's chat events must reach the replica that
    started it.
  - @ax/apps-bridge's rate limits and in-flight call counts (limits.ts,
    when appsBridge.enabled): each replica would keep its own sliding
    windows and in-flight caps, so an apps platform spread across N replicas
    would get N times the per-platform and per-app budgets.

So we refuse to render a multi-replica host until a distributed stream broker
(and a multi-replica blob backend, s3) lands. Better to fail the `helm
template` than to ship a valid-looking Deployment that drops chat streams.

Invoked from host/deployment.yaml, which always renders.
*/}}
{{/*
ax-next.validateContentOrigin — the artifact content origin (agent artifacts,
spec §6.5) must be a different site from the app.

Agent-made HTML runs its own scripts on the content origin. If that origin
shared a host with the app (or sat under it, or above it), the page could see
or set the app's cookies. So:

  - contentOrigin.publicOrigin is required; an empty value fails the render.
  - its hostname may not equal ingress.host, sit under it, or sit above it.
    (A sibling under the same registrable domain needs the public suffix list
    to catch; values.yaml and deploy/GKE.md say to use a separate domain.)
  - contentOrigin.frameAncestors is required: the host refuses to boot
    without one, so we say so here instead of crash-looping the pod.
  - with the Ingress on (ingress.enabled + ingress.host), publicOrigin must
    be https (an http frame inside the https app is blocked as mixed
    content), and some frameAncestors entry must be the app itself
    (hostname == ingress.host), or the app could never show the pages.

The schema already refused anything that is not a bare http(s) origin. The
host repeats these checks at boot against frameAncestors (content-origin.ts).

Invoked from host/deployment.yaml, which always renders.
*/}}
{{- define "ax-next.validateContentOrigin" -}}
{{- $co := .Values.contentOrigin | default dict -}}
{{- $hint := "set contentOrigin.publicOrigin=https://<a domain that is not ingress.host>" -}}
{{- $origin := toString ($co.publicOrigin | default "") -}}
{{- if not $origin -}}
{{- fail (printf "contentOrigin.publicOrigin is empty. Agent-made pages are shown from a second site, which must be a different domain from the app, never a subdomain of it: %s (see 'The content domain' in deploy/README.md; on GKE, deploy/GKE.md Step 5d)." $hint) -}}
{{- end -}}
{{- $contentHost := lower (urlParse $origin).hostname -}}
{{- if not $contentHost -}}
{{- fail (printf "contentOrigin.publicOrigin (%s) has no hostname: %s" $origin $hint) -}}
{{- end -}}
{{- $appHost := lower (toString (.Values.ingress.host | default "")) -}}
{{- if $appHost -}}
{{- if or (eq $contentHost $appHost) (hasSuffix (printf ".%s" $appHost) $contentHost) (hasSuffix (printf ".%s" $contentHost) $appHost) -}}
{{- fail (printf "contentOrigin.publicOrigin's host (%s) is ingress.host (%s) or one sits under the other, so agent-made pages would share the app's cookies: %s" $contentHost $appHost $hint) -}}
{{- end -}}
{{- end -}}
{{- if not $co.frameAncestors -}}
{{- fail "contentOrigin.frameAncestors is empty: the host will not boot without the app origins allowed to show artifact pages. Set it to the app's origin, for example --set contentOrigin.frameAncestors={https://<ingress.host>}." -}}
{{- end -}}
{{- if and (include "ax-next.bool" .Values.ingress.enabled) $appHost -}}
{{- if ne (lower (urlParse $origin).scheme) "https" -}}
{{- fail (printf "contentOrigin.publicOrigin (%s) must be https when the Ingress is on: the app is served over https, and a browser blocks an http frame inside it (mixed content). %s" $origin $hint) -}}
{{- end -}}
{{- $appFramed := false -}}
{{- range $co.frameAncestors -}}
{{- if eq (lower (urlParse (toString .)).hostname) $appHost -}}
{{- $appFramed = true -}}
{{- end -}}
{{- end -}}
{{- if not $appFramed -}}
{{- fail (printf "contentOrigin.frameAncestors (%s) does not include the app's own origin, so the app could not show artifact pages. Add it: --set contentOrigin.frameAncestors={https://%s}" (join "," $co.frameAncestors) $appHost) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
ax-next.validateAppsBridge — the apps connector bridge (@ax/apps-bridge), when
switched on, needs every one of its identity values.

The host reads AX_APPS_BRIDGE_PLATFORM_ID as the bridge's on switch and then
refuses to boot while any caller or viewer value is blank, so a half-filled
appsBridge block would crash-loop the pod. We fail the render instead and
name the --set to use. Blank means empty or only whitespace, as the host
trims each value. --set-string, because a numeric subject (a workload
identity's unique id) would otherwise arrive as a number.

Read through `dig`: a value removed with --set key=null reads as blank, not as
a nil-pointer error. The schema already refused a platform id outside its
grammar, a max age outside 30-3600 and a malformed allowFrom peer; the host
checks the rest (https JWKS URLs, lengths) again at boot.

Two network footguns fail the render too, because the bridge port's only
gate inside the cluster is the NetworkPolicy rule built from allowFrom:
  - networkPolicies.enabled off: no policy renders, so anything in the
    cluster can reach the bridge port.
  - an allowFrom peer with an empty namespaceSelector or podSelector (`{}`,
    or one whose matchLabels and matchExpressions are both empty): that
    selector matches every namespace, or every pod in the host's namespace.
    Name the namespace (namespaceSelector alone admits all its pods) and the
    pods instead.

Invoked from host/deployment.yaml, which always renders.
*/}}
{{- define "ax-next.validateAppsBridge" -}}
{{- if (include "ax-next.bool" .Values.appsBridge.enabled) -}}
{{- $ab := .Values.appsBridge -}}
{{- $keys := list "platformId" "caller.issuer" "caller.jwksUrl" "caller.audience" "caller.subject" "viewer.issuer" "viewer.jwksUrl" "viewer.audience" -}}
{{- range $key := $keys -}}
{{- $path := splitList "." $key -}}
{{- $value := "" -}}
{{- if eq (len $path) 1 -}}
{{- $value = dig (index $path 0) "" $ab -}}
{{- else -}}
{{- $value = dig (index $path 0) (index $path 1) "" $ab -}}
{{- end -}}
{{- if not (trim (toString $value)) -}}
{{- fail (printf "appsBridge.enabled is true but appsBridge.%s is empty. The apps connector bridge needs platformId, caller.issuer, caller.jwksUrl, caller.audience, caller.subject, viewer.issuer, viewer.jwksUrl and viewer.audience: --set-string appsBridge.%s=<value> (see 'Apps connector bridge (optional)' in deploy/GKE.md), or turn it off with --set appsBridge.enabled=false." $key $key) -}}
{{- end -}}
{{- end -}}
{{- if not (include "ax-next.bool" .Values.networkPolicies.enabled) -}}
{{- fail "appsBridge.enabled is true but networkPolicies.enabled is false. The bridge port's only gate inside the cluster is the NetworkPolicy rule built from appsBridge.allowFrom; with no policies anything in the cluster can reach it. Turn networkPolicies.enabled back on, or turn the bridge off with --set appsBridge.enabled=false." -}}
{{- end -}}
{{- range $i, $peer := ($ab.allowFrom | default list) -}}
{{- range $sel := list "namespaceSelector" "podSelector" -}}
{{- if and (kindIs "map" $peer) (hasKey $peer $sel) -}}
{{- $s := index $peer $sel | default dict -}}
{{- if not (kindIs "map" $s) -}}{{- $s = dict -}}{{- end -}}
{{- if and (empty (get $s "matchLabels")) (empty (get $s "matchExpressions")) -}}
{{- fail (printf "appsBridge.allowFrom[%d].%s is empty, which matches %s. Name the namespace with matchLabels (a namespaceSelector on its own admits every pod in it) and the pods, so only the apps platform reaches the bridge port." $i $sel (ternary "every namespace in the cluster" "every pod in the host's namespace" (eq $sel "namespaceSelector"))) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{- define "ax-next.validateHostReplicas" -}}
{{- $replicas := .Values.replicas | default 1 | int -}}
{{- if gt $replicas 1 -}}
{{- fail (printf "replicas must be 1: the web chat surface is single-replica-only (in-process SSE chunk buffer, and the artifact view-token key is made per process); got %d. Multi-replica chat needs a distributed stream broker — pin replicas to 1 until that ships." $replicas) -}}
{{- end -}}
{{- end -}}

{{/*
Auth providers are DB-driven via @ax/auth-better (Phase 3 onboarding).
Provider rows live in the `auth_providers` table managed by
/admin/auth/providers/* CRUD; nothing in the chart's env stamping speaks
about google / dev-bootstrap / OIDC anymore. The first-run flow is:
operator sets onboarding.bootstrapToken (or scrapes one from stdout),
walks /setup/*, and adds providers from the admin UI.

The previous helpers — `ax-next.devBootstrapEnabled` and
`ax-next.googleAuthEnabled` — gated env stamping for the previous auth
plugin and are gone.
*/}}

{{/*
MinIO component name (out-of-git design Part A — dev/test blob backend).
<release>-<chart>-minio, truncated to 63 chars (DNS label limit). Source of
truth for the MinIO Deployment, Service, and Secret. Only rendered when
minio.enabled=true (the kind-dev path).
*/}}
{{- define "ax-next.minioComponentName" -}}
{{- printf "%s-minio" (include "ax-next.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
MinIO image (out-of-git design Part A). Separate pin from the host/runner
image — MinIO is its own upstream. Only used in the dev/test path.
*/}}
{{- define "ax-next.minioImage" -}}
{{- printf "%s:%s" .Values.minio.image.repository .Values.minio.image.tag -}}
{{- end -}}

{{/*
Cluster-internal S3 endpoint URL the host's @ax/blob-store-s3 plugin uses to
reach the in-cluster MinIO. http://<svc>.<ns>.svc.cluster.local:<port>.
Mirrors hostIpcUrl's fully-qualified shape so a future cluster-DNS
suffix change moves them in lockstep. Stamped onto AX_BLOB_S3_ENDPOINT when
the blob backend is s3 AND minio.enabled (the kind-dev path); prod GCS sets
blob.s3.endpoint explicitly instead.
*/}}
{{- define "ax-next.minioEndpointUrl" -}}
{{- printf "http://%s.%s.svc.cluster.local:%d" (include "ax-next.minioComponentName" .) (include "ax-next.hostNamespace" .) (int .Values.minio.service.port) -}}
{{- end -}}

{{/*
Name of the Secret holding the MinIO root (and host-side access) credentials.
<release>-<chart>-minio-auth. DEV / kind only — these are the MinIO root user
+ password, used by both the MinIO server and the host's blob-store-s3 client.
Never committed: the values default is empty and the chart generates a random
password (lookup-stable) when minio.enabled and the operator didn't supply one.
*/}}
{{- define "ax-next.minioAuthSecretName" -}}
{{- printf "%s-minio-auth" (include "ax-next.fullname" .) | trunc 63 | trimSuffix "-" -}}
{{- end -}}

{{/*
Validate blob.backend wiring (out-of-git design Part A). Fails fast at template
time on misconfigurations the operator can't recover from at runtime:
  - blob.backend=s3 with neither an explicit blob.s3.endpoint NOR minio.enabled
    → the host pod boots with no endpoint and no in-cluster MinIO to fall back
    to; the SDK would try AWS's real endpoint, which is never what a self-host /
    kind / GCS deploy wants.
  - blob.backend=s3 with an empty blob.s3.bucket AND minio.enabled=false → the
    preset's loader throws `AX_BLOB_S3_BUCKET is required` at boot.
  - blob.backend=fs with an empty blob.fs.root (TASK-992). The root is pinned
    in values.yaml and the preset no longer derives one, so empty is never
    right. It almost always means `helm upgrade --reuse-values` carried a
    pre-TASK-992 release's `root: ""` forward (it renders with the OLD
    release's values, not this chart's defaults). The message prints
    `<workspace.mountPath>/blobs`, the path the preset used to derive, so
    pinning it moves nothing.
  - blob.backend=fs with a root that is not under workspace.mountPath. The
    host mounts the `<release>-workspace` PVC there whenever blob.backend=fs
    (TASK-996), and has no other volume a blob root could live on, so such a
    root is the container's scratch disk: existing blobs vanish from view and
    new ones are lost on restart. This is the hazard the pin itself creates:
    an install with a custom workspace.mountPath that upgrades with `-f`
    values picks up the pinned default, which is off its PVC.
`workspace.backend` and `gitServer.*` are retired (TASK-996). A release
upgraded with --reuse-values may still carry them; nothing reads them.
Belt-and-suspenders for the values schema (helm has no native enum-with-prereqs
validator). Invoked from host/deployment.yaml, which always renders.
*/}}
{{- define "ax-next.validateBlobBackend" -}}
{{- if eq .Values.blob.backend "s3" -}}
{{- if and (not .Values.blob.s3.endpoint) (not (include "ax-next.bool" .Values.minio.enabled)) -}}
{{- fail "blob.backend=s3 requires either blob.s3.endpoint (e.g. https://storage.googleapis.com for GCS) or minio.enabled=true (in-cluster dev MinIO)" -}}
{{- end -}}
{{- if and (not .Values.blob.s3.bucket) (not (include "ax-next.bool" .Values.minio.enabled)) -}}
{{- fail "blob.backend=s3 requires blob.s3.bucket to be set" -}}
{{- end -}}
{{- else if eq .Values.blob.backend "fs" -}}
{{- $mp := .Values.workspace.mountPath | default "/var/lib/ax-next/workspaces" -}}
{{- $root := dig "fs" "root" "" .Values.blob -}}
{{- if not $root -}}
{{- fail (printf "blob.fs.root is empty. Blobs (attachments, artifacts, skill files) live on the host disk at blob.fs.root, and the chart no longer works that out from workspace.mountPath. This deployment's existing blobs are at %s/blobs: pass --set blob.fs.root=%s/blobs once (--reuse-values keeps it after that). An empty value usually means helm upgrade --reuse-values carried it forward from an older chart." $mp $mp) -}}
{{- end -}}
{{- if or (not (hasPrefix (printf "%s/" (trimSuffix "/" $mp)) $root)) (regexMatch "(^|/)\\.\\.(/|$)" $root) -}}
{{- fail (printf "blob.fs.root (%s) is not on the host's workspace volume (mounted at %s), so blobs would land on the container's scratch disk and vanish on restart. Set blob.fs.root to a path under %s; this deployment's existing blobs are at %s/blobs." $root $mp $mp $mp) -}}
{{- end -}}
{{- end -}}
{{- end -}}

{{/*
ax-next.validateFilestore — every agent's durable home is required (TASK-992).

Each agent's `/files` directory is a per-agent `subPath` of the NFS export in
sandbox.filestore (a Filestore share on GKE, the dev NFS server on kind). It is
the agent's only durable copy of its files, so there is no "off" setting: a
render without a server or an export path fails here, at template time, instead
of booting a host that cannot open a session. The k8s preset's env loader
refuses to start without AX_FILESTORE_SERVER, and both sandbox providers refuse
an owned session without a /files mount; this is the same rule, caught first.

Read through `dig`: `helm upgrade --reuse-values` renders with the OLD
release's values, so an empty or missing server / exportPath there gets this
message rather than a nil-pointer error. (The `sandbox.filestore` map itself
has been in values.yaml since TASK-163; a release with no map at all would
trip a NetworkPolicy template's direct read first.)

Invoked from host/deployment.yaml, which always renders.
*/}}
{{- define "ax-next.validateFilestore" -}}
{{- $sandbox := .Values.sandbox | default dict -}}
{{- if not (dig "filestore" "server" "" $sandbox) -}}
{{- fail "sandbox.filestore.server is empty. Every agent's home directory (/files) lives on an NFS export, and the chart will not render without one. On GKE, create a Filestore instance and set sandbox.filestore.server to its IP (deploy/GKE.md, \"Provision the user-files Filestore\"). On kind, run make dev-kind-memory-nfs; kind-dev-values.yaml already points at it." -}}
{{- end -}}
{{- if not (dig "filestore" "exportPath" "" $sandbox) -}}
{{- fail "sandbox.filestore.exportPath is empty. Set it to the Filestore share name with a leading slash, for example /vol1." -}}
{{- end -}}
{{- end -}}

{{/*
ax-next.validateAllowedModels — fail the render on a config.models.default
entry that isn't a `provider/model-id` ref.

@ax/agents' resolveAllowedModels throws PluginError at plugin init on a bare
id (design §6 removed the implicit "no slash means anthropic" fallback), so
without this the operator gets a clean `helm upgrade` followed by a host pod
that crash-loops — the failure surfaces far from its cause. Regex mirrors
parseModelRef (packages/core/src/model-ref.ts): no whitespace, at least one
character before the FIRST slash and at least one after it. Later slashes are
part of the model id, so `openrouter/x-ai/grok-4.6` is valid.

Invoked from host/deployment.yaml, which always renders.
*/}}
{{- define "ax-next.validateAllowedModels" -}}
{{- $models := ((.Values.config).models).default -}}
{{- if $models -}}
{{- if not (kindIs "slice" $models) -}}
{{- fail (printf "config.models.default must be a LIST of 'provider/model-id' refs, e.g. {anthropic/claude-sonnet-4-6} (got: %v)" $models) -}}
{{- end -}}
{{- range $model := $models -}}
{{- if not (regexMatch `^[^\s/]+/[^\s]+$` $model) -}}
{{- fail (printf "config.models.default entry %s is not a 'provider/model-id' ref (e.g. anthropic/claude-sonnet-4-6); @ax/agents refuses to boot on it" $model) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- end -}}
