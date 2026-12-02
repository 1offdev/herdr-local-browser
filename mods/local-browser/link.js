import { appHome, exec, notify, panes, readTextFile, run } from "herdr";

// Herdr's desktop link-handler runtime doesn't provide the browser URL API.
const localApp = /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[a-z0-9][a-z0-9.-]*\.sbx)(?::\d{1,5})?(?:[/?#][^\s\x00-\x1f\x7f\\]*)?$/i;
const windowsPath = /^(?:[A-Za-z]:[\\/]|\\\\|\/\/)/;

async function lookupTools(home, toolDirs) {
  if (windowsPath.test(home)) {
    // The installer records native executable paths on Windows, where /bin/sh
    // is unavailable and the desktop and terminal can have different PATHs.
    const tools = JSON.parse(await readTextFile(home + "/data/local-browser/windows-tools.json"));
    if (Array.isArray(tools) && tools.length === 5 && tools.slice(0, 4).every(validWindowsTool) &&
        (tools[4] === null || validWindowsTool(tools[4]))) return tools;
    return null;
  }
  const lookup = await exec("/bin/sh", ["-c", [
    'PATH="${1:+$1:}$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"',
    'for tool in node hc herdr-app; do command -v "$tool" || exit 1; done',
    'case "$(uname -s)" in Darwin) test -x "$2" && echo "$2" || exit 1 ;; *) command -v terminal-browser || exit 1 ;; esac',
    'command -v sbx || true',
  ].join("\n"), "local-browser", toolDirs, home + "/mods/local-browser/native/herdr-webview"], { timeout: 3000 });
  const paths = lookup.stdout.trim().split("\n");
  if (lookup.code === 0 && paths.length >= 4 && paths.every(p => p.startsWith("/"))) return paths;
  return null;
}

function validWindowsTool(value) {
  return typeof value === "string" && windowsPath.test(value) && /\.exe$/i.test(value);
}

export async function handleLink({ link, source }) {
  if (link.kind !== "url" || !localApp.test(link.url) || !source.terminal) return "pass";
  const terminal = source.machine && !source.terminal.includes("/") ? source.machine + "/" + source.terminal : source.terminal;
  if (source.machine && !terminal.startsWith(source.machine + "/")) {
    notify({ title: "Local Browser", body: "The clicked terminal has changed machines. Open the link again from its source terminal.", level: "warning" });
    return "handled";
  }

  // Peeks and layout terminal blocks can supply a tab without a model pane.
  let pane = source.pane;
  let tab = source.tab;
  if (!pane) {
    const candidates = panes().filter(item => item.terminal && (!tab || item.tab === tab));
    const target = candidates.find(item => item.terminal === terminal) || (tab && candidates.find(item => item.focused));
    if (!target) {
      notify({title: "Local Browser", body: "Open the link from a terminal pane so the preview can split beside it.", level: "warning"});
      return "handled";
    }
    pane = target.pane;
    tab = target.tab;
  }
  // Desktop launch environments may have a smaller PATH than interactive shells.
  // The shell only locates tools. The URL and terminal address travel as argv.
  const home = appHome();
  const toolDirs = (await readTextFile(home + "/data/local-browser/tool-path"))?.trim() || "";
  let paths;
  try { paths = await lookupTools(home, toolDirs); }
  catch { /* Report missing or invalid dependencies below. */ }
  if (!paths) {
    notify({ title: "Local Browser could not start", body: "Run node install.mjs from the extracted mod package on the Herdr host to check its dependencies.", level: "warning" });
    return "handled";
  }
  const [node, core, desktop, browser, sbx] = paths;
  const argv = [node, home + "/mods/local-browser/preview.mjs", browser, core, terminal, link.url, sbx || "sbx", home, toolDirs];
  if (!pane.includes("/")) {
    run("pane.split", {pane, direction: "right", argv});
  } else {
    // Herdr starts the owner of a split on the pane's machine. Let the desktop
    // display the local browser terminal inside that remote sibling.
    try {
      const result = await exec(node, [home + "/mods/local-browser/remote-split.mjs", desktop, pane, tab || "", ...argv], {timeout: 90000});
      if (result.code !== 0) throw new Error(result.stderr.trim() || "Herdr could not open the preview split.");
    } catch (error) {
      notify({title: "Local Browser could not open the split", body: error.message, level: "warning"});
    }
  }
  return "handled";
}
