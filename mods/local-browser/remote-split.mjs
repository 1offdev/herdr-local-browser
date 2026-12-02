import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const script = fileURLToPath(import.meta.url);
const signals = ['SIGHUP', 'SIGINT', 'SIGTERM'];

async function json(binary, args, env, timeout = 20000) {
  const {stdout} = await execute(binary, args, {env, timeout, windowsHide:true, maxBuffer: 4 * 1024 * 1024});
  const result = JSON.parse(stdout);
  if (result.error) throw new Error(String(result.error));
  return result;
}

// Same local socket used by herdr-app. A hidden preview can check its pane's
// lifetime without launching a CLI process or repainting the desktop each time.
function desktopSocket(home, request) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(join(home, 'herdr-app.sock'));
    socket.setEncoding('utf8');
    socket.setTimeout(4000, () => socket.destroy(new Error('Herdr Desktop timed out.')));
    socket.once('connect', () => socket.write(JSON.stringify(request) + '\n'));
    socket.once('error', reject);
    let data = '';
    socket.on('data', chunk => {
      data += chunk;
      if (data.length > 8 * 1024 * 1024) socket.destroy(new Error('Unexpected Herdr Desktop response.'));
      else if (data.includes('\n')) {
        socket.destroy();
        try {
          const result = JSON.parse(data);
          if (result.error) throw new Error(String(result.error));
          resolve(result);
        } catch (error) { reject(error); }
      }
    });
    socket.once('close', () => reject(new Error('Herdr Desktop disconnected.')));
  });
}

function desktopClient(app, home) {
  if (process.platform !== 'win32') return request => desktopSocket(home, request);
  // Herdr uses AF_UNIX on Windows. Node treats IPC paths as named pipes
  // there, so let Herdr's native CLI speak to its own socket.
  const env = {...process.env, HERDR_APP_HOME:home};
  return request => json(app, request.ls ? ['ls'] : ['do', request.do, JSON.stringify(request.args)], env, 7000);
}

function findPane(world, pane) {
  for (const space of world.spaces) {
    for (const tab of space.tabs) {
      const item = tab.terminals.find(term => term.pane === pane);
      if (item) return {terminal:item.terminal, tab:tab.id, visible:space.active && tab.active};
    }
  }
}

function holderArgv(record, token) {
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(record.cwd || record.foreground?.cwd || '');
  // A disposable input reader provides a real, inert terminal on either OS.
  // Its unique argv identifies it even if a remote core or its ids change.
  if (windows) return ['powershell.exe', '-NoProfile', '-Command',
    'Write-Output "Herdr browser preview"; while ($null -ne [Console]::ReadLine()) {} # ' + token];
  return ['sh', '-c', 'printf "%s\\n" "Herdr browser preview"; while IFS= read -r line; do :; done', token];
}

async function endHolder(hc, terminal, token, env) {
  const record = await json(hc, ['get', terminal, '--json'], env);
  if (record.address === terminal && record.state === 'live' && record.argv?.some(arg => arg.endsWith(token))) {
    // Killing this terminal also removes its original pane from the remote
    // layout, including when the desktop has quit. Never kill by pane position.
    await json(hc, ['kill', terminal, '--json'], env);
  }
}

async function selected(home, tab, pane) {
  try {
    const view = JSON.parse(await readFile(join(home, 'view.json'), 'utf8'));
    return view.spaces?.[view.active] === tab && view.tabs?.[tab]?.focused === pane;
  } catch { return false; }
}

async function attach(desktop, home, pane, terminal, hostTerminal, requireSelection = false) {
  const limit = Date.now() + 8000;
  const action = (name, args) => desktop({do:name, args});
  do {
    const owner = findPane(await desktop({ls:true}), pane);
    if (owner?.terminal !== terminal || !owner.visible) throw new Error('The preview pane was closed or its tab changed.');
    if (requireSelection && !await selected(home, owner.tab, pane)) return;
    await action('terminal.show', {pane, terminal:hostTerminal});
    try {
      // An early terminal.show can precede the desktop's new-terminal event.
      // A zero-line scroll proves the host terminal actually has a mounted view.
      await action('terminal.scroll', {terminal:hostTerminal, lines:0});
      return;
    } catch { await sleep(120); }
  } while (Date.now() < limit);
  throw new Error('Herdr could not display the host browser in the new split.');
}

