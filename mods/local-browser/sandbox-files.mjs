import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const files = ['notes.json', 'preview.png'];
const options = { timeout: 30000, maxBuffer: 128 * 1024 };

function validateDirectory(directory) {
  if (!/^\/tmp\/herdr-annotation-[a-zA-Z0-9]{6}$/.test(directory)) {
    throw new Error('Invalid annotation directory.');
  }
}

export async function removeSandboxFiles(sbx, name, directory) {
  validateDirectory(directory);
  const paths = files.map(file => directory + '/' + file);
  await execute(sbx, ['exec', name, 'rm', '-f', ...paths], options);
  await execute(sbx, ['exec', name, 'rmdir', directory], options);
}

export async function stageSandboxFiles(sbx, name, sourceDirectory) {
  const directory = '/tmp/' + basename(sourceDirectory);
  validateDirectory(directory);
  await execute(sbx, ['exec', name, 'mkdir', '-m', '700', directory], options);
  try {
    for (const file of files) {
      // Write as the sandbox user. sbx cp preserves the host's numerical UID,
      // which can make a private file unreadable to the agent inside the VM.
      const copy = execute(sbx, [
        'exec', '-i', name, 'sh', '-c', 'umask 077 && cat > "$1"',
        'herdr-annotation', directory + '/' + file,
      ], options);
      const upload = pipeline(createReadStream(join(sourceDirectory, file)), copy.child.stdin);
      // Wait for both sides before removing a partially written batch.
      const results = await Promise.allSettled([copy, upload]);
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    }
    return directory;
  } catch (error) {
    await removeSandboxFiles(sbx, name, directory).catch(() => {});
    throw error;
  }
}
