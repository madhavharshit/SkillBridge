# Production deployment guide

Use `compose.production.yml` for a single trusted Docker host with a dedicated DNS name, one API worker, PostgreSQL and local Ollama. The pilot and production stacks have separate volumes. Deploy all components from the same Git commit. Grant Docker access only to trusted operators. Docker access includes access to private files and the ability to reset accounts.

## Prepare the host

- Use current Docker Compose v2 or later, OpenSSL, a maintained host and encrypted storage. Provision memory for the API, database and chosen models. The API defaults to a 6 GB limit. Benchmark large video jobs before accepting operational workloads.
- Set DNS and provision a trusted certificate for the exact host. Keep port 443 private until verification. Open only HTTPS to intended users. No HTTP listener is configured. Do not publish PostgreSQL, the API or Ollama ports.
- Use a new, private secrets directory outside the repository and shared folders. The script refuses existing directories. Never regenerate the database passwords on a running deployment. Save the secrets separately in your secret manager.

From the repository root, replace the example host and certificate paths.

```sh
export SB_HOST=training.example.org
export SB_SECRETS="$HOME/.skillbridge-prod"
export SB_BIND=127.0.0.1 SB_PORT=443
deploy/init-secrets.sh
install -m 0444 /secure/certs/fullchain.pem "$SB_SECRETS/fullchain.pem"
install -m 0444 /secure/certs/privkey.pem "$SB_SECRETS/privkey.pem"
docker compose -f compose.production.yml config -q
docker compose -f compose.production.yml build api web
docker compose -f compose.production.yml up --no-build --wait --wait-timeout 200
```

Keep the directory mode at **0700**. Only the owner should be able to traverse it. The individual files are read-only and readable by different container UIDs through Compose file mounts. Never put those files in a traversable directory. For a managed deployment use an equivalent per-service secret provider. See [Docker Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/).

Keep the exports in the operator environment across commands. Set `SB_HOST` to a lowercase hostname without scheme or path. For a nonstandard port include the port in `SB_HOST` as well as `SB_PORT`. Use a dedicated hostname because the site sends HSTS. The one-time migration service exits successfully after creating or upgrading tables and granting privileges. Its database owner password stays out of the API, web and model services.

## Provision and verify

```sh
docker compose -f compose.production.yml exec api python -m app.operator create north-plant owner --name "North Plant"
docker compose -f compose.production.yml exec ollama ollama pull qwen2.5:3b
docker compose -f compose.production.yml exec api python -c 'from app.knowledge import get_embedder; get_embedder()'
docker compose -f compose.production.yml exec api python -c 'from faster_whisper import WhisperModel; WhisperModel("base",device="cpu",compute_type="int8")'
curl --fail --resolve "$SB_HOST:443:127.0.0.1" "https://$SB_HOST/api/ready"
```

The curl example assumes port 443. For visual analysis, also run `docker compose -f compose.production.yml exec ollama ollama pull qwen2.5vl:3b`. Visual analysis remains optional. Video SOPs use transcripts. Model pulls require outbound connectivity and free space. Review model licenses and approved model versions for your deployment.

Use the operator command interactively. Never pass account passwords on the command line. Create additional organizations the same way. Public signup is disabled. Invite members in **Account**. Verify identities out of band before recovery, then use `docker compose -f compose.production.yml exec api python -m app.operator reset north-plant owner`. Reset revokes sessions and leaves roles and disabled status unchanged. Keep a separate protected operator log for administrative actions.

Before launch, restrict inbound traffic to your intended audience at the host or network firewall. Set `SB_BIND` to the intended interface address and recreate the web service with `docker compose -f compose.production.yml up -d --no-deps --force-recreate web`. Keep the gateway directly facing clients for accurate per-IP throttling. A further reverse proxy would require a separate trusted-proxy configuration. Test the [demo](demo/README.md) using the provisioned accounts. Verify approval, restricted trainee access and saved progress before using real material.

