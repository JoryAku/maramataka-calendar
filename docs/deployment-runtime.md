# Deployment And Runtime

This document records the current production runtime contract for the Maramataka
Calendar app. It keeps the hosting platform flexible while making the API,
frontend, and astronomy cache expectations explicit.

## Maramataka Date Calculator

With dependencies installed, build just the API and its static assets:

```sh
npm run build:date
NODE_ENV=production BIRTHDAY_HOST=127.0.0.1 PORT=3100 npm run start:date
```

Open http://127.0.0.1:3100/ locally. The start script sets
`MARAMATAKA_PROFILE=birthday`. The existing Render commands `build:birthday`
and `start:birthday` remain aliases. For a hosted service, omit the loopback
binding and use the platform's port. No Angular server, cross-origin setup,
database or writable astronomy volume is needed. The same rules and live
astronomy provider run with bounded in-memory caches, cleared on restart.
In the full API, calculator requests use a separate memory-only service so
their astronomy lookups never populate the regular calendar's file cache.

With `NODE_ENV=production`, the calculator-only server sends host-only HSTS
(`Strict-Transport-Security: max-age=31536000`) on every response, including
errors. Serve it behind an HTTPS endpoint that redirects HTTP to HTTPS.
Render terminates TLS upstream, so the header does not depend on Express
trusting forwarded headers. Use a separate hostname for HTTP-only development.

The standalone calculator is served at `/`. Legacy `/date/` and `/birthday/` links redirect there.
Only the calculator page and assets, GET locations, health checks and
POST /api/maramataka/date (legacy alias /api/maramataka/birthday)
are exposed. Other API routes including
OpenAPI return 404. Each process admits 15 submissions per IP
(`BIRTHDAY_RATE_LIMIT`) and 60 total (`BIRTHDAY_GLOBAL_RATE_LIMIT`) per
fixed minute by default. Both must be positive integers. Invalid submissions
count, but requests rejected by either quota do not consume more slots.
Counters reset together on the next window or process restart. A 429
includes Retry-After in seconds. Shared Wi-Fi may count as one IP. Behind
a proxy, prefer trusted proxy addresses or subnets for `TRUST_PROXY`.
Use `TRUST_PROXY=1` only if every request passes through exactly one trusted
proxy that sets the client address and direct access is blocked. Leave it
unset for direct connections. Without proxy trust, all proxied clients may
share the proxy's quota. Use an upstream limiter for a shared quota across replicas.

On Render, do not infer a hop count from the public hostname. Confirm which
proxies append or replace X-Forwarded-For and which routes reach the origin
before setting TRUST_PROXY. Leave it unset until those boundaries are known.
For the public free Render web service only, leave TRUST_PROXY unset.
Opt into `BIRTHDAY_RENDER_EDGE=true` only behind Render's managed ingress,
with no alternate path to the origin. This uses CF-Connecting-IP for the
calculator limiter only, requiring a valid IP, CF-Ray and a match three
addresses from the right of X-Forwarded-For. These consistency checks do
not authenticate the origin. Missing or inconsistent metadata shares one
fallback quota. Recheck before changing hosting, plan or proxy topology.

In an isolated preview, set BIRTHDAY_RATE_LIMIT=2 and
BIRTHDAY_GLOBAL_RATE_LIMIT=3 with edge mode enabled. Submit two synthetic
lookups from one network. A third should return 429 with Retry-After, while
a second IP should get one result then a 429. Check again after the window
resets. Do not run this quota test on a shared live demo or log raw IPs.
The local startup suite tests direct connections and a trusted loopback proxy;
it cannot establish the hosted proxy chain.

In an isolated Render Oregon test with edge mode off, proxy trust unset and
a limit of two, two IPv4 lookups succeeded, then both IPv4 and IPv6 requests
received 429. Treat that configuration as a shared quota. Later testing showed
both local address families reached the edge as IPv4; use independent networks
to check isolation. The observed chain contained three addresses, but a single
deployment does not establish a stable or trusted hop count.

