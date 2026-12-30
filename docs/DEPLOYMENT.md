# Deployment and Operations

## 1. Environments

| Environment | Purpose | Data |
|---|---|---|
| Development | Docker Compose: PostgreSQL, MinIO, mail catcher; apps run with hot reload | seed fixtures |
| Staging | mirrors production, deploys from `main` | synthetic only |
| Production | tagged releases | real |

## 2. VPS topology (MVP)

```mermaid
flowchart LR
  C["Devices and browsers"] -->|HTTPS| N
  subgraph VPS["Linux VPS, Docker Compose"]
    N["Nginx: TLS, static PWA, proxy"] --> A["API container"]
    A --> P[("PostgreSQL volume")]
    J["Backup job"] --> P
  end
  A --> O[("S3-compatible storage: images, proofs")]
  J --> B[("Off-site encrypted backups")]
  M["External uptime monitor"] --> N
```

Start around 4 vCPU, 8 GB RAM, SSD, then size from measurements. Measure latency from Myanmar mobile networks before choosing a region. Services: `nginx`, `api`, `postgres`, `migrate` (one-shot), `backup`. Only 80 and 443 are public.

## 3. Domains, TLS, static files

`app.example.com` (PWA), `api.example.com`, `admin.example.com` (operator, IP restricted). Let's Encrypt with automatic renewal and expiry alert. **The app origin must never change**: IndexedDB belongs to the origin, so moving domains strands local data.

Cache headers: hashed assets `immutable`; `index.html`, `sw.js`, manifest `no-cache`. Keep the previous release's hashed assets for at least 30 days.

## 4. Configuration

`DATABASE_URL`, `MIGRATION_DATABASE_URL` (separate owner role), `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEYS`, `ENTITLEMENT_PRIVATE_KEY`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `SMTP_URL`, `APP_ORIGIN`, `LOG_LEVEL`, `PLATFORM_PAYMENT_ACCOUNTS` (JSON). Validate with Zod at startup and fail fast. `.env.example` is committed; real values never.

## 5. CI/CD and release

1. PR: gates in TESTING_STRATEGY.md §5.
2. Merge: build immutable images, scan, push, deploy to staging, smoke test.
3. Release tag, manual approval: back up → run migration job → roll API → health check → publish PWA.

Order matters: **server before client**, because the server must accept new payload versions before any device sends them.

**Rollback:** redeploy the previous API image (migrations are expand/contract, so the old code still works). The previous server must still accept payloads from already-updated clients, so introduce a new `payloadVersion` on the server one release before the client emits it. Never roll back a Dexie schema; ship a higher version.

## 6. Database migrations

Prisma migrations, reviewed SQL, run once by the `migrate` job with the owner role. RLS policies and special indexes are hand-written in migrations. Set `lock_timeout`; build large indexes `CONCURRENTLY`; backfill in batches.

The runtime role (`DATABASE_URL`, dev name `pos_app`) is not the table owner, has `NOBYPASSRLS`, and needs DML on every table (the baseline migration grants it to `pos_app` when that role exists and revokes `UPDATE`/`DELETE` on `audit_logs`). In other environments either use the same role name or configure default privileges for the owner role; every later migration must grant new tables to the runtime role.

## 7. Backup and restore

| Item | Policy |
|---|---|
| PostgreSQL | continuous WAL archiving plus daily base backup (pgBackRest or WAL-G) for point-in-time recovery; RPO ≤ 5 min |
| Logical dump | weekly, for portability |
| Retention | 30 daily, 12 monthly |
| Object storage | versioning and second-location copy |
| Secrets and keys | stored separately, documented recovery |
| Encryption | before upload |
| Drill | monthly restore to a scratch server with integrity checks; record time (RTO ≤ 4 h) |

**Restore runbook:** stop API → restore to the latest possible point → set new `sync_epoch` and add 1,000,000,000 to every `organization_sync_heads.last_seq` → re-apply device revocations made after the restore point → verify ledger invariants → start API → watch devices resubmit (SYNC_ENGINE.md §8.1). Skipping the epoch step silently loses acknowledged sales.

## 8. Observability

- Structured JSON logs with `requestId`, `organizationId`, `deviceId`, `opId`; rotation; no secrets or payloads.
- `/health/live`, `/health/ready` (database, storage).
- Metrics: error rate, latency, sync push duration, rejections by code, conflicts by severity, head-lock wait, devices with stale pending work, disk, database connections, backup age.
- Alerts: API down, disk > 80%, failed or old backup, WAL archiving stalled, rejection spike, certificate expiry. Client error reporting is queued offline and scrubbed.

## 9. Server security

SSH keys only, no root login, firewall, automatic security updates, non-root containers, pinned images, database not exposed, least-privilege database roles, fail2ban or equivalent.

Nginx request body limit: 2 MB on the API. Object storage is private, with CORS limited to the app origin for signed `PUT` and `GET`. A scheduled job removes expired challenges, idempotency keys, bootstrap sessions and unattached uploads.

## 10. Vercel deployment (hosted demo/pilot)

Three Vercel projects deploy from this repository (`main`, Node 24, Singapore `sin1`):

| Project | Root directory | Production URL |
|---|---|---|
| `pos-api` | `apps/api` | https://pos-api-roan-rho.vercel.app |
| `pos-web` | `apps/web` | https://pos-web-two-bice.vercel.app |
| `pos-admin` | `apps/admin` | https://pos-admin-hazel.vercel.app |

- **API:** `apps/api/api/index.js` wraps the Nest app as a serverless function; all paths rewrite to it. The build runs `prisma generate` then `tsc`. `api/vercel.json` is the project configuration.
- **Web and admin:** static Vite builds. Both rewrite `/v1/:path*` to the API origin so browser requests and the `pos_refresh` cookie stay same-origin; the SPA fallback serves `index.html`.
- **Database:** Neon PostgreSQL (`ap-southeast-1`, Singapore). Migrations run as the owner role (`prisma migrate deploy` with the direct host); runtime uses the non-owner `pos_app` role over the pooled host (RLS applies). `pos_app` must exist before the migration runs (the migration grants it DML and revokes `audit_logs` UPDATE/DELETE when present).
- **API environment (Production):** `DATABASE_URL` (pos_app pooled), `JWT_PRIVATE_JWK`, `JWT_PUBLIC_JWK`, `JWT_KID`, `WEB_ORIGINS` (`https://pos-web-two-bice.vercel.app,https://pos-admin-hazel.vercel.app`). `EXPOSE_DEV_TOKENS` stays unset (false). Deployment Protection is disabled on all three projects.
- **Deploying:** `vercel deploy --prod --yes` from the repository root after `vercel link --project <name>` (the linked project's Root Directory selects the app).
- **Caveats:** rate limiting and idempotency locks are per-instance in memory; serverless instances scale and cold-start (Neon compute also suspends when idle); no mailer, so password-reset/invitation tokens are unavailable in production; function timeout is 60 s. For production launch follow the VPS topology above.

## 11. Future AWS architecture

CloudFront and S3 (PWA) → ALB → ECS Fargate (API, at least 2 tasks) → RDS PostgreSQL Multi-AZ with point-in-time recovery → S3 for objects; SQS when a queue is justified; Secrets Manager; CloudWatch; WAF; infrastructure as code. Keep the app portable: containers, S3 API, plain PostgreSQL. Move when availability targets or load require it, keeping the same origin names.

A single VPS is a single point of failure. That is acceptable for the MVP because selling continues offline, but sync and cloud reports stop during an outage.
