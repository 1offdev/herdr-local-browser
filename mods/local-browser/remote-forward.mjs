import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { lstat, mkdtemp, rm } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const exitSignals = ['SIGHUP', 'SIGINT', 'SIGTERM'];

function endpoint(input) {
  const url = new URL(input);
  const hosts = new Map([['localhost', 'localhost'], ['127.0.0.1', '127.0.0.1'],
    ['0.0.0.0', '127.0.0.1'], ['[::]', '::1'], ['[::1]', '::1']]);
  const host = hosts.get(url.hostname);
  if (!host || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port === '0') {
    throw new Error('Expected a loopback HTTP(S) URL from the remote terminal.');
  }
  return { url, host, port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)) };
}

// The OS allocates the actual listener, so simultaneous previews cannot take each other's ports.
async function listen({ url, host }, connect, cleanup) {
  const clients = new Set();
  const servers = [];
  let ready = false;
  const accept = socket => {
    if (!ready) return socket.destroy();
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => clients.delete(socket));
    connect(socket);
  };
  async function bind(host, port) {
    const server = createServer({ allowHalfOpen: true }, accept);
    server.listen({ host, port });
    await once(server, 'listening');
    servers.push(server);
    return server.address().port;
  }
  async function release() {
    await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))));
  }
  let closing;
  const onSignal = () => { close().catch(error => console.error(error.message)); };
  function close() {
    return closing ??= (async () => {
      ready = false;
      for (const signal of exitSignals) process.off(signal, onSignal);
      for (const client of clients) client.destroy();
      await release();
      await cleanup?.();
    })();
  }
  try {
    const local = host === '::1' ? '::1' : '127.0.0.1';
    const keepHostname = host === 'localhost' && url.protocol === 'https:';
    let port;
    for (let attempt = 1; ; attempt++) {
      port = await bind(local, 0);
      if (!keepHostname) break;
      // A localhost certificate needs the DNS name. Own both loopbacks so either
      // DNS result goes to this preview even when one family has a busy port.
      try { await bind('::1', port); break; }
      catch (error) {
        if (['EAFNOSUPPORT', 'EADDRNOTAVAIL'].includes(error.code)) break;
        if (error.code !== 'EADDRINUSE' || attempt >= 8) throw error;
        await release();
      }
    }
    url.hostname = keepHostname ? 'localhost' : (local === '::1' ? '[::1]' : local);
    url.port = String(port);
    ready = true;
    for (const signal of exitSignals) process.once(signal, onSignal);
    return { url: url.href, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function sshTarget(target) {
  if (typeof target !== 'string' || !target || /^-|[\s\x00-\x1f\x7f]/.test(target)) {
    throw new Error('Invalid remote SSH target.');
  }
  // OpenSSH accepts the URI form for a nondefault port. Herdr normalizes saved profiles this way too.
  return /^(?:[^@/:]+@)?(?:[\w.-]+|\[[\da-f:]+\]):\d+$/i.test(target) ? 'ssh://' + target : target;
}

export async function openSshForward(target, sshOptions, input) {
  const remote = endpoint(input);
  const destination = sshTarget(target);
  const addr = remote.host === '::1' ? '[::1]' : remote.host;
  if (process.platform === 'win32') {
    // Windows OpenSSH does not support the multiplexed Unix sockets used below.
    // Give each loopback connection its own SSH stdio forward.
    return listen(remote, client => {
      const child = spawn('ssh.exe', ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
        '-o', 'ClearAllForwardings=yes', '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none',
        ...sshOptions, '-W', addr + ':' + remote.port, '--', destination],
      {windowsHide:true, stdio:['pipe', 'pipe', 'inherit']});
      child.on('error', error => { console.error(error.message); client.destroy(); });
      child.once('close', code => { if (code !== 0) client.destroy(); });
      child.stdin.on('error', () => client.destroy());
      client.once('close', () => child.kill());
      client.pipe(child.stdin);
      child.stdout.pipe(client);
    });
  }
  // A short, private Unix socket fits OpenSSH's path limit on both Mac and Linux.
  const dir = await mkdtemp('/tmp/herdr-forward-');
  const path = dir + '/socket';
  const forward = path + ':' + addr + ':' + remote.port;
  // Look up the user's own ControlPath so password/MFA sessions with an SSH
  // config master can lend a connection. Otherwise start a private master.
  let control = dir + '/control';
  let child;
  let stopped;
  let diagnostic = '';
  let requested = false;
  let cancelled = false;
  const stopChild = () => { if (child && child.exitCode === null && child.signalCode === null) child.kill(); };
  const cancelStartup = () => { cancelled = true; stopChild(); };
  const request = action => execute('ssh',
    ['-F', '/dev/null', '-S', control, '-O', action, '-L', forward, '--', destination], { timeout: 4000 });
  async function cleanup() {
    process.off('exit', stopChild);
    if (requested && !child) await request('cancel').catch(() => {});
    stopChild();
    await stopped;
    await rm(dir, { recursive: true, force: true });
  }
  for (const signal of exitSignals) process.once(signal, cancelStartup);
  try {
    const conf = await execute('ssh', ['-G', ...sshOptions, '--', destination], { timeout: 8000 });
    const saved = /^controlpath (.+)$/m.exec(conf.stdout)?.[1];
    const existing = saved && (await lstat(saved).catch(() => null))?.isSocket() &&
      await execute('ssh', ['-F', '/dev/null', '-S', saved, '-O', 'check', '--', destination],
        { timeout: 2000 }).then(() => true, () => false);
    if (cancelled) throw new Error('Preview closed while connecting.');
    if (existing) {
      control = saved;
    } else {
      // Suppress the alias's other port forwards: they may already be running
      // in the clicked terminal. Add only our private forward over the master.
      child = spawn('ssh', ['-M', '-N', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
        '-o', 'ControlPersist=no', '-o', 'ClearAllForwardings=yes', '-o', 'ForkAfterAuthentication=no',
        '-o', 'PermitLocalCommand=no', '-o', 'RemoteCommand=none', ...sshOptions, '-S', control, '--', destination],
        { stdio: ['ignore', 'ignore', 'pipe'] });
      process.once('exit', stopChild);
      child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });
      child.on('error', e => { diagnostic = e.message; });
      let ended = false;
      stopped = new Promise(resolve => child.once('close', () => { ended = true; resolve(); }));
      const deadline = Date.now() + 15000;
      while (!(await lstat(control).catch(() => null))?.isSocket()) {
        if (ended || cancelled || Date.now() >= deadline) throw new Error(diagnostic.trim() || 'SSH login interrupted or timed out.');
        await delay(40);
      }
    }
    requested = true;
    await request('forward');
    if (cancelled) throw new Error('Preview closed while connecting.');
  } catch (error) {
    await cleanup();
    throw new Error('Could not start SSH forwarding to ' + destination + '. Check noninteractive SSH access and forwarding. ' +
      (error.stderr || error.message).trim());
  } finally {
    for (const signal of exitSignals) process.off(signal, cancelStartup);
  }
  return listen(remote, client => {
    const upstream = createConnection({ path, allowHalfOpen: true });
    upstream.on('error', error => {
      console.error('SSH forward to %s failed: %s', destination, diagnostic.trim() || error.message);
      client.destroy();
    });
    client.once('close', () => upstream.destroy());
    client.pipe(upstream).pipe(client);
  }, cleanup);
}

