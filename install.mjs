#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const mod = "local-browser";
const packageDir = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(packageDir, "mods", mod);
const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
const appHome = path.resolve(process.env.HERDR_APP_HOME || path.join(configRoot, "herdr-app"));
const destination = path.join(appHome, "mods", mod);
const generated = new Set(["herdr.d.ts", "gpui-kit.d.ts", "jsconfig.json"]);
const nativeBrowser = "native/herdr-webview";
const windowsSources = ["native/Browser.cs", "native/PanePlacement.cs", "native/PreviewToolbar.cs"];
const webviewSdk = "1.0.3537.50";
const webviewSdkHash = "5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa";
const requiredFiles = ["mod.json", "link.js", "preview.mjs", "browser-connection.mjs", "annotate.js",
  "native-session.mjs", "windows-session.mjs", "windows-placement.mjs", "sandbox-source.mjs", "sandbox-ports.mjs", "sandbox-files.mjs",
  "remote-forward.mjs", "remote-files.mjs", "remote-split.mjs", "ssh-source.mjs"];
// These pre-release ZIPs could be installed manually without a receipt.
// Each digest covers the sorted [relative path, SHA-256] pairs for a whole mod.
const manualReleases = new Set([
  "c7dbff19d63bcf6bb8d20aca19c7118f6936c8bf0298e5e4b06afba52fc3984f", // original link handler
  "bb3ec5aa54054134329f40ea2c3535eb97d59e02c0dbb651ed81135743f204ee", // first annotation release
  "a83987f1052d6fdcc41cfb3b4ff9d3aa01f98b594f285af6a4691f252f61a168", // remote split release
]);
const receiptName = ".installed-files.json";
const windowsPrograms = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs");
const toolFolders = process.platform === "win32"
  ? [path.join(windowsPrograms, "herdr-app"), path.join(windowsPrograms, "herdr-core"), path.join(os.homedir(), ".cargo", "bin"),
    path.join(path.dirname(windowsPrograms), "DockerSandboxes", "bin")]
  : [path.join(os.homedir(), ".local/bin"), path.join(os.homedir(), ".docker/bin"), "/opt/homebrew/bin", "/usr/local/bin"];
const env = { ...process.env, HERDR_APP_HOME: appHome,
  PATH: [process.env.PATH, ...toolFolders].filter(Boolean).join(path.delimiter) };

