import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, delimiter, join, posix, win32 } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { openNativePreview } from './native-session.mjs';
import { openWindowsPreview } from './windows-session.mjs';
import { findTarget, openDebugger } from './browser-connection.mjs';
import { resolvePreviewSource } from './sandbox-source.mjs';
import { hostPreviewUrl } from './sandbox-ports.mjs';
import { stageSandboxFiles, removeSandboxFiles } from './sandbox-files.mjs';
import { stageRemoteFiles, removeRemoteFiles } from './remote-files.mjs';
import { openDockerSandboxForward, openRemoteForward, openSshForward } from './remote-forward.mjs';
import { sshForTerminal } from './ssh-source.mjs';

const execute = promisify(execFile);
const [browser, hc, terminal, url, sbx = 'sbx', appHome, toolDirs] = process.argv.slice(2);
if (toolDirs) process.env.PATH = toolDirs + delimiter + (process.env.PATH ?? '');
// Herdr qualifies terminal addresses with their machine name in a remote space.
const address = /^(?:([a-z0-9][a-z0-9._-]{0,31})\/)?t[0-9a-z]+$/.exec(terminal);
const machine = address?.[1];
const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

function isLocalPage(input) {
  try {
    const location = new URL(input);
    return ['http:', 'https:'].includes(location.protocol) && allowedHosts.has(location.hostname) &&
      !location.username && !location.password;
  } catch { return false; }
}

async function sourceTerminal() {
  const { stdout } = await execute(hc, ['get', terminal, '--json'], {timeout: machine ? 15000 : 5000});
  const t = JSON.parse(stdout);
  if (t.address !== terminal || t.state !== 'live') throw new Error('The source terminal has closed.');
  return t;
}

function sourceAgent(t) {
  if (!t.reported || !t.status?.app || !t.foreground?.pid) return null;
  // A shell may outlive the agent that first printed this link.
  const name = win32.basename(t.foreground.name ?? '').replace(/^-|\.exe$/gi, '').toLowerCase();
  if (!name || /^(?:ba|da|z|k|fi|tc|c)?sh$|^(nu|pwsh|xonsh|powershell|cmd)$/.test(name)) return null;
  return { app:t.status.app, state:t.status.state, pid:t.foreground.pid, created:t.created_ms, identity:t.identity };
}

async function getRecipient(original) {
  const record = await sourceTerminal();
  const current = sourceAgent(record);
  if (!current || current.created !== original.created || current.pid !== original.pid || current.app !== original.app || current.identity !== original.identity) {
    throw new Error('The originating agent has changed or closed. Open the preview again from the agent.');
  }
  if (!['done', 'idle', 'working'].includes(current.state)) throw new Error('The agent is waiting for input. Resolve its prompt, then send again.');
  if (!machine) {
    const source = await resolvePreviewSource(record, sbx, url);
    if (!source.canAnnotate || source.sandbox !== original.sandbox || source.recipientSandbox !== original.recipientSandbox) {
      throw new Error('The sandbox associated with the originating terminal changed. Reopen the preview.');
    }
  }
  return current;
}

