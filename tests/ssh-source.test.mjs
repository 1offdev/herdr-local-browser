import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sshForTerminal } from '../mods/local-browser/ssh-source.mjs';

function session(...args) {
  return {pid: 19, argv: ['/bin/zsh', '-l'], foreground: {
    pid: 25, name: 'ssh', cwd: '/my/work tree', argv: ['/usr/bin/ssh', ...args],
  }};
}

test('use the interactive SSH destination and connection settings from the clicked terminal', () => {
  assert.deepEqual(sshForTerminal(session('devbox')), {target: 'devbox', options: []});
  assert.deepEqual(sshForTerminal(session('-4ttv', '-p2202', '-i', './a key',
    '-J', 'alice@bastion:2200,[fd00::1]:24', '-l', 'builder', 'devbox',
    'bash', '-lc', 'codex --port=3000', '-R', 'remote')), {
    target: 'devbox',
    options: ['-4', '-p', '2202', '-i', '/my/work tree/a key',
      '-J', 'alice@bastion:2200,[fd00::1]:24', '-l', 'builder'],
  });
});

test('preserve SSH URIs and IPv6 and distinguish flags after the host from command arguments', () => {
  for (const target of ['alice@::1', 'user@[2001:db8::7]', 'ssh://root@devbox:2022',
    'ssh://user@[2001:db8::5]:2201/', 'u@fe80::1%en0']) {
    assert.deepEqual(sshForTerminal(session('-6', '--', target, '-l', 'remote')), {target, options:['-6']});
  }
  assert.deepEqual(sshForTerminal(session('devbox', '-p2222', '-o', 'User builder', 'claude', '-p4')), {
    target: 'devbox', options: ['-p', '2222', '-l', 'builder'],
  });
  assert.deepEqual(sshForTerminal(session('ssh://u@box:2222', '-l', 'later', '-p23', 'claude')), {
    target: 'ssh://u@box:2222', options: [],
  });
  assert.deepEqual(sshForTerminal(session('box', '--', '-p3000')), {target: 'box', options: []});
});

test('configuration options are limited to explicit connection parameters', () => {
  assert.deepEqual(sshForTerminal(session('-oIdentitiesOnly=yes', '-o', 'HostName=db.test',
    '-o', 'ProxyJump u@jump', '-oPort=222', 'box')), {
    target: 'box', options: ['-o','identitiesonly=yes','-o','hostname=db.test','-J','u@jump','-p','222'],
  });
  for (const args of [
    ['-o', 'ProxyCommand=example', 'box'], ['-o', 'PermitLocalCommand=yes', 'box'], ['-o','constructor=foo','box'],
    ['-o', 'RemoteCommand=tool', 'box'], ['-L', '1234:other:80', 'box'],
    ['-o','HostName=bad;host','box'], ['-o','Hostname=bad%h','box'], ['-J', 'jump,', 'box'],
    ['-J','-m','host'], ['box','-J','bad;host'], ['--','-bad'], ['-l','bad user','box'],
    ['-p','65536','box'], ['-p','0','box'], ['-p'], ['ssh://user:pw@box:22'],
    ['ssh://host/path'], ['ssh://host:0'], ['[no-v6]'], ['user@bad@host'], [''],
  ]) {
    assert.throws(() => sshForTerminal(session(...args)), /SSH host alias/);
  }
});

test('replay the original config and multiplexed socket from the source working directory', () => {
  assert.deepEqual(sshForTerminal(session('-F', './work config', '-S./mux/../active-%r-%h-%p', 'box')), {
    target: 'box', options: ['-F', '/my/work tree/work config', '-S', '/my/work tree/mux/../active-%r-%h-%p'],
  });
  for (const control of ['none', 'NONE', '~/.ssh/mux-%C', '%d/mux-%h', '${HOME}/.ssh/mux-%C', '/tmp/private/control']) {
    const launch = session('-Fnone', 'devbox', '-S', control);
    delete launch.foreground.cwd;
    assert.deepEqual(sshForTerminal(launch), {target:'devbox', options:['-F', 'none', '-S', control]});
  }
  const missing = session('-F', 'relative', 'box');
  missing.foreground.cwd = 'unknown';
  assert.throws(() => sshForTerminal(missing), /original session/);
});

test('only the live foreground SSH process or its exact matching launcher can identify the link', () => {
  assert.equal(sshForTerminal({argv: ['ssh', 'previous'], foreground: {name:'zsh', argv:['zsh']}}), null);
  assert.equal(sshForTerminal({argv:['zsh']}), null);
  assert.throws(() => sshForTerminal({argv:['/usr/bin/ssh', 'box']}), /still identifying/);
  const same = session('ignored');
  same.foreground = {...same.foreground, argv: [], pid: same.pid};
  same.argv = ['ssh', 'actual'];
  assert.deepEqual(sshForTerminal(same), {target:'actual', options:[]});
  same.foreground.pid++;
  assert.throws(() => sshForTerminal(same), /could not identify/);
});