With edge mode enabled and limits of 2/3, the local client received
200/200/429. A second client using Render egress via the public HTTPS URL
then received 200/429 within the same window. Locations and readiness
remained available. This verifies quota behavior, not proxy authentication.

Before making the calculator service public:

- Require HTTPS. Deploy only a reviewed commit that passed CI; restrict GitHub
  and host access to maintainers with MFA and the minimum repository permissions.
- Verify proxy IP handling and test the expected shared Wi-Fi audience. Keep
  IPs in memory for rate limiting only. Check host and proxy log access,
  redaction and retention separately; never enable request body capture,
  session replay or analytics on the form.
- Keep birth inputs in the POST body, not URLs. The app does not persist
  submissions. Details clear on page exit and after 15 minutes without input,
  with an expiry check when a background tab resumes. Clearing the form
  cancels the browser request but cannot undo
  processing already started, saved calendar files or shared text. Calendar
  downloads run from the selected local time (midnight by default) to the
  closing moonrise of that mata. The description includes both local moonrise
  times. Location and timezone are omitted unless
  the user opts in. Text sharing still refers to the next occurrence.

For local verification install the Playwright browsers once with
`npm exec -- playwright install chromium webkit`. These are not needed on the host.
After building, run `npm run test:date-startup` to check the production
entry point, assets, restricted routes, live lookup and default 8× cache
limits on an ephemeral loopback port. Chromium and WebKit also check location
loading, text sharing, clearing details and calendar downloads for both estimated
and known local times. This is also part of `npm run verify`.

Run `npm run benchmark:date` for 1,000 synthetic lookups
or `npm run benchmark:date -- 5000` for the longer run. This starts its
own production process on 127.0.0.1:3184 with an elevated test quota. Ten
warm repeats are excluded from latency distributions but included in elapsed
and CPU time. Reports show per-block milliseconds, cumulative CPU and peak
RSS, and retained heap after forced GC every 1,000 requests. These are local
measurements, not hosted response-time guarantees. Only the benchmark worker
freezes calendar time at 2026-12-29 00:00 UTC; elapsed and CPU clocks run
normally. Compare responses only with baselines for that instant and schema.
The harness fails at 512 MiB peak server RSS, checked after each batch and
forced GC. This is a safety check, not an OS-enforced memory cap.

Original 1× reference run (Node 20.19.0, seed 12345, 21 locations): 5,000
successful requests in 420.74 seconds, zero cache files, 113 MiB peak RSS.
The first 1,000 matched the previous prototype's responses exactly (481 ms
median, 1,833 ms p95 including bursts of 10, 25 and 50). Later blocks ran
at concurrency 10; workspace verification overlapped the second block.
Post-GC heap at each checkpoint was 21.8, 22.1, 22.2, 22.3 and 22.4 MiB.
This short stress test does not establish long-term leak freedom.

### Comparing calculator cache sizes

Build once with `npm run build:date`. Run these separately for clean
latency measurements; each starts with an empty cache:

```sh
BIRTHDAY_CACHE_MULTIPLIER=1 npm run benchmark:date -- 5000
BIRTHDAY_CACHE_MULTIPLIER=8 BIRTHDAY_CACHE_SCOPE=calibration npm run benchmark:date -- 5000
BIRTHDAY_CACHE_MULTIPLIER=8 BIRTHDAY_CACHE_SCOPE=all npm run benchmark:date -- 5000
```

The multiplier is an integer from 1 to 16. It scales entry limits, not
allocated memory. Scope defaults to `all` (astronomy provider and calendar
service caches, not timezone formatters or rate limits). `calibration` scales
only the annual calibration marker cache. The same variables work with
`npm run start:date`. Both the calculator server and benchmark default to
8× across all these caches. Set `BIRTHDAY_CACHE_MULTIPLIER=1` to restore
original capacities. The full calendar ignores both settings.

