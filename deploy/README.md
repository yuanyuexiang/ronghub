# RongHub demo deployment

Public demo: https://ronghub.asksquirrel.ai. Customer integration is pending; this environment uses synthetic demo data. The management mini program is excluded.

## Delivery

Push to `main` triggers `.github/workflows/cd.yml`: PostgreSQL-backed API tests, generated contract verification, TypeScript checks and frontend build must pass before deployment. API and web images are published to GHCR with immutable full-commit tags. Actions copies deployment files over SSH and connects only RongHub's edge to the existing `matrix-network` Traefik network. No host ports are published.

Repository Variables: `SSH_HOST`, `SSH_USER`, `SSH_FINGERPRINT`. Secret: `SSH_PRIVATE_KEY`. The job uses its temporary `GITHUB_TOKEN` for GHCR, with an isolated temporary Docker login configuration. Never put the SSH private key in Variables.

## Server operations

Charging callbacks are opt-in. Provision a stable Fernet key as `CHARGING_INTERFACE_KEY` in the private server file `deploy/.env.cloud` before enabling them. API and worker share this key to seal credentials. Preserve it separately from database backups and never regenerate it on deployment. The sender only gets the four independent test or live credentials, never this deployment key. Use the HTTPS base path `/api/v1/charging-callbacks/` and verify the authorized inventory source and districts before enabling test traffic. Outbound polling requires its own approved connection.

For cloud station polling, preserve the same deployment key and add a single unquoted JSON line to the private `deploy/.env.cloud` file. Substitute the approved channel, full provider API base URL and authorized district mappings. For migrated inventory, the channel must match the existing source `customer-<channel>-<upstream_operator_id>`. Do not print the rendered environment or include operator credentials in this list.

```dotenv
CHARGING_INTERFACE_ENDPOINTS={"sample":{"base_url":"https://provider.example.test/api/","area_codes":{"350102":"鼓楼区"}}}
```

HTTPS is the default. For a provider that only offers HTTP, keep the exact supplied URL, including port and path, and set `"allow_http":true` on that endpoint alone. HTTP exposes the bearer token in transit. Use a trusted network path. Never change schemes automatically. The example below uses a fictitious endpoint.

```dotenv
CHARGING_INTERFACE_ENDPOINTS={"sample":{"base_url":"http://provider.example.test:8080/api/","allow_http":true,"area_codes":{"350102":"鼓楼区"}}}
```

Redeploy through the cloud workflow. A nonempty endpoint list loads `charging-integration.compose.yml` for the API and worker and adds outbound network access only to the worker. Deployment checks the key, unique addresses, HTTP authorization and district mappings before stopping services. This check does not contact the provider. Leave the list unset for push-only deployments. The separate legacy pilot option `allow_http_for_local_demo` remains restricted to loopback demos.

Back up the database and apply migrations through `0078` before deploying the API, sync worker and web app together. Preserve the existing `CHARGING_INTERFACE_KEY` on both the API and worker. Check the private endpoint list before rollout. The updated worker automatically picks up pending pull configurations, including earlier saves awaiting review, and can start reading provider data as soon as the deployment is authorized.

The operator saves the provider URL, both operator IDs, four pull credentials and contact details under **接入申请 → 接口配置 → 主动拉取**. A saved URL that does not match the private list stays editable. The worker rechecks pending settings when authorization is in place. It verifies authentication, upstream ownership and station data within the allowed districts. On success it activates the connection and queues the first inventory sync. The operator can then use **同步电站** for subsequent refreshes. On failure the page shows the reason and any working connection stays in place.

**同步电站** uses the last successful inventory checkpoint for this operator and source, with a five-minute overlap. Without a checkpoint, the worker queries all authorized stations. **全量拉取** requests all authorized stations once, without `LastQueryTime`. The next regular sync uses the normal checkpoint rules. Empty responses do not advance the checkpoint. Neither mode deletes missing entries. The task records its query scope across retries and the station count on successful import. Old tasks have no stored scope or count. Authorized viewers can still inspect retained request parameters.

Regulators can inspect the connection under **更多功能 → 场站数据同步 → 接口接入记录** and pause an active connection. Pull settings require no manual approval. Newly synced stations still need a separate station access application and regulatory review. The push workflow is unchanged.

**定时同步** starts disabled for every source. Stop old workers before migrating. Revision `0078` creates the schedule table and a nullable reconciliation report, and builds indexes on tasks and orders. Allow time for index creation on a populated database. After updating the API, worker and web, use an unrestricted regulator account with `sync.write` under **更多功能 → 场站数据同步 → 设置定时同步**. The long-running worker checks due schedules every 15 seconds when available. The `--once` command only consumes queued work. Set an interval to 0 to disable that job. An enabled or changed interval is due immediately. Existing progress determines whether the inventory query is full or incremental. Confirm provider limits before scheduling.

