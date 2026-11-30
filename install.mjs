#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mod = "local-browser";
const packageDir = path.dirname(fileURLToPath(import.meta.url));
const source = path.join(packageDir, "mods", mod);
const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
const appHome = path.resolve(process.env.HERDR_APP_HOME || path.join(configRoot, "herdr-app"));
const destination = path.join(appHome, "mods", mod);
const generated = new Set(["herdr.d.ts", "gpui-kit.d.ts", "jsconfig.json"]);
const nativeBrowser = "native/herdr-webview";
const requiredFiles = ["mod.json", "link.js", "preview.mjs", "browser-connection.mjs", "annotate.js",
  "native-session.mjs", "sandbox-source.mjs", "sandbox-ports.mjs", "sandbox-files.mjs",
  "remote-forward.mjs", "remote-files.mjs", "remote-split.mjs", "ssh-source.mjs"];
// These pre-release ZIPs could be installed manually without a receipt.
// Each digest covers the sorted [relative path, SHA-256] pairs for a whole mod.
const manualReleases = new Set([
  "c7dbff19d63bcf6bb8d20aca19c7118f6936c8bf0298e5e4b06afba52fc3984f", // original link handler
  "bb3ec5aa54054134329f40ea2c3535eb97d59e02c0dbb651ed81135743f204ee", // first annotation release
  "a83987f1052d6fdcc41cfb3b4ff9d3aa01f98b594f285af6a4691f252f61a168", // remote split release
]);
const receiptName = ".installed-files.json";
const env = { ...process.env, HERDR_APP_HOME: appHome,
  PATH: [process.env.PATH, path.join(os.homedir(), ".local/bin"), path.join(os.homedir(), ".docker/bin"), "/opt/homebrew/bin", "/usr/local/bin"].filter(Boolean).join(path.delimiter) };

function cli(name, args) {
  try {
    return execFileSync(name, args, { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (e.code === "ENOENT") throw new Error(`Install ${name} and make it available on PATH.`);
    throw new Error(`${name} ${args[0]} failed. ${(e.stderr || e.stdout || e.message).toString().trim()}`);
  }
}

function files(folder, parent = "") {
  const hashes = Object.create(null);
  for (const entry of fs.readdirSync(path.join(folder, parent), { withFileTypes: true })) {
    if (entry.name === ".DS_Store" || (!parent && (generated.has(entry.name) || entry.name === receiptName))) continue;
    const name = path.join(parent, entry.name);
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

function installFiles() {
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
      const backups = path.join(appHome, "data", "local-browser-backups");
      fs.mkdirSync(backups, { recursive: true });
      backup = path.join(fs.mkdtempSync(path.join(backups, "update-")), mod);
      fs.renameSync(destination, backup);
    }
    try {
      fs.renameSync(stage, destination);
    } catch (error) {
      if (backup && !fs.existsSync(destination)) fs.renameSync(backup, destination);
      throw error;
    }
    if (backup) console.log(`Previous version saved in ${backup}`);
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

function findExecutable(name) {
  for (const dir of env.PATH.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    try {
      const candidate = path.join(dir, name);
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

function install() {
  if (Number(process.versions.node.split(".")[0]) < 22) throw new Error("Install Node.js 22 or later.");
  if (!["darwin", "linux"].includes(process.platform)) throw new Error("This mod requires macOS or Linux.");
  if (process.platform === "linux") cli("terminal-browser", ["--version"]);
  cli("hc", ["--version"]);
  // Finder users sometimes move the packaged mod into Herdr before running setup.
  const modFolder = fs.existsSync(source) ? source : destination;
  const moved = modFolder === source ? null : verifyMovedMod();
  const platformFiles = process.platform === "darwin" ? [nativeBrowser] : [];
  for (const name of [...requiredFiles, ...platformFiles]) {
    if (!fs.statSync(path.join(modFolder, name), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`Missing ${name} in ${modFolder}. Extract a fresh copy of the ZIP and run node install.mjs from that copy.`);
    }
  }
  cli("herdr-app", ["check", modFolder]);
  const active = () => JSON.parse(cli("herdr-app", ["status"])).layout;
  let layoutName = active();
  const activeFile = () => path.join(appHome, "layouts", layoutName + ".json");
  // The inventory identifies bundled layouts across Herdr versions.
  const shipped = JSON.parse(fs.readFileSync(path.join(appHome, "installed.json"), "utf8"));
  JSON.parse(fs.readFileSync(activeFile(), "utf8"));
  if (moved) writeIfChanged(path.join(destination, receiptName), serializeReceipt(moved));
  else installFiles();
  if (process.platform === "darwin") fs.chmodSync(path.join(destination, nativeBrowser), 0o755);
  recordToolPaths(["node", "hc", "herdr-app", "sbx", "ssh", ...(process.platform === "linux" ? ["terminal-browser"] : [])]);
  if (shipped["layout:" + layoutName] || ["main", "terminals", "win98"].includes(layoutName)) {
    cli("herdr-app", ["do", "layout.clone", JSON.stringify({ name: layoutName })]);
    layoutName = active();
    if (shipped["layout:" + layoutName]) throw new Error("Herdr did not switch to a personal layout.");
  }
  const layoutFile = fs.realpathSync(activeFile());
  const original = fs.readFileSync(layoutFile, "utf8");
  const target = JSON.parse(original);
  if (target.link_handlers?.[0] !== mod) {
    target.link_handlers = [mod, ...(target.link_handlers ?? []).filter(name => name !== mod)];
    if (active() !== layoutName) throw new Error("The active layout changed. Run the installer again in the desired layout.");
    // Herdr preserves saved divider positions and theme choices on a file edit.
    // Its layout.set command replaces the live tree and clears those choices.
    const stage = fs.mkdtempSync(path.join(path.dirname(layoutFile), ".install-local-browser-"));
    try {
      const updated = path.join(stage, "layout");
      fs.writeFileSync(updated, JSON.stringify(target, null, 2) + "\n", { mode: fs.statSync(layoutFile).mode });
      if (fs.readFileSync(layoutFile, "utf8") !== original) throw new Error("Layout was edited during install. Run the installer again.");
      fs.renameSync(updated, layoutFile);
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  console.log(`Installed ${mod} in the ${layoutName} layout. Open a local HTTP(S) link with Cmd-click (macOS) or Ctrl-click (Linux).`);
}

try {
  const args = process.argv.slice(2);
  if (!args.length) install();
  else if (args.length === 1 && args[0] === "--print-file-manifest") process.stdout.write(serializeReceipt(files(source)));
  else if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
    console.log("Open Herdr Desktop in the desired layout, then run herdr-local-browser with no arguments to install or upgrade.");
  } else throw new Error("Unknown installer argument. Use --help for usage.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