function cli(name, args) {
  try {
    return execFileSync(name, args, { encoding: "utf8", env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (e.code === "ENOENT") throw new Error(`Install ${name} and make it available on PATH.`);
    throw new Error(`${name} ${args[0]} failed. ${e.stderr?.trim() || e.stdout?.trim() || e.message}`);
  }
}

function files(folder, parent = "") {
  const hashes = Object.create(null);
  for (const entry of fs.readdirSync(path.join(folder, parent), { withFileTypes: true })) {
    if (entry.name === ".DS_Store" || (!parent && (generated.has(entry.name) || entry.name === receiptName))) continue;
    const name = parent ? parent + "/" + entry.name : entry.name;
    if (entry.isDirectory()) {
      Object.assign(hashes, files(folder, name));
    } else if (entry.isFile()) {
      hashes[name] = createHash("sha256").update(fs.readFileSync(path.join(folder, name))).digest("hex");
    } else {
      throw new Error(`Unexpected entry in the mod folder: ${name}`);
    }
  }
  return hashes;
}

function equal(a, b) {
  return b && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(name => a[name] === b[name]);
}

function serializeReceipt(hashes) {
  return JSON.stringify(hashes, null, 2) + "\n";
}

// Finder users can move the mod out of the ZIP before running setup. Compare
// its contents against the manifest that stayed beside this installer.
function verifyMovedMod() {
  const manifest = path.join(packageDir, "mod-files.json");
  if (!fs.existsSync(manifest)) throw new Error("Restore mods/local-browser beside install.mjs, or extract a fresh release ZIP.");
  if (!fs.lstatSync(destination, {throwIfNoEntry:false})?.isDirectory()) throw new Error(`Expected the extracted mod folder at ${destination}.`);
  const expected = JSON.parse(fs.readFileSync(manifest, "utf8"));
  if (!equal(files(destination), expected)) throw new Error(`The mod at ${destination} differs from this release. Move it aside and extract a fresh ZIP before installing.`);
  return expected;
}

function writeIfChanged(filename, value) {
  if (fs.existsSync(filename) && fs.readFileSync(filename, "utf8") === value) return;
  const stage = fs.mkdtempSync(path.join(appHome, ".local-browser-data-"));
  try {
    const updated = path.join(stage, "data");
    fs.writeFileSync(updated, value, { mode: 0o600 });
    fs.renameSync(updated, filename);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

async function moveDirectory(from, to) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(from, to); return; }
    catch (error) {
      // Windows may temporarily hold an open handle while scanning new files.
      if (process.platform !== "win32" || attempt === 6 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await wait(50 * (attempt + 1));
    }
  }
}

function backupPath(prefix) {
  const backups = path.join(appHome, "data", "local-browser-backups");
  fs.mkdirSync(backups, { recursive: true });
  return path.join(fs.mkdtempSync(path.join(backups, prefix)), mod);
}

async function installFiles() {
  const wanted = files(source);
  if (fs.existsSync(destination)) {
    if (!fs.lstatSync(destination).isDirectory()) throw new Error(`Move the existing entry at ${destination} before installing.`);
    const installed = files(destination);
    const receipt = path.join(destination, receiptName);
    if (equal(installed, wanted)) {
      // A user may have overlaid the entire new release on a receipted install.
      // When its contents match the package exactly, record the current payload.
      writeIfChanged(receipt, serializeReceipt(wanted));
      return;
    }
    const pairs = Object.keys(installed).sort().map(name => [name, installed[name]]);
    const known = fs.existsSync(receipt)
      ? equal(installed, JSON.parse(fs.readFileSync(receipt, "utf8")))
      : manualReleases.has(createHash("sha256").update(JSON.stringify(pairs)).digest("hex"));
    if (!known) throw new Error(`The mod at ${destination} contains different files. Move it aside before installing.`);
  }
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const stage = fs.mkdtempSync(path.join(appHome, ".local-browser-stage-"));
  let backup;
  try {
    for (const name of Object.keys(wanted)) {
      const target = path.join(stage, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(path.join(source, name), target);
    }
    if (process.platform === "darwin") fs.chmodSync(path.join(stage, nativeBrowser), 0o755);
    fs.writeFileSync(path.join(stage, receiptName), serializeReceipt(wanted));
    if (fs.existsSync(destination)) {
      for (const name of generated) {
        const file = path.join(destination, name);
        if (fs.existsSync(file)) fs.cpSync(file, path.join(stage, name), { verbatimSymlinks: true });
      }
      backup = backupPath("update-");
      await moveDirectory(destination, backup);
    }
    try {
      await moveDirectory(stage, destination);
    } catch (error) {
      if (backup && !fs.existsSync(destination)) await moveDirectory(backup, destination);
      throw error;
    }
    if (backup) console.log(`Previous version saved in ${backup}`);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function findExecutable(name) {
  if (process.platform === "win32") name += ".exe";
  for (const dir of env.PATH.split(path.delimiter)) {
    const folder = process.platform === "win32" ? dir.replace(/^"(.*)"$/, "$1") : dir;
    if (!path.isAbsolute(folder)) continue;
    try {
      const candidate = path.join(folder, name);
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch { /* Try the next directory. */ }
  }
}

function recordToolPaths(names) {
  const bins = [process.execPath, ...names.map(findExecutable).filter(Boolean)];
  const paths = [...new Set(bins.map(binary => path.dirname(binary)))];
  const folder = path.join(appHome, "data", mod);
  fs.mkdirSync(folder, { recursive: true });
  writeIfChanged(path.join(folder, "tool-path"), paths.join(path.delimiter) + "\n");
}

async function prepareWindowsBrowser(modFolder) {
  const arch = process.arch;
  if (!["x64", "arm64", "ia32"].includes(arch)) throw new Error("Unsupported Windows architecture: " + arch);
  const sourceFiles = windowsSources.map(file => path.join(modFolder, file));
  const hash = createHash("sha256").update(webviewSdk).update("winexe");
  for (const file of sourceFiles) hash.update(fs.readFileSync(file));
  const revision = hash.digest("hex").slice(0, 16);
  const data = path.join(appHome, "data", mod);
  const build = path.join(data, `webview2-${arch}-${revision}`);
  const binary = path.join(build, "herdr-webview.exe");
  if (!fs.existsSync(binary)) {
    fs.mkdirSync(data, {recursive:true});
    const stage = fs.mkdtempSync(path.join(data, ".webview2-"));
    try {
      const id = "microsoft.web.webview2";
      const url = `https://api.nuget.org/v3-flatcontainer/${id}/${webviewSdk}/${id}.${webviewSdk}.nupkg`;
      console.log("Downloading Microsoft’s WebView2 SDK for the Windows helper.");
      const response = await fetch(url, {signal:AbortSignal.timeout(120000)}).catch(error => {
        throw new Error("Could not download the WebView2 SDK from NuGet. " + (error.cause?.message || error.message));
      });
      if (!response.ok) throw new Error("WebView2 SDK download failed with HTTP " + response.status);
      const sdk = Buffer.from(await response.arrayBuffer());
      if (createHash("sha256").update(sdk).digest("hex") !== webviewSdkHash) throw new Error("WebView2 SDK checksum did not match.");
      const archive = path.join(stage, "sdk.nupkg");
      fs.writeFileSync(archive, sdk);
      const platform = arch === "ia32" ? "x86" : arch;
      const libraries = ["lib/net462/Microsoft.Web.WebView2.Core.dll", "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
        `runtimes/win-${platform}/native/WebView2Loader.dll`];
      const system = process.env.SystemRoot || "C:/Windows";
      cli(path.join(system, "System32", "tar.exe"), ["-xf", archive, "-C", stage, ...libraries]);
      const output = path.join(stage, "output");
      fs.mkdirSync(output);
      for (const library of libraries) fs.copyFileSync(path.join(stage, library), path.join(output, path.basename(library)));
      const compiler = path.join(system, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe");
      cli(compiler, ["/nologo", "/target:winexe", "/optimize+", "/platform:" + (arch === "arm64" ? "anycpu" : platform),
        "/out:" + path.join(output, "herdr-webview.exe"), "/r:System.Windows.Forms.dll", "/r:System.Drawing.dll",
        "/r:System.Web.Extensions.dll", ...libraries.slice(0, 2).map(file => "/r:" + path.join(stage, file)), ...sourceFiles]);
      cli(path.join(output, "herdr-webview.exe"), ["--check"]);
      try { await moveDirectory(output, build); }
      catch (error) { if (!fs.existsSync(binary)) throw error; }
    } finally {
      fs.rmSync(stage, {recursive:true, force:true});
    }
  }
  cli(binary, ["--check"]);
  return binary;
}

function replaceLayout(file, original, target) {
  // A file edit preserves the layout's saved divider positions and theme.
  const stage = fs.mkdtempSync(path.join(path.dirname(file), ".local-browser-layout-"));
  try {
    const updated = path.join(stage, "layout");
    fs.writeFileSync(updated, JSON.stringify(target, null, 2) + "\n", { mode: fs.statSync(file).mode });
    if (fs.readFileSync(file, "utf8") !== original) throw new Error(`Layout was edited during setup. Rerun the command for ${file}.`);
    fs.renameSync(updated, file);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function layoutsWithHandler() {
  const folder = path.join(appHome, "layouts");
  if (!fs.existsSync(folder)) return [];
  const files = new Set();
  const layouts = [];
  for (const entry of fs.readdirSync(folder, {withFileTypes:true})) {
    if (!entry.name.endsWith(".json") || (!entry.isFile() && !entry.isSymbolicLink())) continue;
    const candidate = path.join(folder, entry.name);
    if (!fs.statSync(candidate, {throwIfNoEntry:false})?.isFile()) continue;
    const file = fs.realpathSync(candidate);
    if (files.has(file)) continue;
    files.add(file);
    const original = fs.readFileSync(file, "utf8");
    let target;
    try { target = JSON.parse(original); }
    catch {
      if (original.includes(mod)) throw new Error(`Fix the invalid JSON in ${file}, then rerun uninstall.`);
      continue;
    }
    if (!Array.isArray(target?.link_handlers) || !target.link_handlers.includes(mod)) continue;
    target.link_handlers = target.link_handlers.filter(name => name !== mod);
    layouts.push({file, original, target});
  }
  return layouts;
}

async function uninstall() {
  const installed = fs.lstatSync(destination, {throwIfNoEntry:false});
  if (installed && !installed.isDirectory() && !installed.isSymbolicLink()) {
    throw new Error(`Expected a mod directory or link at ${destination}.`);
  }
  const layouts = layoutsWithHandler();
  for (const {file, original, target} of layouts) replaceLayout(file, original, target);
  if (installed) {
    const backup = backupPath("uninstalled-");
    await moveDirectory(destination, backup);
    console.log(`Previous mod saved in ${backup}`);
  }
  if (installed || layouts.length) {
    console.log(`Uninstalled ${mod}. Removed its link handler from ${layouts.length} layout(s).`);
  } else console.log(`${mod} is already uninstalled.`);
}

async function install() {
  if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Install Node.js 22 or later.");
  if (!["darwin", "linux", "win32"].includes(process.platform)) throw new Error("This mod requires macOS, Linux, or Windows.");
  const windows = process.platform === "win32";
  const hc = windows ? findExecutable("hc") || findExecutable("herdr-core") : "hc";
  const desktop = windows ? findExecutable("herdr-app") : "herdr-app";
  if (!hc || !desktop) throw new Error("Install native Herdr Desktop and Herdr Core, or add their executable folders to PATH.");
  if (process.platform === "linux") cli("terminal-browser", ["--version"]);
  cli(hc, ["--version"]);
  // Finder users sometimes move the packaged mod into Herdr before running setup.
  const modFolder = fs.existsSync(source) ? source : destination;
  const moved = modFolder === source ? null : verifyMovedMod();
  const platformFiles = windows ? windowsSources : process.platform === "darwin" ? [nativeBrowser] : [];
  for (const name of [...requiredFiles, ...platformFiles]) {
    if (!fs.statSync(path.join(modFolder, name), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing ${name} in ${modFolder}. Extract a fresh copy of the ZIP and run node install.mjs from that copy.`);
    }
  }
  cli(desktop, ["check", modFolder]);
  const active = () => JSON.parse(cli(desktop, ["status"])).layout;
  let layoutName = active();
  const activeFile = () => path.join(appHome, "layouts", layoutName + ".json");
  // The inventory identifies bundled layouts across Herdr versions.
  const shipped = JSON.parse(fs.readFileSync(path.join(appHome, "installed.json"), "utf8"));
  JSON.parse(fs.readFileSync(activeFile(), "utf8"));
  const browser = windows ? await prepareWindowsBrowser(modFolder) : null;
  if (windows && active() !== layoutName) throw new Error("The active layout changed. Run the installer again in the desired layout.");
  if (moved) writeIfChanged(path.join(destination, receiptName), serializeReceipt(moved));
  else await installFiles();
  if (process.platform === "darwin") fs.chmodSync(path.join(destination, nativeBrowser), 0o755);
  recordToolPaths(["node", "hc", "herdr-app", "sbx", "ssh",
    ...(windows ? ["herdr-core"] : process.platform === "linux" ? ["terminal-browser"] : [])]);
  if (windows) {
    const tools = [process.execPath, hc, desktop, browser, findExecutable("sbx") ?? null];
    writeIfChanged(path.join(appHome, "data", mod, "windows-tools.json"), JSON.stringify(tools) + "\n");
  }
  if (shipped["layout:" + layoutName] || ["main", "terminals", "win98"].includes(layoutName)) {
    cli(desktop, ["do", "layout.clone", JSON.stringify({ name: layoutName })]);
    layoutName = active();
    if (shipped["layout:" + layoutName]) throw new Error("Herdr did not switch to a personal layout.");
  }
  const layoutFile = fs.realpathSync(activeFile());
  const original = fs.readFileSync(layoutFile, "utf8");
  const target = JSON.parse(original);
  if (target.link_handlers?.[0] !== mod) {
    target.link_handlers = [mod, ...(target.link_handlers ?? []).filter(name => name !== mod)];
    if (active() !== layoutName) throw new Error("The active layout changed. Run the installer again in the desired layout.");
    replaceLayout(layoutFile, original, target);
  }
  console.log(`Installed ${mod} in the ${layoutName} layout. Open a local HTTP(S) link with Cmd-click (macOS) or Ctrl-click (Linux and Windows).`);
}

try {
  const args = process.argv.slice(2);
  if (!args.length) await install();
  else if (args.length === 1 && args[0] === "--uninstall") await uninstall();
  else if (args.length === 1 && args[0] === "--print-file-manifest") process.stdout.write(serializeReceipt(files(source)));
  else if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log("Open Herdr Desktop in the desired layout, then run herdr-local-browser with no arguments to install or upgrade.");
    console.log("Run herdr-local-browser --uninstall to remove it from all layouts.");
  } else throw new Error("Unknown installer argument. Use --help for usage.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