Each benchmark checkpoint reports cumulative lookups (hits and misses),
capacity evictions and limits by cache over private process IPC. No cache keys
or values are reported. Hits include reuse of in-flight promises. Evictions
exclude explicit deletes such as failed calculations. The benchmark enables
counters even for the 1× control. Use `BIRTHDAY_BENCH_PORT` to change the
loopback port from 3184.

Local Node 20 comparison, 5,000 requests per process:

| Limits              | CPU first 1,000 | CPU total | Final post-GC heap | Peak RSS |
| ------------------- | --------------: | --------: | -----------------: | -------: |
| Original            |         85.64 s |  425.27 s |           22.3 MiB |  138 MiB |
| Calibration only ×8 |         57.46 s |  157.11 s |           24.6 MiB |  108 MiB |
| All ×8              |         50.07 s |  119.44 s |           41.3 MiB |  142 MiB |

All runs had zero errors and their first 1,000 results matched the previous
prototype. Calibration misses fell from 17,435 to 2,246 and evictions from
16,923 to zero with either increase. Runs overlapped each other and local
builds. Treat process CPU and retained heap as estimates; peak RSS varies
with GC and system load. These are warmed workload savings, not a guarantee
of faster first requests.

## Full calendar runtime shape

The app has two deployable pieces:

- Angular frontend: built from `apps/maramataka-calendar`.
- NestJS API: built from `api`.

The frontend defaults to calling the API through the `/api` path. The simplest
production deployment is therefore one public origin where:

- static frontend assets are served from `/`
- API traffic is routed to the NestJS API at `/api/*`

If the frontend and API are hosted on different origins, configure
`CORS_ORIGINS` on the API and set the frontend API base URL by environment build
configuration or runtime config.

## Build Commands

Install dependencies with the locked dependency tree:

```sh
npm ci
```

Build everything:

```sh
npm run build
```

Build only the deployable apps:

```sh
npx nx build api
npx nx build maramataka-calendar
```

The Angular build output is:

```text
dist/apps/maramataka-calendar/browser
```

The API build output is:

```text
dist/api
```

## API Runtime Command

After building the API, run:

```sh
node dist/api/main.js
```

The API exposes health endpoints at:

```text
/api/health
/api/health/live
/api/health/ready
```

`/api/health` is kept as a backward-compatible liveness endpoint.
Deployment platforms should use `/api/health/live` for liveness checks and
`/api/health/ready` for readiness checks. Readiness performs a lightweight
astronomy-backed check and returns `503` when provider data is unavailable.

## Required Environment

Use the Node.js 22 release pinned in `.nvmrc`. On Render, leave
`NODE_VERSION` unset or match that pin; the environment variable takes precedence.

Production should set:

```sh
NODE_ENV=production
PORT=3000
CORS_ORIGINS=https://your-frontend.example
MARAMATAKA_ASTRONOMY_CACHE_PATH=/var/cache/maramataka/astronomy.json
```

Optional API runtime values:

```sh
REQUEST_BODY_LIMIT=100kb
TRUST_PROXY=1
MARAMATAKA_ASTRONOMY_MODE=stub
```

Do not set `MARAMATAKA_ASTRONOMY_MODE=stub` in production unless intentionally
running a non-real-data environment. When unset, the API uses Astronomy Engine
wrapped in persistent cache layers.

## Environment Variables