// Herdr's custom machine transports take one remote shell line as their final argument.
// Python forwards arbitrary binary streams, including a half-close in either direction.
const relay = `import os,socket,sys,threading
s = socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=10)
s.settimeout(None)
def send():
    try:
        while True:
            data = os.read(0, 65536)
            if not data:
                break
            s.sendall(data)
        s.shutdown(socket.SHUT_WR)
    except OSError:
        pass
sender = threading.Thread(target=send, daemon=True)
sender.start()
with os.fdopen(1, 'wb') as out:
    while True:
        data = s.recv(65536)
        if not data:
            break
        out.write(data)
        out.flush()
sender.join()`;

// Quote the constant Python source for the remote POSIX shell. The loopback address
// and decimal port below are drawn from endpoint(), never from page text.
function viaCommand(target, remoteLine) {
  return ['-c', target + ' "$1"', 'herdr-forward', remoteLine];
}

async function openViaForward(profile, input) {
  const remote = endpoint(input);
  try {
    await execute('/bin/sh', viaCommand(profile.target, 'python3 -c "import socket, threading"'),
      { timeout: 15000, maxBuffer: 65536 });
  } catch (e) {
    throw new Error('Could not start the preview on ' + profile.name +
      '. Check the configured --via command and Python 3 on the remote host. ' + (e.stderr || '').trim());
  }
  const quoted = "'" + relay.replaceAll("'", "'\\''") + "'";
  const command = 'exec python3 -u -c ' + quoted + ' ' + remote.host + ' ' + remote.port;
  return openRelay(remote, profile.name, '/bin/sh', viaCommand(profile.target, command));
}