async function deliver(payload, screenshot, original) {
  // The terminal receives only a fixed-form reference with a portable safe path.
  // Page text and user notes never become shell input, even on an agent exit race.
  const windows = process.platform === 'win32';
  const directory = await mkdtemp(windows ? join(tmpdir(), 'herdr-annotation-') : '/tmp/herdr-annotation-');
  let guestDirectory;
  try {
    const notes = join(directory, 'notes.json');
    const image = join(directory, 'preview.png');
    await writeFile(notes, JSON.stringify(payload, null, 2), {mode:0o600});
    await writeFile(image, Buffer.from(screenshot, 'base64'), {mode:0o600});
    if (machine) guestDirectory = await stageRemoteFiles(hc, machine, directory);
    else if (original.recipientSandbox) guestDirectory = await stageSandboxFiles(sbx, original.recipientSandbox, directory);
    const agentPath = name => {
      if (guestDirectory) return posix.join(guestDirectory, name);
      if (!windows) return join(directory, name);
      // Quote paths with spaces, and avoid cmd.exe variable expansion if the
      // agent exits just before Herdr delivers the prompt to its terminal.
      if (/[%!"\x00-\x1f]/.test(directory)) throw new Error('Use a Windows TEMP folder without quotes, percent signs, or exclamation marks.');
      return '"' + join(directory, name).replace(/\\/g, '/') + '"';
    };
    const current = await getRecipient(original);
    const message = '# Herdr preview request. Read ' + agentPath('notes.json') + ' for the user annotations and inspect ' + agentPath('preview.png') + ' for the numbered selections. Apply the requested changes to the running app.';
    const args = ['send', terminal, message, '--json'];
    // Herdr accepts --if for idle and working only. Its normal blocked-dialog
    // protection also applies to done agents.
    if (current.state !== 'done') args.push('--if', current.state);
    await execute(hc, args);
  } catch (err) {
    if (guestDirectory) {
      const cleanup = machine ? removeRemoteFiles(hc, machine, guestDirectory) : removeSandboxFiles(sbx, original.recipientSandbox, guestDirectory);
      await cleanup.catch(() => {});
    }
    await rm(directory, {recursive:true, force:true});
    throw new Error(err.message.includes('hc send') ? 'Herdr could not submit to the originating agent. Check its status, then retry.' : err.message);
  }
  // Only the recipient needs to retain the completed batch. A cleanup failure
  // after submission must not retract its files or invite a duplicate send.
  if (guestDirectory) await rm(directory, {recursive:true, force:true}).catch(() => {
    console.warn('Sent the annotations. Could not remove their local staging directory: ' + directory);
  });
}

function validateBatch(data, location, original) {
  if (!original || !isLocalPage(location) || data?.url !== location ||
      !Array.isArray(data.annotations) || !data.annotations.length || data.annotations.length > 20 ||
      data.annotations.some(a => typeof a?.note !== 'string' || !a.note.trim() || a.note.length > 2000)) {
    throw new Error('Reopen the preview from the agent and select the element again.');
  }
  if (original.sandbox || machine) {
    const page = new URL(location);
    if (page.origin !== new URL(original.previewUrl).origin) throw new Error('Open the link from the originating agent to annotate this service.');
    const guest = new URL(original.guestUrl);
    guest.pathname = page.pathname;
    guest.search = page.search;
    guest.hash = page.hash;
    if (machine) data.remoteUrl = guest.href;
    else data.sandboxUrl = guest.href;
  }
}

async function installOverlay(cdp, original, nativeToolbar = false) {
  const world = 'herdr-preview-' + randomUUID();
  const contexts = new Map();
  let mainFrame, annotationContext;
  let sending = false;
  const source = await readFile(new URL('./annotate.js', import.meta.url), 'utf8');
  const injection = nativeToolbar
    ? 'globalThis.herdrAnnotationState = active => herdrAnnotationToolbar(active ? "on" : "off");\n' + source
    : source;
  const evaluate = async (contextId, expression) => {
    const answer = await cdp.send('Runtime.evaluate', {contextId, expression, returnByValue:true, awaitPromise:true});
    if (answer.exceptionDetails) throw new Error('The preview changed during the request.');
    return answer.result.value;
  };
  async function handoff(event) {
    const {executionContextId: id, payload} = event;
    if (sending || contexts.get(id) !== mainFrame || !mainFrame) return;
    sending = true;
    try {
      if (payload.length > 256 * 1024) throw new Error('Too many notes for one send. Send a smaller batch.');
      const data = JSON.parse(payload);
      const location = await evaluate(id, 'window === top && location.href');
      validateBatch(data, location, original);
      await getRecipient(original);
      await evaluate(id, 'globalThis.herdrAnnotationCapture(true)');
      const shot = await cdp.send('Page.captureScreenshot', {format:'png', fromSurface:true, captureBeyondViewport:false});
      if (await evaluate(id, 'location.href') !== location) throw new Error('The page changed during capture. Select it again.');
      await evaluate(id, 'globalThis.herdrAnnotationCapture(false)');
      await deliver(data, shot.data, original);
      await evaluate(id, 'globalThis.herdrAnnotationResult(true, "Sent to the originating agent.")');
    } catch (error) {
      const message = error.message || 'Could not send the annotation.';
      await evaluate(id, 'globalThis.herdrAnnotationResult(false,' + JSON.stringify(message) + ')').catch(() => {});
    } finally { sending = false; }
  }
  cdp.event = (method, params) => {
    if (method === 'Page.frameNavigated' && !params.frame.parentId) {
      mainFrame = params.frame.id;
      annotationContext = undefined;
    }
    if (method === 'Runtime.executionContextCreated' && params.context.name === world) {
      contexts.set(params.context.id, params.context.auxData?.frameId);
    }
    if (method === 'Runtime.executionContextDestroyed') {
      contexts.delete(params.executionContextId);
      if (annotationContext === params.executionContextId) annotationContext = undefined;
    }
    if (method === 'Runtime.executionContextsCleared') {
      contexts.clear();
      annotationContext = undefined;
    }
    if (nativeToolbar && method === 'Runtime.bindingCalled' && params.name === 'herdrAnnotationToolbar' &&
        mainFrame && contexts.get(params.executionContextId) === mainFrame) {
      annotationContext = params.executionContextId;
      void cdp.send('Preview.annotation', {active:params.payload === 'on'}).catch(() => {});
    }
    if (nativeToolbar && method === 'Preview.toggleAnnotation' && annotationContext !== undefined) {
      void evaluate(annotationContext, 'globalThis.herdrAnnotationToggle?.()').catch(() => {});
    }
    if (method === 'Runtime.bindingCalled' && params.name === 'herdrAnnotationSend') void handoff(params);
  };
  await cdp.send('Page.enable');
  mainFrame = (await cdp.send('Page.getFrameTree')).frameTree.frame.id;
  await cdp.send('Runtime.enable');
  await cdp.send('Runtime.addBinding', {name:'herdrAnnotationSend', executionContextName:world});
  if (nativeToolbar) await cdp.send('Runtime.addBinding', {name:'herdrAnnotationToolbar', executionContextName:world});
  // Browser refreshes create a new isolated world. The reviewed app cannot call
  // the binding from its JavaScript. Subframes and external navigation get no UI.
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {source:injection, worldName:world, runImmediately:true});
}

async function showBrowser(previewUrl, original) {
  if (process.platform === 'win32') {
    process.exitCode = await openWindowsPreview(browser, previewUrl, appHome, hc,
      original && (cdp => installOverlay(cdp, original, true)));
    return;
  }
  if (basename(browser) === 'herdr-webview') {
    const onAnnotation = original && (async (payload, screenshot) => {
      // WebKit checks the current top-level URL in its isolated world before sending.
      validateBatch(payload, payload?.url, original);
      await getRecipient(original);
      await deliver(payload, screenshot, original);
    });
    process.exitCode = await openNativePreview(browser, previewUrl, appHome, onAnnotation);
    return;
  }
  const tty = execFileSync('tty', {stdio:['inherit','pipe','ignore'], encoding:'utf8'}).trim();
  const start = Date.now();
  const child = spawn(browser, ['open', '--no-merge', previewUrl], {stdio:'inherit', env:{...process.env, TERMINAL_BROWSER_NO_TELEMETRY:'1'}});
  const stop = new AbortController();
  const signalChild = () => child.kill('SIGTERM');
  for (const s of ['SIGHUP','SIGINT','SIGTERM']) process.on(s, signalChild);
  const closed = new Promise((resolve,reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  }).finally(() => stop.abort());
  let failure;
  const connect = async () => {
    if (!original) return;
    try {
      const target = await findTarget(tty, start, stop.signal);
      const cdp = await openDebugger(target, stop.signal);
      await installOverlay(cdp, original);
    } catch (err) {
      if (!stop.signal.aborted) { failure = err; signalChild(); }
    }
  };
  const [code] = await Promise.all([closed, connect()]);
  for (const s of ['SIGHUP','SIGINT','SIGTERM']) process.off(s, signalChild);
  if (failure) throw failure;
  process.exitCode = code;
}

async function main() {
  if (typeof WebSocket !== 'function') throw new Error('Install Node.js 22 or newer to run Local Browser.');
  if (!address) throw new Error('Expected a Herdr terminal address.');
  const record = await sourceTerminal();
  const program = win32.basename(record.foreground?.name || record.foreground?.argv?.[0] || record.argv?.[0] || '').replace(/\.exe$/i, '').toLowerCase();
  if (machine && (program === 'ssh' || program === 'sbx' || record.labels?.['local-browser.sbx'])) {
    throw new Error('This terminal on ' + machine + ' is connected to another environment. Open the link from a Herdr space for the machine running the service.');
  }
  // A remote PID belongs to the other machine. Only inspect host process trees
  // and the host's Docker Sandboxes inventory for a local terminal.
  const {sandbox, recipientSandbox, canAnnotate, guestUrl} = machine
    ? {sandbox:null, recipientSandbox:null, canAnnotate:true, guestUrl:url}
    : await resolvePreviewSource(record, sbx, url);
  const local = new URL(guestUrl);
  if (local.hostname === '0.0.0.0') local.hostname = '127.0.0.1';
  if (local.hostname === '[::]') local.hostname = '[::1]';
  if (!isLocalPage(local.href) || local.port === '0') throw new Error('Expected a loopback HTTP(S) link for a service on the originating machine.');
  const ssh = !machine && !sandbox && sshForTerminal(record);
  let forward;
  try {
    let previewUrl = local.href;
    if (machine || ssh) {
      forward = machine ? await openRemoteForward(hc, machine, previewUrl, sbx) : await openSshForward(ssh.target, ssh.options, previewUrl);
      previewUrl = forward.url;
      console.log('Opening ' + (machine || ssh.target) + ' through ' + new URL(previewUrl).origin);
    } else if (sandbox) {
      if (process.platform === 'win32') forward = await openDockerSandboxForward(sbx, sandbox, guestUrl);
      previewUrl = forward?.url ?? await hostPreviewUrl(sbx, sandbox, guestUrl);
      console.log('Opening sandbox ' + sandbox + ' through ' + new URL(previewUrl).origin);
    }
    // A plain interactive SSH client has no Herdr agent identity on the far end.
    const original = canAnnotate && !ssh ? sourceAgent(record) : null;
    if (original) Object.assign(original, {sandbox, recipientSandbox, previewUrl, guestUrl});
    await showBrowser(previewUrl, original);
  } finally {
    if (forward) await forward.close();
  }
}

main().catch(error => { console.error('Local Browser: ' + error.message); process.exitCode = 1; });