Use `EXPO_PUBLIC_API_URL=https://training.example.org` and `EXPO_PUBLIC_AR_URL=https://training.example.org/ar/` for the mobile release, substituting your actual host. Build a new bundle after changing these values. Use the matching AR page from this release. New production links use URL fragments for instruction data. Older query links remain readable. Treat links, browser history and screenshots as sensitive. The AR page loads integrity-pinned A-Frame and MindAR scripts and permits their additional runtime capabilities only on the AR path. A physical device and image target are needed to validate camera tracking.

## Monitor and operate

```sh
docker compose -f compose.production.yml ps -a
docker compose -f compose.production.yml logs --tail 100 api web migrate
docker compose -f compose.production.yml exec ollama ollama list
```

- Check `/api/health` for process liveness and `/api/ready` for database and writable upload storage. Neither verifies inference quality or model installation. Monitor the public HTTPS endpoint, failed requests, certificate expiry, disk capacity, container restarts and backup age. Trigger an alert on persistent failures. Use a synthetic demo after model updates.
- Gateway access logs contain request IDs, methods, statuses and timings. Correlate server errors with the request ID. Protect operational logs and forward them to your restricted log store. The Compose logging driver rotates local logs. Unexpected API errors hide internal details from clients.
- Reinstall renewed certificate files in the private directory and recreate the web service to remount them. Verify the served certificate chain and expiry. Maintain external renewal and monitoring on your chosen host.
- To rotate the application password, take a backup, stop web and API, securely replace only `app_password` with a fresh random secret, and recreate migrate, API and web. Verify readiness. The PostgreSQL owner password requires a coordinated database password change and secret replacement. Replacing its file alone cannot change an initialized PostgreSQL role.
- Keep one worker and one API replica. Analysis jobs and retrieval caches are process-local. Drain active work before stopping or upgrading. Uploads remain restricted to trusted staff. The gateway and application enforce size limits, file checks, and media constraints. Set organization retention policies and add malware scanning or isolated file processing if accepting untrusted material. The application does not certify operator competence or equipment safety.

## Backup, recovery and rollback

The backup briefly stops web and API writers and restarts them on exit. Schedule a maintenance window and confirm readiness afterward. Run from the same project and environment used for deployment.

```sh
deploy/snapshot.sh backup /secure/backups/skillbridge-release-01
```

Use a new absolute destination. Protect the archives with encrypted storage and an independent off-host copy. The snapshot holds passwords in hashed form, sources, transcripts, procedures, reviews and training records. Login sessions and pending invitations are excluded. Reissue pending invitations after recovery. Model caches, runtime secrets, TLS files and deployment code must be retained separately. Checksums detect corruption. Restore only trusted archives. Schedule backups to match your recovery objectives and rehearse recovery regularly.

To recover, check out the corresponding code release and use a **fresh** Compose project with a separate port. Use a subshell to preserve the original settings.

```sh
(
  export COMPOSE_PROJECT_NAME=skillbridge-recovery-01
  export SB_BIND=127.0.0.1 SB_PORT=18443 SB_HOST=training.example.org:18443
  deploy/snapshot.sh restore /secure/backups/skillbridge-release-01
)
```

Use the recovery exports for further operations on that project. Verify file hashes, sign-in, source access, audit snapshots and training records. Reinstall models before the inference test. Keep the original volumes until recovery is confirmed. For rollback restore the pre-change snapshot with its matching code version, verify, then switch traffic. Never run a destructive volume cleanup on a real deployment.

For each upgrade, back up first, review changes to pinned images and dependencies, build the candidate from a clean checkout, and test against a restored copy. Schedule downtime, stop the old web and API, then start the upgraded stack with the same production project name and volumes. The migration service runs before the API. Avoid automatic schema downgrades. The pilot uses different paths and database roles. Rehearse any pilot data transfer separately on copies before cutover.
