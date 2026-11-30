import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const guestHosts = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0', '[::]']);

async function runSbx(binary, args) {
  const result = await execute(binary, args, { timeout: 12000, maxBuffer: 2 * 1024 * 1024 });
  return result.stdout;
}

// Each preview has its own process. Serialize check-and-publish for a given
// sandbox port so simultaneous clicks reuse one stable origin for localStorage.
async function withPortLock(sandbox, port, work) {
  const key = createHash('sha256').update(sandbox + ':' + port).digest('hex');
  const uid = process.getuid();
  const base = join(tmpdir(), 'herdr-local-browser-' + uid);
  await mkdir(base, { recursive: true, mode: 0o700 });
  const stat = await lstat(base);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077)) {
    throw new Error('Local Browser requires a private port lock directory at ' + base);
  }
  const lock = join(base, key);
  const stage = await mkdtemp(join(base, 'claim-'));
  const owner = process.pid + '.' + basename(stage);
  let dir = stage;
  try {
    await writeFile(join(stage, owner), '');
    const deadline = Date.now() + 45000;
    for (;;) {
      try {
        // POSIX rename can replace an empty directory, but never a nonempty one.
        await rename(stage, lock);
        dir = lock;
        break;
      } catch (error) {
        if (!['ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      }
      const owners = await readdir(lock).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const entry of owners) {
        const match = /^(\d+)\.claim-\w+$/.exec(entry);
        if (!match) throw new Error('Invalid Local Browser port lock.');
        try { process.kill(Number(match[1]), 0); }
        catch (error) {
          if (error.code === 'ESRCH') await unlink(join(lock, entry)).catch(ignoreGone);
          else if (error.code !== 'EPERM') throw error;
        }
      }
      if (Date.now() >= deadline) throw new Error('Timed out waiting for another preview to publish this sandbox port.');
      await sleep(80);
    }
    return await work();
  } finally {
    await unlink(join(dir, owner)).catch(ignoreGone);
    await rmdir(dir).catch(error => {
      if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
    });
  }
}

function ignoreGone(error) {
  if (error.code !== 'ENOENT') throw error;
}

async function loopbackMapping(sbx, sandbox, port, hostIp, protocol) {
  const json = JSON.parse(await runSbx(sbx, ['port', 'ls', sandbox, '--json']));
  const rows = Array.isArray(json) ? json : json?.ports;
  if (!Array.isArray(rows)) throw new Error('Unexpected Docker Sandboxes port listing. Local Browser requires sbx 0.54 or newer.');
  return rows.find(row => row?.host_ip === hostIp && ['tcp', protocol].includes(row.protocol) &&
    Number(row.sandbox_port) === port && Number.isInteger(Number(row.host_port)) &&
    Number(row.host_port) >= 1 && Number(row.host_port) <= 65535);
}

export async function hostPreviewUrl(sbxBinary, sandboxName, input) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || !guestHosts.has(url.hostname) ||
      url.username || url.password || url.port === '0') throw new Error('Expected a local sandbox HTTP(S) URL.');
  if (typeof sandboxName !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(sandboxName)) throw new Error('Invalid local sandbox name.');
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  const ipv6 = url.hostname.startsWith('[');
  const hostIp = ipv6 ? '::1' : '127.0.0.1';
  const protocol = ipv6 ? 'tcp6' : 'tcp4';
  const mapping = await withPortLock(sandboxName, port, async () => {
    const existing = await loopbackMapping(sbxBinary, sandboxName, port, hostIp, protocol);
    if (existing) return existing;
    let publishError;
    try {
      // Docker atomically allocates and binds an available host loopback port.
      await runSbx(sbxBinary, ['port', 'publish', sandboxName, port + '/' + protocol, '--json']);
    } catch (err) { publishError = err; }
    // A concurrent external publisher or a CLI timeout may have installed it.
    const published = await loopbackMapping(sbxBinary, sandboxName, port, hostIp, protocol);
    if (published) return published;
    if (publishError) throw publishError;
    throw new Error('Docker did not report a host loopback mapping for ' + sandboxName + ' port ' + port + '.');
  });
  url.hostname = ipv6 ? '[::1]' : hostIp;
  url.port = String(mapping.host_port);
  return url.href;
}
