# T3 Connect Relay

> [!NOTE]
> Sign in to T3 Connect from the app under Settings > Sharing & access.

The relay is the hosted control plane for T3 Connect. It helps clients discover and connect to
remote environments, manages the cloud-side records needed for those connections, and delivers
optional mobile notifications and Live Activities.

Regular API and WebSocket traffic goes directly between a client and its selected environment for
the Cloudflare deployment. Panther's AWS relay also carries traffic for environments that enroll an
outbound Panther connector. The environment server authorizes client requests in both deployments.
See the [T3 Connect architecture note](../../docs/internals/06_t3-connect.md) for the larger system
design.

## Responsibilities

The relay currently owns:

- Linking T3 Code environments to a cloud account.
- Provisioning and tracking managed environment endpoints.
- Issuing short-lived credentials used to connect clients to linked environments.
- Listing linked environments and registered mobile devices for an account.
- Registering mobile notification preferences and APNs or FCM tokens.
- Receiving published agent activity and delivering notifications or Live Activity updates.
- Persisting relay state and exposing relay-specific traces for diagnostics.

The environment server and relay have separate credentials and trust boundaries. Read
[Environment Authentication Profile](../../docs/internals/04_environment-auth.md) before changing token,
credential, or authorization behavior.

## Code Map

- [`alchemy.run.ts`](./alchemy.run.ts) defines the deployed Alchemy stack.
- [`src/worker.ts`](./src/worker.ts) wires Cloudflare bindings, runtime layers, queues, and HTTP APIs.
- [`src/http/Api.ts`](./src/http/Api.ts) contains the relay HTTP handlers and authentication
  boundaries.
- [`src/environments`](./src/environments) contains environment linking, credentials, endpoint
  provisioning, and connection flows.
- [`src/agentActivity`](./src/agentActivity) contains mobile device registration, activity state,
  APNs and FCM delivery, and queue processing.
- [`src/auth`](./src/auth) contains relay token and DPoP proof handling.
- [`src/persistence/schema.ts`](./src/persistence/schema.ts) defines persisted relay state. Keep
  schema and migration changes together.

Shared request and response schemas live in
[`packages/contracts/src/relay.ts`](../../packages/contracts/src/relay.ts). Shared client-side relay
calls live in
[`packages/client-runtime/src/relay/managedRelay.ts`](../../packages/client-runtime/src/relay/managedRelay.ts).

## Working Locally

Install dependencies from the repository root, then run relay-focused checks from this directory:

```sh
vp install
cd infra/relay
vp test run
```

To run a smaller test set while iterating:

```sh
vp test run src/environments/EnvironmentLinker.test.ts
```

Before considering a change complete, run the repository-wide checks from the root:

```sh
vp run check
```

Backend changes should include tests. Prefer testing the real business logic with external
dependencies represented at their boundary rather than mocking internal behavior.

## Deployment

### Panther on AWS

Build with `vp run --filter t3code-relay build:aws` and run `node dist/awsRelay.mjs` with Node 26.
Keep the bundle's chunks together. Set `RELAY_ISSUER` to the canonical HTTPS origin of the relay,
`PANTHER_TITLECAT_CONNECT_PUBLIC_JWK` to the TitleCat sign-in issuer's public key, and
`RELAY_CLOUD_MINT_PRIVATE_KEY` and `RELAY_CLOUD_MINT_PUBLIC_KEY` to its own Ed25519 PEM key pair.
Set `RELAY_POSTGRES_URL` to the migrated database with the restricted runtime role and
`RELAY_POSTGRES_CA_FILE` to the trusted RDS CA bundle. Apply the existing migrations with the
separate migration role before starting the relay.

Use a single target instance for the public ALB listener. The reverse connector registry is local to
its process. Limit access to the target port to the ALB and preserve incoming hostnames. The relay
reads the final client IP appended by the ALB. Serve the issuer hostname and its wildcard subdomains
using the same certificate and DNS-only CNAMEs to the ALB. Point health checks at `/health`.

