import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { connectDebugger } from './browser-connection.mjs';
import { placeWindowsPreview } from './windows-placement.mjs';

export async function openWindowsPreview(binary, url, appHome, hc, installOverlay) {
  const data = join(appHome, 'data', 'local-browser');
  const profile = join(data, 'webview2-profile');
  const [, , desktop] = JSON.parse(await readFile(join(data, 'windows-tools.json'), 'utf8'));
  // The helper is a GUI executable. Leave the startup show state alone so
  // WinForms can display its window when Herdr creates a hidden terminal.
  const child = spawn(binary, [url, profile, desktop, installOverlay ? 'annotations' : 'browse'], {stdio:['pipe', 'pipe', 'inherit']});
  const debuggerSession = connectDebugger(line => child.stdin.write(line + '\n'));
  const replies = createInterface({input:child.stdout, crlfDelay:Infinity});
  const stop = new AbortController();
  const closed = once(child, 'close').finally(() => {
    stop.abort();
    debuggerSession.disconnect();
  });
  const close = () => child.stdin.end();
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'];
  for (const signal of signals) process.on(signal, close);
  child.stdin.on('error', () => debuggerSession.disconnect());
  let startup, placement;
  try {
    const receive = async () => {
      for await (const line of replies) {
        const message = JSON.parse(line);
        if (message.ready) {
          startup = (async () => {
            if (installOverlay) await installOverlay(debuggerSession.api);
            await debuggerSession.api.send('Preview.navigate', {url});
            placement = placeWindowsPreview(debuggerSession.api, desktop, hc, appHome, stop.signal)
              .catch(error => { close(); return error; });
          })().catch(error => {
            close();
            return error;
          });
        } else debuggerSession.receive(message);
      }
    };
    const [[code]] = await Promise.all([closed, receive()]);
    const error = await startup || await placement;
    if (error && code === 0 && error.message !== 'Preview closed') throw error;
    return code ?? 1;
  } finally {
    stop.abort();
    replies.close();
    close();
    for (const signal of signals) process.off(signal, close);
  }
}
