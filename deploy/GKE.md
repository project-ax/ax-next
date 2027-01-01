# Deploying ax-next to GKE Autopilot

## Optional Agent Sandbox lifecycle backend

AX can use the GKE Agent Sandbox controller to own runner lifecycle instead of
creating bare Pods. The default remains `sandbox.backend=pod`. Apply
[`gke-agent-sandbox-values.yaml`](charts/ax-next/gke-agent-sandbox-values.yaml)
after `gke-values.yaml` to select the controller backend on a staging deployment.

Before selecting it:

1. [Enable Agent Sandbox](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/how-install-agent-sandbox)
   on the intended cluster and provision its gVisor nodes. The managed add-on
   currently requires GKE `1.36.3-gke.1767000` or later for `v1beta1`.
   This overlay does not install or upgrade
   the controller. For a self-managed controller, pin its release and image digests.
2. Confirm the served API version:
   `kubectl get crd sandboxes.agents.x-k8s.io -o jsonpath='{.spec.versions[?(@.served==true)].name}'`.
   The overlay uses `v1beta1`; the upstream `v0.4.6` controller serves `v1alpha1`,
   so set `sandbox.agentSandboxApiVersion=v1alpha1` for that release.
3. Confirm the runner nodes have `sandbox.gke.io/runtime=gvisor` and admit the
   matching `NoSchedule` toleration. Keep the TCP credential proxy and the
   chart's NetworkPolicies enabled. Helm rejects an unsafe combination; host
   startup checks that its service account can list the configured Sandbox API.

Use the existing image, credentials, storage, namespace and release arguments
from the install procedure below, with this additional values file last:

```bash
-f deploy/charts/ax-next/gke-agent-sandbox-values.yaml
```

This stage creates one fresh `Sandbox` per AX session. The same runner image,
session token, installed skills, service sidecars and mounts are supplied at
creation. Writable user-file ownership is prepared by a short-lived, fixed
`chown` pod before the non-root Sandbox starts; the preparation pod has only
`CAP_CHOWN`, the agent's own mount, and no session credentials. Read-only memory
mounts need no ownership preparation. File reads and agent-deletion cleanup
continue using their existing host-managed pods.

The runner connects out to AX IPC and the credential proxy. There is no Sandbox
Router, inbound Service, template, claim or warm pool. Direct Sandbox resources
use AX's existing network fence; do not add a policy permitting general internet
egress. NetworkPolicy allowances combine, so a permissive policy would open a
route around the credential proxy.

