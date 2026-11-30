import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const options = { timeout: 60000, maxBuffer: 128 * 1024 };
const directoryPattern = /^\/tmp\/herdr-annotation-[a-zA-Z0-9]{6}$/;
const names = ['notes.json', 'preview.png'];
// hc accepts at most 8 MiB of stdin per exec. Large Retina screenshots can exceed that.
const chunkSize = 4 * 1024 * 1024;

function checkDirectory(directory) {
  if (typeof directory !== 'string' || !directoryPattern.test(directory)) throw new Error('Invalid remote annotation directory.');
}

export async function removeRemoteFiles(hc, machine, directory) {
  checkDirectory(directory);
  const exec = ['exec', '--on', machine, '--'];
  await execute(hc, [...exec, 'rm', '-f', ...names.map(name => directory + '/' + name)], options);
  await execute(hc, [...exec, 'rmdir', directory], options);
}

export async function stageRemoteFiles(hc, machine, sourceDirectory) {
  const { stdout } = await execute(hc, ['exec', '--on', machine, '--', 'mktemp', '-d', '/tmp/herdr-annotation-XXXXXX'], options);
  const directory = stdout.trim();
  checkDirectory(directory);
  try {
    for (const name of names) {
      const data = await readFile(join(sourceDirectory, name));
      let offset = 0;
      do {
        const copy = execute(hc, ['exec', '--on', machine, '-i', '--', 'sh', '-c',
          'umask 077 && cat >> "$1"', 'herdr-annotation', directory + '/' + name], options);
        const input = pipeline([data.subarray(offset, offset + chunkSize)], copy.child.stdin);
        const results = await Promise.allSettled([copy, input]);
        const failure = results.find(result => result.status === 'rejected');
        if (failure) throw failure.reason;
        offset += chunkSize;
      } while (offset < data.length);
    }
    return directory;
  } catch (error) {
    await removeRemoteFiles(hc, machine, directory).catch(() => {});
    throw error;
  }
}
