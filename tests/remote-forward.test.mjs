import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { networkInterfaces, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { openSshForward, openRemoteForward } from '../mods/local-browser/remote-forward.mjs';

const execute = promisify(execFile);

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'herdr-forward-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function start(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function exercise(t, open) {
  const body = randomBytes(250000);
  const app = http.createServer((req, res) => {
    res.setHeader('X-Request-Path', req.url);
    res.end(body);
  });
  app.on('upgrade', (_req, socket, head) => {
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: test\r\nConnection: Upgrade\r\n\r\n');
    if (head.length) socket.write(head);
    socket.pipe(socket);
  });
  const servicePort = await start(app);
  t.after(() => app.close());
  const forward = await open('http://0.0.0.0:' + servicePort + '/tasks?a=1#note');
  const url = new URL(forward.url);
  try {
    assert.equal(url.hostname, '127.0.0.1');
    assert.notEqual(Number(url.port), servicePort);
    assert.equal(url.pathname + url.search + url.hash, '/tasks?a=1#note');
    await Promise.all(Array.from({ length: 3 }, async () => {
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      assert.equal(res.headers.get('x-request-path'), '/tasks?a=1');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), body);
    }));
    const request = http.request(url, { headers: { Upgrade: 'test', Connection: 'Upgrade' } });
    const upgraded = once(request, 'upgrade');
    request.end();
    const [response, socket] = await upgraded;
    assert.equal(response.statusCode, 101);
    try {
      for (const data of [Buffer.from([0, 255, 7]), randomBytes(128)]) {
        socket.write(data);
        const [echo] = await once(socket, 'data');
        assert.deepEqual(echo, data);
      }
      await Promise.all([forward.close(), forward.close()]);
    } finally {
      socket.destroy();
    }
  } finally {
    await forward.close();
  }
  const closed = net.connect(Number(url.port), url.hostname);
  const [err] = await once(closed, 'error');
  assert.equal(err.code, 'ECONNREFUSED');
}

test('custom Herdr transport streams concurrent requests and releases its host port', { timeout: 20000 }, async t => {
  const dir = await directory(t);
  const hc = join(dir, 'hc');
  await writeFile(hc, `#!/bin/sh
test "$*" = 'machine ls --json' || exit 1
printf '%s\\n' '{"machines":[{"name":"box","target":"/bin/sh -c","state":"connected","via":true}]}'
`, { mode: 0o700 });
  await assert.rejects(openRemoteForward(hc, 'unknown', 'http://localhost/'), /unregistered/);
  await assert.rejects(openRemoteForward(hc, 'box', 'http://example.org/'), /loopback/);
  await exercise(t, url => openRemoteForward(hc, 'box', url));
  const key = join(dir, 'key.pem');
  const cert = join(dir, 'cert.pem');
  await execute('openssl', ['req', '-x509', '-nodes', '-newkey', 'rsa:2048',
    '-subj', '/CN=localhost', '-days', '1', '-keyout', key, '-out', cert]);
  const ca = await readFile(cert);
  const tls = https.createServer({ key: await readFile(key), cert: ca }, (_req, res) => res.end('TLS'));
  const port = await start(tls);
  t.after(() => tls.close());
  const tunnel = await openRemoteForward(hc, 'box', 'https://localhost:' + port);
  try {
    assert.equal(new URL(tunnel.url).hostname, 'localhost');
    for (const family of [4, 6]) {
      if (family === 6 && !Object.values(networkInterfaces())
        .flat().some(addr => addr.internal && addr.address === '::1')) continue;
      const request = https.get(tunnel.url, { ca, family, agent: false });
      const [res] = await once(request, 'response');
      let body = '';
      for await (const chunk of res) body += chunk;
      assert.equal(body, 'TLS');
      assert.equal(res.socket.authorized, true);
    }
  } finally {
    await tunnel.close();
  }
});

test('OpenSSH forwards through a real isolated daemon with a custom user and port', { timeout: 20000 }, async t => {
  const sshd = '/usr/sbin/sshd';
  try { await access(sshd); }
  catch { return t.skip('OpenSSH server is unavailable'); }
  const dir = await directory(t);
  for (const key of ['host', 'client']) {
    await execute('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', join(dir, key)]);
  }
  const daemonConfig = join(dir, 'sshd_config');
  await writeFile(daemonConfig, [
    'HostKey "' + join(dir, 'host') + '"',
    'AuthorizedKeysFile "' + join(dir, 'client.pub') + '"',
    'StrictModes no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no',
    'UsePAM no', 'AllowTcpForwarding local', 'LogLevel ERROR', '',
  ].join('\n'));
  const processes = new Set();
  const daemon = net.createServer({ pauseOnConnect: true }, connection => {
    // inetd mode lets the OS pick the SSH test port, without touching any system service.
    const child = spawn(sshd, ['-i', '-f', daemonConfig], { stdio: [connection, connection, 'ignore'] });
    processes.add(child);
    child.once('close', () => processes.delete(child));
    connection.destroy();
  });
  const sshPort = await start(daemon);
  t.after(() => {
    daemon.close();
    for (const child of processes) child.kill();
  });
  const destination = userInfo().username + '@127.0.0.1:' + sshPort;
  const sshOptions = [
    '-F', '/dev/null', '-i', join(dir, 'client'),
    '-o', 'IdentitiesOnly=yes', '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'UserKnownHostsFile=' + join(dir, 'known_hosts'),
  ];
  const muxDir = await mkdtemp('/tmp/herdr-test-mux-');
  t.after(() => rm(muxDir, { recursive: true, force: true }));
  const mux = join(muxDir, 'session');
  await exercise(t, input => openSshForward(destination, [
    ...sshOptions, '-S', mux, '-o', 'LocalForward=127.0.0.1:' + new URL(input).port + ' 127.0.0.1:9',
  ], input));
  await assert.rejects(access(mux), { code: 'ENOENT' });

  const target = 'ssh://' + destination;
  const master = spawn('ssh', [...sshOptions, '-M', '-N', '-T', '-S', mux, '--', target],
    { stdio: 'ignore' });
  const stopped = once(master, 'close');
  try {
    for (let i = 0; i < 100; i++) {
      if (await access(mux).then(() => true, () => false)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    await execute('ssh', ['-S', mux, '-O', 'check', '--', target]);
    // This configuration has no private key. Success requires borrowing the
    // existing master, whose other connections must survive preview closure.
    await exercise(t, input => openSshForward(destination, ['-F', '/dev/null', '-S', mux], input));
    const modulePath = new URL('../mods/local-browser/remote-forward.mjs', import.meta.url).href;
    const script = 'import {openSshForward} from ' + JSON.stringify(modulePath) + ';' +
      'const route = await openSshForward(process.argv[1], ["-F","/dev/null","-S",process.argv[2]], "http://127.0.0.1:1/");' +
      'console.log(route.url);';
    const preview = spawn(process.execPath, ['--input-type=module', '-e', script, destination, mux],
      { stdio: ['ignore', 'pipe', 'inherit'] });
    const previewStopped = once(preview, 'close');
    try {
      const [line] = await once(preview.stdout, 'data');
      const port = Number(new URL(line.toString().trim()).port);
      preview.kill('SIGTERM');
      await previewStopped;
      const [error] = await once(net.connect(port, '127.0.0.1'), 'error');
      assert.equal(error.code, 'ECONNREFUSED');
    } finally {
      if (preview.exitCode === null && preview.signalCode === null) preview.kill();
    }
    await execute('ssh', ['-S', mux, '-O', 'check', '--', target]);
  } finally {
    master.kill();
    await stopped;
  }
});
