#!/usr/bin/env bash
# Isolated disposable GitHub Actions runner only. No NAS credentials or host project directory.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${NAS_RUNNER_ENVIRONMENT:-}" == github-hosted ]]
image=fixture.aliyuncs.com/test/assistant:nas-custom
docker image inspect "$1" >/dev/null
docker tag "$1" "$image"
dir=$(mktemp -d)
cd "$dir"
cat > compose.yml <<'YAML'
services:
  db:
    image: mysql:8.4
    command: ["--lower-case-table-names=1"]
    environment:
      MYSQL_ROOT_PASSWORD: temporary-root
      MYSQL_USER: reminder
      MYSQL_PASSWORD: temporary-test
      MYSQL_DATABASE: due_reminder
    healthcheck:
      test: ["CMD", "mysql", "-h127.0.0.1", "-ureminder", "-ptemporary-test", "due_reminder", "-e", "SELECT 1"]
      interval: 3s
      timeout: 4s
      retries: 30
  app:
    image: fixture.aliyuncs.com/test/assistant:nas-custom
    depends_on:
      db:
        condition: service_healthy
    ports:
      - "127.0.0.1:3010:3000"
    environment:
      DATABASE_URL: mysql://reminder:temporary-test@db:3306/due_reminder
      ENCRYPTION_KEY: "0000000000000000000000000000000000000000000000000000000000000000"
      JWT_SECRET: ci-only-nas-update
      COOKIE_SECURE: "false"
    volumes:
      - skins:/app/data/skins
      - control:/app/data/update:ro
  updater:
    # Deliberately different from the container name and ID, as on some NAS systems.
    hostname: nas-update-probe
    image: fixture.aliyuncs.com/test/assistant:nas-custom
    user: "0:0"
    command: ["node","nas-update/main.mjs"]
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - control:/app/data/update
      - state:/var/lib/nas-updater
volumes:
  skins:
  control:
  state:
YAML
export COMPOSE_PROJECT_NAME="nasprobe${GITHUB_RUN_ID}"
cleanup() {
  if [[ $? -ne 0 ]]; then
    docker compose ps -a
    docker compose logs --tail 45 app updater
  fi
  docker compose down -v --remove-orphans
}
trap cleanup EXIT
docker compose up -d
curl -fsS --retry 45 --retry-all-errors --retry-delay 2 "http://127.0.0.1:3010/api/app"
docker compose exec -T app node --input-type=module <<'JS'
import http from 'node:http';
import assert from 'node:assert/strict';
http.get({socketPath:'/app/data/update/nas.sock',path:'/status'},r=>{
  assert.equal(r.statusCode,200);
  r.resume();
});
JS
docker compose exec -T updater node --input-type=module <<'JS'
import * as engine from './nas-update/engine.mjs';
import { install } from './nas-update/install.mjs';
import { metadata } from './nas-update/release.mjs';
import assert from 'node:assert/strict';
const ctx = await engine.context();
const release = {...metadata(ctx.app.Config.Labels),config:ctx.app.Image};
const local = {...engine,pull:async()=>{}};
const stage = phase=>console.log(phase);
await install(ctx,release,stage,()=>{},local);
const next = await engine.context();
assert.notEqual(ctx.app.Id,next.app.Id);
assert.equal(ctx.db.Id,next.db.Id);
assert.equal(next.app.Image,ctx.app.Image);
await install(next,release,stage,()=>{},local,()=>{throw Error('simulated failure')});
const after = await engine.context();
assert.equal(after.app.Id,next.app.Id);
assert.equal(after.db.Id,ctx.db.Id);
JS
docker compose exec -T updater sh -ec 'gzip -t /var/lib/nas-updater/backup-*.sql.gz'
curl -fsS --retry 45 --retry-all-errors --retry-delay 2 "http://127.0.0.1:3010/api/app"