Configure `T3CODE_RELAY_URL` and `VITE_PANTHER_CONNECT_URL` to this issuer when building Panther.
This deployment uses TitleCat account discovery. Mobile push delivery, mobile telemetry, and offline
webhook buffering are unavailable on this runtime.

### T3 Connect on Cloudflare

The relay deploys with the Alchemy CLI (`vp run --filter t3code-relay deploy` is `alchemy deploy`
in this directory):

```sh
vp run --filter t3code-relay deploy
```

The stack provisions the Cloudflare Worker and queues, managed endpoint resources, database
connectivity, and relay tracing resources. Copy [`infra/relay/.env.example`](./.env.example) to
`infra/relay/.env` and fill in the deployment-specific values before deploying. Alchemy loads that
file from the relay directory. Runtime secrets include Clerk, APNs, and optional FCM credentials. Set
`APNS_ENABLED=false` for an Android-only development deployment without Apple credentials. Production adopts
the configured API and tunnel DNS zones as retained Cloudflare resources. Personal stages reference
the production-owned zones.

The `prod` Alchemy stage owns the retained PlanetScale database and is the shared hosted relay for
stable and nightly clients. Every other stage references that database and provisions an isolated
PlanetScale branch and runtime role for local development, so deploy `prod` before creating
developer stages:

```sh
vp run --filter t3code-relay deploy -- --stage prod
vp run --filter t3code-relay deploy -- --env-file .env.local
```

Alchemy defaults personal deployments to the `dev_$USER` stage. Relay custom domains apply the same
DNS-safe sanitization as Alchemy physical resource names, so `prod` uses
`relay.<RELAY_API_ZONE_NAME>` and `dev_julius` uses
`relay-dev-julius.<RELAY_API_ZONE_NAME>`. Managed environment endpoints are provisioned below
`RELAY_TUNNEL_ZONE_NAME`, which may be a different Cloudflare zone. Production tunnel hostnames use
`prod-<digest>.<RELAY_TUNNEL_ZONE_NAME>`; personal stages use
`<stage>-<digest>.<RELAY_TUNNEL_ZONE_NAME>`. `RELAY_DOMAIN` remains available as an explicit API
domain override.

For the Panther relay, set `RELAY_DOMAIN=panther.titlecat.com` and supply the TitleCat
connector's public P-256 JWK as JSON in `PANTHER_TITLECAT_CONNECT_PUBLIC_JWK`. TitleCat must
issue connector grants for the exact relay origin. A TitleCat-only deployment can omit
`CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY`, and `CLERK_JWT_AUDIENCE`. Supply all three to
keep Clerk sign-in available on the same relay.

Set `RELAY_API_ZONE_NAME` and `RELAY_TUNNEL_ZONE_NAME` to `titlecat.com`. This puts
the relay and managed tunnel hostnames within the zone's first-level TLS coverage.
Set `VITE_PANTHER_CONNECT_URL` and `T3CODE_RELAY_URL` to the relay URL in Panther builds.
TitleCat Admin needs the matching private signing key and recognizes Panther's Chrome Web Store callback
`https://fagdgglfedokjbnelppbaeomoiohiedg.chromiumapp.org/titlecat-callback`. Keep the old unpacked
callback in the deployment configuration while users migrate.

For a Panther relay on private PostgreSQL, create a dedicated database and a restricted
runtime role. Set `RELAY_POSTGRES_MIGRATION_URL` using the migration role in a shell that
can reach the database, then apply the schema before deploying and when upgrading:

```sh
vp run --filter t3code-relay migrate:external
```

