# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Base repository rules live in `AGENTS.md` (imported below). This file adds what those rules leave out. It does not repeat them.

@AGENTS.md

## Orientation

- `项目上下文.md` is the running decision and handoff log. It is written in Chinese, and the newest dated sections at the bottom override older ones. Read its first sections before doing substantive work.
- `docs/`, `outputs/`, and `references/standards/` are **gitignored**, so they are missing from a fresh clone. Links to them in README, AGENTS.md, and the context file (for example `docs/project/本地开发.md` and `docs/api/openapi.json`) only resolve on machines that have local copies. Keep the ignore rules as they are.
- `references/customer/` is tracked and holds the business baseline:
  - `福州监管/` is the Mockplus prototype export. Preview it with `python3 -m http.server 8088 --bind 127.0.0.1 --directory references/customer/福州监管`. Page JSON lives in `data/pages/<id>.js` and the page tree in `data/project.js` (hierarchy in each node's `path`). The sidebar components inside each page carry leftover template menus, so take menus from `scripts/extract-prototype-navigation.py` instead.
  - `福州市充电监管平台.xlsx` holds the kickoff notes, its open-risk questions, and the per-role feature lists. Some contract requirements appear only there, not in the prototype.
- **Build to the prototype.** Its pages, fields, filters, actions, and workflows are the requirement; implement them rather than leaving them out or redefining them.
- **Do not copy prototype defects.** Where the prototype is wrong (template leftovers, sample data, inconsistent naming, pages that contradict each other), implement the correct behavior and record the decision in `项目上下文.md`.
- **The prototype's look is not the target.** Keep its business content, but redesign styling and layout so pages look better and are easier to use.
- `apps/web` runs Next.js 16 with React 19. As `apps/web/AGENTS.md` says, read the matching guide in `apps/web/node_modules/next/dist/docs/` before writing Next-specific code. `next dev` re-adds that block to `apps/web/AGENTS.md`.
- Pushing to `main` runs `.github/workflows/cd.yml`, which deploys to the public demo at https://ronghub.asksquirrel.ai. Do not push, deploy, or run `git reset`/`git clean` unless the user asks. The context file also records that the user does not want subagents used proactively or messages sent externally.

## Local environment

| Service | Port | Notes |
|---|---|---|
| PostgreSQL (dev) | 55432 | `deploy/compose.yml` runs PostgreSQL only; the password is in `deploy/.env` (copy from `.env.example`) |
| API (dev) | 8000 | `apps/server/.env`; `python3 scripts/configure-local.py` writes it from `deploy/.env` with `DEMO_MODE=true` |
| Web (dev) | 3000 | Next proxies `/api/v1/*` to `API_ORIGIN` (default `http://127.0.0.1:8000`) |
| Docker stack | 3080 | Separate `ronghub-stack` project with its own data. Use `python3 scripts/stack_ops.py up\|status\|seed\|down\|backup\|restore`. Add `--build` only after code changes, and never remove its volumes |

- `python3 scripts/seed-local.py` seeds the demo accounts `regulator`, `association`, `operator_a`, and `operator_b`. The password is kept in the ignored file `apps/server/.demo-credentials.json`; the stack keeps its own in `deploy/.env.stack`. Never print, commit, or document these passwords.
- Host scripts in `scripts/` run under the system `python3`, which is 3.9 on the main dev machine. Keep them stdlib-only and 3.9-compatible. The server itself requires Python ≥3.12 through uv.

## Commands beyond AGENTS.md

```sh
# apps/server
uv run pytest tests/test_subsidy.py -q                  # one file
uv run pytest tests/test_subsidy.py::test_name -q       # one test (or -k pattern)
uv run python -m app.export_contract                    # write docs/api/openapi.json and the coverage list

# apps/web: Playwright needs dev API (8000) and web (3000) running against a DEMO_MODE DB
pnpm exec playwright test --project=core tests/orders.spec.ts
pnpm exec playwright test --project=configured-standards --no-deps tests/subsidy-policies.spec.ts
```

- Always write `--project=<name>` with `=`. The option is variadic, so `--project core tests/x.spec.ts` treats the file as a second project name.
- Playwright has two projects. `configured-standards` covers rating standards, subsidy policies/device execution, and alert configuration/notification specs. Those specs write global versions, so the project depends on `core` and runs with one worker.
- Playwright `globalSetup` runs `uv run python -m app.browser_fixture prepare` in `apps/server`. That command and `app.seed` refuse to run without `DEMO_MODE=true`.
- CI (`ci.yml`) runs Ruff, `alembic upgrade head`, `export_contract`, and pytest on PostgreSQL 17 with `DEMO_MODE=true`, `SMS_MODE=demo`, and `STORAGE_PATH=/tmp/...`. For the web it runs `api:generate`, then fails if `packages/api-client/schema.d.ts` differs from the committed copy, then runs `typecheck` and `build`. CI does **not** run Playwright, so run the affected specs locally.

## Backend architecture (`apps/server/app`)

- **Layout.** `main.py` registers every router explicitly, so a new router must be added to that list. Routers in `routers/` hold the HTTP layer. Domain logic lives in top-level modules, often with the same name (`routers/hazards.py` → `hazards.py`), and the API and the sync worker share it. Response models live in `contracts.py` and `*_contracts.py`. Modules named `*_fixture.py` and `presentation_seed.py` are local/demo helpers, some driven by Playwright. They never initialize production.
- **Authentication.** A cookie session (`ronghub_session`) is resolved by `dependencies.current_user`, which you inject as `Actor`. Every non-GET request needs an `x-csrf-token` header that matches the session. Middleware rejects non-GET requests from origins outside `settings.allowed_origins`. Accounts flagged `must_change_password` get 403 everywhere except the `auth/me`, `logout`, and `password` endpoints.
- **Authorization runs in three layers. Any new endpoint must work with all three:**
  1. `authorization.request_capability()` maps each `/api/v1/...` path and method to a capability string, and `current_user` enforces it on every authenticated request. **Unmapped paths fail closed with 403**, so add a mapping for every new route.
  2. Capabilities start from `BASE[role]` for `regulator`, `association`, and `operator`, then are optionally narrowed by a `RoleProfile` (intersection only; a profile never adds authority). At path level, workflow `POST .../actions` endpoints map only to `*.read`. The route then resolves the real capability through `SUBSIDY_ACTIONS`, `RATING_ACTIONS`, and the other action maps, and calls `authorize_business_write()`. That call takes a shared advisory lock and re-reads the user's grants before any mutation.
  3. Data scope lives in `scopes.py`. Operators only see their own `operator_id`. `User.allowed_districts` narrows staff (`None` means all districts, `[]` means none). Filter every station-linked query through `station_scope`, `records`, or `company_scope`. `check_global_request` blocks district-scoped accounts from writing global configuration (sync, policies, standards, alert rules, content).
- **Database.** The code uses synchronous SQLAlchemy 2 and depends on PostgreSQL-only features: JSONB, advisory locks, `FOR UPDATE`, and `REPEATABLE READ`. Multi-query reports use `SnapshotDB` or `SnapshotActor` so they read one consistent snapshot over a single connection. Money and energy values are `Numeric`/`Decimal`; keep them out of float arithmetic.
- **Audit.** Every state change calls `business_audit.transition(...)` in the same transaction as the domain write. Audit payloads use only the whitelisted `STATE_FIELDS`: never free text, uploads, credentials, or request bodies.
- **Demo boundary.** The demo sync adapter, demo SMS, seeding, browser fixtures, and the unconfirmed workflow rules (`workflows.allowed_demo_rules()` returns 409 otherwise) only work when `DEMO_MODE=true`. The settings validator refuses `SMS_MODE=demo` without `DEMO_MODE`. Do not loosen these guards: the customer's real APIs and rules have not been provided yet.
- **Sync worker.** `python -m app.sync` is a durable queue on the `sync_tasks` table with claim, lease, and heartbeat. `DemoAdapter` is the only adapter. The worker also processes alert period facts. Tests must not consume queue tasks that other demo records own.
- **Migrations.** Files are named `alembic/versions/NNNN_name.py`, with `revision = "NNNN"` and `down_revision` set to the previous number. In the Docker stack, `app.migrate` runs migrations as the owner role. The runtime role `ronghub_app` has DML rights only (`deploy/postgres/20-runtime-grants.sql`).
- **Files.** Private attachments go through `storage.store_upload` (5 MB default cap) and are stored under `STORAGE_PATH`, which defaults to `.storage/`.
- **OpenAPI.** `openapi.py` derives the cookie and CSRF security schemes from the route dependencies and `request_capability`, and labels each response contract `validated` or `unspecified`.

## Frontend architecture (`apps/web/src`)

- Every screen is a client component. `app/page.tsx` is the single authenticated workspace shared by all three roles. The active module is chosen in-app with the `?module=<Chinese module name>` URL parameter, handled by `components/use-workspace-route.ts`; the URL never carries record IDs or form state. The per-role navigation trees in `components/workspace-navigation.tsx` mirror the prototype sidebars. The other routes are `/portal` (the anonymous public portal), `/portal/login` (the unified login), `/register`, `/staff-register`, `/sms-login`, and `/recover`.
- API calls go through `lib/typed-api.ts`, built on `openapi-fetch` and typed by `@ronghub/api-schema`, a tsconfig path alias for `packages/api-client/schema.d.ts`:
  - `typedApi` sends the business session cookie. Mutations must pass the CSRF token returned by `auth/me`.
  - `enrollmentApi` is for applicant-cookie flows.
  - `publicApi` sends no credentials and is used by the portal.
  - `lib/api-fetch.ts` dispatches `ronghub:session-expired` on 401.
- Styling is plain global CSS (`globals.css`, `controls.css`, `civic-theme.css`, `refined-workspace.css`) with no CSS framework. Icons come from `lucide-react`, rich text from TipTap, and maps from Leaflet.
- UI copy is in Chinese. Playwright locates elements by their accessible Chinese names (`getByRole`, `getByLabel`), so renaming a label or button can break specs.

## Test conventions

- Pytest runs against the real PostgreSQL configured in `apps/server/.env`; there is no transaction rollback. Fixtures in `tests/conftest.py` create records with unique suffixes and delete them afterwards. New tests must clean up their own rows.
- An autouse fixture sends every login through the real captcha API with a patched answer (`ABCDE`). Mark a test `captcha_manual` to opt out. The `business_login` fixture completes the forced first-login password change through the public endpoints.
- Visual check screenshots and before/after evidence go in the ignored `.backups/` folder.
