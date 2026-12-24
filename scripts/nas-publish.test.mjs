import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { delta } from './nas-layer-delta.mjs';

const part = (c, size) => ({ digest: 'sha256:' + c.repeat(64), size });
const base = part('a', 1000);
const current = { config: part('f', 20), schemaVersion: 2, layers: [base, part('b', 50)] };

test('count only missing compressed blobs, even when repeated or reordered', () => {
  const old = { config: part('e', 10), layers: [part('d', 50), base] };
  assert.deepEqual(delta(old, { ...current, layers: [...current.layers, part('b', 50)] }),
    { total: 1070, bytes: 70, count: 1 });
  assert.deepEqual(delta(current, current), { total: 1070, bytes: 0, count: 0 });
  assert.throws(() => delta(old, { ...current, layers: [part('g', -1)] }));
});

test('NAS push gates its only build on CI, checks local candidate before uploading', () => {
  const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
  const ci = read('.github/workflows/ci.yml');
  const publish = read('.github/workflows/nas-image.yml');
  assert.ok(ci.includes("if: github.event_name != 'push' || github.ref != 'refs/heads/nas-custom'"));
  assert.ok(ci.includes('needs: [verify, database-auth, docker]'));
  assert.equal(publish.split('docker/build-push-action@').length, 2);
  assert.doesNotMatch(publish, /ghcr\.io|packages: write|push: true/);
  assert.match(publish, /cache-from: type=gha,scope=nas-linux-amd64/);
  assert.match(publish, /cache-to: type=gha,scope=nas-linux-amd64,mode=max/);
  assert.match(publish, /ocr-regression\.mjs[\s\S]*nas-update-smoke\.sh[\s\S]*nas-acr-publish\.sh/);
  assert.doesNotMatch(read('scripts/nas-update-smoke.sh'), /docker pull/);
});

// Run the promotion script without Docker, network access or real credentials.
function publish(t, mode) {
  const dir = mkdtempSync(join(tmpdir(), 'nas-release-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const command = (name, script) => writeFileSync(join(dir, name), '#!/bin/bash\nset -eu\n' + script, { mode: 0o700 });
  writeFileSync(join(dir, 'manifest'), JSON.stringify(current));
  writeFileSync(join(dir, 'uploads'), '');
  command('git', 'if [[ "$MODE" == stale && -s "$LAYOUT/uploads" ]]; then echo changed; else echo "$EXPECTED_HEAD"; fi');
  command('skopeo', `
    case "$1" in
      login) cat >/dev/null ;;
      inspect)
        if [[ "$MODE" == mismatch && "$*" == *:sha-* ]]; then echo '{}'; else cat "$LAYOUT/manifest"; fi ;;
      copy) echo "$*" >> "$LAYOUT/uploads" ;;
      *) exit 2 ;;
    esac
  `);
  const result = spawnSync('bash', [fileURLToPath(new URL('nas-acr-publish.sh', import.meta.url))], {
    cwd: new URL('../', import.meta.url), encoding: 'utf8',
    env: { PATH: dir + ':' + process.env.PATH, EXPECTED_HEAD: '123456789', LAYOUT: dir,
      TARGET_IMAGE: 'fixture.aliyuncs.com/test/assistant', GITHUB_STEP_SUMMARY: join(dir, 'summary'),
      MODE: mode, ACR_USERNAME: 'fixture', ACR_PASSWORD: 'mock-only' },
  });
  return { result, uploads: readFileSync(join(dir, 'uploads'), 'utf8').trim().split('\n') };
}

test('promote local image by verified ACR digest', t => {
  const { result, uploads } = publish(t, 'ok');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(uploads.length, 2);
  assert.match(uploads[0], /oci:.* docker:.*:sha-1234567$/);
  assert.match(uploads[1], /@sha256:[0-9a-f]{64} docker:.*:nas-custom$/);
});
test('do not promote a mismatched manifest or superseded release', t => {
  const mismatch = publish(t, 'mismatch');
  assert.notEqual(mismatch.result.status, 0);
  assert.equal(mismatch.uploads.length, 1);
  const stale = publish(t, 'stale');
  assert.equal(stale.result.status, 0, stale.result.stderr);
  assert.equal(stale.uploads.length, 1);
  assert.match(stale.uploads[0], /:sha-1234567$/);
});