Set up [Hyperdrive through Workers VPC](https://developers.cloudflare.com/hyperdrive/configuration/connect-to-private-database-vpc/)
using the runtime role, and set `RELAY_HYPERDRIVE_ID` to that binding's configuration ID.
Alchemy looks up the existing configuration and leaves its lifecycle with the database operator.
Set `RELAY_WORKER_PLACEMENT_REGION=aws:us-east-2` to run near Panther's dedicated RDS instance.
The deployment defaults to `aws:us-west-2`.
Set `RELAY_AXIOM_ENABLED=false` to use the Worker logs and omit Axiom resources and client tracing
exports. For a Chrome and desktop deployment without mobile push, set `APNS_ENABLED=false`.

The stack's `PublishClientConfig` action ([`src/clientConfig.ts`](./src/clientConfig.ts)) writes the
deployed relay URL and tracing configuration into the repository-root `.env`, so subsequent source
builds point at the relay that was just deployed without copying values manually. It runs only when
one of those outputs changed, and `T3CODE_RELAY_CLIENT_CONFIG_ENV` redirects it to another file.

### Deployment CI

The relay is versioned separately from client releases. `.github/workflows/deploy-relay.yml` deploys
the shared Alchemy `prod` stage on every push to `main`. Stable and nightly release builds both
resolve their static public config from the same
`production` GitHub environment. Labeling a same-repository PR `relay:preview` deploys a `pr-<number>`
stage, and the cleanup workflow tears it down; see
[`relay-preview.yml`](../../.github/workflows/relay-preview.yml). Developers can
deploy personal non-production stages locally with any stage name other than `prod`.

The repository must define these Actions variables shared by relay deployments:

- `CLOUDFLARE_ACCOUNT_ID`
- `PLANETSCALE_ORGANIZATION`
- `AXIOM_ORG_ID`

The repository must define these Actions secrets shared by relay deployments:

- `CLOUDFLARE_API_TOKEN`
- `PLANETSCALE_API_TOKEN_ID`
- `PLANETSCALE_API_TOKEN`
- `AXIOM_TOKEN`

The `production` GitHub environment must define these Actions variables:

- `RELAY_API_ZONE_NAME`
- `RELAY_TUNNEL_ZONE_NAME`
- `RELAY_DOMAIN` if overriding the derived production relay domain
- `RELAY_ALERT_NOTIFIER_ID`, the Axiom notifier that relay alerts page. Without it the deployment
  creates no monitors or health dashboard. See
  [Relay alerts](../../docs/operations/05_relay-observability.md#alerts).
- `RELAY_WARNING_NOTIFIER_ID`, optional, the Axiom notifier for relay warnings
- `CLERK_PUBLISHABLE_KEY`
- `CLERK_JWT_AUDIENCE`
- `CLERK_JWT_TEMPLATE`
- `APNS_ENVIRONMENT`
- `APNS_TEAM_ID`
- `APNS_KEY_ID`
- `APNS_BUNDLE_ID`

The `production` GitHub environment must define these Actions secrets:

- `CLERK_SECRET_KEY`
- `APNS_PRIVATE_KEY`
- `FCM_SERVICE_ACCOUNT` when Android push is enabled
- `T3CHAT_LINK_SECRET`, optional, shared with T3 Chat's `T3CODE_LINK_SECRET`. Without it the
  T3 Chat account link is off. Local and preview stages can set `T3CHAT_URL` to point
  at another T3 Chat deployment; production uses `https://t3.chat`.

The account-scoped repository credentials are consumed by Alchemy while provisioning relay stages; they
are not bound into the relay Worker. The production deployment uses an Axiom personal access token,
so `AXIOM_ORG_ID` must accompany `AXIOM_TOKEN`. The release workflow reads the production relay's
derived public URL and Clerk publishable key from the same environment for downstream desktop, CLI,
and hosted web builds.

See:

- [T3 Connect setup](../../docs/operations/02_connect-setup.md) for Clerk keys, JWT templates, and sign-up restrictions.
- [Relay Observability](../../docs/operations/05_relay-observability.md) for deployment tracing and diagnostics.
- [T3 Connect architecture](../../docs/internals/06_t3-connect.md) for environment linking and trust boundaries.
