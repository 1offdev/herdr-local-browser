import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('../mods/local-browser/remote-split.mjs', import.meta.url));

async function waitFor(check) {
  const until = Date.now() + 10000;
  while (!await check()) {
    if (Date.now() >= until) throw new Error('Fixture timed out');
    await sleep(30);
  }
}

async function fixture(t) {
  const dir = await mkdtemp('/tmp/herdr-split-test-');
  const app = join(dir, 'herdr-app'), hc = join(dir, 'hc'), preview = join(dir, 'browser.cjs');
  const state = {visible:true, holder:null, host:null, mounted:false, mounts:0, denied:1, killed:[]};
  const env = {...process.env, HERDR_APP_HOME:dir};
  const tab = 'dev/tab';
  async function choose(pane) {
    await writeFile(join(dir, 'view.json'), JSON.stringify({active:'dev/space', spaces:{'dev/space':tab}, tabs:{[tab]:{focused:pane}}}));
  }
  await choose('dev/holder');
  async function respond(call) {
    const source = {pane:'dev/source', terminal:'dev/t1'};
    if (call.ls) {
      return {spaces:[{machine:'dev', active:state.visible, tabs:[{id:tab, active:true, terminals:[source, ...(state.holder ? [{pane:'dev/holder', terminal:'dev/t2'}] : [])]}]}]};
    }
    if (call.do === 'terminal.show') {
      assert.equal(call.args.pane, 'dev/holder');
      assert.equal(call.args.terminal, 't8');
      state.mounted = !state.denied;
      if (state.denied) state.denied--;
      state.mounts++;
      return {ok:true};
    }
    if (call.do === 'terminal.scroll') return state.mounted ? {ok:true} : {error:'no view yet'};
    if (call.do === 'pane.rename') {
      assert.equal(call.args.pane, 'dev/holder');
      state.name = call.args.name;
      return {ok:true};
    }
    const [name, ...args] = call.fixture;
    if (name === app && args[1] === 'pane.split') {
      const split = JSON.parse(args[2]);
      assert.equal(split.direction, 'right');
      assert.equal(split.pane, source.pane);
      state.holder = {address:'dev/t2', state:'live', argv:split.argv};
      return state.lostReply ? {error:'simulated lost reply'} : {pane:'dev/holder', terminal:'dev/t2'};
    }
    if (name === hc && args[0] === 'get') {
      if (args[1] === 'dev/t1') return {address:'dev/t1', cwd:'/work', state:'live'};
      return state.holder || state.replacement || {state:'exited'};
    }
    if (name === hc && args[0] === 'run') {
      assert(args.includes('--no-parent') && args.includes('--rm'));
      const [bin, ...command] = args.slice(args.indexOf('--') + 1);
      state.host = spawn(bin, command, {env:{...env, HC_TERMINAL_ID:'t8'}, stdio:'ignore'});
      state.exit = once(state.host, 'exit');
      return {address:'t8'};
    }
    if (name === hc && args[0] === 'kill') {
      state.killed.push(args[1]);
      if (args[1] === 'dev/t2') state.holder = null;
      if (args[1] === 't8') state.host?.kill('SIGTERM');
      return {ok:true};
    }
    throw new Error('Unexpected desktop action: ' + JSON.stringify(call));
  }
  const server = createServer(socket => {
    socket.setEncoding('utf8');
    let text = '';
    socket.on('data', chunk => {
      text += chunk;
      if (text.includes('\n')) respond(JSON.parse(text)).then(value => socket.end(JSON.stringify(value) + '\n'), error => socket.destroy(error));
    });
  });
  server.listen(join(dir, 'herdr-app.sock'));
  await once(server, 'listening');
  const cli = `#!/usr/bin/env node
const sock = require('node:net').connect(require('node:path').join(process.env.HERDR_APP_HOME, 'herdr-app.sock'));
sock.once('connect', () => sock.write(JSON.stringify({fixture: process.argv.slice(1)}) + '\\n'));
sock.pipe(process.stdout);
`;
  await Promise.all([app, hc].map(p => writeFile(p, cli, {mode:0o700})));
  await writeFile(preview, `
const fs = require('node:fs'), p = process.env.HERDR_APP_HOME;
fs.writeFileSync(p + '/ready', [process.env.HERDR_BROWSER_ANCHOR_PANE,process.env.HERDR_BROWSER_ANCHOR_TERMINAL].join(':'));
const timer = setInterval(() => { if (fs.existsSync(p + '/close')) clearInterval(timer); }, 20);
`);
  t.after(async () => {
    if (state.host?.exitCode === null) state.host.kill('SIGTERM');
    if (state.exit) await state.exit;
    await new Promise(resolve => server.close(resolve));
    await rm(dir, {recursive:true, force:true});
  });
  const sourcePane = 'dev/source';
  const launch = () => execute(process.execPath,
    [script, app, sourcePane, tab, process.execPath, preview, 'browser', hc, 'dev/t1', 'http://localhost:3000', 'sbx', dir], {env});
  return {state, dir, launch, choose};
}

test('remote split attaches the host PTY beside the agent, restores a selected swap, and ends the owned holder', async t => {
  const {state, dir, launch, choose} = await fixture(t);
  assert.deepEqual(JSON.parse((await launch()).stdout), {pane:'dev/holder', terminal:'dev/t2', hostTerminal:'t8'});
  await waitFor(() => access(join(dir, 'ready')).then(() => true, () => false));
  assert.equal(state.mounts, 2);
  assert.equal(state.name, 'Local Browser');
  await choose('dev/source');
  state.mounted = false;
  await sleep(1200);
  assert.equal(state.mounts, 2);
  await choose('dev/holder');
  await waitFor(() => state.mounted);
  await writeFile(join(dir, 'close'), '');
  await state.exit;
  assert.deepEqual(state.killed, ['dev/t2']);
});

test('closing a remote pane stops the host preview and leaves a replacement terminal alone', async t => {
  const {state, dir, launch} = await fixture(t);
  await launch();
  await waitFor(() => access(join(dir, 'ready')).then(() => true, () => false));
  state.holder = null;
  state.replacement = {address:'dev/t2', state:'live', argv:['sh']};
  await state.exit;
  assert.deepEqual(state.killed, []);
});

test('recovers a split created immediately before losing the desktop reply', async t => {
  const {state, launch} = await fixture(t);
  state.lostReply = true;
  await assert.rejects(launch(), /simulated lost reply/);
  assert.deepEqual(state.killed, ['dev/t2']);
  assert.equal(state.host, null);
});
