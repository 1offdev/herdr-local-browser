// terminal-browser advertises each instance with its own control socket. Several
// panes share one Chromium debugging port, so that port or a matching URL alone
// cannot identify the right tab.
import { readdir, readFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

function request(socketPath, cmd) {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const socket = connect(socketPath);
    let buffer = '';
    socket.setEncoding('utf8');
    socket.setTimeout(1500, () => socket.destroy(new Error('Browser instance timed out')));
    socket.on('error', reject);
    socket.on('end', () => reject(new Error('Browser instance closed')));
    socket.on('connect', () => socket.write(JSON.stringify({id, cmd}) + '\n'));
    socket.on('data', chunk => {
      buffer += chunk;
      if (buffer.length > 1024 * 1024) return socket.destroy(new Error('Oversized browser reply'));
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        const reply = JSON.parse(buffer.slice(0, newline));
        if (reply.id !== id || !reply.ok) throw new Error('Browser refused request');
        resolve(reply.data);
      } catch (err) { reject(err); }
      socket.destroy();
    });
  });
}

export async function findTarget(tty, started, signal) {
  const override = process.env.TERMINAL_BROWSER_INTEROP_DIR;
  const base = override && isAbsolute(override) ? override : join(homedir(), '.local/state/terminal-browser-interop');
  const dir = join(base, 'instances');
  const deadline = started + 45_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const names = await readdir(dir).catch(() => []);
    for (const name of names.filter(name => name.endsWith('.json'))) {
      try {
        const record = JSON.parse(await readFile(join(dir, name), 'utf8'));
        if (record.startedAt < started || !isAbsolute(record.socket)) continue;
        const data = await request(record.socket, 'targets');
        if (data.tty !== tty || data.startedAt !== record.startedAt || !data.cdpPort) continue;
        // A freshly opened browser's first tab belongs to this launcher, even
        // if the user switches tabs before the handshake finishes.
        const tab = data.tabs?.find(entry => entry.id === 1);
        if (!tab?.targetId) continue;
        const port = Number(data.cdpPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[\da-f]+$/i.test(tab.targetId)) continue;
        return 'ws://127.0.0.1:' + port + '/devtools/page/' + tab.targetId;
      } catch { /* A just-created registry entry may still be incomplete. */ }
    }
    await delay(150, undefined, {signal});
  }
  throw new Error('Could not find the tab belonging to this preview pane. Check terminal-browser is version 0.15.3 or compatible.');
}

export async function openDebugger(url, signal) {
  const socket = new WebSocket(url);
  const stop = () => socket.close();
  signal.addEventListener('abort', stop, {once: true});
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, {once:true});
      socket.addEventListener('error', () => reject(new Error('Could not connect to the preview tab')), {once:true});
      socket.addEventListener('close', () => reject(new Error('Preview closed')), {once:true});
      if (signal.aborted) stop();
    });
  } catch (error) {
    signal.removeEventListener('abort', stop);
    throw error;
  }
  const debuggerSession = connectDebugger(data => {
    if (socket.readyState !== WebSocket.OPEN) throw new Error('Preview closed');
    socket.send(data);
  });
  debuggerSession.api.close = stop;
  socket.addEventListener('message', e => debuggerSession.receive(JSON.parse(e.data)));
  socket.addEventListener('close', () => {
    signal.removeEventListener('abort', stop);
    debuggerSession.disconnect();
  });
  return debuggerSession.api;
}

export function connectDebugger(write) {
  const pending = new Map();
  let sequence = 0;
  let closed = false;
  const api = {
    event: () => {},
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        if (closed) throw new Error('Preview closed');
        const id = ++sequence;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(method + ' timed out'));
        }, 10000);
        pending.set(id, { resolve, reject, timer });
        try { write(JSON.stringify({id, method, params})); }
        catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          reject(error);
        }
      });
    }
  };
  function receive(msg) {
    if (!msg.id) return api.event(msg.method, msg.params);
    const call = pending.get(msg.id);
    if (!call) return;
    clearTimeout(call.timer);
    pending.delete(msg.id);
    if (msg.error) call.reject(new Error(msg.error.message));
    else call.resolve(msg.result);
  }
  function disconnect() {
    closed = true;
    for (const call of pending.values()) {
      clearTimeout(call.timer);
      call.reject(new Error('Preview closed'));
    }
    pending.clear();
  }
  return {api, receive, disconnect};
}