async function launch([app, sourcePane, sourceTab, ...preview]) {
  const [node, , , hc, , , , home] = preview;
  const env = {...process.env, HERDR_APP_HOME:home};
  const desktop = desktopClient(app, home);
  const before = await desktop({ls:true});
  const source = findPane(before, sourcePane);
  if (!source || (sourceTab && source.tab !== sourceTab) || !source.visible) throw new Error('The source terminal is no longer visible.');
  const record = await json(hc, ['get', source.terminal, '--json'], env);
  const token = 'herdr-preview-' + randomUUID();
  const dir = await mkdtemp(join(tmpdir(), 'herdr-preview-split-'));
  let terminal, hostTerminal;
  try {
    const current = findPane(await desktop({ls:true}), sourcePane);
    if (!current?.visible || current.tab !== source.tab || current.terminal !== source.terminal) {
      throw new Error('The source terminal changed before the preview could split.');
    }
    const args = {pane:sourcePane, direction:'right', argv:holderArgv(record, token)};
    const split = await json(app, ['do', 'pane.split', JSON.stringify(args)], env, 30000);
    const pane = split.pane;
    terminal = split.terminal;
    if (!pane || !terminal) throw new Error('Herdr did not identify the new preview split.');
    const result = await json(hc, ['run', '--bg', '--rm', '--no-parent', '--no-notify', '--json', '--',
      node, script, 'supervise', app, pane, terminal, token, dir, ...preview], env);
    hostTerminal = result.address;
    if (!/^t[0-9a-z]+$/.test(hostTerminal)) throw new Error('Herdr could not start the browser on the desktop.');
    await attach(desktop, home, pane, terminal, hostTerminal);
    const mounted = findPane(await desktop({ls:true}), pane);
    if (mounted?.terminal !== terminal) throw new Error('The preview pane closed while opening.');
    await desktop({do:'pane.rename', args:{pane, name:'Local Browser'}}).catch(() => {});
    await writeFile(join(dir, 'attached'), '');
    console.log(JSON.stringify({pane, terminal, hostTerminal}));
  } catch (error) {
    if (hostTerminal && /^t[0-9a-z]+$/.test(hostTerminal)) await json(hc, ['kill', hostTerminal, '--json'], env).catch(() => {});
    if (terminal) await endHolder(hc, terminal, token, env).catch(() => {});
    else {
      // A lost command reply can follow a successful split. Reconcile only
      // new siblings, and check their unique argv token before ending one.
      const after = await desktop({ls:true}).catch(() => null);
      const siblings = after?.spaces.flatMap(s => s.tabs).find(t => t.id === source.tab)?.terminals ?? [];
      for (const sibling of siblings) if (!findPane(before, sibling.pane)) {
        await endHolder(hc, sibling.terminal, token, env).catch(() => {});
      }
    }
    await rm(dir, {recursive:true, force:true});
    throw error;
  }
}

async function supervise([app, pane, terminal, token, dir, ...preview]) {
  const [node, , , hc, , , , home] = preview;
  const env = {...process.env, HERDR_APP_HOME:home, HERDR_BROWSER_ANCHOR_TERMINAL:terminal, HERDR_BROWSER_ANCHOR_PANE:pane};
  const desktop = desktopClient(app, home);
  const stop = new AbortController();
  let child;
  const stopPreview = () => {
    stop.abort();
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  };
  for (const signal of signals) process.once(signal, stopPreview);
  try {
    const deadline = Date.now() + 20000;
    while (!stop.signal.aborted) {
      try { await readFile(join(dir, 'attached')); break; }
      catch (error) { if (error.code !== 'ENOENT' || Date.now() > deadline) throw new Error('The preview split did not finish opening.'); }
      await sleep(80);
    }
    await rm(dir, {recursive:true, force:true});
    if (stop.signal.aborted) return;
    child = spawn(node, preview.slice(1), {env, stdio:'inherit'});
    const ended = once(child, 'close').finally(() => stop.abort());
    async function watch() {
      let lastContact = Date.now(), nextViewCheck = 0;
      while (!stop.signal.aborted) {
        await sleep(1000, undefined, {signal:stop.signal}).catch(() => {});
        if (stop.signal.aborted) break;
        let world;
        try { world = await desktop({ls:true}); }
        catch {
          if (Date.now() - lastContact > 15000) break;
          nextViewCheck = 0;
          continue;
        }
        const owner = findPane(world, pane);
        if (owner?.terminal !== terminal) {
          // A disconnected machine's entire document may disappear briefly.
          if (world.spaces.some(s => s.machine === (terminal.split('/').length > 1 ? terminal.split('/')[0] : null)) ||
              Date.now() - lastContact > 15000) break;
          nextViewCheck = 0;
          continue;
        }
        lastContact = Date.now();
        if (owner.visible && Date.now() >= nextViewCheck && await selected(home, owner.tab, pane) && !stop.signal.aborted) {
          // A desktop restart or explicit pane.focus can restore the holder.
          // Repair only a selected preview; terminal.show focuses its pane.
          nextViewCheck = Date.now() + 2500;
          try { await desktop({do:'terminal.scroll', args:{terminal:process.env.HC_TERMINAL_ID, lines:0}}); }
          catch { await attach(desktop, home, pane, terminal, process.env.HC_TERMINAL_ID, true).catch(() => {}); }
        }
        if (!owner.visible) nextViewCheck = 0;
      }
      stopPreview();
    }
    const [[code, signal]] = await Promise.all([ended, watch()]);
    process.exitCode = code ?? (signal === 'SIGTERM' ? 0 : 1);
  } finally {
    stopPreview();
    await endHolder(hc, terminal, token, env).catch(() => {});
    await rm(dir, {recursive:true, force:true});
    for (const signal of signals) process.off(signal, stopPreview);
  }
}

const args = process.argv.slice(2);
(args[0] === 'supervise' ? supervise(args.slice(1)) : launch(args)).catch(error => {
  console.error('Local Browser: ' + error.message);
  process.exitCode = 1;
});
