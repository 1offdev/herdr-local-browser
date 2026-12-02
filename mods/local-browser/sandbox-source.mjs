import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const builtInAgents = new Set('claude codex copilot cursor devin docker-agent droid gemini kiro opencode shell'.split(' '));
const label = 'local-browser.sbx';
const executable = value => basename(value || '').replace(/\.exe$/i, '').toLowerCase();

function validName(value) {
  return typeof value === 'string' && value.length >= 2 && value.length <= 63 && value !== 'default' &&
    value.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(part));
}

// Parse argument boundaries from Herdr, never shell source or a flattened ps command.
// Stop at the guest command for exec, and at "--" for run's forwarded agent flags.
const globalFlags = new Set(['--debug', '-D', '--no-input']);
const noValue = new Set(['--clone', '--detach', '--new', '--no-progress', '--rm', '--privileged',
  '--interactive', '--tty', '--skip-host-commands', '--yes', ...globalFlags]);
const takesValue = new Set(['--name', '--allow-network', '--cpus', '--deny-network', '--detach-keys',
  '--env', '--env-file', '--file', '--image-ref', '--kit', '--kit-arg', '--kit-args-file',
  '--memory', '--mount', '--on-timeout', '--platform', '--publish', '--pull', '--skills',
  '--static-mcp', '--template', '--ttl', '--user', '--volume', '--workdir']);

const desktopSshAliases = new Set(['codex', 'claude']);

function sshLaunch(args) {
  // Docker's default SSH endpoint is <name>.sbx. The optional Desktop profiles
  // reuse two hostnames with different sandbox names and require a terminal label.
  let i = 0;
  while (/^-[46AaqTtvxX]+$/.test(args[i])) i++;
  if (args[i] === '--') i++;
  const host = args[i]?.split('@').at(-1);
  if (!host?.endsWith('.sbx')) return {};
  const name = host.slice(0, -4);
  return desktopSshAliases.has(name) ? {} : { legacy: name };
}

function readLaunch(argv) {
  const args = argv.slice(1);
  if (executable(argv[0]) === 'ssh') return sshLaunch(args);
  let i = 0;
  while (globalFlags.has(args[i])) i++;
  if (args[i]?.split('=')[0] === '--cloud') return { cloud: true };
  const env = args[i] === 'env';
  if (env) i++;
  const verb = args[i++];
  if (verb === 'attach') return { cloud: true }; // sbx attach is cloud-only.
  if (verb !== 'run' && verb !== 'exec') return {};
  let name;
  const positional = [];
  for (; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      if (verb === 'exec' && !env && !positional.length) return { name: args[i + 1] };
      break;
    }
    if (!arg.startsWith('-')) {
      if (verb === 'exec' && !env) return { name: arg };
      positional.push(arg);
      continue;
    }
    const cut = arg.indexOf('=');
    const flag = cut < 0 ? arg : arg.slice(0, cut);
    if (flag === '--cloud') return { cloud: true };
    if (noValue.has(flag)) continue;
    if (takesValue.has(flag)) {
      const value = cut < 0 ? args[++i] : arg.slice(cut + 1);
      if (flag === '--name') name = value;
      continue;
    }
    if (arg.startsWith('--')) return {};
    // Cobra accepts grouped short flags and attached values (e.g. exec -it or -uroot).
    const valueFlags = verb === 'exec' && !env ? 'euw' : 'efmptvw';
    for (let j = 1; j < arg.length; j++) {
      if (valueFlags.includes(arg[j])) {
        if (j === arg.length - 1) i++;
        break;
      }
      if (!'Ditdy'.includes(arg[j])) return {};
    }
  }
  if (name !== undefined) return { name };
  if (!env && verb === 'run' && positional.length === 1 && !builtInAgents.has(positional[0])) {
    return { legacy: positional[0] };
  }
  return {};
}

