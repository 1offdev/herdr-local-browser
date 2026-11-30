# Local Browser for Herdr

Click a dev-server URL in a Herdr Desktop terminal to open the app in Herdr’s browser. If the agent runs on a remote machine, Local Browser forwards its service to an available port on your computer. You can mark a page element or region and send the notes and screenshot back to a Herdr agent.

![Annotation controls in the Local Browser preview](preview.png)

## Install or upgrade

Open **Herdr Desktop** and select the layout where you want previews. Run the installer on the computer running Herdr Desktop, including when the agent runs on another machine.

### Install directly from GitHub

With Node.js 22+, npm and Git installed, run the following command in a host terminal. Run it again to upgrade.

```sh
npx --yes github:1offdev/herdr-local-browser
```

### Install manually from a ZIP or checkout

Extract the complete release ZIP into a folder outside Herdr’s mods directory, or clone the repository. Run the installer from the folder containing `install.mjs` and `mods/`.

```sh
node install.mjs
```

### Install with an agent

Paste this request into an agent running on the Herdr Desktop host.

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/1offdev/herdr-local-browser
```

Once the mod appears in the Herdr gallery, you can use its standard install prompt.

```text
Read ~/.config/herdr-app/AGENTS.md, then add this mod: herdr.dev/mods/1offdev/herdr-local-browser
```

### After installation

The installer copies the mod, records the tools on your host, and puts `local-browser` first in the active layout’s `link_handlers`. It clones bundled layouts before editing them. **Herdr applies the change live.** Close any previews opened with an earlier version and click the link again. To enable another layout, select it and rerun the installer.

- **macOS** uses a packaged WebKit helper for Intel and Apple silicon on macOS 13 or later. You need Node.js 22+ and the `hc` and `herdr-app` commands supplied with Herdr Desktop.
- **Linux** uses Chromium through `terminal-browser` in a Herdr split. Install Node.js 22+ and make `terminal-browser`, `hc` and `herdr-app` available on the host. [terminal-browser installation](https://github.com/zenbu-labs/terminal-browser#installation)
- **Docker Sandbox previews** also need Docker Sandboxes `sbx` 0.54 or later, signed in on the Herdr host. If you install `sbx` later in a directory outside your desktop session’s PATH, rerun the installer from a shell that can run `sbx`. [Docker Sandboxes setup](https://docs.docker.com/ai/sandboxes/get-started/)

On upgrade, the installer saves the previous mod in the app home’s `data/local-browser-backups/`. If it finds local edits, move that copy aside before upgrading.

## Open and annotate an app

1. Start your app and print its HTTP(S) URL in the agent’s terminal. Use **⌘-click** on macOS or **Ctrl-click** on Linux. The mod handles `localhost`, `127.0.0.1`, `[::1]`, and the printed listen addresses `0.0.0.0` and `[::]`.
2. On macOS, an AppKit companion window containing a `WKWebView` sits over the preview pane. It uses Herdr’s layout snapshot to track its position. It needs neither macOS Accessibility nor Screen Recording permission. WebKit draws the interactive page and captures a screenshot when you press Send. On Linux the preview runs terminal-browser. Use the preview’s navigation and reload controls to review changes.
3. Click **Annotate**, the picker between Reload and the address field on macOS. Linux has an **Annotate** control inside the page. Hover over an element to see its dimensions, text color and font. Click the element or drag to select an area.
4. Type a note in the editor beside the selection. Press **Return** or click the up arrow to save it. **Shift-Return** adds a line break. Click a numbered pin to edit or delete its note. Hold **Space** to interact with the page while selecting.
5. The bottom annotation bar shows the number of saved notes. Drag its six-dot grip if it covers something you want to select. Click **Send** before navigating or reloading. The agent in the originating terminal receives paths to `notes.json` and a screenshot of the marked viewport. For a sandbox agent, the files are copied into that sandbox’s `/tmp`.

## Remote hosts

Start the server on the remote machine. It can listen on loopback. For example, if it prints `http://localhost:5173/tasks`, click that exact link in the agent’s terminal. Local Browser binds an available port on your computer’s loopback interface and opens the forwarded URL, such as `http://127.0.0.1:54182/tasks`. The original path, query and fragment carry through. Each preview owns its port until you close it. The byte stream carries HTTPS and WebSocket connections, including dev-server hot reload.

