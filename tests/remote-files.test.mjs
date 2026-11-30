import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { access, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { stageRemoteFiles, removeRemoteFiles } from '../mods/local-browser/remote-files.mjs';

// Execute the remote argv locally and record the allocated directory for cleanup assertions.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'herdr-remote-files-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const hc = join(dir, 'hc');
  await writeFile(hc, `#!/bin/sh
set -eu
test "$1" = exec && test "$2" = --on && test "$3" = test-remote || exit 2
shift 3
if [ "$1" = -i ]; then shift; fi
test "$1" = --
shift
if [ "$1" = mktemp ]; then
  "$@" | tee "$(dirname "$0")/allocated"
else
  exec "$@"
fi
`, {mode:0o700});
  return {dir, hc};
}

test('sends binary annotation files beyond the hc request limit with private permissions', async t => {
  const {dir, hc} = await fixture(t);
  const notes = Buffer.from('{"annotation":"café"}');
  const png = randomBytes(9 * 1024 * 1024);
  await writeFile(join(dir, 'notes.json'), notes);
  await writeFile(join(dir, 'preview.png'), png);
  const remote = await stageRemoteFiles(hc, 'test-remote', dir);
  try {
    assert.equal((await stat(remote)).mode & 0o777, 0o700);
    for (const [name, bytes] of [['notes.json', notes], ['preview.png', png]]) {
      assert.equal((await stat(join(remote, name))).mode & 0o777, 0o600);
      assert.deepEqual(await readFile(join(remote, name)), bytes);
    }
  } finally {
    await removeRemoteFiles(hc, 'test-remote', remote);
  }
  await assert.rejects(access(remote), {code:'ENOENT'});
});

test('removes a partial remote batch when the screenshot is unavailable', async t => {
  const {dir, hc} = await fixture(t);
  await writeFile(join(dir, 'notes.json'), '{}');
  await assert.rejects(stageRemoteFiles(hc, 'test-remote', dir), {code:'ENOENT'});
  const remote = (await readFile(join(dir, 'allocated'), 'utf8')).trim();
  await assert.rejects(access(remote), {code:'ENOENT'});
});
