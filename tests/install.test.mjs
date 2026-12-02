import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, appendFile, cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));

test('uninstall removes Local Browser from every layout and keeps its files in a backup', async t => {
  const app = await mkdtemp(join(tmpdir(), 'herdr uninstall-'));
  t.after(() => rm(app, {recursive:true, force:true}));
  const layouts = join(app, 'layouts');
  const mod = join(app, 'mods', 'local-browser');
  const otherMod = join(app, 'mods', 'other');
  const data = join(app, 'data', 'local-browser');
  await Promise.all([layouts, mod, otherMod, data].map(dir => mkdir(dir, {recursive:true})));
  const installed = 'locally customized';
  const unrelated = '{ "link_handlers": ["other"] }\n';
  await Promise.all([
    writeFile(join(layouts, 'personal.json'), JSON.stringify({theme:'amber', link_handlers:['local-browser', 'other', 'local-browser']})),
    writeFile(join(layouts, 'second.json'), JSON.stringify({link_handlers:['local-browser']})),
    writeFile(join(layouts, 'other.json'), unrelated),
    writeFile(join(mod, 'link.js'), installed),
    writeFile(join(data, 'profile'), 'keep browser data'),
  ]);
  const uninstall = () => execute(process.execPath, [join(root, 'install.mjs'), '--uninstall'], {
    env:{...process.env, HERDR_APP_HOME:app}
  });

  const {stdout} = await uninstall();
  assert.match(stdout, /2 layout\(s\)/);
  assert.deepEqual(JSON.parse(await readFile(join(layouts, 'personal.json'), 'utf8')), {theme:'amber', link_handlers:['other']});
  assert.deepEqual(JSON.parse(await readFile(join(layouts, 'second.json'), 'utf8')), {link_handlers:[]});
  assert.equal(await readFile(join(layouts, 'other.json'), 'utf8'), unrelated);
  await assert.rejects(access(mod), {code:'ENOENT'});
  await access(otherMod);
  assert.equal(await readFile(join(data, 'profile'), 'utf8'), 'keep browser data');
  const backups = join(app, 'data', 'local-browser-backups');
  const [backup] = await readdir(backups);
  assert.equal(await readFile(join(backups, backup, 'local-browser', 'link.js'), 'utf8'), installed);
  assert.match((await uninstall()).stdout, /already uninstalled/);
  assert.deepEqual(await readdir(backups), [backup]);
});

test('a moved release is verified, gains a receipt, and upgrades while protecting local edits', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'herdr-install-test-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const project = join(dir, 'checkout');
  await mkdir(project);
  for (const name of ['LICENSE', 'README.md', 'RECIPE.md', 'install.mjs', 'preview.png', 'mods', 'scripts']) {
    await cp(join(root, name), join(project, name), {recursive:true});
  }
  await execute('sh', [join(project, 'scripts/package.sh')]);
  await execute('unzip', ['-q', join(project, 'dist/herdr-local-browser.zip'), '-d', dir]);
  const bundle = join(dir, 'herdr-local-browser');
  assert.deepEqual(await readFile(join(bundle, 'LICENSE')), await readFile(join(root, 'LICENSE')));

  const app = join(dir, 'herdr-app');
  const mod = join(app, 'mods/local-browser');
  const layout = join(app, 'layouts/personal.json');
  const bin = join(dir, 'bin');
  await Promise.all([bin, dirname(layout), dirname(mod)].map(p => mkdir(p, {recursive:true})));
  await writeFile(join(app, 'installed.json'), '{}');
  await writeFile(layout, JSON.stringify({link_handlers:['other']}));
  for (const name of ['hc', 'terminal-browser', 'herdr-app']) {
    const body = name === 'herdr-app' ? 'case "$1" in status) echo \'{"layout":"personal"}\' ;; check) exit 0 ;; *) exit 1 ;; esac' : 'exit 0';
    await writeFile(join(bin, name), '#!/bin/sh\n' + body + '\n', {mode:0o700});
  }
  const env = {...process.env, HERDR_APP_HOME:app, PATH:bin + delimiter + process.env.PATH};
  const install = path => execute(process.execPath, [join(path, 'install.mjs')], {env});
  await rename(join(bundle, 'mods/local-browser'), mod);
  const installedReceipt = join(mod, '.installed-files.json');
  const preview = join(mod, 'preview.mjs');
  const original = await readFile(preview);
  await appendFile(preview, '\n// local change\n');
  await assert.rejects(install(bundle), /differs from this release/);
  await assert.rejects(access(installedReceipt), {code:'ENOENT'});
  await writeFile(preview, original);
  await install(bundle);
  const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(await readJson(installedReceipt), await readJson(join(bundle, 'mod-files.json')));
  assert.deepEqual((await readJson(layout)).link_handlers, ['local-browser', 'other']);

  const next = join(project, 'mods/local-browser/preview.mjs');
  await appendFile(next, '\n// next release\n');
  await appendFile(preview, '\n// another local change\n');
  await assert.rejects(install(project), /contains different files/);
  assert.match(await readFile(preview, 'utf8'), /another local change/);
  await writeFile(preview, original);
  await install(project);
  assert.deepEqual(await readFile(preview), await readFile(next));
  const backups = join(app, 'data/local-browser-backups');
  const [backup] = await readdir(backups);
  assert.deepEqual(await readFile(join(backups, backup, 'local-browser/preview.mjs')), original);
});
