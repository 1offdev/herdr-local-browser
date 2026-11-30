import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolvePreviewSource } from '../mods/local-browser/sandbox-source.mjs';

const execute = promisify(execFile);
const preview = fileURLToPath(new URL('../mods/local-browser/preview.mjs', import.meta.url));

async function sendFrom(t, foreground) {
  const dir = await mkdtemp(join(tmpdir(), 'herdr-handoff-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const record = {address:'t7', state:'live', reported:true, status:{app:'test-agent', state:'idle'},
    pid:1234, foreground:{pid:1234, name:foreground[0], argv:foreground}};
  await writeFile(join(dir, 'record'), JSON.stringify(record));
  const hc = join(dir, 'hc'), sbx = join(dir, 'sbx'), web = join(dir, 'herdr-webview');
  const executable = {mode:0o700};
  await writeFile(hc, `#!/bin/sh
case "$1" in
  get) cat "$FIXTURE/record" ;;
  send) printf '%s' "$3" > "$FIXTURE/sent" ;;
  *) exit 1 ;;
esac
`, executable);
  // Keep the simulated guest filesystem separate even though both recipients
  // normally see their own /tmp under the same path.
  await writeFile(sbx, `#!/bin/sh
case "$1 $2" in
  "ls -q") echo guest ;;
  "port ls") echo '[{"host_ip":"127.0.0.1","protocol":"tcp4","sandbox_port":5173,"host_port":5174}]' ;;
  "exec guest") test "$3" = mkdir || exit 1; mkdir "$FIXTURE/guest" ;;
  "exec -i")
    test "$3" = guest || exit 1
    for arg do last=$arg; done
    file=$(basename "$last")
    cat > "$FIXTURE/guest/$file" ;;
  *) exit 1 ;;
esac
`, executable);
  await writeFile(web, `#!/usr/bin/env node
const fs = require('node:fs');
if (process.argv.length === 3) process.exit(0);
console.log(JSON.stringify({type:'annotation', id:'batch', screenshot:'iVBORw0KGgo=',
  payload:{url:process.argv[2], annotations:[{note:'Change the heading'}]}}));
process.stdin.once('data', data => {
  fs.writeFileSync(process.env.FIXTURE + '/result', data);
  process.exit(0);
});
`, executable);
  await execute(process.execPath, [preview, web, hc, 't7', 'http://guest.sbx:5173/tasks', sbx, dir],
    {env:{...process.env, FIXTURE:dir}, timeout:10000});
  return dir;
}

async function sentDirectory(dir) {
  const message = await readFile(join(dir, 'sent'), 'utf8');
  const match = message.match(/Read (\/tmp\/herdr-annotation-[A-Za-z0-9]{6})\/notes\.json/);
  assert.ok(match, 'agent received an annotation pathname');
  assert.equal(JSON.parse(await readFile(join(dir, 'result'), 'utf8')).ok, true);
  return match[1];
}

test('an outer agent reviewing a named sandbox receives files only on the desktop', async t => {
  const dir = await sendFrom(t, ['test-agent']);
  const local = await sentDirectory(dir);
  t.after(() => rm(local, {recursive:true, force:true}));
  assert.equal(JSON.parse(await readFile(join(local, 'notes.json'))).annotations[0].note, 'Change the heading');
  await access(join(local, 'preview.png'));
  await assert.rejects(access(join(dir, 'guest')), {code:'ENOENT'});
});

test('a sandbox agent receives its files and the host staging copy is removed', async t => {
  const dir = await sendFrom(t, ['sbx', 'exec', 'guest', 'test-agent']);
  const guest = await sentDirectory(dir);
  assert.equal(JSON.parse(await readFile(join(dir, 'guest/notes.json'))).annotations[0].note, 'Change the heading');
  await access(join(dir, 'guest/preview.png'));
  await assert.rejects(access(guest), {code:'ENOENT'});
});

test('a named service alone cannot identify an unnamed sandbox agent as a recipient', async t => {
  const dir = await sendFrom(t, ['sbx', 'run', 'codex']);
  await assert.rejects(access(join(dir, 'sent')), {code:'ENOENT'});
  await assert.rejects(access(join(dir, 'guest')), {code:'ENOENT'});
});

test('an unresolved sbx launcher cannot use desktop localhost', async () => {
  const source = {address:'t7', pid:1234, argv:['sbx', 'run', 'codex'], foreground:null};
  await assert.rejects(resolvePreviewSource(source, 'unused-sbx', 'http://localhost:5173'), /still identifying/);
});

test('an ordinary SSH terminal cannot route named sandbox links through desktop Docker', async () => {
  // This process has no sbx proxy child and stands in for a regular ssh client.
  const source = {address:'t7', pid:process.pid, foreground:{pid:process.pid, name:'ssh', argv:['ssh', 'dev']}};
  await assert.rejects(resolvePreviewSource(source, 'unused-sbx', 'http://guest.sbx:5173'), /another host/);
  const marked = {...source, labels:{'local-browser.sbx':'explicit-guest'}};
  const result = await resolvePreviewSource(marked, 'unused-sbx', 'http://localhost:5173');
  assert.equal(result.sandbox, 'explicit-guest');
  assert.equal(result.recipientSandbox, 'explicit-guest');
});
