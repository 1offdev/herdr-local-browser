import { isIPv6 } from 'node:net';
import { basename, isAbsolute } from 'node:path';

const isSsh = value => /^ssh(?:\.exe)?$/i.test(basename(value || ''));
const username = /^[a-z0-9_][a-z0-9_.-]*$/i;
const hostname = /^[a-z0-9_][a-z0-9_.-]*$/i;
const shortOption = new Map([['port', 'p'], ['user', 'l'], ['proxyjump', 'J']]);
const validPort = value => /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;
const ipv6 = value => isIPv6(value) && /^[a-f\d:.]+(?:%[\w.-]+)?$/i.test(value);

function unsupported(reason) {
  throw new Error(reason + ' Use an SSH host alias in ~/.ssh/config and reconnect with ssh ALIAS.');
}

function destination(value, jump = false) {
  const uri = value.startsWith('ssh://');
  const authority = uri ? value.slice(6).replace(/\/$/, '') : value;
  const pieces = authority.split('@');
  const address = pieces.pop();
  const user = pieces[0];
  if (pieces.length > 1 || (user !== undefined && !username.test(user))) return null;

  if (!uri && !jump && ipv6(address)) return { user };
  const match = /^(?:\[([^\]]+)\]|([^:\[\]]+))(?::(\d+))?$/.exec(address);
  if (!match) return null;
  const [, literal, host, port] = match;
  if (literal ? !ipv6(literal) : !hostname.test(host)) return null;
  if (port && (!(uri || jump) || !validPort(port))) return null;
  return { user, port };
}

function connectionPath(flag, value, cwd) {
  if (isAbsolute(value) || (flag !== 'i' && /^none$/i.test(value))) return value;
  // The shell normally expands ~/ before launching ssh. OpenSSH also expands
  // tilde in -i and -S, but opens the -F filename literally.
  if (flag !== 'F' && value.startsWith('~')) return value;
  if (flag === 'S' && /^(?:%d|\$\{HOME\})(?:\/|$)/.test(value)) return value;
  if (!cwd || !isAbsolute(cwd) || /[\x00-\x1f\x7f]/.test(cwd)) {
    unsupported('Cannot locate SSH option -' + flag + ' relative to the original session.');
  }
  // Preserve .. because a preceding path component can be a symlink.
  return cwd.replace(/\/$/, '') + '/' + value.replace(/^\.\//, '');
}

function connectionOption(options, flag, value, cwd, target) {
  if (!value || /[\x00-\x1f\x7f]/.test(value)) unsupported('Invalid value for SSH option -' + flag + '.');
  if (flag === 'o') {
    // Keep the small set of single-value connection settings we can reproduce.
    // Other configuration lines can run programs or create additional forwards.
    const option = /^([a-z]+)(?:\s*=\s*|\s+)([^\s"'#]+)$/i.exec(value);
    if (!option) unsupported('Cannot reproduce that SSH configuration option.');
    const key = option[1].toLowerCase();
    value = option[2];
    if (key === 'hostname' && (hostname.test(value) || ipv6(value)) ||
        key === 'identitiesonly' && /^(yes|no)$/i.test(value)) {
      options.push('-o', key + '=' + value);
      return;
    }
    flag = shortOption.get(key);
    if (!flag) unsupported('Cannot reproduce SSH option ' + option[1] + '.');
  }
  if ('iFS'.includes(flag)) value = connectionPath(flag, value, cwd);
  if (flag === 'l' && !username.test(value) || flag === 'p' && !validPort(value) ||
      flag === 'J' && !value.split(',').every(host => destination(host, true))) {
    unsupported('Invalid value for SSH option -' + flag + '.');
  }
  // OpenSSH accepts options between the destination and the remote command.
  // A user or port in an earlier destination already supplied that setting.
  if (target && (flag === 'l' && target.user || flag === 'p' && target.port)) return;
  options.push('-' + flag, value);
}

export function sshForTerminal(record) {
  const fg = record.foreground;
  if (!fg && isSsh(record.argv?.[0])) {
    throw new Error('Herdr is still identifying this SSH session. Click the link again once the remote terminal is ready.');
  }
  if (!fg || !isSsh(fg.name || fg.argv?.[0])) return null;
  let args = fg.argv;
  if (!args || args.length < 2 || !isSsh(args[0])) {
    if (!Number.isInteger(fg.pid) || fg.pid !== record.pid || record.argv?.length < 2 ||
        !isSsh(record.argv?.[0])) {
      unsupported('Herdr could not identify the destination of the clicked SSH session.');
    }
    args = record.argv;
  }

  let target, parsed;
  const options = [];
  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      if (target === undefined) target = args[++i];
      break;
    }
    if (!arg.startsWith('-')) {
      if (target !== undefined) break; // Remaining words belong to the remote command.
      target = arg;
      parsed = destination(target);
      if (!parsed) unsupported('Unsupported SSH destination.');
      continue;
    }
    if (arg === '-') unsupported('Ambiguous SSH destination.');
    for (let j = 1; j < arg.length; j++) {
      const flag = arg[j];
      if ('46'.includes(flag)) options.push('-' + flag);
      else if ('AaCqTtvXxY'.includes(flag)) continue; // Session or display settings.
      else if ('pilJoFS'.includes(flag)) {
        connectionOption(options, flag, arg.slice(j + 1) || args[++i], fg.cwd, parsed);
        break;
      } else {
        unsupported('Cannot reproduce SSH option -' + flag + '.');
      }
    }
  }
  if (!target || !destination(target)) unsupported('Cannot identify the SSH destination.');
  return { target, options };
}