| Name                              | Required           | Default                               | Purpose                                                                         |
| --------------------------------- | ------------------ | ------------------------------------- | ------------------------------------------------------------------------------- |
| `NODE_ENV`                        | Recommended        | unset                                 | Set to `production` for deployed API instances.                                 |
| `PORT`                            | Platform dependent | `3000`                                | Port the NestJS API listens on.                                                 |
| `CORS_ORIGINS`                    | Production yes     | dev allows all, production denies all | Comma-separated list of frontend origins allowed to call the API.               |
| `REQUEST_BODY_LIMIT`              | No                 | `100kb`                               | JSON and form body size limit.                                                  |
| `TRUST_PROXY`                     | Platform dependent | unset                                 | Enables Express trust-proxy when running behind a platform proxy/load balancer. |
| `MARAMATAKA_ASTRONOMY_MODE`       | No                 | live provider                         | Set to `stub` for deterministic local/CI runs.                                  |
| `MARAMATAKA_ASTRONOMY_CACHE_PATH` | Production yes     | `.cache/astronomy.json`               | File path for the persistent astronomy cache.                                   |

## Astronomy Cache

The API uses a file-backed persistent astronomy cache in live astronomy mode.
The default local path is:

```text
.cache/astronomy.json
```

Production should set an explicit path:

```text
MARAMATAKA_ASTRONOMY_CACHE_PATH=/var/cache/maramataka/astronomy.json
```

The cache stores normalized astronomy results, not raw provider responses. The
cache file currently uses schema version `2`, and each cache entry also carries
entry schema version `2`. Persistent cache keys also include a short
fingerprint namespace derived from readable cache metadata.

Current persistent namespaces:

- raw astronomy facts: moon phases, New Moons, Full Moons, moonrise,
  moonrise/set, moon transit, and moon details
- observational astronomy: dawn star markers, dawn-window first appearances,
  sunrise horizon limits, and night-invisibility periods

The maramataka rule set also exposes readable fingerprint metadata for mata
names, year-start logic, Ruhanui logic, named-month markers, and Matariki
holiday marker logic. That fingerprint is currently used by in-memory
month/year caches. It is not yet a persistent cache namespace because generated
maramataka year/month outputs are not written to disk.

The API logs the active raw astronomy, observational astronomy, and maramataka
rule-set fingerprints with compact metadata summaries at startup under the
`CacheFingerprint` logger. The full readable metadata can be inspected locally
without starting the API:

```sh
npm run diagnose:maramataka -- cache-fingerprints
```

Recommended production behaviour:

- Put the cache on persistent storage if the hosting platform supports it.
- If the platform filesystem is ephemeral, the app will still work, but
  astronomy calculations will be repeated after restarts.
- Treat the cache as rebuildable operational data, not as source-of-truth data.
- Backups are optional for the current cache because it can be regenerated.

## Cache Reset And Invalidation

The current cache has no TTL. It is intentionally conservative because
astronomical results for a date/location are stable once fetched.

Stale-cache behaviour:

- A cache hit is treated as authoritative and does not call the wrapped
  provider.
- If cache metadata changes, for example a dawn visibility definition changes,
  the derived fingerprint namespace changes and old entries become cache
  misses.
- If the astronomy provider is unavailable and a matching cache entry exists,
  the cached value is returned.
- If the astronomy provider is unavailable and no matching cache entry exists,
  the request fails with the provider error and the API maps that to a `503`.
- Unsupported cache file versions are ignored and the cache starts empty.
- Unsupported cache entry versions are ignored individually.
- Corrupt cache files are discarded in memory and rewritten on the next
  successful cache write.

Manual reset:

```sh
rm "$MARAMATAKA_ASTRONOMY_CACHE_PATH"
```

The API will recreate the cache file on the next successful astronomy fetch.

Prefer namespace cleanup when only the active cache fingerprint changed:

```sh
npm run diagnose:maramataka -- cache-namespaces
npm run diagnose:maramataka -- cache-namespaces --prune
```

The namespace cleanup command removes stale `raw:*` and `observational:*`
namespaces while leaving active and unknown entries untouched.

Unknown entries are pre-fingerprint legacy entries. They can be removed after
confirming the app is reading and writing active namespaces:

```sh
npm run diagnose:maramataka -- cache-namespaces --prune --prune-unknown
```

When to reset:

