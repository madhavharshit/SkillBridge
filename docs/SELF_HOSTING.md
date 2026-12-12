# Self-hosted SkillBridge pilot

Use the [Docker quick start](../README.md#quick-start-with-docker-compose) on a single machine. PostgreSQL stores the source metadata, indexed excerpts, procedures, and progress. Uploaded files and analysis artifacts live in a separate volume. Ollama and the API have model caches in their own volumes. The browser uses the web container's same-origin API proxy.

## Run and troubleshoot

From the repository root:

```bash
docker compose -f compose.selfhost.yml ps
docker compose -f compose.selfhost.yml logs --tail 100 api ollama
curl --fail http://localhost:8080/api/health
```

- If port 8080 is occupied, start the stack with `SKILLBRIDGE_PORT=8088 docker compose -f compose.selfhost.yml up --build --wait` and open http://localhost:8088.
- If ingestion stalls on the first upload, check the API logs for model download progress or connectivity errors. If upload works but the assistant or SOP generator fails, use `docker compose -f compose.selfhost.yml exec ollama ollama list` to check that the text model is installed.
- Stop the pilot with `docker compose -f compose.selfhost.yml down`. The named volumes persist. The `-v` option deletes them.
- The Docker pilot is for use from the host browser. For phone testing, use the [manual mobile and AR setup](../README.md#5-start-the-mobile-app) on a trusted local network.

## Back up uploads and records

Back up both the database and source files, ideally before upgrading. Run these commands in a private directory or move the resulting archives to protected storage. The archives can contain uploaded material and training records.

From the repository root, with no upload or analysis running:

```bash
docker compose -f compose.selfhost.yml stop web api
docker compose -f compose.selfhost.yml exec -T db pg_dump -U skillbridge -d skillbridge -Fc > skillbridge-db.dump
docker compose -f compose.selfhost.yml run --rm --no-deps -T api tar -C /data -czf - . > skillbridge-sources.tar.gz
docker compose -f compose.selfhost.yml up -d --wait
```

Restore into a **fresh** pilot project so the current volumes remain available. Use the same SkillBridge code version that created the backup:

```bash
docker compose -p skillbridge-restore -f compose.selfhost.yml up -d --wait db
docker compose -p skillbridge-restore -f compose.selfhost.yml exec -T db pg_restore --exit-on-error -U skillbridge -d skillbridge < skillbridge-db.dump
docker compose -p skillbridge-restore -f compose.selfhost.yml run --build --rm --no-deps -T api tar -C /data -xzf - < skillbridge-sources.tar.gz
SKILLBRIDGE_PORT=8088 docker compose -p skillbridge-restore -f compose.selfhost.yml up --build --wait
```

Open http://localhost:8088 and verify the source library and any approved procedures. Model caches regenerate on demand, and the restored Ollama service needs its own model pulls.