The status query sends at most 50 station IDs at once. Retain the original timestamp for comparisons with inbound callbacks. The default freshness limits are 5 minutes during charging and 720 minutes for other observations. Adjust `CHARGING_STALE_MINUTES` and `CONNECTOR_STALE_MINUTES` on both services when the provider confirms its reporting intervals. Use **数据接入质量** to review missing and expired observations, queue depth, recent failures and last successful pulls.

Daily order reconciliation requires an active order push grant for the same operator and source. The first scheduled business day is yesterday in Beijing. A day is due at 01:00 the following day. The cursor advances atomically with enqueue, catching up missed days after downtime. Failed jobs use the existing bounded retries. Re-submit an exhausted day via the push channel's backfill action. Reports compare completed orders after backfill, with up to 100 masked differences. Viewing details requires `sync.read` and `orders.read`. A successful task can still contain differences. Check the source's six-hour response limits against the agreed totals.

For rollback, disable schedules and drain running, pending and retry jobs before stopping the worker. Preserve reports and settings in the backup. A downgrade to `0077` removes them and refuses to proceed while scheduled or status jobs remain active. Do not start an older worker with outstanding status jobs.

**查看拉取记录** shows existing task summaries and collects per-request diagnostics for new verification and station inventory pulls. The worker encrypts redacted bodies and retains them for 7 days on success or 30 days for failed attempts and individual errors. Request metadata expires after 180 days. Task summaries remain in `sync_tasks`. Cleanup runs in the sync worker and does not alter previous backups. Monitor database usage on large inventories.

Apply migration `0073` before starting the updated API and worker. It preserves existing receipts and copies the latest successful test scope per operator and method without reconstructing past messages. Authenticated business callbacks now write encrypted diagnostics in the same transaction as their receipts. Keep `CHARGING_INTERFACE_KEY` stable so the API can read them. Logs expire 7 days after receipt for successfully applied live data and 30 days after receipt otherwise. The callback worker checks for expired logs and completed receipts at least hourly, with a 180-day limit for completed receipts. Check database and backup capacity when enabling high-volume callbacks. Database cleanup does not remove copies from existing backups.

Back up the database before migration `0074` and review any roles intended to be read-only. The upgrade adds the actions for each assigned menu to **all existing profiles**, including review, disbursement and internal publication where applicable. It preserves role names, assignments and district limits. It does not grant `content.public`. Affected profiles get a new version and their users must sign in again. Deploy the API and web together. To roll back, restore the pre-upgrade backup and the previous application release.

Back up before migration `0075` and deploy the API and web together. Rating standards, review, rejection, publication and delisting move to regulators. The migration removes these grants from association profiles. It preserves explicit limits on regulator roles, district scopes, prior decisions and recorded actors. Regulator and association accounts with rating access must sign in again. Rollback requires the previous release and database backup. The existing demo-mode restriction on evaluation writes still applies.

Files: `~/ronghub`; private settings: `deploy/.env.cloud` (mode 600). Initial deployment generates separate owner/application database credentials and demo passwords, applies migrations and seeds an empty database once. The three accounts are `regulator`, `association`, `operator_a` (also `operator_b` for isolation demonstrations). Obtain the password privately from the server configuration; do not publish it in Actions logs or commit it.

```sh
cd ~/ronghub
python3 scripts/stack_ops.py --env deploy/.env.cloud --compose deploy/traefik.compose.yml status
python3 scripts/stack_ops.py --env deploy/.env.cloud --compose deploy/traefik.compose.yml backup .backups/manual-YYYYMMDD-HHMM
```

Before later deployments, a coordinated database and attachment backup is created under `.backups/`. Protect and copy these archives off the server. Restore requires a verified empty target; use the same `--env` and `--compose` options with `restore PATH`. Never delete live volumes to force a restore. Schema-changing failures require explicit recovery; the deployer preserves data and does not blindly roll images back across migrations. Retain the previous `.current_tag` and backup for investigation.

TLS terminates at the shared Traefik, using resolver `cloudflare`; the edge preserves HTTPS headers and the application sets Secure cookies even in demo mode. Domain DNS points to the same server as Mercury. Server HTTPS checks use a loopback connection with the real hostname and full certificate validation; a separate Actions step checks public DNS and HTTPS, avoiding stale server resolver caches during initial domain setup. Deployment never starts another Traefik or changes Mercury's services.

Inspect this project's containers with the command above. Change credentials through an intentional rotation procedure; editing existing PostgreSQL environment passwords does not rotate database roles. Scheduled/offsite backups and production operational hardening remain separate work before real customer data is accepted.