- Astronomy provider calculation changes.
- Cache schema changes.
- A bad provider response was cached.
- The `Location` or timezone contract changes in a way that affects cache keys.

Future cache hardening should add a persistent derived maramataka-rules
namespace if year/month outputs become persistent.

## Frontend Hosting

Serve the Angular build output as static files:

```text
dist/apps/maramataka-calendar/browser
```

The frontend should be configured so `/api/*` reaches the deployed NestJS API.
This can be done by hosting both pieces under one origin or by using the
frontend host's rewrite/proxy feature.

For single-page-app routing, route unknown non-API paths back to `index.html`.

### Frontend API Base URL

The frontend uses an injected app config rather than hard-coded endpoint
strings. Supported modes are:

| Environment | Build command                                                    | API base URL                                             |
| ----------- | ---------------------------------------------------------------- | -------------------------------------------------------- |
| Local/dev   | `npx nx run maramataka-calendar:build:development` or `nx serve` | `/api` via the local proxy                               |
| Staging     | `npx nx run maramataka-calendar:build:staging`                   | `https://staging-api.maramataka.example/api` placeholder |
| Production  | `npx nx run maramataka-calendar:build:production`                | `/api` on the same public origin                         |

Until real deployment domains are chosen, staging uses a placeholder API host.
Production defaults to same-origin `/api`, which keeps the recommended routing
simple and avoids rebuilding the frontend for each production host.

Deployments that need to reuse one frontend bundle across environments can
provide runtime config before Angular starts:

```html
<script>
  window.__MARAMATAKA_CONFIG__ = {
    apiBaseUrl: 'https://api.your-domain.example/api',
    errorReporting: 'console',
  };
</script>
```

The runtime value overrides the build-time environment file. The API base URL
must include the `/api` prefix when the API is exposed under that path.

### Frontend Error Reporting

The frontend uses a small global Angular error handler. In local, staging, and
production it reports uncaught frontend errors to `console.error` with a
sanitized message and stack. User-facing API failures are still handled in the
page with calm loading and error states.

Future production hardening can replace the console reporter with an external
error sink without changing page-level code; the current config already exposes
`errorReporting` as the switch point.

## Observability

In the calculator-only profile, request logs contain only a server-generated ID,
method, response status and duration. The same applies to the calculator page
and calculator endpoint in the full API. Calculator provider failures omit the
provider message and stack. The calculator-only default body limit is 2 KiB.

Other full API routes write one structured log line per request, including:

- `requestId`
- HTTP method and path
- response status code
- request duration in milliseconds
- remote address
- user agent

If a client sends `X-Request-Id`, the API preserves it and returns the same
value in the response header. Otherwise the API generates a request id.

Astronomy provider failures are logged with:

- `event=astronomy_provider_failure`
- API operation name
- provider
- provider error code
- provider message

These failures are also mapped to consistent `503` API error responses.

## CI And Pre-Deployment Checks

Before deployment, run:

```sh
npm run ci
```

The Nx suites run with stub astronomy. CI then runs the built calculator
profile with local astronomy calculations and checks its exports in Chromium
and WebKit. Install Playwright browsers before running CI locally.

For a production smoke test after deployment:

```sh
curl https://your-domain.example/api/health
curl https://your-domain.example/api/health/live
curl https://your-domain.example/api/health/ready
curl "https://your-domain.example/api/maramataka/page?date=2026-06-28&location=wellington"
```

Use a supported location id from the API locations endpoint.

## Current Open Runtime Decisions

- Choose the actual hosting platform for the frontend and API.
- Decide whether production cache storage is persistent volume, object storage,
  or a future database-backed cache.
- Replace placeholder staging API URL with the real staging domain.
- Decide whether frontend error reporting should stay console-only or report to
  a hosted error sink.
- Add first-class cache invalidation/migration tooling.
- Decide whether to add package-based middleware such as `helmet` and
  `compression`, or keep the current manual header/request-limit setup.
