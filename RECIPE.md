# Local Browser

Open a local or remote dev-server link in Herdr’s browser and send visual feedback to the agent that printed the link. Each note refers to a page element or rectangular region. The sender can review, edit, or remove its numbered marker before sending the batch.

![A Windows development server beside the Local Browser split in Herdr, with a numbered annotation on the preview](preview.png)

## Install in the selected layout

On the **Herdr Desktop host**, select the layout that should open previews. Run `npx --yes github:1offdev/herdr-local-browser`, or run `node install.mjs` from a checkout or extracted release ZIP. The same commands install or upgrade the mod on macOS, Linux, and native Windows. The installer finds the host tools, clones a bundled layout if necessary, and enables `local-browser` in the selected layout. Herdr reloads it live. Open a fresh preview after an upgrade.

Required tools are Node.js 22+, `hc`, and `herdr-app`. The package contains a native macOS browser helper and its Swift source. Linux also requires `terminal-browser`. On native Windows, the installer builds the included C# helper, which uses the Microsoft Edge WebView2 Evergreen Runtime. Make `sbx` 0.54+ available on the host for local Docker Sandboxes. For upgrades, preserve the installed receipt and use the installer’s backup if a rollback is needed. [Installation and usage](README.md)

Run `node install.mjs --uninstall` from a checkout or extracted release ZIP to remove the mod and its layout registrations on any supported host. The uninstaller saves the mod folder as a backup.

## Browser and annotation behavior

- Handle local HTTP(S) URLs in a local Herdr terminal with Cmd-click on macOS or Ctrl-click on Linux and Windows. Capture the source terminal address when the link is clicked.
- On macOS and Windows, anchor the native webview to the right-hand split and follow its geometry and visibility. On Linux, use terminal-browser's Chromium renderer in the split.
- On macOS and Windows, put the **Annotate** picker between Reload and the address field. Connect the native button to the main frame's isolated script world. On Linux, provide an in-page picker.
- Outline the hovered element and show its dimensions, text color and font. Open a compact editor beside a clicked element or dragged region. Return or the up arrow saves a note with a numbered blue pin. Allow up to 20 notes of 2,000 characters each per page. Hold Space to interact temporarily. Escape dismisses the editor or leaves selection mode.
- On **Send** in the bottom annotation bar, capture the marked viewport and write the screenshot and notes into a private temporary directory. Check the source terminal’s current agent before submitting paths through `hc`. A sandbox agent receives files inside its own VM.
- Reinstalling preserves unrelated mods, link handlers and layout customizations. Closing and reopening a preview uses the currently installed renderer and helpers.

## Docker Sandbox routing

For a named URL such as `http://my-sandbox.sbx:3000/todos`, resolve the exact name through the host’s `sbx ls -q`. The link can originate in an outer agent chat and refer to a detached sandbox.

For ordinary localhost links, use the clicked terminal’s `sbx run --name NAME` or `sbx exec NAME` arguments. For a wrapper or unnamed launch, use `hc label TERMINAL local-browser.sbx=NAME` on the host. Clear it with `hc label TERMINAL local-browser.sbx=` before reusing the terminal outside the sandbox. Look up a name explicitly with `sbx ls` when uncertain.

On Windows, relay through `sbx exec` and release the host port when the preview closes. For local sandbox previews on macOS and Linux, bind the dev server to a guest network interface and reuse or publish a loopback TCP mapping. Explicit IPv6 links use TCP6 and `::1`. Preserve the remainder of the URL and open it in the preview. Release a published mapping with `sbx port unpublish NAME HOST_PORT:GUEST_PORT` when finished. [Docker port commands](https://docs.docker.com/reference/cli/sbx/port/)

## Remote host routing

Use the machine-qualified terminal address from the click to identify the remote host. Split the clicked pane to the right, in its original tab. In a remote space, show the local browser terminal inside that sibling pane. A plain SSH session in a local terminal can launch the browser directly in its right-hand split. Forward the remote loopback service through an available local loopback port and release that listener when the preview closes. Preserve the URL scheme, path, query, and fragment.

For a reported agent in a remote Herdr space, copy annotation files into a private directory on its machine and send their paths to its qualified terminal address.

## Verify on a target host

1. Click an ordinary local app URL and check the displayed page, scroll position and reload control.
2. Start a different app on the same port inside a named local sandbox. Click its URL from that agent and confirm that the sandbox app opens. Inspect `sbx port ls NAME` to verify the selected host port.
3. Send an element note and a region note. Confirm the agent opens both temporary files inside its environment.
4. Reopen the same URL after focus moves. The host mapping and annotation recipient should still belong to the originating terminal.
5. From a remote Herdr machine or a foreground SSH session, click the remote service’s loopback URL while its port is occupied on the desktop. Verify that the remote app appears to the agent’s right in the same tab. Close the preview pane and confirm the agent stays open and the forwarded host port is released.
