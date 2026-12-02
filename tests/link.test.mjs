import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// The desktop supplies the "herdr" module. Stub only its public interface and
// invoke the same handleLink export that receives the actual desktop click.
const src = await readFile(new URL('../mods/local-browser/link.js', import.meta.url), 'utf8');
const shim = `
  export const calls = [], notices = [], availablePanes = [], launches = [];
  export const launchResult = {code: 0, stderr: ''};
  export const settings = { home:'/tmp/herdr-test', toolDirs:'/usr/bin', windowsTools:null };
  export const appHome = () => settings.home;
  export const exec = async (binary, argv) => {
    if (binary === '/bin/sh') return { code: 0, stdout: '/usr/bin/node\\n/usr/bin/hc\\n/usr/bin/herdr-app\\n/mock/herdr-webview\\n' };
    launches.push({binary, argv});
    return launchResult;
  };
  export const readTextFile = async path => path.endsWith('/windows-tools.json') ? settings.windowsTools : settings.toolDirs;
  export const run = (command, args) => calls.push({command, args});
  export const notify = message => notices.push(message);
  export const panes = () => availablePanes;
`;
const moduleUrl = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const host = moduleUrl(shim);
const desktop = await import(host);
const { handleLink } = await import(moduleUrl(src.replace('"herdr"', JSON.stringify(host))));
const link = {kind:'url', url:'http://localhost:5173/tasks?q=a%26b#today'};

test('remote clicks launch the host preview beside the exact source pane and never create tabs', async () => {
  const source = {machine:'dev', terminal:'dev/t7', pane:'dev/pane', tab:'dev/tab'};
  assert.equal(await handleLink({link, source}), 'handled');
  assert.equal(desktop.launches.at(-1).binary, '/usr/bin/node');
  const args = desktop.launches.at(-1).argv;
  assert.deepEqual(args.slice(0,4), ['/tmp/herdr-test/mods/local-browser/remote-split.mjs', '/usr/bin/herdr-app', source.pane, source.tab]);
  assert.deepEqual(args.slice(6,10), ['/mock/herdr-webview', '/usr/bin/hc', source.terminal, link.url]);
  assert.equal(desktop.calls.length, 0);
  await handleLink({link, source:{...source, terminal:'t8'}});
  assert.equal(desktop.launches.at(-1).argv[8], 'dev/t8');

  const count = desktop.launches.length;
  await handleLink({link, source:{...source, terminal:'another/t7'}});
  assert.equal(desktop.launches.length, count);
  assert.equal(desktop.notices.length, 1);
});

test('peek clicks split the owning pane or the focused terminal in the same tab', async () => {
  desktop.availablePanes.push({tab:'dev/one', terminal:'dev/t9', pane:'dev/p1', focused:true},
    {tab:'dev/two', terminal:'dev/t1', pane:'dev/p2', focused:true});
  const source = {machine:'dev', terminal:'dev/t9', pane:null, tab:'dev/one'};
  await handleLink({link, source});
  assert.equal(desktop.launches.at(-1).argv[2], 'dev/p1');
  await handleLink({link, source:{...source, terminal:'dev/t5', tab:'dev/two'}});
  assert.equal(desktop.launches.at(-1).argv[2], 'dev/p2');
  assert.equal(desktop.launches.at(-1).argv[8], 'dev/t5');
  const n = desktop.launches.length;
  assert.equal(await handleLink({link, source:{...source, tab:'missing'}}), 'handled');
  assert.equal(desktop.launches.length, n);
});

test('a failed split is reported without opening a different tab', async () => {
  Object.assign(desktop.launchResult, {code:1, stderr:'source pane closed'});
  const count = desktop.calls.length;
  try {
    await handleLink({link, source:{machine:'dev', terminal:'dev/t7', pane:'dev/p1', tab:'dev/t1'}});
    assert.equal(desktop.notices.at(-1).body, 'source pane closed');
    assert.equal(desktop.calls.length, count);
  } finally {
    Object.assign(desktop.launchResult, {code:0, stderr:''});
  }
});

test('local clicks still split beside the source, and external links pass through', async () => {
  const source = {machine:null, terminal:'t7', pane:'pane'};
  assert.equal(await handleLink({link, source}), 'handled');
  const last = desktop.calls.at(-1);
  assert.equal(last.command, 'pane.split');
  assert.equal(last.args.pane, source.pane);
  assert.equal(last.args.argv[4], 't7');
  assert.equal(await handleLink({link:{...link, url:'https://example.org/'}, source}), 'pass');
  assert.equal(desktop.calls.at(-1), last);
});

test('Windows starts the WebView2 helper from the recorded executable paths', async () => {
  const home = 'C:/Users/Dev User/.config/herdr-app';
  const paths = ['C:/Program Files/nodejs/node.exe', 'C:/Tools/hc.exe', 'C:/Tools/herdr-app.exe',
    home + '/data/local-browser/webview2/herdr-webview.exe', null];
  const original = {...desktop.settings};
  Object.assign(desktop.settings, {home, toolDirs:'C:/Program Files/nodejs;C:/Tools', windowsTools:JSON.stringify(paths)});
  const source = {terminal:'t7', pane:'p1'};
  try {
    assert.equal(await handleLink({link, source}), 'handled');
    assert.deepEqual(desktop.calls.at(-1).args.argv,
      [paths[0], home + '/mods/local-browser/preview.mjs', paths[3], paths[1], 't7', link.url, 'sbx', home, desktop.settings.toolDirs]);

    await handleLink({link, source:{machine:'dev', terminal:'t7', pane:'dev/p1', tab:'dev/tab'}});
    assert.equal(desktop.launches.at(-1).binary, paths[0]);
    assert.equal(desktop.launches.at(-1).argv[1], paths[2]);

    desktop.settings.windowsTools = 'invalid JSON';
    const count = desktop.calls.length;
    await handleLink({link, source});
    assert.equal(desktop.calls.length, count);
    assert.equal(desktop.notices.at(-1).title, 'Local Browser could not start');
  } finally {
    Object.assign(desktop.settings, original);
  }
});