The resource and Pod each have a lifetime cap. Cancellation revokes the AX
token before deleting the parent Sandbox with foreground garbage collection and
a UID precondition. A missing or replaced backing Pod ends the AX session;
the host does not adopt a replacement as a continuation. Restarting the host
requires deleting Sandbox resources **before** deleting runner Pods; see
[the restart procedure](README.md#restarting-the-host-pod-delete-the-runner-pods-first).

Before promotion, walk both runners on GKE: chat plus a tool call, warm reuse
between turns, cancellation, Pod death, host restart, durable file writes,
read-only memory, service sidecars, and attempts to access another agent's files
or bypass the proxy. Measure first useful output, including workspace hydration.
Warm pools and process snapshots remain separate work: pooling needs an
authenticated session bootstrap, and snapshots must not restore stale tokens.

Validation for this stage: the package canary exercises both runner selections,
session revocation, rollback, replacement detection, mount preparation,
read-only memory and sidecar rendering with mocked cluster APIs. An isolated
kind cluster with upstream controller `v0.4.6` also passed real hook launch,
foreground parent/child deletion, and backing-Pod recreation detection. That
local lifecycle probe used a fixture process and a `gvisor` RuntimeClass backed
by `runc`; it does not establish gVisor isolation, GKE admission compatibility,
network enforcement, real model turns or startup performance. The GKE walk above
is still required before switching the production backend.

An isolated probe on GKE `1.36.4-gke.1247000` also passed managed `v1beta1`
admission, real gVisor execution (`4.19.0-gvisor`), UID 1000 execution without
a service-account token, cancellation with token revocation and parent/child
cleanup, and session termination after backing-Pod deletion. The first admission
attempt caught missing resource limits on `sdk-scaffold`; CPU and memory bounds
now cover that init container, with a regression test. The fixture became ready
in 4.4 s and 3.3 s on an existing node; these are fixture timings, not chat latency.
A temporary deny-all NetworkPolicy blocked an outbound TCP connection. The probe
used no production session credentials or persistent mounts, and its namespace
was removed. It did not test real model turns, AX proxy allowances, Filestore,
read-only memory, service sidecars, cross-agent isolation or host restart.

## Existing deployment procedure

This is the real-cluster companion to [`MANUAL-ACCEPTANCE.md`](MANUAL-ACCEPTANCE.md)
(which covers kind). It walks a first production-shaped deploy onto a **GKE
Autopilot** cluster, with the security posture the design actually targets:
gVisor-sandboxed runner pods, enforced NetworkPolicies, a TCP credential-proxy,
Cloud SQL for the database, and a Google-managed HTTPS certificate.

It pairs with the overlay at
[`charts/ax-next/gke-values.yaml`](charts/ax-next/gke-values.yaml). Anything
marked `# >>> EDIT` there (and every `<PLACEHOLDER>` below) is yours to fill in.

We're a nervous crab, so two things up front, honestly:

- **Some of this is wired but unwalked.** The TCP credential-proxy posture and
  the GCE-ingress path are unit-tested and templated, but nobody has run the
  whole chain end-to-end on a live gVisor cluster yet. If something here is going
  to surprise us, it's most likely one of those two. The
  [Troubleshooting](#troubleshooting) section names the failure modes we expect.
- **This is the lean-but-real path, not the fully-hardened one.** It gets you a
  working, HTTPS-fronted, sandboxed deployment. The things we deliberately left
  for a second pass (Workload Identity, GCS object storage, multi-replica,
  host-pod hardening, automated image CI) are listed under
  [What this does NOT cover](#what-this-does-not-cover). None of them block first
  light; all of them matter before you trust real users to it.

> **Seeing "the agent stopped unexpectedly" on the first chat after an idle
> spell?** That's Autopilot cold-start, not a bug in your install — there's no
> warm gVisor node, Autopilot takes longer than the runner's 60 s readiness
> budget to provision one, and the session gives up. The durable fix is a
> **Standard cluster with one always-on gVisor node**:
> [Migrating to a Standard cluster](#migrating-to-a-standard-cluster-with-a-warm-node-pool-fixing-runner-cold-start).

---

## Why Autopilot changes things (the short version)

Autopilot is opinionated, and that opinion intersects almost every choice here.
The good news is most of it works *in our favour*:

| Autopilot behaviour | What it means for us |
|---|---|
| Schedules `runtimeClassName: gvisor` pods automatically | No GKE Sandbox node pool to create or manage. Just ask for gvisor and Autopilot places it. (Needs GKE ≥ 1.27.4-gke.800 — any current Autopilot.) |
| `hostPath` is banned | We can't use the kind socket posture. The credential-proxy runs in **TCP mode** (a ClusterIP Service) instead. The overlay already sets this. |
| Runs Dataplane V2 (Cilium) | NetworkPolicies **actually enforce**. We leave them ON. The host egress policy already permits 5432/443/DNS, so Cloud SQL + Anthropic + DNS work unchanged. |
| Always VPC-native | GCE Ingress wires a NEG straight to the ClusterIP Service — no NodePort needed. Also a prerequisite for Cloud SQL private IP. |
| Adjusts resource requests to floors + a 1:1–1:6.5 CPU:mem ratio | We pin host requests == limits so nothing gets silently resized. Runner pods use the plugin's defaults and **will be rounded up** (≥ 0.25 vCPU / 0.5 GiB billed per session pod). |
| `HttpLoadBalancing` add-on can't be disabled | The managed Ingress controller is always there — exactly what we want. |

---

## Prerequisites

- An existing **GKE Autopilot** cluster. You'll point `kubectl` at it in Step 0
  below — don't assume your current context already is it. A local kind/minikube
  context is a classic mix-up, and every `kubectl` step here would then silently
  target the wrong cluster.
- `gcloud`, `kubectl`, `helm` 3.x, and `docker` with `buildx`.
- A **domain name** you control (for the managed certificate + DNS).
- Project IAM enough to create: Cloud SQL instances, Artifact Registry repos,
  global addresses, and (one-time) a VPC peering for private services access.
- The repo checked out locally (you build the image from it).

Set these once and reuse them throughout:

```bash
export PROJECT_ID=<your-project>
export REGION=us-central1            # your cluster's region
export VPC=default                   # the cluster's VPC network name
export DOMAIN=ax.example.com         # the hostname you'll serve on
export TAG=v0.0.1                    # an immutable image tag (NOT :latest)
export IMAGE=$REGION-docker.pkg.dev/$PROJECT_ID/ax-next/agent
```

---

## Step 0 — Point kubectl at the GKE cluster

Every `kubectl` step below targets your **current context** — so make it the GKE
cluster first. If you've been running ax-next on kind, your context is almost
certainly still pointed there, and the namespace/secret/install steps would land
on the wrong cluster.

```bash
gcloud container clusters get-credentials <cluster-name> --region $REGION --project $PROJECT_ID
kubectl config current-context   # sanity-check: should name your GKE cluster
```

---

## Step 1 — Cloud SQL (Postgres, private IP)

### 1a. One-time: private services access for your VPC

Private IP requires a peering range so Cloud SQL can attach to your VPC. Skip if
your VPC already has one.

```bash
gcloud compute addresses create google-managed-services-$VPC \
  --global --purpose=VPC_PEERING --prefix-length=16 --network=$VPC \
  --project=$PROJECT_ID

gcloud services vpc-peerings connect \
  --service=servicenetworking.googleapis.com \
  --ranges=google-managed-services-$VPC --network=$VPC \
  --project=$PROJECT_ID
```

### 1b. Create the instance, database, and user

```bash
export DB_PASSWORD=$(openssl rand -base64 24)   # SAVE THIS (goes in a Secret below)

# --edition=ENTERPRISE is REQUIRED to use a custom tier (db-custom-*). Without it,
# a project that defaults new instances to ENTERPRISE_PLUS rejects the custom tier
# ("Invalid Tier db-custom-2-7680 for ENTERPRISE_PLUS Edition"). Enterprise Plus
# only takes predefined db-perf-optimized-N-* machines. --storage-auto-increase
# (GA) grows the disk before it fills, so you never run out. To CAP that growth,
# --storage-auto-increase-limit=N is beta-only on create — add it later via
# `gcloud beta sql instances patch ax-next-db --storage-auto-increase-limit=N`
# or the Console. Storage only ever grows; it can't shrink in place.
#
# The last three flags are the database's side of "Backups and disaster recovery"
# below: a daily automated backup (on by default; we pin the time to 09:00 UTC and
# keep 14 of them instead of the default 7) plus point-in-time recovery, which
# is OFF unless you ask for it. Deletion protection is turned on later, by
# `deploy/gke/backups.sh enable`, so the delete-and-retry advice in
# Troubleshooting still works while you are building this.
gcloud sql instances create ax-next-db \
  --project=$PROJECT_ID --region=$REGION \
  --database-version=POSTGRES_17 \
  --edition=ENTERPRISE --tier=db-custom-2-7680 \
  --storage-auto-increase \
  --network=projects/$PROJECT_ID/global/networks/$VPC \
  --no-assign-ip \
  --ssl-mode=ENCRYPTED_ONLY \
  --backup-start-time=09:00 \
  --retained-backups-count=14 \
  --enable-point-in-time-recovery

gcloud sql databases create ax_next --instance=ax-next-db --project=$PROJECT_ID
gcloud sql users create ax_next --instance=ax-next-db --password="$DB_PASSWORD" --project=$PROJECT_ID

# Grab the private IP — you'll need it for the DSN. --no-assign-ip means the
# instance has ONLY a private address, so ipAddresses[0] is it.
export DB_PRIVATE_IP=$(gcloud sql instances describe ax-next-db --project=$PROJECT_ID \
  --format='value(ipAddresses[0].ipAddress)')
echo "Cloud SQL private IP: $DB_PRIVATE_IP"
```

> **Why private IP + a DSN, not the Auth Proxy?** The host Deployment template
> has no sidecar injection point today, so the Cloud SQL Auth Proxy (the
> Google-recommended pattern) would need a chart change. Private-IP + a DSN
> Secret works with the chart as-is. Moving to the Auth Proxy + Workload Identity
> + IAM auth is a documented follow-up (see [the bottom](#what-this-does-not-cover)).

> **Neither sizing choice locks you in.** Storage can be increased online with no
> downtime at any time (it only ever grows — you can't shrink in place without an
> export/migrate), and you can later do an in-place **Enterprise → Enterprise Plus**
> edition upgrade (sub-second downtime, keeps the same name / IP / DSN) if you
> need the data cache or more performance. So start small and grow.

### 1c. Enable pgvector

External Postgres **skips the chart's pgvector init job** — you enable the
extension yourself. The default chat path doesn't need it, but it's harmless to
run and saves a confusing failure later if you turn on memory features. This runs
a throwaway pod *inside* the cluster (the only thing that can reach the private IP
right now):

```bash
# NB: don't use `-i`/attach here. On GKE the apiserver→node streaming path
# (konnectivity) can briefly be unavailable right after Autopilot spins up a
# node, so attach/logs fail with "No agent available" even though the pod runs
# fine. Instead, run it detached and confirm via the pod's *status* phase, which
# comes through a different path. CREATE EXTENSION IF NOT EXISTS is idempotent,
# so a re-run after a streaming blip is harmless.
kubectl run pgvector-init -n default --restart=Never \
  --image=postgres:17 --env="PGPASSWORD=$DB_PASSWORD" --command -- \
  psql "host=$DB_PRIVATE_IP user=ax_next dbname=ax_next sslmode=require" \
     -c "CREATE EXTENSION IF NOT EXISTS vector;"

# Succeeded = the extension was created. (If this times out, the SQL failed —
# `kubectl describe pod pgvector-init -n default` reads API events, unaffected
# by the streaming blip.)
kubectl wait --for=jsonpath='{.status.phase}'=Succeeded pod/pgvector-init -n default --timeout=120s
kubectl logs pgvector-init -n default 2>/dev/null || true
kubectl delete pod pgvector-init -n default
```

---

## Step 2 — Build and push the image

The host pod and every runner pod share one image. **Build for `linux/amd64`** —
Autopilot nodes are amd64, and an arm64 image (e.g. from an Apple-silicon Mac)
fails at runtime with `exec format error`.

```bash
gcloud artifacts repositories create ax-next \
  --repository-format=docker --location=$REGION --project=$PROJECT_ID

gcloud auth configure-docker $REGION-docker.pkg.dev

# From the repo root. buildx --push handles the amd64 cross-build + upload.
docker buildx build --platform linux/amd64 \
  -t $IMAGE:$TAG \
  -f container/agent/Dockerfile --push .
```

> There's no image-publish CI yet — this is a manual build. That's a flagged
> follow-up, not an oversight.

---

## Step 3 — Namespaces

The chart does **not** create the runner namespace (its RBAC binding is scoped to
it, and we don't want `helm uninstall` to take the namespace with it).

```bash
kubectl create namespace ax-next
kubectl create namespace ax-next-runners

# Defense-in-depth: enforce a PodSecurity baseline on the runner namespace so a
# stray privileged workload can't run alongside the sandboxed runners.
kubectl label namespace ax-next-runners \
  pod-security.kubernetes.io/enforce=baseline \
  pod-security.kubernetes.io/enforce-version=latest
```

> We say **baseline**, not `restricted`, on purpose. The runner pod spec is
> hardened (non-root, all caps dropped, no privilege escalation, read-only root)
> but does **not** currently set `seccompProfile: RuntimeDefault`, which the
> `restricted` profile requires — labelling the namespace `restricted` today
> would reject runner pod creation. Adding the seccomp field to `@ax/sandbox-k8s`
> and tightening to `restricted` is a hardening follow-up.

---

## Step 4 — Secrets

### 4a. The database DSN

```bash
DSN="postgresql://ax_next:${DB_PASSWORD}@${DB_PRIVATE_IP}:5432/ax_next?sslmode=no-verify"
kubectl create secret generic ax-next-db -n ax-next --from-literal=url="$DSN"
```

Use **`sslmode=no-verify`**, not `require`. `@ax/database-postgres` hands the URL
straight to `pg`, and current `pg`/`pg-connection-string` treats `require` (and
`verify-ca`) as `verify-full` — it tries to verify Cloud SQL's server cert against
a CA the pod doesn't carry, and the host crashes at boot with
`unable to verify the first certificate`. `no-verify` keeps the connection
encrypted but skips CA verification, which is fine over a private VPC IP. To
*verify* the cert instead (`verify-full`), mount the Cloud SQL server CA
(`gcloud sql instances describe ax-next-db --format='value(serverCaCert.cert)'`)
and add `sslrootcert=<path>` — a hardening step, not a launch blocker.

### 4b. The encryption + cookie keys (read this twice)

```bash
export AX_CREDENTIALS_KEY=$(openssl rand -base64 32)
export AX_HTTP_COOKIE_KEY=$(openssl rand -hex 32)
export AX_AUTH_SECRET=$(openssl rand -base64 32)
```

`AX_AUTH_SECRET` is the third key: `@ax/auth-better` uses it to encrypt stored OAuth
tokens at rest. The chart will happily auto-generate one for you if you leave
`auth.secret` empty — but generating + backing it up here, alongside the other two,
means you can always re-supply it later (the exact thing that turns a future cluster
migration from a `kubectl patch` dance into one `--set` flag — see
[Step M4](#step-m4--re-create-the-secrets)). A 32-byte base64 value is the same shape
the chart generates.

**Back all three up to Secret Manager right now** — IAM-controlled, versioned, and
off-cluster. (The chart does write them into the in-cluster `ax-next-secrets`
Secret with `resource-policy: keep`, so they survive `helm uninstall` — but that's
in-cluster state, not a backup. Lose the namespace/cluster and they're gone.) Use
`printf '%s'`, **not** `echo`, so no trailing newline is baked into the stored
value — a stray `\n` makes the retrieved key differ from what helm installed:

```bash
gcloud services enable secretmanager.googleapis.com --project=$PROJECT_ID

printf '%s' "$AX_CREDENTIALS_KEY" | gcloud secrets create ax-next-credentials-key \
  --data-file=- --replication-policy=automatic --project=$PROJECT_ID
printf '%s' "$AX_HTTP_COOKIE_KEY" | gcloud secrets create ax-next-http-cookie-key \
  --data-file=- --replication-policy=automatic --project=$PROJECT_ID
printf '%s' "$AX_AUTH_SECRET" | gcloud secrets create ax-next-auth-secret \
  --data-file=- --replication-policy=automatic --project=$PROJECT_ID
# The DB password from Step 1b belongs here too — same criticality.
printf '%s' "$DB_PASSWORD" | gcloud secrets create ax-next-db-password \
  --data-file=- --replication-policy=automatic --project=$PROJECT_ID
```

To re-fetch them before a later `helm upgrade` (command substitution strips the
trailing newline, so the value round-trips exactly):

```bash
export AX_CREDENTIALS_KEY=$(gcloud secrets versions access latest \
  --secret=ax-next-credentials-key --project=$PROJECT_ID)
export AX_HTTP_COOKIE_KEY=$(gcloud secrets versions access latest \
  --secret=ax-next-http-cookie-key --project=$PROJECT_ID)
export AX_AUTH_SECRET=$(gcloud secrets versions access latest \
  --secret=ax-next-auth-secret --project=$PROJECT_ID)
```

**One rule for this deploy: pass all three keys from Secret Manager on every
install and every upgrade** — `credentials.key`, `http.cookieKey` *and*
`auth.secret` — the same three `--set` flags you'll see in
[Step 6](#step-6--edit-the-overlay-and-install) and
[Step M6](#step-m6--install-with-the-same-chart). Before any upgrade of a cluster
that already has keys, run the
[Step 4c](#4c-before-every-upgrade-check-the-backup-matches-the-live-cluster) check
first.

When does the flag actually do anything? Honestly, most of the time it doesn't.
The chart's Secret is lookup-stable (`templates/hook-secret.yaml`): if the live
`ax-next-secrets` Secret already holds a key, an in-place `helm upgrade` keeps that
value and **ignores** `--set` for it (each of the three keys is checked on its
own). The flags are load-bearing only when there's no live key for the chart to
read:

- the **first install** of a cluster (Step 6, or a migration's
  [Step M6](#step-m6--install-with-the-same-chart));
- an **offline render** — GitOps or `helm template`, where `lookup` comes back
  empty (see the rules below);
- a **restore** after losing the namespace or the Secret.

We pass them anyway, every time, because then the one moment they matter is just
the same command you always run. Leave `auth.secret` off a first install and the
chart generates one — but then it lives **only** in-cluster, and you're back to the
`kubectl`-and-pray recovery path the moment you need a fresh cluster.

The rules:

- `AX_CREDENTIALS_KEY` encrypts every stored credential at rest. Lose it or
  change it and every stored secret is **unrecoverable**. There is no recovery
  path.
- `AX_HTTP_COOKIE_KEY` signs session cookies. Change it and every active session
  is invalidated.
- `AX_AUTH_SECRET` encrypts stored OAuth tokens at rest. Change it and everyone who
  linked Google/GitHub has to re-link. Same paranoia rules as `AX_CREDENTIALS_KEY`.
- Pass the **same** values on **every** `helm upgrade`. The chart's Secret is
  lookup-stable, so if you forget, an in-cluster upgrade reuses the existing
  value — **but that safety net does NOT fire under GitOps** (Argo CD / Flux /
  `helm template | kubectl apply` render offline and can't see the existing
  Secret; they will overwrite the key on the next sync and brick every stored
  credential). If you use GitOps, source these keys from your secrets manager,
  not from a fresh `openssl rand`.

### 4c. Before every upgrade: check the backup matches the live cluster

A backup you've never compared against the real thing is a hope, not a backup.
So before any `helm upgrade` that passes `--set auth.secret` (or the other two
keys), check that what Secret Manager holds is **byte-for-byte** what the
running cluster is actually using. Skip this on the very first install — there's
no live Secret yet.

This prints hashes only. No key ever reaches your terminal or shell history:

```bash
# The cluster whose keys are live. For a migration (Step M4) that's the OLD one.
KCTX=${KCTX:-$(kubectl config current-context)}
echo "comparing Secret Manager against cluster: $KCTX"

fp() { openssl sha256 | awk '{print $NF}'; }
EMPTY=$(printf '' | fp)

for pair in credentials-key=ax-next-credentials-key \
            http-cookie-key=ax-next-http-cookie-key \
            auth-secret=ax-next-auth-secret; do
  key=${pair%%=*}; gsm=${pair#*=}
  # The in-cluster Secret stores base64; decode it back to the raw value.
  live=$(kubectl --context "$KCTX" get secret ax-next-secrets -n ax-next \
    -o "jsonpath={.data.$key}" | base64 -d | fp)
  # Hash exactly what the export above would hand to --set.
  backup=$(printf '%s' "$(gcloud secrets versions access latest \
    --secret="$gsm" --project=$PROJECT_ID)" | fp)
  if [ "$live" = "$EMPTY" ] || [ "$backup" = "$EMPTY" ]; then
    echo "MISSING  $key  (live or backup unreadable; stop and look)"
  elif [ "$live" = "$backup" ]; then
    echo "match    $key"
  else
    echo "MISMATCH $key  (do NOT pass the Secret Manager value; read below)"
  fi
done
```

Three `match` lines and you're good to go. Anything else, **stop before you
upgrade**:

- **The live cluster wins.** It's the key that actually encrypted every stored
  credential and OAuth token. A mismatched backup is the thing that's wrong.
  (If you have a real reason to believe otherwise, that's a human call, not a
  script's.)
- **Fix the backup, don't overwrite the cluster.** Add a new Secret Manager
  version holding the live value, re-run the check until it says `match`, then
  disable the stale version. For `auth-secret`:

  ```bash
  kubectl --context "$KCTX" get secret ax-next-secrets -n ax-next \
    -o jsonpath='{.data.auth-secret}' \
    | base64 -d \
    | gcloud secrets versions add ax-next-auth-secret --data-file=- --project=$PROJECT_ID
  # Re-run the check above. Once it matches, retire the old version:
  gcloud secrets versions list ax-next-auth-secret --project=$PROJECT_ID
  gcloud secrets versions disable <OLD_VERSION> --secret=ax-next-auth-secret --project=$PROJECT_ID
  ```

  Same shape for the other two keys (swap the Secret key and the Secret Manager
  name). Then re-run the `export` lines above so your shell holds the fixed value.
- **The usual culprit is a skipped `base64 -d`**: the backup holds the base64
  *of* the key — the right key, encoded one time too many. That's exactly what
  we found on 2026-09-29 (a backup taken straight from `.data.auth-secret`
  without decoding it). You can spot it by length, but the right length depends
  on the key:

  | Key | Correct backup | Double-encoded |
  | --- | --- | --- |
  | `credentials-key`, `auth-secret` | 44 chars (base64) | 60 chars |
  | `http-cookie-key` | 64 chars (hex) | 88 chars |

  (`http-cookie-key` is hex, not base64 — it came from `openssl rand -hex 32` in
  Step 4b — so don't hold it to the 44/60 numbers.)

Why bother, if the upgrade is in place? Honest answer: on an **in-place**
`helm upgrade` the chart reuses whatever key the live Secret already holds and
quietly ignores `--set` (see `templates/hook-secret.yaml`). So a bad backup
won't bite you *today*. It bites the day you actually need it: a new cluster
([Step M4](#step-m4--re-create-the-secrets)), a GitOps render that can't see the
live Secret, or a restore after losing the namespace. Every one of those turns a
wrong backup into everyone's Google login breaking at once. Checking on each
upgrade is the cheap moment to notice.

### 4d. Upgrading past TASK-992: pin the blob root once

The agents' `/files` home is now required, and the chart no longer works out the
blob root from the workspace settings. If you upgrade an existing release with
`--reuse-values`, do this once:

- Add `--set blob.fs.root=/var/lib/ax-next/workspaces/blobs` to the **first**
  `helm upgrade` after this change. Without it the render refuses, on purpose,
  and prints that exact line.
- After that, `--reuse-values` keeps the pin. You don't need to repeat it.
- Upgrades that pass `-f gke-values.yaml` already carry the pin.
- The live release must also have `sandbox.filestore.server` set (see
  "Provision the user-files Filestore" in Step 6), or the render refuses too.

Check the live values first. This is read-only:

```bash
helm get values ax-next -n ax-next --kube-context <your GKE context> -o yaml | grep -A4 'filestore:'
```

### 4e. Upgrading past TASK-1003: runners lose NFS egress

From this chart on, runner pods get no NFS egress. Their `/files` is a kubelet
mount, so they do not need any. We have now watched that hold on GKE: on
2026-11-01 (GKE Standard, `ax-next-std`, helm revision 60), fresh
runner-labelled probe pods on the gVisor pool and on the host's node both
mounted `/files` with no runner NFS egress, before and after the export was
restricted to the node range. (Before that, the only evidence was the
shared-pool storage helper, which has mounted this share through a kubelet
`nfs:` volume since 2026-10-02 under a policy that allows it no NFS egress.)
A probe is a stand-in for a cold runner, not a recording of one, and other
clusters differ, so keep the check. Follow
[Applying it to an existing deployment](#applying-it-to-an-existing-deployment):
upgrade, run the probe, confirm `/files` mounts, and use the surgical rollback
(not `helm rollback`) if it doesn't. The same section restricts the Filestore
export to the node range.

### 4f. Reset after the agent-files cutover

The agent-files cutover (TASK-989 to TASK-996) moved each agent's identity and
Instructions into the database and deleted the git workspace tier: no more
`/agent`, no `.ax/` files, no git server. We decided on a plain reset, not a
migration, because nobody depends on the old data yet. This section is that
reset. Run it once, on the first deploy that includes TASK-995.

**What people will see afterwards.** Say this in the maintenance notice:

- Existing agents keep their name, but their identity is empty and they don't
  re-run first-time setup (`bootstrap = 'none'`). Each one introduces itself with
  a short fallback line built from its name until someone edits its identity.
- Every agent's Instructions are empty.
- Files in the Files tab (`/files`) are untouched.
- Old conversations stay readable. Their attachments and generated-file chips
  show as "(this file is no longer available)", and those downloads stop working.
- The old workspace repos stop counting toward storage. Files in `/files` start
  counting in the same release (TASK-993), so a person's usage can go up, not
  down. Over the limit blocks new uploads, not chat.

**Where the old data is.** The old repos are `ws-*.git` directories (and
`repo.git` on very old installs) at the top of the host PVC, `ax-next-workspace`,
mounted in the host pod at `/var/lib/ax-next/workspaces`. **The same volume holds
`blobs/`**, which is every attachment, artifact and skill file anyone has stored.
Never delete `blobs/` and never delete the PVC. Every command below names the
repos by exact pattern and leaves `blobs/` alone. Keep it that way if you adapt
anything.

**Every command names its context.** Your default kubectl context might be a
different cluster (ours is prod). Set it once, check it, then copy-paste:

```bash
KCTX=<your GKE context>        # kubectl config get-contexts
NS=ax-next
kubectl --context "$KCTX" get deploy ax-next-host -n "$NS"   # must be the cluster you mean
```

#### Step 1: back up first

Both of these are cheap, and they are the only undo there is.

```bash
# Snapshot the host PVC (workspace) and facts disks now, on top of the daily schedule.
bash deploy/gke/backups.sh enable --context "$KCTX" --project "$PROJECT_ID" --snapshot-now
bash deploy/gke/backups.sh status --context "$KCTX" --project "$PROJECT_ID"   # both disks: a snapshot from the last few minutes

# An on-demand Cloud SQL backup. The TASK-995 migrations drop columns.
gcloud sql backups create --instance=ax-next-db --project=$PROJECT_ID
gcloud sql backups list --instance=ax-next-db --project=$PROJECT_ID --limit=1   # status SUCCESSFUL
```

Don't go on until both show a fresh backup.

#### Step 2: deploy

Host and runner share one image, so the runner pods go first (see
[Restarting the host pod](README.md#restarting-the-host-pod-delete-the-runner-pods-first)
for why), warm-pool standbys included:

```bash
# Agent Sandbox backend (sandbox.backend=agent-sandbox) only: delete the cold
# sessions' parent Sandboxes first, or the controller recreates their pods.
# "No resources found" is a normal answer: it means no cold session is open.
# kubectl --context "$KCTX" delete sandboxes.agents.x-k8s.io -n ax-next-runners -l ax.io/sandbox-backend=agent-sandbox --wait=true
kubectl --context "$KCTX" delete pods -n ax-next-runners -l app.kubernetes.io/component=ax-next-runner
```

That Sandbox selector only reaches **cold** sessions, and that's on purpose.
There are two kinds of Sandbox, and they carry different labels:

- **Cold sessions** (every session on the plain agent-sandbox backend, plus
  shared-pool sessions with a service-sidecar connector). `@ax/sandbox-k8s`
  stamps `ax.io/sandbox-backend=agent-sandbox` on these Sandboxes and their
  pods, so the selector above finds them. On the 2026-11-01 prod deploy it
  found nothing, because no cold session was open. That's the expected answer,
  not a broken selector.
- **Shared-pool sessions and standbys.** The Agent Sandbox controller creates
  these Sandboxes from the warm pool, and they carry only its own
  `agents.x-k8s.io/*` labels (for example `agents.x-k8s.io/warm-pool-sandbox`).
  The `ax.io/shared-standby` label is on their *pods*, not on the Sandboxes.
  Don't delete these by hand. When the new host starts, it retires every
  shared session's SandboxClaim (which takes the Sandbox and pod with it), and
  once it has created the new image's warm pools it retires the old ones and
  their standbys.

The pod delete above also removes the standby pods. The warm pool recreates
them on the old template until the upgrade lands. That's fine: nothing claims
them, and the new host retires that pool.

Then `helm upgrade` as in [Write the overrides and install](#write-the-overrides-and-install),
with `--kube-context "$KCTX"`. The first `--reuse-values` upgrade also needs
`--set blob.fs.root=/var/lib/ax-next/workspaces/blobs` ([4d](#4d-upgrading-past-task-992-pin-the-blob-root-once)).
The old `workspace.backend` and `gitServer.*` values can stay in the release;
nothing reads them.

If the shared runner pool is on (`sandbox.sharedPool.enabled`), delete the
storage-helper pods after the upgrade. Their DaemonSet uses `OnDelete`, and an old
helper refuses the new host's sessions:

```bash
kubectl --context "$KCTX" delete pods -A -l ax.io/storage-helper
```

Wait for the host to come up (`kubectl --context "$KCTX" rollout status deploy/ax-next-host -n "$NS"`)
and send one chat message before you go on.

#### Step 3: dry run, and write the counts down

This changes nothing. It shows what step 4 would delete, and what it must not:

```bash
kubectl --context "$KCTX" exec -n "$NS" deploy/ax-next-host -- sh -c '
  cd /var/lib/ax-next/workspaces || exit 1
  echo "would delete: $(ls -d ws-*.git repo.git 2>/dev/null | wc -l) repos"
  ls -d ws-*.git repo.git 2>/dev/null | head -20
  du -shc ws-*.git repo.git 2>/dev/null | tail -1
  echo "must keep:    blobs/ with $(find blobs -type f | wc -l) files (live and .retired/)"
  du -sh blobs
  df -h .'
```

Check the listing before you continue: every name under "would delete" is a
`ws-<id>.git` (or `repo.git`) directory, and `blobs/` has the file count you
expect. Write both numbers down.

Then the database side. The `disk_quota` rows for the old repos
(`kind = 'workspace'`) should already be gone: the host deletes them on every
boot since TASK-995. Count them, and count agents, in a throwaway pod that reads
the database URL from the existing `ax-next-db` Secret (so no password goes on
a command line or into a pod spec):

```bash
kubectl --context "$KCTX" create -n "$NS" -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: reset-check
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  containers:
    - name: psql
      image: postgres:17
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
      command: ["sh", "-c"]
      args:
        - |
          # The DSN says sslmode=no-verify (a node-postgres spelling, Step 4a);
          # libpq wants require.
          psql "${DATABASE_URL%%\?*}?sslmode=require" \
            -c "SELECT count(*) AS workspace_quota_rows FROM disk_quota_v1_usage WHERE kind = 'workspace';" \
            -c "SELECT count(*) AS agents FROM agents_v1_agents;" \
            -c "SELECT bootstrap, count(*) FROM agents_v1_identity GROUP BY bootstrap;"
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/reset-check -n "$NS" --timeout=120s
kubectl --context "$KCTX" logs reset-check -n "$NS"
kubectl --context "$KCTX" delete pod reset-check -n "$NS"
```

If the wait times out, `kubectl --context "$KCTX" describe pod reset-check -n "$NS"`
says why; delete the pod either way.

Expect `workspace_quota_rows = 0`. If it's above 0, the host hasn't restarted
on the new image yet: restart it (runner pods first, as in step 2) and count
again, rather than deleting rows by hand. The boot migration does exactly
`DELETE FROM disk_quota_v1_usage WHERE kind = 'workspace'`. Agents without an
identity row read as empty with `bootstrap = 'none'`, so they don't appear in the
last query; that's fine.

#### Step 4: delete the old repos

Only the repo directories, by exact pattern, from inside the host pod (which
already mounts the volume, so nothing has to attach it a second time):

```bash
kubectl --context "$KCTX" exec -n "$NS" deploy/ax-next-host -- sh -c '
  set -eu
  cd /var/lib/ax-next/workspaces
  for d in ws-*.git repo.git; do
    [ -d "$d" ] || continue
    rm -rf -- "./$d"
  done
  echo "repos left: $(ls -d ws-*.git repo.git 2>/dev/null | wc -l)"'
```

#### Step 5: verify

Run the step 3 commands again. Expect:

- `would delete: 0 repos`.
- `blobs/` has the **same file count** as before, or more if someone uploaded
  in between. (The count includes `.retired/`, so blob cleanup moving a file
  there doesn't change it. A purge can: only in enforce mode, after the retention
  period, 7 days by default. Every cleanup sweep logs a `blob_gc_report` line;
  a purge shows as `purged` above 0.) If the count dropped and the host log
  shows no purge, stop and look before doing anything else. Step 4 cannot reach
  `blobs/`, and restoring the disk from step 1's snapshot throws away every upload
  since then, so treat a restore as the last resort
  ([Restoring for real](#restoring-for-real)).
- `workspace_quota_rows = 0` and the same number of agents.
- In the app: open an old agent and send a message. It answers. Its identity
  and Instructions are empty. The Files tab still lists its files.

Then run the [restore drill](#the-restore-drill) once (with `--context "$KCTX"`),
so the next snapshot is proven against the new layout.

### 4g. Scrub old run errors (TASK-1036)

Before TASK-1031 (#1116), a routine run that failed for a host reason stored the
failing hook's or database's own error message. Before TASK-1038, a run that the
agent's runner ended stored the runner's own error text, as `terminated: …`.
Owners and team members see that text in run history and as the routine's last
error, and agents read the last error too. This step rewrites those old rows to
the sentence the host writes now: "This run failed because of a problem on our
side."

**When.** On the first deploy that includes TASK-1036, and again on the first
deploy that includes TASK-1038, each time after the host is running that release
(`rollout status deploy/ax-next-host` has returned). If one deploy brings both,
run it once. Before then, the old code is still writing this kind of text.
Running it a second time is safe: what the first run wrote is on the script's
keep-list, so the second run changes only the `terminated: …` rows the first one
left alone. Each run is a one-off for its release: the script keeps a list of
the messages the app writes today, and a release that changes one needs that
list updated first. Step 2 checks the release you deployed for that. If you
roll back to a release from before TASK-1038 and later deploy forward again,
run this step once more after that deploy, because the older code writes the
kind of text this step removes in the meantime.

**What people will see afterwards.** Old failed runs that showed internal text
now show the fixed sentence, in run history and as the routine's last error
(which agents read too). Every sentence the current code writes is left alone:
interrupted and closed runs, app-update messages, the messages about a task's
instructions, and "This run failed because of a problem on our side", with or
without a code. So are old `terminated: …` reasons that are just a code, like
`terminated: chat-run-timeout`. Old text that an agent already read may still be
in that agent's conversation transcripts. This step doesn't touch those.

**It prints counts, never text.** The old texts are what we're removing, and this
output can end up in a ticket or a chat. Keep it that way: don't add a query
that prints them.

**It's safe to run while the app is up.** The rewrite is one short transaction
that touches only the error text of failed runs. It changes no routine's
revision or `updated_at`, so no open editor gets a conflict and no queued app
update is cancelled. If the app deletes an agent at the same moment, the two
can, rarely, deadlock. Postgres then fails one of them. If it fails the
rewrite, nothing was written and you can run Step 4 again. If it fails the
agent's delete instead, the agent is gone but its routines and run history stay
until one of those routines next comes due (a paused routine may never).
That's harmless, just leftover.

**The backup in Step 1 is the only undo.** Restoring it reverts everything
written since, not just this ([Restoring for real](#restoring-for-real) has the
database part).

**Every `kubectl` command names its context, and every `gcloud` command names
its project**, as in [4f](#4f-reset-after-the-agent-files-cutover). Set them
once, check, then copy-paste:

```bash
KCTX=<your GKE context>        # kubectl config get-contexts
NS=ax-next
PROJECT_ID=<your GCP project>  # the project that holds the ax-next-db Cloud SQL instance
kubectl --context "$KCTX" get deploy ax-next-host -n "$NS"   # must be the cluster you mean
```

#### Step 1: back up first

First, make sure the instance you're about to back up is the database the app
uses. The first line prints the instance's private IP. The second prints only
the host from the app's database URL, never the URL itself, because the URL
holds the password:

```bash
gcloud sql instances describe ax-next-db --project="$PROJECT_ID" --format='value(ipAddresses[0].ipAddress)'
kubectl --context "$KCTX" get secret ax-next-db -n "$NS" -o jsonpath='{.data.url}' | base64 -d | sed -nE 's#^.*@([^:/?]+).*$#\1#p'; echo
```

The two must be the same address. If they differ, or either one is empty,
stop: you can't be sure the backup below covers the database Step 4 changes.

Then back up:

```bash
gcloud sql backups create --instance=ax-next-db --project="$PROJECT_ID"
gcloud sql backups list --instance=ax-next-db --project="$PROJECT_ID" --limit=1   # status SUCCESSFUL
```

Don't go on until the newest backup says `SUCCESSFUL`.

#### Step 2: load the script

Work from the repo root of a checkout of the release you just deployed. First,
make sure it's a full checkout of that release:

```bash
git rev-parse --is-shallow-repository   # must print false
kubectl --context "$KCTX" get deploy ax-next-host -n "$NS" -o jsonpath='{.spec.template.spec.containers[*].image}'; echo
git rev-parse HEAD
```

A shallow clone (`git clone --depth …`) is missing history, so the checks
below can print nothing and look like an all-clear. The second command prints
the image the host runs. Our deploys tag it with the commit's short sha
(`…/agent:<sha>@sha256:…`), so that sha must be the start of what
`git rev-parse HEAD` prints. If your tag isn't a sha, confirm some other way
that HEAD is the commit the running image was built from. If either check
fails, stop.

Then check that nothing since the script last changed has changed what a
failed run says:

```bash
git log -1 --oneline -- packages/routines/sql/scrub-leaked-run-errors.sql   # must print a commit
git log --oneline "$(git log -1 --format=%H -- packages/routines/sql/scrub-leaked-run-errors.sql)"..HEAD -- packages/routines/src
```

The first command prints the commit that last changed the script. If it prints
nothing, this checkout doesn't have the script: stop. (The second command would
then list nothing, which looks like "all clear" but isn't.)

The second command lists every later commit to the routines code. No output
means you can go on. If it lists commits, ask a developer to look at them first. If
any of them changes the text a failed run stores (in `fire.ts`, `tick.ts`,
`plugin.ts` (`BRIEF_UNCONFIRMED`), `brief.ts`, `store.ts` (`RUN_CLOSED`,
`RUN_INTERRUPTED` and `finishDispatch`), `repeat-runtime.ts` or
`repeat-deliveries.ts`), stop: the script's keep-list has to be updated first,
or this step would rewrite a sentence the app writes today.

Then load it:

```bash
kubectl --context "$KCTX" create configmap run-error-scrub -n "$NS" \
  --from-file=scrub.sql=packages/routines/sql/scrub-leaked-run-errors.sql
```

`AlreadyExists` means an earlier try left one behind. Delete it (the last
command in Step 5) and create it again, so the pod runs this checkout's script.

#### Step 3: dry run, and write the counts down

This changes nothing: the script counts inside a transaction, then rolls it
back. The pod reads the database URL from the existing `ax-next-db` Secret, as
in 4f. Inside the cluster, the password is in that pod's environment and on its
psql command line. It never goes on your laptop's command line, into your shell
history, or into the pod spec.

```bash
kubectl --context "$KCTX" create -n "$NS" -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: run-error-scrub-check
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  volumes:
    - name: scrub
      configMap: { name: run-error-scrub }
  containers:
    - name: psql
      image: postgres:17
      volumeMounts:
        - { name: scrub, mountPath: /sql, readOnly: true }
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
      command: ["sh", "-c"]
      args:
        - |
          # The DSN says sslmode=no-verify (a node-postgres spelling, Step 4a);
          # libpq wants require.
          psql "${DATABASE_URL%%\?*}?sslmode=require" -X -v ON_ERROR_STOP=1 -f /sql/scrub.sql
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/run-error-scrub-check -n "$NS" --timeout=120s \
  || kubectl --context "$KCTX" describe pod run-error-scrub-check -n "$NS"
kubectl --context "$KCTX" logs run-error-scrub-check -n "$NS"
kubectl --context "$KCTX" delete pod run-error-scrub-check -n "$NS"
```

The log looks like this, with your numbers for `N` and `M`:

```text
SET
SET
BEGIN
SET
CREATE FUNCTION
CREATE FUNCTION
run-history rows with old error text: N
routines with old error text: M
old rows that look like a host sentence: 0
Dry run: nothing was changed. Run again with -v apply=1 to rewrite them.
ROLLBACK
```

The bare `SET`, `BEGIN`, `CREATE FUNCTION` and `ROLLBACK` lines are psql
reporting each statement it ran. They're expected. Write the first two counts
down. If both are 0, there's nothing to rewrite: skip to the last command in
Step 5.

`old rows that look like a host sentence:` must be `0`. It counts the old rows
that read like a sentence we wrote: their first word is This, The, We, Your,
You, It, A or An (in any case, or as a contraction like We’re), and they end
with `.`, `!` or `?`, or are only words with no punctuation at all. A row like
that may come from a release that added a message the script's keep-list
doesn't know, and the rewrite would replace that message. Or it may be an old
message that only looks like a sentence. If the count isn't 0, stop and ask a
developer to look at those rows. Step 4 checks it again on its own, and
refuses to write anything while it isn't 0.

Some old messages that only look like a sentence will trip this. The ones we
know of are Postgres's "not ready" family (error code 57P03): `the database
system is starting up`, `the database system is shutting down`, `the database
system is in recovery mode` and `the database system is not yet accepting
connections`. Node's abort texts do it too: `This operation was aborted`,
`The operation was aborted due to timeout` and `This socket has been ended by
the other party`. If you see a non-zero count, those are the likely reason.
It's still a developer's call, not yours: the script can't tell them from a
sentence we added.

If the wait times out, the block prints the pod's `describe` output before it
deletes the pod. That output and the log say why.

#### Step 4: rewrite

This is the Step 3 pod with two changes: it's named `run-error-scrub-apply`, and
its psql line adds `-v apply=1`. It's written out in full so nobody edits YAML
by hand against prod.

```bash
kubectl --context "$KCTX" create -n "$NS" -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: run-error-scrub-apply
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  volumes:
    - name: scrub
      configMap: { name: run-error-scrub }
  containers:
    - name: psql
      image: postgres:17
      volumeMounts:
        - { name: scrub, mountPath: /sql, readOnly: true }
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
      command: ["sh", "-c"]
      args:
        - |
          # The DSN says sslmode=no-verify (a node-postgres spelling, Step 4a);
          # libpq wants require.
          psql "${DATABASE_URL%%\?*}?sslmode=require" -X -v ON_ERROR_STOP=1 -v apply=1 -f /sql/scrub.sql
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/run-error-scrub-apply -n "$NS" --timeout=120s \
  || kubectl --context "$KCTX" describe pod run-error-scrub-apply -n "$NS"
kubectl --context "$KCTX" logs run-error-scrub-apply -n "$NS"
kubectl --context "$KCTX" delete pod run-error-scrub-apply -n "$NS"
```

It worked only if both of these are true:

- the wait printed `pod/run-error-scrub-apply condition met` (the pod
  `Succeeded`), and
- the log ends with `COMMIT`, right after `routines rewritten:`.

A good log looks like this. Each `UPDATE` line is psql again, with the number
of rows that statement changed: routines first, then run history.

```text
SET
SET
BEGIN
SET
CREATE FUNCTION
CREATE FUNCTION
run-history rows with old error text: N
routines with old error text: M
old rows that look like a host sentence: 0
UPDATE M
UPDATE N
run-history rows rewritten: N
routines rewritten: M
COMMIT
```

The `rewritten:` lines on their own prove nothing. The script prints them
before `COMMIT`. If anything fails before the commit goes through, psql stops,
the pod ends `Failed`, and the database rolls back the whole transaction, so
nothing was written. Only a log that ends with `COMMIT` means the rewrite went
through.

Expect `run-history rows rewritten:` to match Step 3's first count (it's lower
only if someone deleted an agent in between). `routines rewritten:` can be
lower than the second count: a routine that ran again since Step 3 already has
new text.

**If the wait times out, stop.** Don't run this step again until you know why.
The block printed the pod's `describe` output before it deleted the pod, and
that output and the log say why:

- **The script stopped itself.** The log has this line:
  `Stopped: some rows look like a sentence this script does not know. A developer should look at them: they may be our own sentences missing from its keep-list, or old messages that only look like sentences.`
  The third count wasn't 0, so it refused to write. Nothing was written, and
  running it again will refuse again. Step 3 lists the old messages that can
  trip it (Postgres's 57P03 "database system is …" family, Node's abort texts).
  Skip the rewrite for this deploy: go to the last command in Step 5 and delete
  the ConfigMap. The old text stays in those rows for now, which is no worse
  than before this step. Then file a card so a developer can review the
  matching rows and ship an updated keep-list or guard in a later release. When
  that release is deployed, run 4g again from Step 1.
- **A deadlock or a lock timeout.** The log has `deadlock detected` or
  `canceling statement due to lock timeout`. The app was changing one of the
  same rows at that moment, for example deleting an agent. The script waits at
  most 5 seconds for a row rather than hold things up. Nothing was written, and
  it's safe to run Step 4 again.
- **Any other error in a `Failed` pod.** Nothing was written. Find out why
  before you try again.
- **The pod was still `Pending` or `Running`** when the wait gave up. It may
  have finished before the block deleted it.

Either way, once the apply pod is deleted, the Step 3 dry run shows where you
are. The scrub is all or nothing: if the first two counts are 0, the rewrite
went through, and any other counts mean nothing was written.

#### Step 5: verify and clean up

- Run Step 3 again. All three counts must be `0`. If any isn't, stop and look
  before running anything else: either Step 4 didn't commit, or something is
  still writing the old kind of text.
- In the app, open a task whose run failed before the deploy. In its run
  history, that run now says "This run failed because of a problem on our side."
- Delete the ConfigMap:

```bash
kubectl --context "$KCTX" delete configmap run-error-scrub -n "$NS"
```

---

### 4h. Audit accounts after TASK-1116 (sign-up gate)

Until TASK-1116, the sign-in rules had holes. Anyone could sign up with any
email and a password. A client could post a Google ID token straight to the
server and get an account. And the Google email-domain check didn't actually
run. Worse, a password account set up under someone's email was linked to that
person when they first signed in with Google, so whoever set the password could
sign in as them. And a GitHub account holding an unverified copy of someone's
email could link itself to their account. This step lists the accounts those
holes could have let in.

**When.** Run it now, before the TASK-1116 deploy, to see what the open sign-up
let in. Then run it once more after the deploy.

**It changes nothing.** The session is read-only and the queries run in one
read-only transaction that is rolled back. Any write in that session fails.
So it needs no backup, and it's safe while the app is up.

**Its output names people.** It prints account ids, emails, roles and
timestamps (never a password hash, a token or a secret). Keep it out of tickets
and chat. Record only the section 7 counts on the card.

**Every `kubectl` command names its context**, as in 4f and 4g. The default
context on our laptops is prod, so we never lean on it. Set it once, check,
then copy-paste:

```bash
KCTX=<your GKE context>        # kubectl config get-contexts
NS=ax-next
kubectl --context "$KCTX" get deploy ax-next-host -n "$NS"   # must be the cluster you mean
```

#### Step 1: load the script

Work from the repo root of a checkout that has the script: the TASK-1116
branch until it merges, `main` after.

```bash
git log -1 --oneline -- packages/auth-better/sql/audit-sign-ups.sql   # must print a commit
kubectl --context "$KCTX" create configmap auth-sign-up-audit -n "$NS" \
  --from-file=audit.sql=packages/auth-better/sql/audit-sign-ups.sql
```

`AlreadyExists` means an earlier try left one behind. Delete it (the last
command in Step 2) and create it again, so the pod runs this checkout's script.

#### Step 2: run it, read the log, clean up

The pod reads the database URL from the existing `ax-next-db` Secret, as in 4g.
The password stays inside the cluster: it never goes on your laptop's command
line, into your shell history, or into the pod spec. The psql line passes the
allowed domain as `-v domain=canopyworks.com`. On another install, change that
one value (a comma-separated list works too: `-v domain=a.com,b.org`).

```bash
kubectl --context "$KCTX" create -n "$NS" -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: auth-sign-up-audit
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  volumes:
    - name: audit
      configMap: { name: auth-sign-up-audit }
  containers:
    - name: psql
      image: postgres:17
      volumeMounts:
        - { name: audit, mountPath: /sql, readOnly: true }
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
      command: ["sh", "-c"]
      args:
        - |
          # The DSN says sslmode=no-verify (a node-postgres spelling, Step 4a);
          # libpq wants require.
          psql "${DATABASE_URL%%\?*}?sslmode=require" -X -v ON_ERROR_STOP=1 -v domain=canopyworks.com -f /sql/audit.sql
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/auth-sign-up-audit -n "$NS" --timeout=120s \
  || kubectl --context "$KCTX" describe pod auth-sign-up-audit -n "$NS"
kubectl --context "$KCTX" logs auth-sign-up-audit -n "$NS" > audit-output.txt   # names people: delete when done
kubectl --context "$KCTX" delete pod auth-sign-up-audit -n "$NS"
kubectl --context "$KCTX" delete configmap auth-sign-up-audit -n "$NS"
```

The log starts with `SET` and `BEGIN` and ends with `ROLLBACK`: psql reporting
each statement it ran. If it ends with an `ERROR:` line instead, nothing was
read in full. The `describe` output (printed when the wait times out) and the
log say why.

**On kind**, the host image has psql and the database is in the cluster, so
pipe the file in directly:

```bash
KCTX=kind-ax-next-dev
kubectl --context "$KCTX" exec -i -n ax-next deploy/ax-next-host -- psql -U ax-next -d ax-next -X -v ON_ERROR_STOP=1 -v domain=canopyworks.com -f - < packages/auth-better/sql/audit-sign-ups.sql
```

#### Step 3: read it

Sections 1–6 list each account's `id`, `email`, `role`, `email_verified`,
`created_at`, `sign_in_methods` (how it signs in, oldest first; `credential` is
a password) and `live_sessions` (sessions that haven't expired yet).

- **`== 0. Sign-in providers`.** Each enabled provider should show the domains
  you expect. `(any domain)` means anyone with an account at that provider.
- **`== 1. Accounts outside the allowed domain`.** Accounts whose email is
  outside the domain you passed with `-v domain`. Matching is exact, so
  `eng.canopyworks.com` is outside `canopyworks.com`. After the deploy, a
  member (role `user`) here is turned away at its next sign-in through a
  provider whose own list leaves its domain out. On canopyworks.ai, section 0
  should show Google's list as exactly `canopyworks.com`, so that's every
  member here. Elsewhere, compare with section 0: a provider showing
  `(any domain)` turns nobody away. Sessions already issued last up to 7 days.
  An admin here keeps access, because the list never turns an admin away.
  Decide whether each one should be an admin.
- **`== 2. Accounts with a password (ax never sets one)`.** Every row came in
  through the old email sign-up, because nothing in ax sets a password. The
  `verdict` column:
  - `LINKED AFTER PASSWORD - treat as taken over`: someone set a password
    before the real owner's first Google or GitHub sign-in, and could sign in
    as them until this deploy. **That's an incident. Stop and ask a
    developer.**
  - `password only`: nobody can use it after the deploy, but it blocks the
    real owner's email until the row is removed.
  - `password added after a provider sign-in - ask a developer`: nothing in ax
    does this. Ask a developer.
- **`== 3. Unverified accounts (not counting a setup admin waiting for its first sign-in)`.**
  A row whose `sign_in_methods` is `credential` or `(none)` can't sign in after
  the deploy: passwords are off, and a new sign-in won't attach to an
  unverified account. A row with a Google or GitHub method still can, through
  that provider, when it vouches for the account's own email (and, for a
  member, section 1's domain rule allows it). The account is marked verified
  then.
- **`== 4. Google sign-ins made with a client-posted ID token (no OAuth scope on file)`.**
  Accounts made by posting a Google ID token straight to the server instead of
  going through Google's sign-in page. Nothing in ax does that, so each row is
  someone calling the API directly, and the domain check didn't run for them.
  An account that's also in section 1 is an outsider. This is a strong hint,
  not proof: a row someone added by hand looks the same. It can also miss
  some: before 2026-10-27, a later normal Google sign-in hid the mark.
- **`== 5. Accounts with a GitHub sign-in or 2+ provider sign-ins (confirm with the person)`.**
  Before the fix, a Google or GitHub account could link itself to an existing
  account with the same email even when the provider hadn't verified that
  email (GitHub does report unverified ones). Nothing on file says whether a
  link was made that way. So this lists every account that signs in with
  GitHub, or with more than one provider, and `methods_added` says when each
  sign-in method was added. The verdict is `confirm with the person`: ask them
  whether every method listed is theirs. A method they don't recognize is an
  incident: **stop and ask a developer.** Since the deploy, a link like that
  only signs in while its provider vouches for the account's own email. That
  also means someone whose provider email changed since they linked it is
  turned away until the two match again, or until you change the account's
  email ([4i](#4i-change-an-accounts-email-sign-in-recovery)).
- **`== 6. Accounts whose email has a capital letter or a character beyond plain ASCII (fix with 4i)`.**
  The sign-in only matches lowercase plain ASCII, and until TASK-1116 the
  setup wizard saved the admin's email exactly as typed. The `verdict` column:
  - `capital letters - lowercase it (4i)`: the account still signs in through
    a method it already has, but a sign-in looks emails up in lowercase, so
    nothing new can find it. A setup admin here with `sign_in_methods`
    `(none)` can't sign in at all: their first sign-in makes a new account,
    without admin rights, instead. Change the email to the same address in
    lowercase with [4i](#4i-change-an-accounts-email-sign-in-recovery).
    Lowercasing doesn't change whose address it is.
  - `not plain ASCII - cannot sign in (4i)`: the sign-in refuses an address
    like this, so nobody can sign in to this account. If the person has a
    plain ASCII address their provider vouches for, 4i can move the account
    to it, after you've confirmed it's them.
- **`== 7. Counts`.** The numbers to record on the card: `outside_domain`,
  `with_password`, `taken_over` (the `LINKED AFTER PASSWORD` rows),
  `unverified`, `id_token_sign_in`, `to_confirm` (the section 5 rows) and
  `email_to_fix` (the section 6 rows).

If sections 1–6 are empty, there's nothing to do. Otherwise, change no data
without a developer. When you're done, delete `audit-output.txt`.

---

### 4i. Change an account's email (sign-in recovery)

Since TASK-1116, nobody signs in to an account unless Google or GitHub vouches
for that account's own email. So someone whose address changed at their
provider since they first signed in (a renamed Google account, or a new
primary email on GitHub) gets "This account can't sign in here. Ask your admin
for help." The host log has a `sign-in refused` line with
`"code":"email_mismatch"` from the time they tried. There's no screen for
fixing that. This step is the way back: it sets the account's email to the
address their provider vouches for now.

It's also the fix for the accounts in section 6 of
[4h](#4h-audit-accounts-after-task-1116-sign-up-gate). Above all, a setup admin
whose email the wizard saved with capital letters (it kept them until
TASK-1116): sign-in looks emails up in lowercase, so it never finds that
account, and their first sign-in makes a new account without admin rights
instead. For them, the new email is the same address in lowercase.

The script changes the email on one account, inside one transaction, and
prints the account before and after the change. It touches nothing else: not
the account's sign-in methods, not its sessions. Its output names a person,
so keep it out of tickets and chat.

**This changes who can sign in to the account.** Afterwards, whoever holds the
new address at Google or GitHub can sign in as this person and see everything
the account can see. Whoever holds the old address can't. Change it for the
wrong person, or to the wrong address, and you've handed someone's account to
a stranger. So before you run anything:

1. **Confirm it's really them, through a channel you already trust.** Talk to
   them in person or on a video call, or message them somewhere you already
   know is them. Not by email to the new address, and not on the strength of a
   message that only says it's them. Ask what address their Google or GitHub
   account shows now, and write it down exactly.
2. **Check the new address can sign in here.** For a member (not an admin), it
   has to be inside that provider's allowed domains (4h, section 0 shows
   them). And it has to be all lowercase plain ASCII. The sign-in compares
   nothing else, so the script refuses anything else.

**Every `kubectl` command names its context**, as in 4f to 4h. Set it once,
check, then copy-paste:

```bash
KCTX=<your GKE context>        # kubectl config get-contexts
NS=ax-next
kubectl --context "$KCTX" get deploy ax-next-host -n "$NS"   # must be the cluster you mean
```

#### Step 1: load the script and the two addresses

Work from the repo root of a checkout that has the script: the TASK-1116
branch until it merges, `main` after. `OLD_EMAIL` is the account's email
exactly as it's stored, capitals included (4h prints it that way). `NEW_EMAIL`
is the address you confirmed with the person, in lowercase.

```bash
OLD_EMAIL='<the account email now>'
NEW_EMAIL='<the confirmed new address>'
git log -1 --oneline -- packages/auth-better/sql/change-account-email.sql   # must print a commit
kubectl --context "$KCTX" create configmap change-account-email -n "$NS" \
  --from-file=change.sql=packages/auth-better/sql/change-account-email.sql \
  --from-literal=old_email="$OLD_EMAIL" --from-literal=new_email="$NEW_EMAIL"
```

`AlreadyExists` means an earlier try left one behind. Delete it (the last
command in Step 4) and create it again, so the pods read these two addresses.

#### Step 2: dry run

This changes nothing: the script makes the change inside a transaction, shows
it, then rolls it back. The pod reads the database URL from the existing
`ax-next-db` Secret, as in 4g and 4h, and the two addresses from the
ConfigMap, so nobody edits the YAML below.

```bash
kubectl --context "$KCTX" create -n "$NS" -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: change-account-email-check
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  volumes:
    - name: change
      configMap: { name: change-account-email }
  containers:
    - name: psql
      image: postgres:17
      volumeMounts:
        - { name: change, mountPath: /sql, readOnly: true }
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
        - name: OLD_EMAIL
          valueFrom: { configMapKeyRef: { name: change-account-email, key: old_email } }
        - name: NEW_EMAIL
          valueFrom: { configMapKeyRef: { name: change-account-email, key: new_email } }
      command: ["sh", "-c"]
      args:
        - |
          # The DSN says sslmode=no-verify (a node-postgres spelling, Step 4a);
          # libpq wants require.
          psql "${DATABASE_URL%%\?*}?sslmode=require" -X -v ON_ERROR_STOP=1 -v old_email="$OLD_EMAIL" -v new_email="$NEW_EMAIL" -f /sql/change.sql
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/change-account-email-check -n "$NS" --timeout=120s \
  || kubectl --context "$KCTX" describe pod change-account-email-check -n "$NS"
kubectl --context "$KCTX" logs change-account-email-check -n "$NS"
kubectl --context "$KCTX" delete pod change-account-email-check -n "$NS"
```

Read the log before you go on:

- `== The account now` shows exactly one account, and it's the person you
  talked to: their name, the old address, the sign-in methods you'd expect.
- Then `UPDATE 1`, then `== The account after the change` with the new
  address and nothing else different.
- It ends with `Dry run: nothing was changed. Run again with -v apply=1 to change it.`
  and then `ROLLBACK`.

If it has a line starting `Stopped:` instead, nothing was changed, the pod
ends `Failed`, and the wait times out and prints the pod's `describe` output:

- `Stopped: no account has exactly that email. Nothing was changed.` The old
  address isn't spelled the way the account stores it. Copy it from the 4h
  output, capitals included, and start again from Step 1.
- `Stopped: the new email must be all lowercase plain ASCII with one @. Nothing was changed.`
  Write the new address in lowercase and start again from Step 1. If it really
  has a character beyond plain ASCII (an accented letter, say), this person
  can't sign in here at all: the sign-in refuses such addresses.
- `Stopped: another account already has that email. Nothing was changed. Ask a developer.`
  Usually the person already signed in with the new address, and that made a
  second, separate account (for a setup admin, one without admin rights).
  Which account to keep, and what to move, is a developer's call. Stop here.

#### Step 3: change it

This is the Step 2 pod with two changes: it's named
`change-account-email-apply`, and its psql line adds `-v apply=1`. It's written
out in full so nobody edits YAML by hand against prod.

```bash
kubectl --context "$KCTX" create -n "$NS" -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: change-account-email-apply
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  volumes:
    - name: change
      configMap: { name: change-account-email }
  containers:
    - name: psql
      image: postgres:17
      volumeMounts:
        - { name: change, mountPath: /sql, readOnly: true }
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
        - name: OLD_EMAIL
          valueFrom: { configMapKeyRef: { name: change-account-email, key: old_email } }
        - name: NEW_EMAIL
          valueFrom: { configMapKeyRef: { name: change-account-email, key: new_email } }
      command: ["sh", "-c"]
      args:
        - |
          # The DSN says sslmode=no-verify (a node-postgres spelling, Step 4a);
          # libpq wants require.
          psql "${DATABASE_URL%%\?*}?sslmode=require" -X -v ON_ERROR_STOP=1 -v apply=1 -v old_email="$OLD_EMAIL" -v new_email="$NEW_EMAIL" -f /sql/change.sql
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/change-account-email-apply -n "$NS" --timeout=120s \
  || kubectl --context "$KCTX" describe pod change-account-email-apply -n "$NS"
kubectl --context "$KCTX" logs change-account-email-apply -n "$NS"
kubectl --context "$KCTX" delete pod change-account-email-apply -n "$NS"
```

It worked only if the wait printed `pod/change-account-email-apply condition met`
and the log has `UPDATE 1` and ends with `COMMIT`. If anything failed before
the commit, the database rolled the whole change back, and nothing was
written.

#### Step 4: verify and clean up

- Ask the person to sign in. They should land in their own account, with
  their agents and conversations. If they're turned away again, the newest
  `sign-in refused` line in the host log says why:

```bash
kubectl --context "$KCTX" logs deploy/ax-next-host -n "$NS" --since=1h | grep 'sign-in refused'
```

- Delete the ConfigMap, which holds both addresses:

```bash
kubectl --context "$KCTX" delete configmap change-account-email -n "$NS"
```

To undo, run all of 4i again (Steps 1 to 4) with the two addresses swapped,
after the same check with the person.

**On kind, instead of Steps 1 to 4**, the host image has psql and the
database is in the cluster, so pipe the file in directly. Don't mix this with
the prod steps above: it sets its own context. This is the dry run; add
`-v apply=1` to change it:

```bash
KCTX=kind-ax-next-dev
kubectl --context "$KCTX" exec -i -n ax-next deploy/ax-next-host -- psql -U ax-next -d ax-next -X -v ON_ERROR_STOP=1 -v old_email=old@example.com -v new_email=new@example.com -f - < packages/auth-better/sql/change-account-email.sql
```

---

### 4j. Upgrading to shared skills

Skills used to sit on single agents. From this release on, a skill belongs to a
person or to the company. A person's skill is known by all of that person's
agents, a company skill by everybody's, and nobody installs or attaches
anything. The first start of the new host moves what's there. That move happens
once, on its own, and there's no button to undo it. So this section has you look
first, then deploy, then check.

**What people will see afterwards.** Say this in the release notice:

- A skill somebody had on one of their agents now works with all of them.
- **Every company skill now works for everyone's agents**, also one that was
  only attached to a few (Step 2 lists them).
- Skills that agents wrote by themselves are now their person's skills. They're
  on the new **Skills** page, where they can be edited and deleted.
- When somebody who can't use an agent asks its Slack bot something, the bot
  has only the company's skills. It used to answer them with the skills of
  whoever connected it.
- A skill doesn't bring connectors any more. Agents keep the ones they had
  through a skill, now as their own, and removing one sticks.
- Once a week an agent looks back at its person's chats and may suggest a skill
  on Today. It only does this for agents that nobody else can use, and each
  agent has a switch for it (**Suggest skills**, under Advanced in its
  settings). It isn't there if people can't add skills of their own on your
  install.
- Two kinds of skills an agent had stay behind, and no page shows them any more:
  the ones the safety check had stopped (Step 1 counts them), and the ones from
  somewhere else that still waited for somebody's yes (Step 2 lists them).
- A question from before the release that asks to install a skill no longer
  works. It goes away by itself within two days. A tab that was open during the
  release needs a reload.

**Every `kubectl` command names its context**, as in 4f to 4i. Set it once,
check, then copy-paste:

```bash
KCTX=<your GKE context>        # kubectl config get-contexts
NS=ax-next
PROJECT_ID=<your GCP project>  # for the backups in Step 3
kubectl --context "$KCTX" get deploy ax-next-host -n "$NS"   # must be the cluster you mean
```

#### Step 1: see what the move will do

Do this before the deploy, while the old release is running. It needs the new
image in your registry ([Step 2](#step-2--build-and-push-the-image)) and nothing
else of the new release.

**It changes nothing.** The new image reads the database in one read-only
transaction, works out the move with the move's own code, and prints it. It
starts no part of the app. So it needs no backup, and it's safe while people are
working.

**Its output names people's skills, agents and connectors.** It never prints
what a skill says, or a key. Still, keep it out of tickets and chat.

```bash
NEW_IMAGE=<repository>:<tag>   # the image you're about to release
kubectl --context "$KCTX" create -n "$NS" -f - <<YAML
apiVersion: v1
kind: Pod
metadata:
  name: shared-skills-preview
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  containers:
    - name: preview
      image: $NEW_IMAGE
      args: ["node", "/opt/ax-next/host/dist/main.js", "admin", "preview-shared-skills"]
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/shared-skills-preview -n "$NS" --timeout=300s \
  || kubectl --context "$KCTX" describe pod shared-skills-preview -n "$NS"
kubectl --context "$KCTX" logs shared-skills-preview -n "$NS" > move-preview.txt   # names people: delete when done
kubectl --context "$KCTX" delete pod shared-skills-preview -n "$NS"
```

**On kind**, the database is in the cluster. Run it from a built checkout of the
release instead, with the database forwarded in another terminal:

```bash
KCTX=kind-ax-next-dev
kubectl --context "$KCTX" port-forward -n ax-next svc/ax-next-postgresql 5432:5432   # leave it running
```

```bash
PGPASS=$(kubectl --context "$KCTX" get secret -n ax-next ax-next-postgresql -o jsonpath='{.data.password}' | base64 -d)
DATABASE_URL="postgresql://ax_next:$PGPASS@localhost:5432/ax_next" \
  node packages/cli/dist/main.js admin preview-shared-skills
```

It starts with "This command only reads. Nothing was changed." and one sentence
on how far the move is. Before the release that's `No release with this move has started on this database yet.`
If the log is one line about an error code instead, it couldn't read the
database, and the code says why.

Then two lists:

- **CONNECTORS.** For each agent, the connectors it gets as its own (`adds`),
  and the ones it doesn't get (`leaves out`) with the reason:
  - `excluded`: somebody took it off this agent. It stays off, as they wanted.
  - `others-use-agent`: only the owner's own skills name it, and other people use
    the agent. Adding it would give it to all of them.
  - `another-person`: only the skills of someone who isn't the owner name it. You
    can see this on an agent nobody else uses any more, too.
  - `connector-gone`, `connector-corrupt`: there is no such connector any more,
    or its row can't be read.
  - `needs-key`, `needs-sign-in`: somebody has to add a key or sign in on that
    agent first. A skill never got an agent past that, so it didn't work there
    before either.
  - `attachment-cap`: the agent has as many connectors as it can have.

  `only a draft names it` marks what comes only from a skill the agent wrote by
  itself. If one of those surprises you, the agent's owner can remove the
  connector after the release.
- **SKILLS.** Which drafts become whose skills, which skills get a new id
  because AX keeps the old one for itself, and which can't be read and stay as
  they are. The last line counts the drafts the safety check had stopped. They
  don't move.

If it says **THESE AGENTS CAN'T BE READ**, stop and ask a developer. The move
passes those agents by for good, so their rows need a repair before the
release, not after.

#### Step 2: five more things to look at

One more read-only pod, for what the move doesn't cover. Work from the repo
root of a checkout of the release.

```bash
git log -1 --oneline -- presets/k8s/sql/before-shared-skills.sql   # must print a commit
kubectl --context "$KCTX" create configmap before-shared-skills -n "$NS" \
  --from-file=look.sql=presets/k8s/sql/before-shared-skills.sql
kubectl --context "$KCTX" create -n "$NS" -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: before-shared-skills
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  volumes:
    - name: look
      configMap: { name: before-shared-skills }
  containers:
    - name: psql
      image: postgres:17
      volumeMounts:
        - { name: look, mountPath: /sql, readOnly: true }
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
      command: ["sh", "-c"]
      args:
        - |
          # The DSN says sslmode=no-verify (a node-postgres spelling, Step 4a);
          # libpq wants require.
          psql "${DATABASE_URL%%\?*}?sslmode=require" -X -v ON_ERROR_STOP=1 -f /sql/look.sql
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/before-shared-skills -n "$NS" --timeout=120s \
  || kubectl --context "$KCTX" describe pod before-shared-skills -n "$NS"
kubectl --context "$KCTX" logs before-shared-skills -n "$NS" >> move-preview.txt
kubectl --context "$KCTX" delete pod before-shared-skills -n "$NS"
kubectl --context "$KCTX" delete configmap before-shared-skills -n "$NS"
```

The log ends with `ROLLBACK`. If it ends with an `ERROR:` line, nothing was read
in full.

- **`== 1. Company skills, which everyone's agents will have`.** Where
  `every_agent_has_it` is `f`, only the agents it was attached to had it until
  now. Go through those with an admin. One that isn't fit for everyone has to go
  before the release: take it off its agents, then delete it under Settings →
  Skills (the old release refuses while an agent still has it). If only one agent
  should do that job, its steps belong in that agent's Instructions.
- **`== 2. Bots in Slack channels that lose a private skill when someone from outside asks`.**
  One row for each skill of the person the bot runs as (`runs_as`).
  `has_answered_outsiders` is `t` where that has really happened. Ask that person
  whether the bot needs the skill for outsiders. If it does, they share it with
  everyone right after the release: the skill's page, **Share**, and an admin's
  yes on Today. Then everyone's agents have it, so it must hold nothing private.
- **`== 3. Requests to share a skill that nobody has answered`.** They survive
  the release, and admins find them on their Today page.
- **`== 4. Default routines that have stopped, and start again with the release`.**
  A bug stopped a workspace default, the heartbeat included, for every agent that
  already had it when an admin saved it. The release fixes that, so the agents
  counted here run it again. They start spread over one interval, not all at
  once, and what they missed isn't made up. Expect the model use that goes with
  it. If nobody wants one of them any more, switch it off under Settings →
  Routines → Workspace defaults first.
- **`== 5. Skills agents got from somewhere else, that nobody has said yes to`.**
  They don't move, and no page of the new release shows them. If the person in
  `waits_for` wants to keep one, they open Settings → Skills on the old release and
  choose **Edit** on it. That makes it a skill of their own, and those move.

#### Step 3: back up

The move has no undo of its own. **The only way back to what's in the database
now is a backup of it.** Take both backups of
[4f, Step 1](#step-1-back-up-first), and don't go on until both show a fresh
one. If the release passes `--set auth.secret` or one of the other two keys, do
[4c](#4c-before-every-upgrade-check-the-backup-matches-the-live-cluster) as well.

#### Step 4: deploy

As in [4f, Step 2](#step-2-deploy): runner pods first, then `helm upgrade`. Two
things matter more than usual this time:

- **Host and sandbox come from the same image.** The new runner fetches skills
  from the host while it starts, and the new host no longer sends them any other
  way. A runner of the old release on a new host would work without anybody's
  skills. The chart has one value for both, so this only goes wrong if you
  override one of them, or leave old runner pods alive.
- **Only one new host starts at a time.** Two that start together on this
  database can trip over each other while they create the new tables, and one of
  them then fails to start. Our chart can't do that: it allows one replica and
  stops the old pod before it starts the new one. If you deploy some other way,
  start one host, wait until it's ready, and then start the rest.

The host may take up to 20 seconds longer than usual to become ready, because it
starts with the move. If the move needs more time than that, the host goes on
without waiting, and the move carries on behind it.

#### Step 5: check

```bash
kubectl --context "$KCTX" rollout status deploy/ax-next-host -n "$NS"
kubectl --context "$KCTX" logs deploy/ax-next-host -n "$NS" | grep -E 'shared_skills_move|skills_move_'
```

Look for `agents_shared_skills_move_done`. It says how many connectors and
skills moved, which should be what Step 1 listed. Between Step 1 and now people
kept working, so a small difference is normal. Then, as somebody with a skill
that an agent wrote: open **Skills** and see it there, start a chat with another
agent, and ask for the job. Delete `move-preview.txt` when you're done.

Other lines you may see:

- `agents_shared_skills_move_continues`: it takes longer than 20 seconds. Wait
  for `done`.
- `skills_move_skipped`, `agents_shared_skills_move_left_out`: what Step 1 listed
  as unreadable or left out. Nothing to do.
- `agents_shared_skills_move_failed`, `skills_move_failed`,
  `agents_shared_skills_move_unfinished`: something didn't work. What did work
  stays, and the host tries the rest again after a minute, five times.
- `agents_shared_skills_move_given_up`: it still isn't finished after six tries.
  The app runs, but some agents may lack a connector or a skill they had. The
  lines before it carry ids and an error code. Fix the cause, then restart the
  host, runner pods first
  ([Restarting the host pod](README.md#restarting-the-host-pod-delete-the-runner-pods-first)):
  every start goes on where the last one stopped.

If you watch the log for `skill_quarantined`, change that to `skill_scan_hit`.
It's the same safety check, but it holds nothing back any more: it warns whoever
is about to save or share the skill.

#### If you have to go back

The old release starts on the new database, so going back to its image works. But
it doesn't undo the move:

- Skills that moved stay with their person. The old release no longer shows them
  on the agent that wrote them, and uses them on an agent only once somebody
  adds them there.
- Agents keep the connectors they got.
- Skills people made, changed or shared on the new release stay as they are.
- **The weekly look-back stays on.** The release turned it on, and the old one had
  it off. On the old release it runs for every agent, also the ones several people
  use. Each run costs model use and puts the old "install a skill" question on
  Today, which says nothing about what's in the skill. Nothing starts right away:
  an agent that hasn't had its first look-back yet gets it seven days after the
  release, and all of those start together. So there's time for no. 4 below, but
  don't forget it.

**In a new shell, set `KCTX`, `NS` and `PROJECT_ID` again first**, as at the top of
this section. `kubectl` takes an empty `--context ""` as "the current one", and that
can be another cluster.

In this order:

**1. The runner pods.** A new runner can't get its skills from the old host. With
`sandbox.backend=agent-sandbox`, delete the cold sessions' Sandboxes first, as in
[4f, Step 2](#step-2-deploy).

```bash
kubectl --context "$KCTX" delete pods -n ax-next-runners -l app.kubernetes.io/component=ax-next-runner
```

**2. The old image**, for host and runners. In a checkout of the old release, run
the `helm upgrade` you released it with, `image.tag` and all
([Write the overrides and install](#write-the-overrides-and-install)), with
`--kube-context "$KCTX"`. Then:

```bash
kubectl --context "$KCTX" rollout status deploy/ax-next-host -n "$NS"
```

**3. The storage-helper pods**, if the shared runner pool is on
(`sandbox.sharedPool.enabled`). They don't restart by themselves, and a helper from
another release than the host's can refuse its sessions.

```bash
kubectl --context "$KCTX" delete pods -A -l ax.io/storage-helper
```

**4. The look-back.** As an admin, switch `skill-reflection` off under Settings →
Routines → Workspace defaults.

Then send one chat message to see that it works. **While you're on the old release,
don't say yes to a request to share a skill.** The old release doesn't know who
wrote the company's skills, so a yes can put one person's text under another
person's name. The requests wait.

**To get exactly what was there before**, you need the database from Step 3 too.
**That loses everything anybody did since the backup**, chats included. So ask
yourself first whether going back to the old image is enough. If it isn't, do 1 to
3 above first: if the new host ever starts on the restored database, it runs the
move again. Then stop the host:

```bash
kubectl --context "$KCTX" scale deploy/ax-next-host -n "$NS" --replicas=0
kubectl --context "$KCTX" wait --for=delete pod -l app.kubernetes.io/name=ax-next-host -n "$NS" --timeout=180s
```

Delete the runner pods once more, as in no. 1. The old host has been serving since
no. 2, so there can be new ones, and nothing sweeps a runner pod that is still running.

Restore into a new instance and point the `ax-next-db` Secret at it, as the end of
[Restoring for real](#restoring-for-real) says. **We have never rehearsed that half
of a restore**, so read it twice. Then start the host, which is the old one by now:

```bash
kubectl --context "$KCTX" scale deploy/ax-next-host -n "$NS" --replicas=1
kubectl --context "$KCTX" rollout status deploy/ax-next-host -n "$NS"
```

In that database the look-back is as it was before the release.

#### Going forward again

**In a new shell, set `KCTX`, `NS` and `PROJECT_ID` again first**, for the same reason
as on the way back.

After a database restore, begin at Step 1: the move runs as if for the first time.

If you only went back to the old image, the move is marked as done and doesn't run
by itself. What agents wrote on the old release would then be on no page: not a new
skill, and not a new version of one that had moved. So do this too:

**1. Tell the move to look for skills once more, before the new image starts:**

```bash
kubectl --context "$KCTX" create -n "$NS" -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: shared-skills-again
spec:
  restartPolicy: Never
  automountServiceAccountToken: false
  containers:
    - name: psql
      image: postgres:17
      env:
        - name: DATABASE_URL
          valueFrom: { secretKeyRef: { name: ax-next-db, key: url } }
      command: ["sh", "-c"]
      args:
        - |
          psql "${DATABASE_URL%%\?*}?sslmode=require" -X -v ON_ERROR_STOP=1 \
            -c "UPDATE agents_v1_moves SET done_at = NULL WHERE name = 'shared-skills-1' AND agent_id IS NULL;"
YAML
kubectl --context "$KCTX" wait --for=jsonpath='{.status.phase}'=Succeeded pod/shared-skills-again -n "$NS" --timeout=120s \
  || kubectl --context "$KCTX" describe pod shared-skills-again -n "$NS"
kubectl --context "$KCTX" logs shared-skills-again -n "$NS"   # UPDATE 1
kubectl --context "$KCTX" delete pod shared-skills-again -n "$NS"
```

Don't delete that row instead. The move would then work out the connectors again
too, and give agents back the ones people have taken off them.

**2. Deploy the new image** as in [Step 4](#step-4-deploy), and look for
`agents_shared_skills_move_done` in the log, as in Step 5.

**3. Switch the look-back on again** if you switched it off: `skill-reflection`, in
the same place. The release does that only once.

**4. Connectors, by hand.** If somebody added a skill to an agent while the old
release was back, or an agent wrote one, that agent doesn't get the skill's
connectors. Its owner adds them on the agent's Connectors page, or the agent asks when
it needs one.

**What people see then:** a skill an agent wrote in between is on their Skills page.
If the agent rewrote one that had already moved, both are there: the one they had,
unchanged, and the new version beside it. That one is named after the agent, or gets a
number: "Weekly report (Fern)" or "Weekly report (2)". They keep the one they want and
delete the other.

#### Databases that ran this branch before it was released

Only for people who tried it on their own machine. Real installs never had these.

- **Ran `db093d9ed` or `4456f421a`:** the table of the move is missing columns.
  Run `DROP TABLE agents_v1_moves;` and restart the host.
- **Ran `a56490a51`, or anything after it up to `f5706b31d`:** a column for the
  look-back may be missing. Run
  `DELETE FROM routines_schema_versions WHERE version = 23;` and restart the host.
- **Ran `65c28c678` or `a56490a51`:** everything works, but the look-back keeps
  an earlier version of its instructions. Start with a fresh database if you want
  the released ones.

---

## Step 5 — Static IP, DNS, and the managed certificate

### 5a. Reserve a global static IP

```bash
gcloud compute addresses create ax-next-ip --global --project=$PROJECT_ID
gcloud compute addresses describe ax-next-ip --global --project=$PROJECT_ID \
  --format='value(address)'
```

### 5b. Point DNS at it

Create an **A record** for `$DOMAIN` → that IP (in Cloud DNS or your registrar).
The managed certificate won't go Active until this resolves, so do it now.

### 5c. Create the ManagedCertificate

Google-managed certs attach via a CRD + an Ingress annotation — not a Kubernetes
TLS secret. Apply this (matches the names in the overlay):

```bash
cat <<EOF | kubectl apply -f -
apiVersion: networking.gke.io/v1
kind: ManagedCertificate
metadata:
  name: ax-next-cert
  namespace: ax-next
spec:
  domains:
    - $DOMAIN
EOF
```

### 5d — The content site: a second hostname and certificate

Agents can publish web pages and images ("artifacts"). We show those from a
**second site**, never from the app's own domain. An artifact page runs
whatever scripts the agent wrote, and we'd rather it never got anywhere near
your users' sign-in cookies. A different site is how browsers keep the two apart.

**It must be a different registrable domain, not a subdomain.** Cookies set for
`ax.example.com` can be shared with `content.ax.example.com`, and both live
under `example.com`. So use something like `ax-usercontent.example.net` next to
`ax.example.com`, the way other products put user content on a separate
domain. The chart refuses to render if the content hostname equals your
`ingress.host` or sits under it (or above it), and the host refuses to boot
on the same mistakes against `contentOrigin.frameAncestors`. Neither can tell
two siblings under one registrable domain apart (`a.example.com` vs
`b.example.com`), so that part is on us.

**Picking the domain.** Register one you control and keep it for user content
only: nothing else, no app, no mail, no other services on it. The usual shape
is your name plus "usercontent" on its own domain (`ax-usercontent.example.net`,
or `examplecontent.com`). Use the bare domain or a name under it; either works.
Two don't: a subdomain of the app's domain (cookies again), and a host on a
shared platform domain you don't own, since other tenants there could set
cookies or serve pages from your "site".

```bash
CONTENT_DOMAIN=<your content domain>   # e.g. ax-usercontent.example.net
```

1. **DNS.** Create an **A record** for `$CONTENT_DOMAIN` pointing at **the same
   static IP** as `$DOMAIN` (5a). The Ingress serves both hostnames from one
   load balancer and routes by host.
2. **Certificate.** A second ManagedCertificate, so each domain gets its own
   cert:

   ```bash
   cat <<EOF | kubectl apply -f -
   apiVersion: networking.gke.io/v1
   kind: ManagedCertificate
   metadata:
     name: ax-next-content-cert
     namespace: ax-next
   spec:
     domains:
       - $CONTENT_DOMAIN
   EOF
   ```

3. **Overlay.** `gke-values.yaml` already lists both certificates in the
   Ingress annotation (`ax-next-cert,ax-next-content-cert`), and ships
   `contentOrigin.*` **empty**, so the render fails until you set them in your
   overrides (Step 6). That's on purpose: an upgrade can't quietly ship a
   placeholder domain or point the Ingress at a certificate that doesn't exist
   yet. With the Ingress on, the chart also wants `publicOrigin` to be `https://`
   (an `http` frame inside the `https` app is blocked as mixed content) and
   `frameAncestors` to include the app's own origin (`https://$DOMAIN`). The
   chart then adds an Ingress
   rule for `$CONTENT_DOMAIN` that goes to the host's `content-http` port
   (9091). The load balancer health-checks it at `GET /`, which answers 200.

The host must stay at **one replica**. It signs the short-lived artifact view
links with a key it makes at start and keeps only in memory, so a second
replica would refuse the first one's links. (The chart already pins
`replicas: 1` for chat.) A restart retires links in flight. Viewers just
fetch fresh ones.

**Upgrading an existing deployment to the artifacts release? Back up the DB
first.** The artifacts migration drops legacy columns, and a backup is the only
undo there is:

```bash
gcloud sql backups create --instance=ax-next-db --project=$PROJECT_ID
gcloud sql backups list --instance=ax-next-db --project=$PROJECT_ID --limit=1   # status SUCCESSFUL
```

Don't upgrade until the newest backup says `SUCCESSFUL`. And add the
`contentOrigin.*` overrides first: without them `helm upgrade` stops at render
time with `set contentOrigin.publicOrigin=https://<a domain that is not ingress.host>`.

**Upgrading with `--reuse-values`?** Then Helm reuses the *old* release's values
and ignores anything new in `gke-values.yaml`. Two things the old release
doesn't have need saying out loud: the content origin, and the second
certificate in the Ingress annotation. (The content port itself is fine: the
chart falls back to 9091 when the old values don't mention it.)

```bash
helm upgrade ax-next deploy/charts/ax-next \
  --kube-context "$KCTX" \
  --namespace ax-next \
  --reuse-values \
  --set contentOrigin.publicOrigin="https://$CONTENT_DOMAIN" \
  --set "contentOrigin.frameAncestors={https://$DOMAIN}" \
  --set 'ingress.annotations.networking\.gke\.io/managed-certificates=ax-next-cert\,ax-next-content-cert'
```

The backslashes are load-bearing, and yes, they're ugly. `\.` keeps the
annotation name in one piece (unescaped, Helm would read every dot as a nested
key), and `\,` keeps the two certificate names in one value (unescaped, Helm
would read the comma as the start of another `--set`). If you renamed the certs
in 5c or above, use your names. Set `KCTX=<your GKE context>` first (`kubectl config get-contexts`), and
check it names the cluster you mean to upgrade.

Want to see it before it lands? Swap `helm upgrade` for `helm template` (drop
`--reuse-values` and `--kube-context`, add your usual `-f` files), and look for
`ax-next-content-cert` in the Ingress and `9091` in the host Deployment.

---

## Step 6 — Edit the overlay and install

### Provision the user-files Filestore (required)

Every agent gets a home directory, `/files`, where it keeps the user's working
files. It lives on an NFS export, which on GKE is a Filestore share, and it is
the only durable copy of those files. So it is not optional: the chart refuses
to render (`helm template` and `helm install` both fail) until
`sandbox.filestore.server` points at one.

Give it a **dedicated** instance. It is separate from the memory share in
[Provision the NFS export](#provision-the-nfs-export) below, and the chart
checks that the two never name the same server + export path.

Create it so that **only the cluster's nodes** can mount it. Out of the box a
Filestore share lets anything on the VPC mount it, and that includes every pod.
The kubelet mounts `/files` for each pod from the node's own address, so a
node-only export loses nothing and refuses a pod that tries to speak NFS
itself. The details, and why `no_root_squash` stays, are in
[Restrict the user-files export to the nodes](#restrict-the-user-files-export-to-the-nodes).

Pick the instance's name and zone once. Everything after this reads them from
`$FS_INSTANCE` and `$FS_ZONE` instead of typing a name, because a typed name is
how these docs ended up describing an instance prod doesn't have:

```bash
export FS_INSTANCE=ax-next-userfiles   # any name you like
export FS_ZONE=us-central1-a           # a zone in your cluster's region
export CLUSTER=<cluster-name>
export CLUSTER_LOCATION=<zone-or-region>   # the cluster's zone, or its region if regional

# The node subnet's primary range (read-only lookups). --location takes a zone
# or a region; --region would 404 on a zonal cluster and leave this empty.
NODE_SUBNET=$(gcloud container clusters describe "$CLUSTER" \
  --location "$CLUSTER_LOCATION" --project $PROJECT_ID --format='value(subnetwork)')
NODE_RANGE=$(gcloud compute networks subnets describe "$NODE_SUBNET" \
  --region $REGION --project $PROJECT_ID --format='value(ipCidrRange)')
echo "node range: $NODE_RANGE"

# Only write the file and create the instance when the range is real. An empty
# range means a wrong cluster name or location; fix that and re-run.
if [ -n "$NODE_RANGE" ]; then
cat > files-export.json <<EOF
{
  "--file-share": {
    "name": "vol1",
    "capacity": "1TB",
    "nfs-export-options": [
      {"ip-ranges": ["$NODE_RANGE"], "access-mode": "READ_WRITE", "squash-mode": "NO_ROOT_SQUASH"}
    ]
  }
}
EOF

gcloud filestore instances create "$FS_INSTANCE" \
  --project=$PROJECT_ID \
  --zone="$FS_ZONE" \
  --tier=BASIC_HDD \
  --network=name=default \
  --flags-file=files-export.json
else
  echo "NODE_RANGE is empty: not creating anything." >&2
fi
```

Read back its IP. It goes into `gke-values.local.yaml` in the next step:

```bash
gcloud filestore instances describe "$FS_INSTANCE" \
  --project=$PROJECT_ID --zone="$FS_ZONE" \
  --format='value(networks[0].ipAddresses[0])'
```

The share name `vol1` is the export path `/vol1`, which `gke-values.yaml`
already sets.

**Already have the share?** Then don't guess its name: look it up from the IP
the live release mounts. This is read-only, and it is the line every later
Filestore command on this page expects you to have run in the same shell:

```bash
FS_IP=$(helm get values ax-next -n ax-next --kube-context <your GKE context> -a -o json \
  | jq -r '.sandbox.filestore.server // empty')
# `=` on purpose: `:` is a loose match, so one IP can also find a longer one.
[ -n "$FS_IP" ] && read -r FS_INSTANCE FS_ZONE <<<"$(gcloud filestore instances list \
  --project=$PROJECT_ID --filter="networks.ipAddresses=$FS_IP" \
  --format='value(name.basename(),name.segment(3))')"
export FS_INSTANCE FS_ZONE
echo "user-files Filestore: ${FS_INSTANCE:-?} in ${FS_ZONE:-?} at ${FS_IP:-?}"   # no ? allowed
```

### Restrict the user-files export to the nodes

Every agent's files live on this one share. Each runner sees only its own
folder, because the kubelet mounts the share with a per-agent `subPath`. But a
share open to the whole VPC lets any pod mount the **whole** share itself, and
then read or write every other agent's files. A compromised runner would be
that pod. So we close it twice:

1. **The chart** (since TASK-1003) gives runner pods no NFS egress at all.
   Only the short-lived pods that read or clean up files for the host
   (`app.kubernetes.io/component: ax-next-userfiles`) keep it, plus the host's
   own read-only mount when `sandbox.filestore.hostReadPath` is set.
2. **The export** admits only the node subnet's primary range. Every
   legitimate mount (runner volumes, the host's read mount, the one-shot file
   pods, the shared-pool storage helper) is a kubelet mount and arrives from a
   node address. On a VPC-native cluster, pods get addresses from a separate
   secondary range, so a pod's own NFS connection is refused.

**Why `no_root_squash` stays.** Two jobs need root on the share. The first time
an agent's folder is mounted, the kubelet creates it as `root:root`, and a small
init step running as root hands it to the runner's user (uid 1000). And when an
agent is deleted, a reclaim pod running as root removes its folder, including
anything the agent locked down with `chmod`. Root squash breaks both. It also
would not buy much. This kind of NFS trusts whatever user id the client
claims, and every agent's files belong to uid 1000. So any client the export
admits can already read and write every agent's files by claiming uid 1000;
squashing root would only protect the few root-owned entries. The real control
is *which clients are admitted*: node addresses only, never a pod.

**What this cannot see.** Anything that holds a node address is admitted with
full access: root on any node, any `hostNetwork` pod, and any other VM in the
node subnet. And if your cluster rewrites pod traffic to the node's address on
its way to the Filestore IP (IP masquerade, pre-check 4 below), the export
cannot tell a pod from a node and the NetworkPolicy is the only layer left.

#### Applying it to an existing deployment

Do the two halves separately, chart first, and check after each. Nothing here
deletes data, and each half has its own rollback that touches nothing else.
Every command names your GKE context explicitly. Don't lean on whatever
`kubectl` happens to point at. Run it all in **one** shell; later steps reuse
the variables.

```bash
export GKE_CONTEXT=<your GKE context>
export CLUSTER=<cluster-name>
export CLUSTER_LOCATION=<zone-or-region>   # the cluster's zone, or its region if regional

FS_VALUES=$(helm get values ax-next -n ax-next --kube-context "$GKE_CONTEXT" -a -o json)
FS_IP=$(echo "$FS_VALUES" | jq -r '.sandbox.filestore.server // empty')
FS_PATH=$(echo "$FS_VALUES" | jq -r '.sandbox.filestore.exportPath // empty')
# The instance that serves that IP (same lookup as in "Provision the user-files Filestore").
[ -n "$FS_IP" ] && read -r FS_INSTANCE FS_ZONE <<<"$(gcloud filestore instances list \
  --project=$PROJECT_ID --filter="networks.ipAddresses=$FS_IP" \
  --format='value(name.basename(),name.segment(3))')"
PROBE_IMAGE=$(kubectl --context "$GKE_CONTEXT" -n ax-next get deploy ax-next-host \
  -o jsonpath='{.spec.template.spec.containers[0].image}')
echo "filestore: $FS_INSTANCE ($FS_ZONE) at $FS_IP:$FS_PATH  probe image: $PROBE_IMAGE"   # none may be empty
```

**Pre-checks (read-only):**

```bash
# 1. VPC-native: must print True. If it doesn't, pods and nodes are not in
#    separate ranges and the export restriction cannot separate them. Stop.
gcloud container clusters describe "$CLUSTER" --location "$CLUSTER_LOCATION" \
  --project $PROJECT_ID --format='value(ipAllocationPolicy.useIpAliases)'

# 2. The node range. An empty answer means a wrong name or location. Stop.
NODE_SUBNET=$(gcloud container clusters describe "$CLUSTER" \
  --location "$CLUSTER_LOCATION" --project $PROJECT_ID --format='value(subnetwork)')
NODE_RANGE=$(gcloud compute networks subnets describe "$NODE_SUBNET" \
  --region $REGION --project $PROJECT_ID --format='value(ipCidrRange)')
echo "node range: $NODE_RANGE"   # must not be empty; if it is, stop here

# 3. The premise: EVERY node's address is inside that range, in every node pool.
#    One node outside it would lose its mounts. Must print "all N nodes inside".
kubectl --context "$GKE_CONTEXT" get nodes \
  -o jsonpath='{range .items[*]}{.status.addresses[?(@.type=="InternalIP")].address}{"\n"}{end}' \
  | python3 -c 'import ipaddress,sys
net = ipaddress.ip_network(sys.argv[1])
addrs = sys.stdin.read().split()
if not addrs: sys.exit("read NO node addresses: wrong context or expired auth. Stop.")
out = [a for a in addrs if ipaddress.ip_address(a) not in net]
print("OUTSIDE the node range:", out) if out else print("all", len(addrs), "nodes inside", net)
sys.exit(1 if out else 0)' "$NODE_RANGE"

# 4. IP masquerade. With no ip-masq-agent ConfigMap, GKE leaves traffic to
#    private ranges (10/8, 172.16/12, 192.168/16, ...) unrewritten, so a pod
#    keeps its own address. If the ConfigMap exists, the Filestore IP must fall
#    inside one of its nonMasqueradeCIDRs.
kubectl --context "$GKE_CONTEXT" -n kube-system get configmap ip-masq-agent -o yaml

# 5. The share as it is today. Note the capacity: the update below must repeat
#    it exactly. Keep this file; it is your record of the old settings.
gcloud filestore instances describe "$FS_INSTANCE" --project=$PROJECT_ID \
  --zone="$FS_ZONE" --format=json | tee files-export-before.json
```

**The probe.** A runner-labelled pod that mounts the share read-only and lists
it, so the runner NetworkPolicy fences it exactly like a runner. Define it once.
`probe gvisor` lands on the runner node pool; `probe host` lands on the host's
node in the default pool. Each mount is fresh, which is the point: a pod that
is already running keeps the mount it has, so it proves nothing here.

```bash
probe() {
  local placement node rc
  case "$1" in
    gvisor) placement='runtimeClassName: gvisor' ;;
    host)
      node=$(kubectl --context "$GKE_CONTEXT" -n ax-next get pods \
        -l app.kubernetes.io/name=ax-next-host -o jsonpath='{.items[0].spec.nodeName}')
      [ -n "$node" ] || { echo "probe: cannot find the host pod's node" >&2; return 2; }
      placement="nodeName: $node" ;;
    *) echo "usage: probe gvisor|host" >&2; return 2 ;;
  esac
  kubectl --context "$GKE_CONTEXT" -n ax-next-runners delete pod \
    "files-mount-probe-$1" --ignore-not-found --wait --timeout=120s \
    || { echo "probe: could not delete the previous probe pod (see the error above)" >&2; return 2; }
  kubectl --context "$GKE_CONTEXT" -n ax-next-runners create -f - <<EOF || return 2
apiVersion: v1
kind: Pod
metadata:
  name: files-mount-probe-$1
  labels:
    ax.io/plane: execution
    app.kubernetes.io/component: ax-next-runner
spec:
  $placement
  restartPolicy: Never
  automountServiceAccountToken: false
  securityContext: {runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000}
  containers:
    - name: probe
      image: $PROBE_IMAGE
      command: ["/bin/sh", "-c", "ls /files >/dev/null && echo MOUNT-OK"]
      securityContext: {allowPrivilegeEscalation: false, capabilities: {drop: [ALL]}, readOnlyRootFilesystem: true}
      volumeMounts: [{name: files, mountPath: /files, readOnly: true}]
  volumes:
    - name: files
      nfs: {server: "$FS_IP", path: "$FS_PATH", readOnly: true}
EOF
  kubectl --context "$GKE_CONTEXT" -n ax-next-runners wait "pod/files-mount-probe-$1" \
    --for=jsonpath='{.status.phase}'=Succeeded --timeout=180s
  rc=$?
  if [ "$rc" -eq 0 ]; then
    kubectl --context "$GKE_CONTEXT" -n ax-next-runners logs "files-mount-probe-$1"
  else
    echo "PROBE FAILED. Read the Node: line and Events below before deciding why:" >&2
    kubectl --context "$GKE_CONTEXT" -n ax-next-runners describe pod "files-mount-probe-$1"
  fi
  kubectl --context "$GKE_CONTEXT" -n ax-next-runners delete pod "files-mount-probe-$1" --wait=false
  return $rc
}
```

A pass prints `MOUNT-OK` and returns 0. Exit 2 means the probe never ran, so it
says nothing about the mount. Read kubectl's error above it: a typo, an old
probe pod still terminating (rerun in a minute), or something that a rerun
won't fix (auth, admission, a missing `gvisor` RuntimeClass). Exit 1 means it ran and failed, and it prints the
pod's description first. Read its `Node:` line and Events before you blame the
network. The phase alone won't tell you: a mount failure also shows as
`Pending`.

- `FailedMount` / `MountVolume.SetUp failed ... mount failed`, with the
  container waiting in `ContainerCreating`: **a mount problem.** This is the
  only case the rollbacks below are for.
- `Node: <none>` and `FailedScheduling`: it never got a node. Not a mount
  problem.
- `ErrImagePull` / `ImagePullBackOff`: the image could not be pulled.
- The container `Terminated` with a non-zero exit code: the mount worked, but
  listing `/files` did not.

**Half 1: the chart.** Upgrade as usual (`helm upgrade` with your usual values).
Then `probe gvisor`, and do one real turn: ask an agent to write a file into
`/files` and check it appears in its Files tab. With shared pools on, most
sessions never use a cold runner; a session with a service-sidecar connector
does (see [SHARED-POOL-ACCEPTANCE.md](SHARED-POOL-ACCEPTANCE.md)). What this
looked like on our prod cluster is recorded at the end of Half 2.

If the probe shows a mount failure, or the turn cannot write `/files`, **do not
`helm rollback`**. That would also roll back the image, and the old image would
then run against a database the new one has already migrated. Put back just the
old reach instead, with a temporary policy. It gives runner pods what the chart
used to give them, and nothing else. Shared-pool standbys stay excluded, as they
always were; their files arrive through the storage helper, never over NFS:

```bash
kubectl --context "$GKE_CONTEXT" -n ax-next-runners apply -f - <<EOF
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: tmp-runner-nfs-rollback
spec:
  podSelector:
    matchLabels: {ax.io/plane: execution}
    matchExpressions:
      - {key: ax.io/shared-standby, operator: DoesNotExist}
  policyTypes: [Egress]
  egress:
    - to: [{ipBlock: {cidr: "$FS_IP/32"}}]
      ports:
        - {port: 2049, protocol: TCP}
        - {port: 2049, protocol: UDP}
        - {port: 111, protocol: TCP}
        - {port: 111, protocol: UDP}
EOF
```

Then repeat whatever failed: `probe gvisor` if it was the probe, the real turn
if it was the turn.

- **It now passes:** confirm it both ways before you believe it. Delete the
  policy and probe (it should fail again), then re-apply it and probe (it should
  pass). If that holds, the kubelet's mount *does* go through the pod's policy
  on your cluster. Keep `tmp-runner-nfs-rollback`, **do not start Half 2** (a
  node-only export would refuse those mounts too), and tell us.
- **It still fails:** the policy was not the cause. Delete it right away (it
  only hands runners NFS reach for nothing), then read the probe's describe
  output, or the failed session's runner pod if it was the turn:

  ```bash
  kubectl --context "$GKE_CONTEXT" -n ax-next-runners delete networkpolicy tmp-runner-nfs-rollback
  kubectl --context "$GKE_CONTEXT" -n ax-next-runners get pods \
    -l app.kubernetes.io/component=ax-next-runner          # find the session's pod
  kubectl --context "$GKE_CONTEXT" -n ax-next-runners describe pod <that pod>
  ```

Only start Half 2 once Half 1's probe and real turn both pass with no
temporary policy in place.

**Half 2: the export.** Write the same `files-export.json` as in
[Provision the user-files Filestore](#provision-the-user-files-filestore-required),
with the **capacity from pre-check 5** and the `$NODE_RANGE` from pre-check 2,
then:

```bash
gcloud filestore instances update "$FS_INSTANCE" --project=$PROJECT_ID \
  --zone="$FS_ZONE" --flags-file=files-export.json
gcloud filestore instances describe "$FS_INSTANCE" --project=$PROJECT_ID \
  --zone="$FS_ZONE" --format='yaml(fileShares)'   # shows your node range + NO_ROOT_SQUASH
```

Then `probe gvisor` **and** `probe host`, and do the real turn again.

If both probes pass but the real turn cannot write `/files`, the range is not
the problem, so don't widen it. Check `READ_WRITE` and `NO_ROOT_SQUASH` in the
`describe` output above, fix `files-export.json`, and run the `update` again.

If either probe shows a **mount failure** (exit 1 with a `FailedMount` event),
widen the export back to every private address and run the same `update`. That
is as open as it was before, for every client that uses private addresses,
which in a default VPC is all of them. Keep the capacity and `NO_ROOT_SQUASH`;
only the ranges change:

```bash
jq '.["--file-share"]["nfs-export-options"][0]["ip-ranges"] = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"]' \
  files-export.json > files-export-rollback.json \
  && gcloud filestore instances update "$FS_INSTANCE" --project=$PROJECT_ID \
       --zone="$FS_ZONE" --flags-file=files-export-rollback.json
```

If your VPC also uses non-private ranges, add them to that list, or edit the
instance in the Cloud console and grant access to all clients on the VPC
network. `files-export-before.json` is your record of the old settings.

Then re-run the probe that failed. If it now passes, the node range was too
narrow: re-run pre-check 3, check the probe's `Node:` address against
`$NODE_RANGE`, and tell us. If it still fails, the export was not the cause.
Put the node-only `files-export.json` back with the same `update` and read the
describe output.

**What we saw on prod (2026-11-01, GKE Standard `ax-next-std`, helm revision
60).** Both halves went through with no rollback. `probe gvisor` and
`probe host` both printed `MOUNT-OK` with runner NFS egress gone and the export
restricted to the node range. No `tmp-runner-nfs-rollback` policy was needed,
and none is in place. That's one cluster: VPC-native, Standard, with no
`ip-masq-agent` ConfigMap. Run the pre-checks and probes on yours anyway: they're cheap, and
they're the only way to know your nodes look like ours.

### Alert before the user-files share fills up

Each person's storage limit counts their agents' `/files` too, but only as a
measurement: the host re-measures an agent's folder after each turn and on a
six-hourly sweep. Filestore has no per-folder limit and the agent writes to the
share directly, so one busy agent can run past its owner's limit between
measurements, and enough of them can fill the share for everyone. We'd rather
hear about that from a graph than from a full disk.

Nothing in this repo creates alerts, so create this one by hand, once. With
`$FS_INSTANCE` set (see [Provision the user-files Filestore](#provision-the-user-files-filestore-required)),
write `files-capacity-alert.json`:

```bash
# Only write it when both names are real; an empty one makes an alert that never fires.
if [ -n "$FS_INSTANCE" ] && [ -n "$PROJECT_ID" ]; then
cat > files-capacity-alert.json <<EOF
{
  "displayName": "ax-next user-files share above 80%",
  "combiner": "OR",
  "conditions": [
    {
      "displayName": "Filestore $FS_INSTANCE used_bytes_percent > 80",
      "conditionThreshold": {
        "filter": "resource.type = \"filestore_instance\" AND resource.label.instance_name = \"$FS_INSTANCE\" AND metric.type = \"file.googleapis.com/nfs/server/used_bytes_percent\"",
        "comparison": "COMPARISON_GT",
        "thresholdValue": 80,
        "duration": "300s",
        "aggregations": [
          { "alignmentPeriod": "300s", "perSeriesAligner": "ALIGN_MEAN" }
        ]
      }
    }
  ],
  "notificationChannels": [
    "projects/$PROJECT_ID/notificationChannels/<CHANNEL_ID>"
  ]
}
EOF
else
  echo "FS_INSTANCE or PROJECT_ID is empty: set them first, then re-run." >&2
fi
```

```bash
gcloud alpha monitoring policies create \
  --project=$PROJECT_ID \
  --policy-from-file=files-capacity-alert.json
```

Prefer clicking? In the Console, go to Monitoring > Alerting > Create policy,
pick the Filestore instance's percent-used metric for your `$FS_INSTANCE`, and
alert when it stays above 80 for 5 minutes.

When it fires, grow the share first, then find out why:

```bash
gcloud filestore instances update "$FS_INSTANCE" \
  --project=$PROJECT_ID --zone="$FS_ZONE" \
  --file-share=name=vol1,capacity=<larger, e.g. 2TB>
```

A Basic HDD share grows in place and can never shrink, so grow it in sensible
steps. Then open Settings > Storage to see who uses the most, and ask them (or
their agent) to tidy up.

### Write the overrides and install

Keep your real values **out of the tracked template.** Rather than editing
`gke-values.yaml` in place, put just the keys you're changing into a gitignored
override file and layer it on top. (`*.local.yaml` is gitignored, so your
project / domain / registry values never land in git.)

Create `deploy/charts/ax-next/gke-values.local.yaml`:

```yaml
image:
  # The host MUST be the REGIONAL Artifact Registry (<region>-docker.pkg.dev),
  # matching where you pushed — NOT the multi-region us-docker.pkg.dev.
  repository: us-central1-docker.pkg.dev/<PROJECT_ID>/ax-next/agent
workspace:
  storage: 100Gi                       # edit to taste; see the note below this block
ingress:
  host: your.domain.example            # also the A-record + ManagedCertificate domain
http:
  allowedOrigins:
    - https://your.domain.example      # MUST exactly match the origin, or the CSRF gate 403s
onboarding:
  publicBaseUrl: https://your.domain.example
# REQUIRED: the content site for agent-made pages (Step 5d). A DIFFERENT
# registrable domain from ingress.host, never a subdomain of it. The chart
# will not render without publicOrigin.
contentOrigin:
  publicOrigin: https://<your content domain>
  frameAncestors:
    - https://your.domain.example      # the app's origin: who may show its pages
# REQUIRED: every agent's home directory (/files). The chart will not render
# without it. See "Provision the user-files Filestore" above.
sandbox:
  filestore:
    server: <the IP from the command above>
    # Read-only host mount for the Files tab: see values.yaml's hostReadPath note.
    hostReadPath: /user-files
# OPTIONAL (both-or-neither): gives runner pods a read-only /memory view.
# Facts memory renders and runs without it. See "Memory: facts memory is the
# default" below.
memory:
  exports:
    server: <your memory Filestore instance IP>
    exportPath: /memory_vol
# If you named the static IP / certs something other than ax-next-ip /
# ax-next-cert / ax-next-content-cert in Step 5, override ingress.annotations
# here too (the managed-certificates value lists both certs, comma-separated).
```

About `workspace.storage`: `100Gi` is a starting point, so edit it to taste. Blobs
(attachments and artifacts) share this volume with the agent workspaces. The
per-person storage limit (default 10 GB, Settings > Storage) covers a person's
uploads and published files on this volume AND their agents' files on the
user-files share, and it multiplies across people, so size both for the number
of people you expect.

Helm needs the (conditioned-off) Postgres subchart present in `charts/` before it
will render, so build dependencies once:

```bash
helm repo add bitnami https://charts.bitnami.com/bitnami
helm dependency build deploy/charts/ax-next
```

"Once" means once per checkout. The subchart lands as
`deploy/charts/ax-next/charts/postgresql-16.7.27.tgz`, and `*.tgz` is
gitignored, so a fresh clone or a new worktree has an empty `charts/` and
`helm upgrade` refuses to render. Either run `helm dependency build` there
again, or copy that `.tgz` across from a checkout that already has it.

**Image-only upgrades need no manual runner cleanup on the shared pool.** On
the 2026-11-02 prod upgrade (helm revision 61, image only), the new host
replaced the warm-pool standbys with ones on the new image by itself. Nobody
deleted anything. Cold sessions still follow
[Restarting the host pod](README.md#restarting-the-host-pod-delete-the-runner-pods-first).

Install — template first, your overrides second (later `-f` wins):

```bash
helm upgrade --install ax-next deploy/charts/ax-next \
  --namespace ax-next \
  -f deploy/charts/ax-next/gke-values.yaml \
  -f deploy/charts/ax-next/gke-values.local.yaml \
  --set credentials.key="$AX_CREDENTIALS_KEY" \
  --set http.cookieKey="$AX_HTTP_COOKIE_KEY" \
  --set auth.secret="$AX_AUTH_SECRET"
```

### Lock down `/chat` (required with a public ingress)

The `serve` subcommand's raw **`POST /chat`** endpoint is open by default — fine
behind a port-forward, but with the public Ingress you're enabling it becomes a
public, unauthenticated **agent-execution** endpoint (anyone could POST a prompt
and burn your Anthropic tokens). The authenticated web UI uses `/api/chat`, a
different path, so gating `/chat` doesn't affect normal use.

Create a token Secret, back it up, and point the chart at it via `serve.existingSecret`:

```bash
SERVE_TOKEN=$(openssl rand -hex 32)
kubectl create secret generic ax-next-serve-token -n ax-next --from-literal=token="$SERVE_TOKEN"
printf '%s' "$SERVE_TOKEN" | gcloud secrets create ax-next-serve-token \
  --data-file=- --replication-policy=automatic --project=$PROJECT_ID
```

Then add to `gke-values.local.yaml` and re-run the install above:

```yaml
serve:
  existingSecret: ax-next-serve-token
```

After this, `/chat` callers need `Authorization: Bearer $SERVE_TOKEN`. (The
token's in a Secret, not your values/shell history — same posture as the DB DSN.)

### Proxy trust: count people, not the load balancer

Google's load balancer adds two addresses to `X-Forwarded-For`: the person's,
then its own. `gke-values.yaml` tells the host so with
`http.trustedProxyHops: 2` (the pod sees `AX_TRUST_PROXY=2`). The person is the
2nd entry from the right. Anything further left was written by their own
browser or proxy, so the host never looks at it.

What this turns on:

- Sign-in rate limits count each person. Without it, people share a limit with
  everyone else on the same Google front end.
- The sign-in cookie gets `Secure` (the scheme comes from the load balancer's
  `X-Forwarded-Proto`).
- Sign-in sessions record the person's address (an IPv6 address as its /64)
  instead of the front end's.
- The setup wizard's claim step (`/setup/claim`) rate-limits each person too,
  not each front end.
- If `onboarding.publicBaseUrl` isn't set, sign-in builds `https://` callback
  URLs instead of `http://` ones.

Two rules, and both are about trust:

1. **The load balancer must be the only way in.** Anyone who can reach the
   public port around it can write their own `X-Forwarded-For` and pick their
   own address. The chart's NetworkPolicy admits the public port only from
   `networkPolicies.lbHealthCheckCidrs` and the host's namespace, and the
   cluster has to enforce NetworkPolicies (Autopilot always does; a Standard
   cluster needs `--enable-dataplane-v2`, see [Step M1](#step-m1--create-the-standard-cluster)).
   Never turn this on for kind or a port-forward.

   That "host's namespace" part matters: every pod in the `ax-next` namespace
   can reach the public port directly, so with trust on, any of them could
   pick its own address. Today the host is the only long-running workload there. Keep it
   that way — anything else you add to that namespace (an in-cluster database,
   an ingress controller) is inside the trust boundary.
2. **The number must be exact.** Too low and everyone counts as the load
   balancer. Too high and anyone can pick their own address. Another proxy in
   front of Google's adds its own entries, so count it too.

Check it after the install:

```bash
kubectl logs -n ax-next deploy/ax-next-host | grep 'proxy trust'
# [ax/http-server] proxy trust: on, 2 hops (AX_TRUST_PROXY=2)
```

If you see `proxy trust: off (AX_TRUST_PROXY not set)`, the setting never
reached the pod. If you see `WARNING: proxy trust: off`, it did, but it isn't a
whole number from 1 to 99, so the host ignored it. If you see no `proxy trust`
line at all, either the pod has been up long enough for the line to scroll out
of `kubectl logs` (check the pod's first lines in Cloud Logging), or the image
predates this line. Images built before 2026-12-01 (#1282) ignore `2`, so
upgrade the image. Don't set `1` on those images instead: their "on" trusts
the leftmost `X-Forwarded-For` entry, which the client writes.

**Upgrading an existing deployment.** The install above passes
`gke-values.yaml` first, so the next upgrade picks this up. Upgrades that pass
only your own values file (say, one saved from `helm get values`) or use
`--reuse-values` don't read `gke-values.yaml`. For those, add this to that file:

```yaml
http:
  trustedProxyHops: 2
```

or pass `--set http.trustedProxyHops=2`. If your values set `AX_TRUST_PROXY`
under `host.env`, delete that entry: `host.env` renders last and would win. To
turn it off again, set `http.trustedProxyHops: 0`.

### Apps connector bridge (optional)

Skip this unless you run an **apps platform**: a separate service where agents
build small internal web apps. The bridge lets those apps call MCP connector
tools through AX, using sign-ins people already made on their AX agents. No
credential leaves AX; only tool results do. What an app may call is decided in
AX (link, grant, approve), never by the platform.

It's off by default, and off means the chart renders nothing for it. When on,
it listens on its own port, `9092`, beside the app's.

**It never goes on the Ingress.** That's on purpose: the bridge is a door for
one service, not for the internet. Opening it is up to us, the operator, in
two parts:

1. **An internal LoadBalancer Service of our own**, selecting the host pod and
   targeting its `apps-bridge` port. On GKE:

   ```yaml
   apiVersion: v1
   kind: Service
   metadata:
     name: ax-next-apps-bridge
     namespace: ax-next
     annotations:
       networking.gke.io/load-balancer-type: "Internal"
   spec:
     type: LoadBalancer
     # Keep the caller's own address, so the NetworkPolicy's ipBlock can match
     # it. With the default (Cluster), a hop between nodes can swap it for a
     # node's address.
     externalTrafficPolicy: Local
     loadBalancerSourceRanges: ["PLATFORM_EGRESS_CIDR"]   # the platform's egress range
     selector:
       app.kubernetes.io/name: ax-next-host       # <release>-host; check the chart's host Service
     ports:
       - name: apps-bridge
         port: 80
         targetPort: apps-bridge
   ```

   Heads up: we haven't run this example on a cluster. If the NetworkPolicy's
   `ipBlock` doesn't match the platform's calls, check which source address
   the host pod actually sees (a packet capture on the pod shows it), and
   widen `allowFrom` to match. Don't widen it to "everything" to make the
   problem go away.

   The bridge speaks plain HTTP, so the example serves it on port 80, not
   443, to avoid implying TLS. If the platform's path to it leaves a network
   we trust, put TLS in front (an internal Application Load Balancer, or a
   mesh). Every request is authenticated either way, but the tool results it
   sends back deserve better than crossing the wire in the clear.

   **Anything in front of the bridge needs a timeout of at least 60 s.** A
   tool call can take about 45 s. The internal Application Load Balancer's
   backend service timeout defaults to 30 s, so set it (a `BackendConfig`'s
   `timeoutSec`, or the backend service's `--timeout`) to 60 or more. With a
   shorter one, a slow call gets a 502 or 504 from the proxy while the call
   itself still runs and may still land. A mesh or any other proxy needs the
   same. The platform has to treat a `/call` with no answer as `unknown`, and
   never retry a write on its own. The plain internal LoadBalancer above is
   a pass-through, so it has no request timeout to set.

2. **`appsBridge.allowFrom`**: the NetworkPolicy peers admitted to that port,
   copied as-is into the host policy (`ipBlock`, `namespaceSelector`,
   `podSelector`). For the Service above, that's the same source range.
   **Empty admits nobody**, and nobody else is admitted either, not even the
   host's own namespace. If something in the cluster needs to call it, list it
   here.

Then add to `gke-values.local.yaml` and re-run the install:

```yaml
appsBridge:
  enabled: true
  platformId: canopy-apps            # lowercase, digits, inner hyphens; ≤63 chars
  caller:                            # the platform itself, on every request
    issuer: https://accounts.google.com
    jwksUrl: https://www.googleapis.com/oauth2/v3/certs
    audience: https://ax-apps-bridge.internal.example.net
    subject: "112233445566778899001" # quote it: it's a number-shaped string
  viewer:                            # the person using an app, when it acts as them
    issuer: https://cloud.google.com/iap
    jwksUrl: https://www.gstatic.com/iap/verify/public_key-jwk
    audience: /projects/PROJECT_NUMBER/global/backendServices/SERVICE_ID
    maxAgeSeconds: 600               # 30–3600
  allowFrom:
    - ipBlock:
        cidr: PLATFORM_EGRESS_CIDR       # the same range as the Service above
```

**The caller's audience and subject come from the platform's workload
identity.** Every request carries an OIDC ID token minted for the platform's
own identity, and its `sub` must equal `caller.subject` exactly. On GCP that's
a Google-signed ID token: `audience` is whatever audience the platform asks
Google for (agree on one string with whoever runs it), and `subject` is the
platform service account's unique id:

```bash
gcloud iam service-accounts describe PLATFORM_SA@PROJECT.iam.gserviceaccount.com \
  --format='value(uniqueId)'
```

Any OIDC issuer works; Google is just the example. The `viewer` values come
from whatever sign-in gateway sits in front of the platform's apps (IAP above).
Its token must carry `email`, which is how AX finds the person.

**Both JWKS URLs have to be on port 443.** The host's NetworkPolicy lets it
reach port 443 anywhere, but opens only a few other ports (Postgres, DNS, the
Kubernetes API), none of them for web traffic. A JWKS URL on another port (`https://keys.example.net:8443/...`) can't be fetched, and then
every bridge request answers `503 unavailable` (the log line says
`keys-unavailable`). If an issuer serves its keys on another port, add an
egress rule for it before turning the bridge on.

A blank required value fails `helm template` with the `--set-string` to use.
Use `--set-string`, not `--set`, for these: `--set` would turn a numeric subject
into a number, and the schema refuses it. The host checks the values again at
boot (JWKS URLs must be https) and won't start on a bad one, so a typo shows up
as a crash-looping pod with the variable named in its log.

The bridge keeps its rate limits in memory, which is one more reason the host
stays at one replica.

---

## Memory: facts memory is the default

`host.preset` defaults to `memory` — an LLM observer (@ax/memory) extracts
durable facts from conversations into a sqlite-backed store, with semantic
recall over embeddings + reranking. It is the only memory now: the legacy
Strata memory (`host.preset: k8s`) was deleted in TASK-608, and setting
`host.preset: k8s` makes `helm template` fail with a pointer to the switch
runbook.

### Provision the NFS export

The host writes each agent's memory as an export on an NFS share and mounts
it read-only into runner pods at `/memory`. On GKE that share is a Filestore
instance. Provision a **dedicated** one — a second `gcloud filestore
instances create`, or a second share on an existing multi-share instance —
separate from the user-files Filestore above. The chart
checks this: `helm template` fails if `memory.exports` and
`sandbox.filestore` ever end up naming the same server + export path.

```bash
gcloud filestore instances create ax-next-memory \
  --project=$PROJECT_ID \
  --zone=us-central1-a \
  --tier=BASIC_HDD \
  --file-share=name=memory_vol,capacity=1TB \
  --network=name=default
```

Read back the instance IP and put it in `gke-values.local.yaml` (already
sketched in Step 6 above):

```bash
gcloud filestore instances describe ax-next-memory \
  --project=$PROJECT_ID --zone=us-central1-a \
  --format='value(networks[0].ipAddresses[0])'
```

```yaml
memory:
  exports:
    server: <the IP from the command above>
    exportPath: /memory_vol
```

Both-or-neither: leave both empty and facts memory still renders and runs
(there's just no file view of facts: runners get no `/memory` mount); set only one and `helm template` /
`helm install` fail loudly, naming both fields.

### The facts database PVC

`memory.facts.storage` (default `10Gi`) sizes a dedicated PVC for the
sqlite facts database. It's separate from the workspace PVC and keeps
`helm.sh/resource-policy: keep`, same as the workspace PVC — an `helm
uninstall` doesn't take it with it. Raise `memory.facts.storageClassName`
if you want faster storage than the cluster default.

### The credentials it uses

Facts memory needs one credential: `provider:openrouter`, stored through
**Admin → AI model keys** after you're through the first-run wizard (Step 8).
It drives the extraction model, embeddings, and reranking. Without it,
nothing new is learned from chats — the host logs `memory_no_llm_credential`
and the Memory page says the agent isn't remembering anything new — and recall
still answers, lexically, saying so (`degraded: ["semantic", "ranking"]`).
There's no field for this one in the chart; the key lives in the credential
store, not in values.

A second one is optional: `provider:anthropic`, from the same screen (the
chart's `anthropic.apiKey` counts too). It sorts what an agent remembers into
the topics and sentences on its Memory page, with Claude Sonnet, at most 150
model calls per person per day. Without it the page says the agent can't sort
what it remembers, and lists no topics (topics sorted earlier stay, and newer
memories wait). Search, learning and forgetting work as before.

### Switching an existing deployment from Strata

Nothing in the code clears old memory (apart from Strata's Postgres search
index, which the host drops on boot). When an existing deployment moves from
`host.preset: k8s` (Strata) to facts memory and nobody needs the old data, follow
the one-time operator runbook **"Switching an existing deployment to facts memory"**
in [`deploy/README.md`](README.md). Read its warning first: none of it can be
undone. It erases the Filestore memory-exports share if `memory.exports` is set.
The old workspace repos (`ws-*.git`) are not part of it any more; they go in
[4f](#4f-reset-after-the-agent-files-cutover).

Keeping the legacy Strata memory is no longer an option: it was deleted in
TASK-608.

---

## Step 7 — Wait for it to come up

```bash
# Host pod rolls out.
kubectl rollout status deployment/ax-next-host -n ax-next

# The load balancer + cert take 15–60 min the first time. Watch the cert until
# Status is Active (Provisioning → Active). It will not go Active until DNS
# resolves to the static IP AND the LB is serving the domain.
kubectl get managedcertificate ax-next-cert -n ax-next -w
```

You don't have to wait for the cert to walk the wizard — you can port-forward
first:

```bash
kubectl port-forward -n ax-next svc/ax-next-host 9090:9090
# then use http://localhost:9090/setup below instead of https://$DOMAIN/setup
```

---

## Step 8 — Walk the first-run wizard

The detailed, screenshot-by-screenshot version is the **"First-use wizard"**
scenario in [`MANUAL-ACCEPTANCE.md`](MANUAL-ACCEPTANCE.md). The short form:

```bash
# Scrape the one-time bootstrap token from the host pod's stdout.
kubectl -n ax-next logs deploy/ax-next-host | grep -E 'token: ax_bs_|open:  http' | head -2
```

> **Token not in the logs?** It's printed **once**, only on the boot where the
> plugin first generates it (empty `bootstrap_state`). If the host pod has
> restarted since — very likely after a churny bring-up — that line is gone, and
> the current pod won't reprint (a `pending` row already exists). The token is
> stored *hashed*, so it can't be read back; **re-mint** it instead (runs inside
> the pod since the DB is private-IP):
>
> ```bash
> kubectl exec -n ax-next deploy/ax-next-host -- \
>   node /opt/ax-next/host/dist/main.js admin reset-bootstrap
> ```
>
> This prints a fresh `token: ax_bs_…` + the `open:` URL. No `--force` needed
> unless `bootstrap_state` is already `completed`. (If exec returns
> `No agent available`, that's a transient GKE konnectivity blip — retry.) To
> sidestep this entirely, set `onboarding.bootstrapToken` (a value you choose,
> ideally from a Secret) so the token never depends on ephemeral stdout.

Open `https://$DOMAIN/setup?token=ax_bs_<...>` (or the port-forward URL), then:

1. **Create your admin account** (name + email).
2. **Connect Anthropic** — paste a real API key. The backend validates it live
   against `api.anthropic.com` and, on success, atomically creates the credential
   + the Default Agent.
3. **Send the first chat** — `list the files in /files` is the canonical
   probe (it forces a runner pod to spawn and run a bash tool).

---

## Acceptance checks

Mirror the [`MANUAL-ACCEPTANCE.md`](MANUAL-ACCEPTANCE.md) criteria; the
GKE-specific ones:

```bash
# A runner pod spawned in the runner namespace, then terminated within ~60s.
kubectl get pods -n ax-next-runners \
  -l app.kubernetes.io/component=ax-next-runner

# It actually ran sandboxed under gVisor (not the host kernel).
kubectl get pods -n ax-next-runners \
  -o jsonpath=$'{range .items[*]}{.metadata.name}: {.spec.runtimeClassName}\n{end}'
# expect: ...: gvisor

# The host can reach Cloud SQL (a row landed in a session table).
kubectl exec -n ax-next deploy/ax-next-host -- \
  psql "$DSN" -c "SELECT count(*) FROM session_postgres_v1_sessions;"

# Cert is serving real HTTPS.
curl -sSI https://$DOMAIN/health   # expect HTTP/2 200

# The content site (Step 5d) has its own cert and answers with its headers.
curl -sSI https://$CONTENT_DOMAIN/   # expect HTTP/2 200 and x-content-type-options: nosniff
kubectl get managedcertificate ax-next-content-cert -n ax-next   # Status: Active
```

- [ ] Chat returns a response that references a runner-side bash execution.
- [ ] Runner pod ran with `runtimeClassName: gvisor` and cleaned up (~60s).
- [ ] `https://$DOMAIN/setup` returns **410 Gone** after the wizard (one-shot).
- [ ] No `level >= warn` host logs (the kind-only gVisor-disabled warning should
      be **absent** here — you're actually running gVisor).
- [ ] The host log says `proxy trust: on, 2 hops`
      ([Proxy trust](#proxy-trust-count-people-not-the-load-balancer)).
- [ ] `bash deploy/gke/backups.sh status` exits 0, and one restore drill has passed
      and been written in the drill log
      ([Backups and disaster recovery](#backups-and-disaster-recovery-do-not-skip)).
      Do this before real users arrive, not after.

---

## Backups and disaster recovery (do not skip)

Three places hold data worth keeping. The database is a managed service and backs
itself up. The other two are ordinary Compute Engine disks, and **out of the box
nothing backs them up**: the chart ships no backup tooling, and the
`helm.sh/resource-policy: keep` annotation on their claims only stops *Helm* from
deleting them. It does not protect the disk.

One script, [`gke/backups.sh`](gke/backups.sh), turns the protection on, checks that
it is still working, and rehearses a restore. It finds the disks from the PVCs at
run time, so there is no project id, zone or disk name to edit. Every command that
writes takes `--dry-run`, and every one is safe to run twice.

### What is protected, and what a bad day costs

| Store | What is in it | Protected by | Worst-case data loss |
|---|---|---|---|
| **Cloud SQL** (`ax-next-db`) | accounts, conversations, encrypted credentials, agent settings | a daily automated backup (14 kept) and point-in-time recovery (7 days of logs) | Recovering to a moment in the last 7 days: minutes. We have not measured how far behind the log shipping runs, so we won't quote a number. With point-in-time recovery off: up to 24 hours. |
| **Workspace disk** (PVC `ax-next-workspace`) | attachments, artifacts and skill files (`blobs/`) | a daily disk snapshot, kept 14 days | **Up to 24 hours** of changes. Up to 48 if one night's snapshot fails; `status` raises the alarm once a schedule has gone 36 hours without one. |
| **Facts disk** (PVC `ax-next-memory-facts`) | the memory database, `facts.db` | a daily disk snapshot, kept 14 days | **Up to 24 hours** of newly learned facts. There is no supported command that rebuilds them from chat history, so treat lost facts as lost. |

What is **not** covered, so nobody assumes it is:

- **Filestore.** If you enabled `sandbox.filestore` (durable user files) or
  `memory.exports`, that data lives on a Filestore share. Neither the schedule nor
  the drill touches it. Filestore has its own backup feature; we haven't set it up.
- **The keys.** A database backup restored without `AX_CREDENTIALS_KEY` cannot
  decrypt the stored credentials. Step 4b puts all three keys in Secret Manager;
  that is their backup.
- **Anything outside this project.** Snapshots live in the same project as the
  disks. Anyone who can delete disks there can delete the snapshots too, and a
  compromised account with that reach can take both. This is protection against
  mistakes and failures, not against a hostile insider.

Three things worth knowing about the disk snapshots themselves:

- **They are crash-consistent, not application-consistent.** A snapshot is what the
  disk looked like at one instant, like pulling the plug. SQLite (which recovers
  from its write-ahead log) and the blob store (which writes a temp file and renames it)
  cope with that, and the drill below checks that they do. A passing drill is
  evidence about *that* snapshot, not a promise about every future one.
- **The disks and the database are backed up separately.** Restore both and they
  may disagree by up to a day: a conversation in the database can point at
  an attachment the older disk never saw. Restore the disks from a snapshot,
  then restore Cloud SQL to the moment that snapshot was taken (point-in-time
  recovery lets you choose it), and they line up.
- **Deleting a claim deletes its disk.** The default storage class reclaims (deletes)
  the disk when its claim goes away. The schedule keeps the automatic snapshots
  even then (`keep-auto-snapshots`), and that is deliberate: it is the safety net for
  exactly this mistake. It also means they cost money until somebody deletes them.

### Turn it on

You need permission to create Compute Engine resource policies and to edit the Cloud
SQL instance, and `kubectl` must point at the GKE cluster (Step 0).

```bash
# 1. See the plan. Reads from the cluster and GCP, changes nothing.
bash deploy/gke/backups.sh enable --dry-run --project $PROJECT_ID

# 2. Do it. --snapshot-now also takes one snapshot of each disk right away, so you
#    have a restore point today instead of waiting for tonight's run.
bash deploy/gke/backups.sh enable --project $PROJECT_ID --snapshot-now

# 3. Check. Exits non-zero if anything is wrong.
bash deploy/gke/backups.sh status --project $PROJECT_ID
```

`--project` is a guard, not a setting: if the disks behind your current `kubectl`
context are in a different project, the script stops before it writes anything. It
also prints the context, project, zone and disk names first, so read that header.

What `enable` does, and nothing else:

1. Creates one snapshot schedule, `ax-next-daily`: **daily at 09:00 UTC** (overnight
   in the Americas), **keep 14 days**, in the disks' region. If it already exists it
   is left alone (a schedule can't be edited in place; to change the numbers, pass a
   new `--schedule-name`, attach that, and delete the old one).
2. Attaches it to the workspace disk and the facts disk. A disk takes only one
   schedule: if one is already attached that isn't ours, the script says so and
   leaves it.
3. Turns on Cloud SQL **deletion protection**, so `gcloud sql instances delete`
   fails until somebody turns it off on purpose. (If you ever do mean to delete the
   instance: `gcloud sql instances patch ax-next-db --no-deletion-protection`, and
   consider `--final-backup` first.)
4. Reports whether the database's own automated backups and point-in-time recovery
   are on, and exits non-zero with the fix if not. It never edits those settings.

`--snapshot-now` snapshots are **not** covered by the 14-day rule. Delete them
(`gcloud compute snapshots delete`) once you no longer need them.

The first scheduled snapshot lands at the next 09:00 UTC. Until then `status` says
the first one is still due; after a day, a schedule with no snapshot is a failure.
Run `status` now and then (before a release, or from a cron or CI job whose failure
somebody sees). A backup that quietly stopped working is worse than none.

### The restore drill

A backup nobody has restored is a hope. The drill restores the newest snapshot of
each disk **to scratch disks**, mounts them in a throwaway pod, and checks that the
workspace disk's blobs still hash to their names and that `facts.db` opens and
passes SQLite's `integrity_check`. It never attaches, reads or writes the production disks.

You need: at least one snapshot of each disk (`enable --snapshot-now` makes one) and
rights to create disks, namespaces and PersistentVolumes. The script waits up to 20
minutes for the checks (`--timeout` changes that). The scratch disks are billed only
for the minutes they exist.

```bash
# See exactly what it would create, including every manifest. Changes nothing.
bash deploy/gke/backups.sh drill --dry-run --project $PROJECT_ID

# Run it.
bash deploy/gke/backups.sh drill --project $PROJECT_ID
```

What it does, in order (so you can do it by hand if the script is unavailable):

1. Picks the newest snapshot of each disk (or the ones you name with
   `--workspace-snapshot` and `--facts-snapshot`) and prints when it was taken.
2. `gcloud compute disks create` a scratch disk from each, named
   `ax-restore-drill-<workspace|facts>-<timestamp>` and labelled `ax_restore_drill`.
3. Creates the namespace `ax-restore-drill` (Pod Security level `restricted`) unless
   it already exists, a ConfigMap holding
   [`gke/restore-drill-verify.sh`](gke/restore-drill-verify.sh), and for each scratch
   disk a PersistentVolume (pinned to the disk's zone, `Retain`) and a claim.
4. Starts one pod, running the same image as the host, as UID 1000 with a read-only
   root filesystem. The restored disks hold content written by agents and people,
   so they are treated as untrusted: the pod gets a deny-all NetworkPolicy (it needs
   no network; the node pulls the image; both cluster types in this runbook run
   Dataplane V2, so it is enforced, but on a cluster that doesn't enforce policies
   it is a no-op). The checks only read and hash bytes, follow no symlinks, and
   never run `git`, even on old `ws-*.git` repos still on the disk. It runs the
   checks and exits.
5. Prints the pod's report and the verdict, deletes the pod, policy, claims, volumes
   and scratch disks, and prints how long each stage took.

**PASS** means: the workspace disk has `blobs/`, every blob checked (up to 25,
newest first) is a regular file whose sha256 matches its
name, and nothing is filed under the wrong shard; and `facts.db` opens, passes `integrity_check`, and has
rows. A valid but empty `facts.db`, or an empty `blobs/`, passes with a warning:
if the live deployment has data there, an empty copy is wrong. Old `ws-*.git`
repos still on the disk are reported (run [4f](#4f-reset-after-the-agent-files-cutover))
but not checked. **FAIL** exits 1 and the report says which
check.

If the drill dies half way (your laptop sleeps, you hit Ctrl-C twice), it may leave
scratch disks behind. `bash deploy/gke/backups.sh drill-cleanup` removes what the drill
made: disks and volumes only if they carry the drill's label *and* its name prefix,
and everything else only by the drill's label inside the drill's namespace. Nothing
else. Add `--project $PROJECT_ID` and it also works when the deployment (and so its
claims) no longer exists, which is exactly when forgotten scratch disks get expensive.
`drill --keep` skips the cleanup on purpose, if you want to poke at the restored
disks; run `drill-cleanup` (with the same `--drill-namespace`) when you're done.

Record every drill here, including the ones that fail:

| Date | Snapshot age | Restore to disks | Attach and check | Result | Notes |
|---|---|---|---|---|---|
| 2026-09-29 | ~3 min (on-demand snapshots) | 0m44s | 0m22s | PASS | First drill, on prod (`ax-next-std`), right after `backups.sh enable --snapshot-now`. Workspace disk (100 GB, 1 repo): fsck clean, `blobs/` present. Facts disk (10 GB): `facts.db` integrity_check ok; it held 0 fact rows because prod memory was empty at the time, so this drill did not prove a non-empty facts database restores. Cleanup 0m20s, total 1m26s. Not rehearsed yet: the copy-back step of a real restore, the Cloud SQL point-in-time clone, and Filestore (not backed up). |

### Restoring for real

The drill rehearses steps 2-4 below. Step 5 is the destructive one, and nobody has
rehearsed it as written, so read it twice, ideally with a second pair of eyes.

1. **Stop the writers.** The host is the only thing that writes to either disk:
   `kubectl -n ax-next scale deploy/ax-next-host --replicas=0`.
2. **Keep the evidence.** If the damaged disk still exists, snapshot it now
   (`gcloud compute disks snapshot`). A bad copy can still hold files the good one
   lacks.
3. **Choose the snapshot.**
   `gcloud compute snapshots list --filter="sourceDisk:<disk name>" --sort-by=~creationTimestamp`.
   Take the newest one from before the damage started. If you're not sure when that
   was, restore an older one too and compare.
4. **Restore it to a scratch disk and check it,** with the drill:
   `bash deploy/gke/backups.sh drill --keep --drill-namespace ax-next --workspace-snapshot <name> --facts-snapshot <name>`.
   `--keep` leaves the restored disks, volumes and claims in place. `--drill-namespace ax-next`
   puts the restored claims in the same namespace as the live ones, because a pod can
   only mount claims from its own namespace. (Restoring only one disk? The drill
   restores both anyway. Leave the other flag off, and ignore its scratch disk.)
5. **Copy the good data over the live claim.** Start one pod, as UID 1000 like the
   drill pod, that mounts the restored claim (`ax-restore-drill-workspace` or
   `ax-restore-drill-facts`) and the live claim (`ax-next-workspace` or
   `ax-next-memory-facts`). Empty the live one, then `cp -a` the restored files across.
   Copying, rather than swapping disks under the release, keeps the PVC, the
   PersistentVolume and the Helm release exactly as they are. The snapshot from
   step 2 is your undo.
6. **Start the host** (`kubectl -n ax-next scale deploy/ax-next-host --replicas=1`),
   open an agent, and check its files and its Memory page. Then
   `bash deploy/gke/backups.sh drill-cleanup --drill-namespace ax-next`.

If the database also needs restoring, do it into a **new** instance, never over the
live one: for a moment in time,
`gcloud sql instances clone ax-next-db ax-next-db-restored --point-in-time=<UTC timestamp>`,
then point the `ax-next-db` DSN Secret (Step 4a) at the new instance's private IP.
We have not rehearsed the database half of a restore.

### Cloud SQL: one zone, on purpose

The instance runs in a single zone (no standby), and we're leaving it that way for
launch. The cluster, the host pod and both disks are also single-zone, so a standby
database alone would not keep the product up through a zone outage; it would only add
cost. The price of that choice is plain: **a zone outage takes the product down until
Google restores the zone, or until we rebuild in another zone from the backups above.**
We have not timed that rebuild, but it means a restored database, a new cluster and
restored disks, not a restart. Revisit this when the
cluster stops being single-zone, or when an outage of that length stops being
acceptable.

---

## Troubleshooting

**`gcloud sql instances create` returns `[INTERNAL_ERROR]` (but the instance is
fine).** The create can take ~5+ minutes; the CLI sometimes stops waiting and
surfaces a misleading `INTERNAL_ERROR` while the backend keeps going. **Don't
delete and retry** — check first: `gcloud sql instances list` will show
`ax-next-db` in `PENDING_CREATE`, and `gcloud sql operations list --instance=ax-next-db`
shows the CREATE op still `RUNNING` with no error. Wait it out
(`gcloud sql operations wait <op-id> --project=$PROJECT_ID`); it'll land
`RUNNABLE`. Only delete + retry if the operation actually ends with an error.

**Runner pod crashes at boot with `missing AX_PROXY_*`.** The TCP credential-proxy
isn't wired. Confirm the overlay has `credentialProxy.tcp.enabled=true` and
`sandbox.proxySocketHostPath=""`, that the `ax-next-proxy` ClusterIP Service
rendered (`kubectl get svc -n ax-next`), and that NetworkPolicies didn't get
disabled (the runner→proxy egress + host←proxy ingress rules only render when
`credentialProxy.tcp.enabled`). This is the least-walked path — start here.

**Runner pods stay `Pending` / never schedule.** Usually Autopilot provisioning a
gVisor-capable node (can take a minute on first session) or a resource-floor
rejection. `kubectl describe pod -n ax-next-runners <pod>` shows the real reason
in Events. Runner resources are the plugin's defaults and aren't a helm knob yet;
Autopilot rounds requests up to its floors. If this provisioning delay regularly
trips the runner's 60 s readiness budget — the user sees **"the agent stopped
unexpectedly"** and the host logs `sandbox-open-failed` — the fix isn't to wait
longer, it's to keep a node warm:
[migrate to a Standard cluster with an always-on gVisor node](#migrating-to-a-standard-cluster-with-a-warm-node-pool-fixing-runner-cold-start).

**Every chat dies after ~110s; runner pods exit code 2; runner logs show
`session.get-config failed: timeout` (GKE Sandbox / Standard).** The runner can't
reach the host IPC in time — but it's **DNS**, not connectivity. The runner dials
`ax-next-host.<ns>.svc.cluster.local` (4 dots); under the pod's default
`ndots:5` with ~6 `search` domains, that relative name triggers a search-domain
walk, and on gVisor those UDP search-miss lookups to kube-dns run ~1s each (~6s
total) — longer than the runner's **5s** `session.get-config` timeout, so it
never connects even though the name resolves fine. (Tell-tale: from a runner-
labelled gVisor pod, `curl http://<name>:80/` shows `time_namelookup` ≈ 6s, but
`curl http://<name>.:80/` *with a trailing dot* is instant; connecting by the
ClusterIP or pod IP is also instant.) **The chart fixes this** by emitting the
host/proxy URLs as absolute FQDNs (trailing dot) so resolution skips the search
walk — make sure you're on a chart build that includes that (the
`ax-next.hostIpcUrl` helper ends in `svc.cluster.local.`). Autopilot doesn't hit
this because its DNS path resolves the search-misses fast.

**Ingress `ADDRESS` stays empty for 10+ min; cert is `FailedNotVisible`; no LB
resources exist.** The GKE load-balancer controller (glbc) isn't acting on the
Ingress at all. Tell-tale: `kubectl describe ingress ax-next-host -n ax-next`
shows `Events: <none>` and no `Address`, and `gcloud compute forwarding-rules
list --global` shows nothing for your static IP (still `RESERVED`). The usual
cause is the **ingress class**: glbc keys off the legacy
`kubernetes.io/ingress.class: "gce"` **annotation**, and many GKE clusters have
**no IngressClass objects** (`kubectl get ingressclass` → "No resources found"),
so the `ingressClassName: gce` *field* references a class that doesn't exist and
glbc silently ignores the Ingress. The overlay uses the annotation + empty
`className` for this reason. If you previously installed with `ingressClassName`,
delete the stuck Ingress so it's recreated cleanly with the annotation:
`kubectl delete ingress ax-next-host -n ax-next` then re-run the install. Within
a minute you should see glbc events and `ADDRESS` populate.

**LB returns 404 / 502; cert stuck `Provisioning`.** In order: (1) DNS must
resolve `$DOMAIN` to the reserved static IP (`dig $DOMAIN`); the cert never goes
Active otherwise. (2) The backend health check must pass — it auto-derives from
the host's `/health` readiness probe; `kubectl describe ingress -n ax-next` and
the backend-service health in the console tell you. (3) With
`networkPolicies.enabled=true`, the host policy must admit the cloud LB
health-check ranges (`networkPolicies.lbHealthCheckCidrs`; the GKE overlay sets
GCP's `35.191.0.0/16` + `130.211.0.0/22`) or the backend shows UNHEALTHY despite
a healthy pod. (4) Confirm the Ingress backend targets the `public-http` port
(the chart pins this; a stale render pointing at `http` is the classic cause of a
wired-but-dead backend).

**Host pod crashes at boot with `@ax/storage-postgres init failed: unable to
verify the first certificate`.** The DSN uses `sslmode=require` (or `verify-ca`).
Current `pg`/`pg-connection-string` treats those as `verify-full` and tries to
validate Cloud SQL's server cert against a CA the pod doesn't have. Fix the DSN
in the `ax-next-db` Secret to `sslmode=no-verify` (encrypt, skip CA check) and
`kubectl rollout restart deployment/ax-next-host -n ax-next` so it re-reads the
Secret. (A Secret change does NOT roll the pod on its own — `DATABASE_URL` is
injected from it at pod start.) If instead it's a connection *refusal*, re-check
`$DB_PRIVATE_IP` and that the cluster's VPC is the peered one.

**`exec format error` in any pod.** The image is the wrong architecture. Rebuild
with `--platform linux/amd64`.

**`helm template`/`install` errors about the postgresql dependency.** Run
`helm dependency build deploy/charts/ax-next` (Step 6) — Helm requires the
subchart present in `charts/` even though it's conditioned off.

---

## What this does NOT cover

Deliberately deferred. Each is a real next step, not a gap we missed:

- **Cloud SQL Auth Proxy + Workload Identity + IAM auth.** Needs a host-pod
  sidecar hook + a `serviceAccount.annotations` hook in the chart. More secure;
  removes the DB password from the Secret entirely.
- **GCS object storage for blobs.** The S3 blob client can't authenticate to GCS
  with Workload Identity (the AWS SDK has no GCS credential provider), and the
  chart has no values path to feed GCS HMAC keys from a Secret. Wiring that is a
  small chart change. Until then, blobs live on the host PVC.
- **Multi-replica / HPA.** Chat streams SSE from an in-process buffer; the chart
  hard-pins `replicas: 1`. Horizontal scale is gated on a distributed stream
  broker that doesn't exist yet.
- **Backups that survive losing the project, and Filestore backups.** The disk
  snapshots and the database backups live in the same project as the data, and
  Filestore shares are not covered at all. Both are spelled out under
  [Backups and disaster recovery](#backups-and-disaster-recovery-do-not-skip).
- **Host-pod hardening** (securityContext, restricted SA) and a `PodDisruptionBudget`.
- **Automated image-publish CI.** Today the build is manual (Step 2).

---

## Migrating to a Standard cluster with a warm node pool (fixing runner cold-start)

Autopilot is lovely until the first chat after an idle stretch. Here's the
failure, plainly: when a session needs a runner pod and there's no gVisor-capable
node sitting idle, Autopilot has to *provision one* — and that takes longer than
the runner's 60 s readiness budget (`@ax/sandbox-k8s` `readinessTimeoutMs`, not a
helm knob). The session gives up with `sandbox-open-failed`, the user sees **"the
agent stopped unexpectedly,"** and to add insult, the brand-new node also pays a
one-time ~900 MB image pull. It's not a bug in the install — it's the cost model.
Autopilot optimizes for "pay only for pods you run," and a cold gVisor node is the
bill it sends for that.

The fix is boring and reliable: run a **Standard** cluster with **one always-on
gVisor node**. Autoscaling with `--min-nodes=1` keeps a sandboxed node warm, the
agent image stays cached on it, and a new runner pod schedules + goes Ready in a
handful of seconds — comfortably under the 60 s budget. You trade a little idle
spend for predictable warm starts. (Rough order of magnitude: an always-on
`e2-standard-4` is ~$100/month plus the smaller system pool — check the
[pricing calculator](https://cloud.google.com/products/calculator) for current
numbers, they drift.)

**The good news: your chart doesn't change.** The overlay
([`gke-values.yaml`](charts/ax-next/gke-values.yaml)) is cluster-agnostic — the
TCP credential-proxy, `runtimeClassName: gvisor`, the enforced NetworkPolicies,
and the GCE ingress all behave identically on Standard. This is a *migration of
the cluster underneath*, not a re-architecture. And **there's no in-place
conversion** — you can't flip an Autopilot cluster to Standard, and you can't add
a Standard node pool to an Autopilot cluster. You stand up a new Standard cluster
beside the old one and cut over.

### What carries over vs. what you re-create

Most of the expensive, stateful stuff is **project-scoped**, not cluster-scoped —
it survives the move untouched. Only the cluster-scoped objects get rebuilt.

| Reused as-is (project-scoped) | Re-created on the new cluster (cluster-scoped) |
|---|---|
| Artifact Registry image (`$IMAGE:$TAG`) | Namespaces + PodSecurity labels (Step 3) |
| Global static IP (`ax-next-ip`) | k8s Secrets: `ax-next-db`, the helm-managed `ax-next-secrets`, `ax-next-serve-token` (Step 4) |
| Cloud SQL instance + DB + user (**your data lives here**) | `ManagedCertificate` CRD (Step 5c) |
| Secret Manager secrets (keys, DB password) | The helm release — includes the SSE `BackendConfig` (chart-templated, Step M7) |
| DNS A record + the domain | — |
| `gke-values.local.yaml` | — |

Your **conversations, credentials, workspaces** are split between Cloud SQL (DB)
and the host PVC (blobs). Cloud SQL is reused, so DB state is safe.
The **host PVC does not migrate** — it's a new disk on the new cluster. If you
have workspace/blob state worth keeping, snapshot it and restore the snapshot into
a disk in the new cluster's zone, following
[Backups and disaster recovery](#backups-and-disaster-recovery-do-not-skip),
before you decommission the old cluster. (For a fresh-ish deployment with nothing precious on the PVC yet,
you can skip that and let the new cluster start clean.)

### Step M0 — Reuse your env vars

Everything from [Prerequisites](#prerequisites) still applies — same
`PROJECT_ID`, `REGION`, `VPC`, `DOMAIN`, `TAG`, `IMAGE`. Set them again in your
shell, then add one for the new cluster's name (pick something that won't collide
with the old one while both exist):

```bash
export STD_CLUSTER=ax-next-std       # the new Standard cluster's name
```

### Step M1 — Create the Standard cluster

We match the two Autopilot behaviours the rest of this guide depends on, but
spell them out because Standard makes you ask:

- `--enable-dataplane-v2` — Cilium, so NetworkPolicies **actually enforce**
  (Autopilot has this on always; the overlay leaves policies ON).
- `--enable-ip-alias` — VPC-native, required for both Cloud SQL private IP and the
  container-native NEG ingress (Autopilot is always VPC-native).

The default node pool created here is a **normal (non-sandbox)** pool — it runs
the host pod and GKE's system workloads. The gVisor pool comes next.

We use a **zonal** cluster (`--zone`, one zone) on purpose — see the cost note
below. Cloud SQL is regional, so a zonal cluster in the same region still reaches
its private IP fine.

```bash
export ZONE=us-central1-a            # a zone inside $REGION

gcloud container clusters create $STD_CLUSTER \
  --project=$PROJECT_ID --zone=$ZONE \
  --release-channel=regular \
  --enable-dataplane-v2 \
  --enable-ip-alias \
  --network=$VPC --subnetwork=$VPC \
  --machine-type=e2-standard-4 \
  --num-nodes=1
```

> **Zonal vs regional — this is a real cost decision on Standard.** Unlike
> Autopilot (pay-per-pod), on a Standard **regional** cluster `--num-nodes` /
> `--min-nodes` are **per-zone**, so `min-nodes=1` becomes one node in *each* of
> the region's ~3 zones — 3× the always-on bill, for both pools. Since the host is
> single-replica-locked anyway, zonal HA buys little; we go **zonal** to keep it to
> one system node + one warm gVisor node. Use `--region` only if you genuinely want
> multi-zone HA and accept the ~3× node count.
>
> The default pool carries the single host pod (requests `1 vCPU / 2 GiB`) + GKE's
> system daemons; `e2-standard-4` fits them with headroom. `e2-standard-2` *can*
> work but is tight once kube-system is accounted for — we hit `Pending` risk
> there, so `e2-standard-4` is the safe default. Workload Identity
> (`--workload-pool`) is still a deferred follow-up here, same as the Autopilot
> path — we keep parity.

### Step M2 — Add the warm gVisor node pool

This is the whole point of the migration. `--sandbox type=gvisor` installs gVisor
on the pool and makes GKE label the nodes `sandbox.gke.io/runtime=gvisor` and
**taint** them `sandbox.gke.io/runtime=gvisor:NoSchedule`. GKE's `gvisor`
`RuntimeClass` automatically adds the matching node affinity + toleration to any
pod with `runtimeClassName: gvisor` — which is exactly what `@ax/sandbox-k8s`
stamps on every runner. So runner pods land here automatically, and **nothing
else does** (the taint repels the host + system pods). That separation isn't
optional: GKE requires system workloads to run on a non-sandbox pool, which is
why Step M1's default pool exists.

```bash
gcloud container node-pools create gvisor-pool \
  --cluster=$STD_CLUSTER --project=$PROJECT_ID --zone=$ZONE \
  --image-type=cos_containerd \
  --sandbox type=gvisor \
  --machine-type=e2-standard-4 \
  --num-nodes=1 \
  --enable-autoscaling --min-nodes=1 --max-nodes=3
```

> **`--num-nodes=1` matters here.** With `--enable-autoscaling` but no
> `--num-nodes`, the pool is created at its **default initial size of 3** and the
> autoscaler then slowly drains it back to `--min-nodes` — you pay for 3 gVisor
> nodes for ~10 min and watch them disappear. `--num-nodes=1` starts it at the
> warm node directly. (If you skip it, `gcloud container clusters resize
> $STD_CLUSTER --node-pool gvisor-pool --num-nodes 1 --zone $ZONE` fixes it.)
>
> **`--min-nodes=1` is the warm node — the fix.** It keeps one gVisor node up at
> all times, so the agent image stays cached on it and the next runner schedules
> in seconds. Pick **at least 2 vCPUs** (gVisor adds per-Pod overhead and you want
> room for several concurrent sessions); `e2-standard-4` is a comfortable default.
> Runners are cheap to pack — each requests only `100m` CPU / `256Mi` memory
> (`@ax/sandbox-k8s` defaults), so an `e2-standard-4` (4 vCPU / 16 GiB) holds
> dozens at once; the autoscaler adds nodes (up to `--max-nodes`) under real load
> and drains back to 1 when idle.
>
> **First-runner caveat:** the *very first* runner after the pool scales up a
> fresh node still pays the one-time ~900 MB image pull. Because `min-nodes=1`
> keeps that node alive, the image stays cached and every subsequent runner is
> fast — you pay the pull once per node, not once per session like Autopilot. If
> even that first pull matters to you, a tiny image-prepull DaemonSet on the pool
> closes the gap; it's optional and not worth it for most.
>
> **Give the new pool a few minutes to converge before the first chat.** Right
> after the node pool comes up (and especially right after a resize), the gVisor
> node's Cilium datapath + DNS are still settling, and the first runner or two can
> fail to reach the host. It stabilises on its own within a few minutes — it is
> NOT the cold-start problem and NOT the DNS issue in
> [Troubleshooting](#troubleshooting); just don't judge the deploy by the first
> chat in the first five minutes.

### Step M3 — Point kubectl at the new cluster, then namespaces

```bash
gcloud container clusters get-credentials $STD_CLUSTER --region $REGION --project $PROJECT_ID
kubectl config current-context   # sanity-check: should name $STD_CLUSTER, NOT the old Autopilot one
```

Then re-run [Step 3 — Namespaces](#step-3--namespaces) verbatim against this
cluster (create `ax-next` + `ax-next-runners`, label the runner namespace
`baseline`). Namespaces are cluster-scoped, so they don't carry over.

### Step M4 — Re-create the Secrets

Cluster-scoped, so they're rebuilt — but every *value* is reused. The DB DSN
points at the **same** Cloud SQL private IP (`$DB_PRIVATE_IP` from
[Step 1b](#1b-create-the-instance-database-and-user); re-export it with the
`gcloud sql instances describe` one-liner there if it's not in your shell), and
the keys come straight back out of Secret Manager — **do not** `openssl rand` new
ones, or you'll orphan every stored credential and session:

```bash
export DB_PRIVATE_IP=$(gcloud sql instances describe ax-next-db --project=$PROJECT_ID \
  --format='value(ipAddresses[0].ipAddress)')
DSN="postgresql://ax_next:$(gcloud secrets versions access latest --secret=ax-next-db-password --project=$PROJECT_ID)@${DB_PRIVATE_IP}:5432/ax_next?sslmode=no-verify"
kubectl create secret generic ax-next-db -n ax-next --from-literal=url="$DSN"

export AX_CREDENTIALS_KEY=$(gcloud secrets versions access latest --secret=ax-next-credentials-key --project=$PROJECT_ID)
export AX_HTTP_COOKIE_KEY=$(gcloud secrets versions access latest --secret=ax-next-http-cookie-key --project=$PROJECT_ID)
export AX_AUTH_SECRET=$(gcloud secrets versions access latest --secret=ax-next-auth-secret --project=$PROJECT_ID)

# Reuse the same /chat serve token too (if you set one on Autopilot).
kubectl create secret generic ax-next-serve-token -n ax-next \
  --from-literal=token="$(gcloud secrets versions access latest --secret=ax-next-serve-token --project=$PROJECT_ID)"
```

(The `ax-next-secrets` Secret holding the keys is created *by helm* in Step M6
from the `--set` flags above — you don't create it by hand.)

**Before Step M6, run the
[Step 4c check](#4c-before-every-upgrade-check-the-backup-matches-the-live-cluster)
against the OLD cluster** (`KCTX=<old-autopilot-context>`). This is the one
upgrade where `--set` really is the source of truth: the new cluster has no live
Secret to fall back on, so whatever Secret Manager holds is what every stored
credential and OAuth token gets decrypted with from now on.

> **Carry over `auth-secret`, or every Google/OAuth login breaks.** `ax-next-secrets`
> holds a **third** key — `auth-secret` (`AX_AUTH_SECRET`), which `@ax/auth-better`
> uses to encrypt stored OAuth tokens at rest. A fresh cluster has no in-cluster
> Secret to "lookup", so without intervention it'd mint a **new** `auth-secret` and
> orphan every account that linked Google (their tokens were encrypted with the old
> cluster's secret) → broken logins. The `credentials-key` / `http-cookie-key` you
> pass via `--set` are unaffected; this is `auth-secret` specifically.
>
> The fix is the `AX_AUTH_SECRET` export above — re-fetched from Secret Manager like
> the other two keys (you backed it up in
> [Step 4b](#4b-the-encryption--cookie-keys-read-this-twice)). Pass it through to
> Step M6's `helm upgrade` as `--set auth.secret="$AX_AUTH_SECRET"` and the new
> cluster reuses the old secret — no post-install `kubectl patch`, no host restart.
>
> Older deploy that predates the Step 4b `auth-secret` backup? Grab the value from
> the **old** cluster's in-cluster Secret (it's stored base64-encoded there, so
> `base64 -d` it back to the raw value before storing — Secret Manager holds the
> decoded value, the same form `--set` expects) and back it up before you continue:
>
> ```bash
> kubectl --context <old-autopilot-context> get secret ax-next-secrets -n ax-next \
>   -o jsonpath='{.data.auth-secret}' \
>   | base64 -d \
>   | gcloud secrets create ax-next-auth-secret --data-file=- \
>       --replication-policy=automatic --project=$PROJECT_ID
> export AX_AUTH_SECRET=$(gcloud secrets versions access latest --secret=ax-next-auth-secret --project=$PROJECT_ID)
> ```

### Step M5 — Re-create the ManagedCertificate

The `ManagedCertificate` CRD is cluster-scoped — re-apply it on the new cluster
(same spec as [Step 5c](#5c-create-the-managedcertificate)). The static IP and DNS
A record are project-scoped and untouched.

```bash
cat <<EOF | kubectl apply -f -
apiVersion: networking.gke.io/v1
kind: ManagedCertificate
metadata:
  name: ax-next-cert
  namespace: ax-next
spec:
  domains:
    - $DOMAIN
EOF
```

> It won't go **Active** until DNS resolves to whichever LB ultimately holds the
> static IP — which, if you're reusing the same IP, doesn't happen until the
> cutover in Step M8. That's expected; don't panic at `Provisioning`.

### Step M6 — Install with the same chart

Identical to [Step 6](#step-6--edit-the-overlay-and-install) — same overlay, same
gitignored `gke-values.local.yaml`, same three keys — including
`--set auth.secret="$AX_AUTH_SECRET"`, exactly as Step 6 passes it (that's the
[Step 4b](#4b-the-encryption--cookie-keys-read-this-twice) rule: every install,
every upgrade). On an in-place upgrade those flags are ignored, because the chart
reuses the live Secret. **Here they are not**: the new cluster has no
`ax-next-secrets` yet, so this command is what writes it. Helm refuses to install
without the other two keys, but a missing `auth.secret` fails **silently**: the
chart generates a fresh one that can't decrypt anyone's stored OAuth tokens (see
the Step M4 callout). The chart is otherwise cluster-agnostic, so nothing else in
your values changes for Standard.

```bash
helm dependency build deploy/charts/ax-next   # subchart must be present to render

helm upgrade --install ax-next deploy/charts/ax-next \
  --namespace ax-next \
  -f deploy/charts/ax-next/gke-values.yaml \
  -f deploy/charts/ax-next/gke-values.local.yaml \
  --set credentials.key="$AX_CREDENTIALS_KEY" \
  --set http.cookieKey="$AX_HTTP_COOKIE_KEY" \
  --set auth.secret="$AX_AUTH_SECRET" \
  --set serve.existingSecret=ax-next-serve-token   # drop if you didn't gate /chat
```

### Step M7 — Raise the SSE backend timeout (BackendConfig)

You need this on **any** GCE-ingress deploy (Autopilot or Standard) — it tends to
bite right when you start a real streaming chat. The GCE Application Load Balancer
defaults its backend `timeoutSec` to **30 s**, and it applies that to the whole
response, not idle time. Chat replies stream over a long-lived SSE connection, so a
turn that takes longer than 30 s gets the connection cut out from under it — the UI
shows **"Connection lost"** mid-answer.

Good news: the chart handles it. `gke-values.yaml` already sets
`ingress.backendConfig.enabled: true`, which renders a `BackendConfig`
(`cloud.google.com/v1`) with a generous `timeoutSec` **and** stamps the
`cloud.google.com/backend-config` annotation on the host Service to bind the LB
backend to it. Both are templated, so they survive `helm upgrade` — no more
re-applying an annotation by hand that the next re-render quietly drops.

Tune the timeout if you expect very long single turns (it's in seconds, 1 h by
default):

```yaml
# gke-values.yaml (or gke-values.local.yaml)
ingress:
  backendConfig:
    enabled: true
    timeoutSec: 3600
```

> Confirm the LB actually took it: the backend service's `timeoutSec` should read
> `3600`, not `30`, in `gcloud compute backend-services describe <name> --global`
> (the name is auto-generated; find it via
> `kubectl describe ingress ax-next-host -n ax-next`). It can take a few minutes
> after the install/upgrade for glbc to push the new timeout to the LB.

### Step M8 — Cut over the static IP

The one genuinely fiddly bit. A **global static IP can attach to only one LB
forwarding rule at a time** — so while the old Autopilot cluster's Ingress holds
`ax-next-ip`, the new cluster's Ingress can't claim it and will sit with an empty
`ADDRESS`. Two ways through:

**Option A — reuse the same IP, short maintenance window (recommended, simplest).**

1. Bring the new cluster fully up first and **verify it before touching DNS** via
   a port-forward (the new Ingress has no public address yet, and that's fine):
   ```bash
   kubectl rollout status deployment/ax-next-host -n ax-next
   kubectl port-forward -n ax-next svc/ax-next-host 9090:9090
   # hit http://localhost:9090/health and walk a chat — confirm a runner pod spawns
   ```
2. When you're happy, **release the IP from the old cluster.** Switch kubectl to
   the *old* Autopilot context and delete its Ingress:
   ```bash
   kubectl config use-context <old-autopilot-context>
   kubectl delete ingress ax-next-host -n ax-next
   ```
3. Switch back to the new cluster. Within ~a minute glbc claims the freed IP for
   the new Ingress; the `ManagedCertificate` then provisions (15–60 min the first
   time). HTTPS is down for that window — that's the maintenance cost of reusing
   one IP. Watch it land:
   ```bash
   kubectl config use-context <new-std-context>
   kubectl get ingress ax-next-host -n ax-next -w               # ADDRESS should populate
   kubectl get managedcertificate ax-next-cert -n ax-next -w    # Provisioning → Active
   ```

**Option B — new IP + DNS flip, smaller gap (more moving parts).** Reserve a
second global static IP, point the new Ingress at it (override
`ingress.annotations` / `kubernetes.io/ingress.global-static-ip-name` in your
local values), lower your DNS A-record TTL a day ahead, then flip the record from
the old IP to the new one. The old cluster keeps serving until DNS propagates; the
new managed cert goes Active once Google sees the domain resolve to the new LB.
More graceful, but you're juggling two IPs and a DNS change — only worth it if a
maintenance window is genuinely unacceptable.

### Step M9 — Verify the cold-start is actually gone

```bash
# A gVisor node is always present (this is the warm node doing its job).
kubectl get nodes -l sandbox.gke.io/runtime=gvisor
# expect: at least one node, STATUS Ready

# Cold probe: with NO active session (give it a few minutes idle so no runner is
# warm), send the first chat — `list the files in /files` — and confirm the
# runner pod goes Ready and the answer returns WELL under 60 s. No
# "agent stopped unexpectedly", no sandbox-open-failed in the host logs.
kubectl get pods -n ax-next-runners -w
```

Then re-run the full [Acceptance checks](#acceptance-checks) — gVisor runtime
class, Cloud SQL reachable, HTTPS serving. They're cluster-agnostic; everything
that passed on Autopilot should pass here, minus the cold-start failure.

### Step M10 — Decommission the old Autopilot cluster

Once the new cluster has soaked and you've confirmed nothing precious is stranded
on the old host PVC (see the migration intro), delete the old cluster. The
project-scoped resources — static IP, Cloud SQL, Artifact Registry, Secret
Manager — are **not** owned by the cluster and stay put:

```bash
gcloud container clusters delete <old-autopilot-cluster> --region $REGION --project $PROJECT_ID
```

---

## Design notes

For the *why* behind the stack choices (gVisor on Autopilot, the TCP proxy, local
workspace + fs blobs, private-IP Postgres, the ingress port-name fix and its
regression test), see the chart's [`SECURITY.md`](charts/ax-next/SECURITY.md) and
the overlay's inline comments. The two facts most likely to bite a newcomer:
external Postgres skips the pgvector init job (Step 1c), and the
`values.yaml` "GCS + Workload Identity" note for the S3 blob backend doesn't
actually work — which is why we park blobs on the PVC here.