function openRelay(remote, name, program, args) {
  const windows = process.platform === 'win32';
  const children = new Set();
  function stop(child) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    child.stdin.destroy();
    if (windows) { child.kill(); return; }
    try { process.kill(-child.pid, 'SIGTERM'); }
    catch (e) { if (e.code !== 'ESRCH') child.kill(); }
  }
  const stopChildren = () => { for (const child of children) stop(child); };
  process.once('exit', stopChildren);
  return listen(remote, client => {
    const child = spawn(program, args, {stdio:['pipe', 'pipe', 'pipe'], detached:!windows, windowsHide:true});
    children.add(child);
    let diagnostic = '';
    child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2000); });
    child.on('error', e => { console.error(e.message); client.destroy(); });
    child.stdin.on('error', () => {});
    client.once('close', () => stop(child));
    child.once('close', code => {
      children.delete(child);
      if (code && diagnostic) console.error('Forward to %s failed: %s', name, diagnostic.trim());
      if (code !== 0) client.destroy();
    });
    client.pipe(child.stdin);
    child.stdout.pipe(client);
  }, async () => {
    process.off('exit', stopChildren);
    const closed = Array.from(children, child => new Promise(resolve => child.once('close', resolve)));
    stopChildren();
    await Promise.all(closed);
  });
}

export async function openDockerSandboxForward(sbx, sandbox, input) {
  const remote = endpoint(input);
  const execArgs = ['exec', '-i', sandbox, 'python3'];
  try {
    await execute(sbx, [...execArgs, '-c', 'import socket, threading'], {timeout:15000, windowsHide:true});
  } catch (error) {
    throw new Error('Could not reach Docker Sandbox ' + sandbox + ' with sbx and Python 3. ' +
      (error.stderr?.trim() || error.message));
  }
  return openRelay(remote, sandbox, sbx, [...execArgs, '-u', '-c', relay, remote.host, String(remote.port)]);
}

// Match the Docker Sandbox's name from the transport, which can differ from
// the Herdr machine alias. Only direct sbx exec shell launchers identify a box.
function dockerSandboxTarget(target) {
  const command = /^(?:"([^"]+)"|([^\s]+))\s+exec\s+-i\s+([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)\s+(?:sh|bash)\s+-(?:c|lc|cl)\s*$/i.exec(target);
  if (command && /(?:^|[\\/])sbx(?:\.exe)?$/i.test(command[1] || command[2])) return command[3];
}

export async function openRemoteForward(hc, machine, input, sbx = 'sbx') {
  const { stdout } = await execute(hc, ['machine', 'ls', '--json'], { timeout: 5000 });
  const profile = JSON.parse(stdout).machines.find(entry => entry.name === machine);
  if (!profile || profile.state !== 'connected') {
    throw new Error('Remote machine ' + machine + ' is ' + (profile?.state || 'unregistered') +
      '. Reconnect it in Herdr and reopen the preview.');
  }
  if (profile.via && process.platform === 'win32') {
    const sandbox = dockerSandboxTarget(profile.target);
    if (!sandbox) throw new Error('Windows previews need an OpenSSH or direct Docker Sandbox machine connection.');
    return openDockerSandboxForward(sbx, sandbox, input);
  }
  return profile.via ? openViaForward(profile, input) : openSshForward(profile.target, [], input);
}
