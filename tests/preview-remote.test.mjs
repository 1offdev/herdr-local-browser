import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const preview = fileURLToPath(new URL('../mods/local-browser/preview.mjs', import.meta.url));
const execute = promisify(execFile);

test('a registered remote link opens the host port and releases it when the renderer exits', async t => {
  if (spawnSync('python3', ['--version']).status !== 0) return t.skip('The --via relay requires Python 3.');
  const dir = await mkdtemp(join(tmpdir(), 'herdr-preview-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const hc = join(dir, 'hc');
  await writeFile(hc, `#!/bin/sh
case "$*" in
  "get box/t1 --json") echo '{"address":"box/t1","state":"live"}' ;;
  "get box/t2 --json") echo '{"address":"box/t2","state":"live","foreground":{"name":"ssh"}}' ;;
  "machine ls --json") echo '{"machines":[{"name":"box","state":"connected","via":true,"target":"sh -c"}]}' ;;
  *) exit 1 ;;
esac
`, {mode:0o700});
  const browser = join(dir, 'herdr-webview');
  await assert.rejects(execute(process.execPath, [preview, browser, hc, 'box/t2', 'http://localhost:5173/']),
    error => error.stderr.includes('another environment'));
  await writeFile(browser, `#!/usr/bin/env node
const { writeFileSync } = require('node:fs');
const url = process.argv[2];
fetch(url, {signal:AbortSignal.timeout(6000)}).then(async response => {
  writeFileSync(process.env.PREVIEW_RESULT, JSON.stringify({url, body: await response.text()}));
}).catch(error => { console.error(error); process.exitCode = 1; });
`, {mode:0o700});
  const service = createServer((request, response) => response.end('remote ' + request.url));
  service.listen(0, '127.0.0.1');
  await once(service, 'listening');
  t.after(() => service.close());
  const guest = new URL('http://127.0.0.1:' + service.address().port + '/app/tasks?id=7#details');
  const result = join(dir, 'rendered.json');
  await execute(process.execPath, [preview, browser, hc, 'box/t1', guest.href, 'sbx', dir],
    {env:{...process.env, PREVIEW_RESULT:result}, timeout:20000});
  const rendered = JSON.parse(await readFile(result, 'utf8'));
  const host = new URL(rendered.url);
  assert.equal(host.hostname, '127.0.0.1');
  assert.notEqual(host.port, guest.port);
  assert.equal(host.pathname + host.search + host.hash, '/app/tasks?id=7#details');
  assert.equal(rendered.body, 'remote /app/tasks?id=7');
  const socket = connect(Number(host.port), host.hostname);
  try {
    await assert.rejects(once(socket, 'connect'), {code:'ECONNREFUSED'});
  } finally { socket.destroy(); }
});
