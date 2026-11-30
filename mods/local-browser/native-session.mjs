import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

export async function openNativePreview(binary, url, appHome, onAnnotation) {
  const args = [url];
  if (onAnnotation) args.push(fileURLToPath(new URL('./annotate.js', import.meta.url)));
  const child = spawn(binary, args, {
    env: {...process.env, ...(appHome && {HERDR_APP_HOME:appHome})},
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const close = () => child.stdin.end();
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  for (const signal of signals) process.on(signal, close);
  // Closing the preview while a batch is in flight can close its reply channel.
  child.stdin.on('error', error => {
    if (!['EPIPE', 'ERR_STREAM_DESTROYED'].includes(error.code)) console.error(error.message);
  });
  const replies = createInterface({input: child.stdout, crlfDelay: Infinity});
  async function handleMessages() {
    for await (const line of replies) {
      const record = JSON.parse(line);
      if (record.type !== 'annotation') continue;
      const result = {type:'result', id:record.id, ok:false};
      try {
        if (!onAnnotation || typeof record.screenshot !== 'string' || !record.screenshot.startsWith('iVBORw0KGgo')) {
          throw new Error('The preview could not capture the annotated page.');
        }
        await onAnnotation(record.payload, record.screenshot);
        result.ok = true;
        result.message = 'Sent to the originating agent.';
      } catch (error) {
        result.message = error.message;
      }
      if (child.stdin.writable) child.stdin.write(JSON.stringify(result) + '\n');
    }
  }
  try {
    const [[code, signal]] = await Promise.all([once(child, 'close'), handleMessages()]);
    return code ?? (signal ? 1 : 0);
  } finally {
    replies.close();
    close();
    for (const signal of signals) process.off(signal, close);
  }
}