- **Herdr remote space.** Click the link in the agent’s terminal. The preview opens in a right-hand split beside that agent, in the same tab. The browser and forwarded port run on your desktop. Closing the preview pane releases the port. Annotations go back to the original remote agent, with the screenshot and notes in a private directory on that machine.
- **SSH inside a local Herdr terminal.** For an interactive session such as `ssh devbox`, the preview opens in a split next to the terminal. Local Browser uses that SSH destination. For complex launch commands, put the connection settings under a `Host` alias in `~/.ssh/config` and connect using the alias. To send annotations to a remote agent, use a registered Herdr remote space.

SSH forwarding uses your installed OpenSSH client. The destination must accept a noninteractive connection using your configured key, SSH agent, or shared SSH connection, and the server must permit TCP forwarding.

If the Herdr machine uses a custom `--via` connection, Local Browser uses that command to reach it. This mode needs a POSIX shell and Python 3 on the remote machine. Sending annotations to a remote Herdr agent requires the usual macOS or Linux shell utilities on that machine.

## Docker Sandbox links

Start your dev server **inside the sandbox** and configure it to listen on a guest network interface. For example, `npm run dev -- --host 0.0.0.0` works for Vite. Docker port publishing needs this binding to reach the app. Now click the app’s guest URL, such as `http://localhost:5173/tasks?filter=open`, in its Herdr terminal.

The mod asks `sbx port ls` for a matching TCP loopback mapping. When needed, it asks Docker to allocate an available host port. It opens the resulting host URL and preserves the path, query, and fragment. An app already using port 5173 on the host can keep using it. Repeated clicks reuse the published port. Use `sbx port ls NAME` to see mappings and `sbx port unpublish NAME HOST_PORT:GUEST_PORT` to remove an individual mapping. [Docker port publishing](https://docs.docker.com/ai/sandboxes/workflows/development/)

To link a sandbox app from an **outer agent chat running in Herdr**, print its name in the URL, for example `http://my-sandbox.sbx:3000/todos`. The mod checks that exact name against `sbx ls -q` on the host and opens the forwarded URL. This also works for a detached sandbox. Notes and screenshots from an outer agent’s preview stay on the desktop. A sandbox agent receives them inside its own environment.

For a plain localhost URL, the mod reads the **clicked terminal’s** launch arguments. Named launches such as `sbx run --name todo codex` and `sbx exec -it todo ...` identify the sandbox. For an unnamed launch, wrapper, or ambiguous SSH alias, set the terminal’s sandbox label from the host. Use the terminal address shown by the preview error or by `hc ls`, and the sandbox name from `sbx ls`.

```sh
hc label t7 local-browser.sbx=todo
```

If you reuse that terminal for host commands, clear its label with `hc label t7 local-browser.sbx=`. Ordinary host terminals open their URL directly. A regular Docker container can use a port you already published to the host. The automatic publishing workflow targets **local Docker Sandboxes**.

## Local data and removal

The default app home is `~/.config/herdr-app/`. Setup honors `HERDR_APP_HOME` and `XDG_CONFIG_HOME`. The mod records executable directories in `data/local-browser/tool-path`. Each successful annotation send creates a private `/tmp/herdr-annotation-…` directory where the originating agent runs. You can remove these directories once the agent has finished with them.

To remove the mod, close its preview splits, remove `local-browser` from your personal layout’s `link_handlers`, and move `mods/local-browser/` out of the app home. To restore the previous version, move the backup printed during upgrade back into `mods/local-browser/`.

## Development

The Herdr mod lives in `mods/local-browser/`. Its manifest is `mod.json`, the URL click handler is `link.js`, and the macOS helper and Swift source are in `native/`. From the repository root, validate the mod with `herdr-app check mods/local-browser`.

Run the routing and forwarding tests with `node --test tests/*.test.mjs`. The SSH integration test uses an isolated loopback SSH server and temporary keys.

After editing Swift, run `./scripts/build-webview.sh` on a Mac with the Xcode Command Line Tools. It rebuilds the bundled helper for Apple silicon and Intel. Run `node install.mjs` to try your changes in Herdr Desktop.

To share a release, run `./scripts/package.sh` from the source checkout. It uses `zip` and `unzip` to create and verify `dist/herdr-local-browser.zip`. Recipients can extract that file and run the installer directly.

For a gallery listing, add the `herdr-mod` topic to the public GitHub repository. The gallery reads `RECIPE.md`, `preview.png` and `mods/local-browser/` from the project root. [Herdr gallery submission instructions](https://herdr.dev/gallery/?type=mods#share)

## License

Local Browser uses the [BSD Zero Clause License (0BSD)](LICENSE).