async function sbxProcess(info) {
  const fg = info.foreground;
  if (!fg || !Number.isSafeInteger(fg.pid) || !Number.isSafeInteger(info.pid)) return null;
  if (executable(fg.name) === 'sbx' || executable(fg.argv?.[0]) === 'sbx') return fg.argv || [];
  if (process.platform === 'win32') return executable(info.argv?.[0]) === 'sbx' ? info.argv : null;
  if (executable(fg.name) === 'ssh' || executable(fg.argv?.[0]) === 'ssh') {
    // The managed OpenSSH ProxyCommand is a live sbx child. A matching suffix
    // by itself could be an unrelated host in the user's SSH configuration.
    try {
      await execute('/usr/bin/pgrep', ['-P', String(fg.pid), '-x', 'sbx'], { timeout: 1000 });
      return fg.argv || [];
    } catch { return null; }
  }
  if (fg.pid === info.pid) return null;

  // Only examine ancestors inside this terminal's process tree. Collect pid, parent and
  // executable name, without exposing unrelated command lines or environment variables.
  const ancestors = [];
  let pid = fg.pid;
  for (let depth = 0; depth < 32 && pid > 1; depth++) {
    let row;
    try {
      const { stdout } = await execute('/bin/ps', ['-p', String(pid), '-o', 'ppid=,comm='], { timeout: 1000 });
      row = /^\s*(\d+)\s+(.+?)\s*$/.exec(stdout);
    } catch { break; }
    if (!row) break;
    ancestors.push({pid, exe: basename(row[2])});
    if (pid === info.pid) {
      const launcher = ancestors.find(entry => entry.exe === 'sbx');
      if (!launcher) return null;
      if (launcher.pid === info.pid && basename(info.argv?.[0] || '') === 'sbx') return info.argv;
      if (process.platform === 'linux') {
        try { return (await readFile('/proc/' + launcher.pid + '/cmdline', 'utf8')).split('\0').filter(Boolean); }
        catch { /* Could not read its arguments. Use the terminal's explicit label. */ }
      }
      return [];
    }
    pid = Number(row[1]);
  }
  return null;
}

async function resolveSandbox(info, sbx, linkName) {
  const hint = 'Run hc label ' + info.address + ' ' + label + '=NAME on the host to identify its sandbox.';
  const marked = info.labels?.[label];
  const argv = await sbxProcess(info);
  if (argv === null && !marked) {
    const program = executable(info.foreground?.name || info.foreground?.argv?.[0] || info.argv?.[0]);
    if (program === 'sbx') throw new Error('Herdr is still identifying this Docker Sandbox. Click the link again when its terminal is ready.');
    if (linkName && program === 'ssh') {
      throw new Error('This SSH terminal is connected to another host. Open the remote service’s loopback URL or publish its sandbox port on that host.');
    }
  }
  if (argv === null && !marked && !linkName) return {sandbox:null, recipientSandbox:null, canAnnotate:true};
  const launch = readLaunch(argv || []);
  if (launch.cloud) throw new Error('This preview supports locally hosted Docker Sandboxes only.');
  if (marked && !validName(marked)) throw new Error('Invalid Herdr sandbox label. ' + hint);
  let name = launch.name;
  if (linkName || (!name && validName(launch.legacy))) {
    // Deprecated "sbx run NAME" can reattach by name. Never infer NAME from the
    // workspace or the number of sandboxes, and never interpret a built-in agent as NAME.
    const {stdout} = await execute(sbx, ['ls', '-q'], { timeout: 5000 });
    const known = stdout.split(/\r?\n/);
    if (linkName && !known.includes(linkName)) throw new Error('Docker has no local sandbox named ' + linkName + '. Check sbx ls -q.');
    if (!name && validName(launch.legacy) && known.includes(launch.legacy)) name = launch.legacy;
  }
  if (name && marked && name !== marked) throw new Error('The terminal label conflicts with its running sbx command. ' + hint);
  if (linkName && ((name && name !== linkName) || (marked && marked !== linkName))) {
    throw new Error('The sandbox in the link conflicts with the source terminal. Check the link and its sandbox label.');
  }
  const resolved = name || marked || linkName;
  if (!validName(resolved)) {
    throw new Error('Could not identify the Docker Sandbox from the clicked terminal. ' + hint);
  }
  // A .sbx URL chooses where to browse. Only the clicked terminal's launch
  // or label can identify a sandbox that should receive the agent's files.
  const recipientSandbox = name || marked || null;
  return {sandbox:resolved, recipientSandbox, canAnnotate:argv === null || !!recipientSandbox};
}

export async function sandboxForTerminal(info, sbx = 'sbx') {
  return (await resolveSandbox(info, sbx, null)).sandbox;
}

export async function resolvePreviewSource(info, sbx, input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port === '0') {
    throw new Error('Expected a local HTTP(S) preview link.');
  }
  let linkName = null;
  if (url.hostname.endsWith('.sbx')) {
    // URL lowercases DNS names. Match the original spelling against Docker's
    // local names so clicking one sandbox can never select a case variant.
    const authority = /^https?:\/\/([a-z0-9.-]+)\.sbx(?::\d+)?(?:[/?#]|$)/i.exec(input);
    if (!authority || !validName(authority[1]) || url.hostname !== authority[1].toLowerCase() + '.sbx') {
      throw new Error('Expected the exact local sandbox name before .sbx.');
    }
    linkName = authority[1];
    url.hostname = '127.0.0.1';
  } else if (!['localhost', '127.0.0.1', '[::1]', '0.0.0.0', '[::]'].includes(url.hostname)) {
    throw new Error('Expected a loopback address or named .sbx preview link.');
  }
  return {...await resolveSandbox(info, sbx, linkName), guestUrl:url.href};
}
