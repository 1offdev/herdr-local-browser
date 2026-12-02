import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const csi = '\x1b[';

function color(minRed, maxRed, minGreen, maxGreen, minBlue, maxBlue) {
  return (randomInt(minRed, maxRed + 1) << 16) |
    (randomInt(minGreen, maxGreen + 1) << 8) | randomInt(minBlue, maxBlue + 1);
}

function marker(rgb) {
  return csi + '48;2;' + (rgb >> 16) + ';' + ((rgb >> 8) & 255) + ';' + (rgb & 255) + 'm ';
}

export async function placeWindowsPreview(cdp, desktop, hc, appHome, signal) {
  const terminal = process.env.HC_TERMINAL_ID;
  const holder = process.env.HERDR_BROWSER_ANCHOR_TERMINAL || terminal;
  const anchor = process.env.HERDR_BROWSER_ANCHOR_PANE;
  if (!terminal) throw new Error('Local Browser needs a Herdr terminal to locate its pane.');
  const env = {...process.env, HERDR_APP_HOME:appHome};
  const options = {encoding:'utf8', timeout:5000, windowsHide:true, env, signal};
  const json = async (program, args) => JSON.parse((await execute(program, args, options)).stdout);
  const scratch = await mkdtemp(join(tmpdir(), 'herdr-placement-'));
  const shot = join(scratch, 'pane.png');
  let key, colors, matched = false, lastShot = 0, failures = 0;
  process.stdout.write(csi + '?1049h' + csi + '?25lOpening Herdr Local Browser.');
  async function clear() {
    const positioned = key !== undefined || matched;
    key = undefined;
    matched = false;
    if (positioned) await cdp.send('Preview.hide');
  }
  try {
    while (!signal.aborted) {
      try {
        const geometry = await cdp.send('Preview.geometry');
        if (!geometry) {
          await clear();
        } else {
          const [status, world, view, size] = await Promise.all([
            json(desktop, ['status']),
            json(desktop, ['ls']),
            readFile(join(appHome, 'view.json'), 'utf8').then(JSON.parse),
            json(hc, ['get', terminal, '--json']),
          ]);
          const space = world.spaces.find(item => item.active && item.id === status.space);
          const tab = space?.tabs.find(item => item.active && item.id === status.tab);
          const pane = tab?.terminals.find(item => item.terminal === holder && (!anchor || item.pane === anchor));
          const zoom = view.tabs?.[status.tab]?.zoomed;
          if (!pane || status.overlays?.length || (zoom && zoom !== pane.pane)) {
            await clear();
          } else {
            const {rows, cols} = size;
            if (rows < 4 || cols < 5 || !rows || !cols) {
              await clear();
            } else {
              const next = JSON.stringify([geometry, status.layout, status.tab, zoom, status.zoom,
                status.font_size, rows, cols, tab.terminals.map(item => item.pane)]);
              if (key !== next) {
                await clear();
                key = next;
                failures = 0;
                colors = [color(43, 65, 50, 75, 70, 110), color(76, 101, 48, 74, 42, 60)];
                const [a, b] = colors.map(marker);
                process.stdout.write(csi + 'H' + csi + '2J' + a + b + csi + '0m' +
                  csi + '2;1HLocal Browser' + csi + rows + ';' + (cols - 1) + 'H' + b + a + csi + '0m' + csi + 'H');
              } else if (Date.now() - lastShot > (matched || failures >= 5 ? 900 : 250)) {
                try {
                  await execute(desktop, ['shot', shot], options);
                  matched = await cdp.send('Preview.measure', {...geometry, path:shot, first:colors[0], second:colors[1]});
                } finally {
                  await rm(shot, {force:true}).catch(() => {});
                }
                lastShot = Date.now();
                if (matched) failures = 0;
                else if (++failures === 5) process.stdout.write(csi + '3;1HPreview placement is waiting for the Herdr pane.');
              }
            }
          }
        }
      } catch (error) {
        if (signal.aborted || error.message === 'Preview closed') return;
        await clear();
      }
      await delay(300, undefined, {signal}).catch(() => {});
    }
  } finally {
    process.stdout.write(csi + '0m' + csi + '?25h' + csi + '?1049l');
    await rm(scratch, {recursive:true, force:true}).catch(() => {});
  }
}
