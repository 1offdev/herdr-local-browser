# Local Browser

Open a local or remote dev-server link in Herdr’s browser and send visual feedback to the agent that printed the link. Each note refers to a page element or rectangular region. The sender can review, edit, or remove its numbered marker before sending the batch.

![Annotation controls in the Local Browser preview](preview.png)

## Install in the selected layout

On the **Herdr Desktop host**, select the layout that should open previews. Run `node install.mjs` from the root of the cloned repository or the extracted package. The README also gives a one-command GitHub install using the same installer. The installer checks the mod, copies the complete `mods/local-browser/` tree, and records tool directories so the link handler can run with the desktop session’s PATH. It clones a bundled layout if necessary and prepends `local-browser` to its `link_handlers`. Herdr reloads the layout and mod live. Open a fresh preview after an upgrade.

Required tools are Node.js 22+, `hc`, and `herdr-app`. The package contains a native macOS browser helper and its Swift source. Linux also requires `terminal-browser`. Make `sbx` 0.54+ available on the host for local Docker Sandboxes. For upgrades, preserve the installed receipt and use the installer’s backup if a rollback is needed. [Installation and usage](README.md)

## Browser and annotation behavior

- Handle local HTTP(S) URLs in a local Herdr terminal with ⌘-click on macOS or Ctrl-click on Linux. Capture the source terminal address when the link is clicked.
- On macOS, show a `WKWebView` in an AppKit companion window placed over the preview’s right-hand split. On Linux, use terminal-browser’s Chromium renderer in the split.
- On macOS, put the **Annotate** picker between Reload and the address field. Connect the native button to the main frame’s isolated script world. On Linux, provide an in-page picker.
- Outline the hovered element and show its dimensions, text color and font. Open a compact editor beside a clicked element or dragged region. Return or the up arrow saves a note with a numbered blue pin. Allow up to 20 notes of 2,000 characters each per page. Hold Space to interact temporarily. Escape dismisses the editor or leaves selection mode.
- On **Send** in the bottom annotation bar, capture the marked viewport and write the screenshot and notes into a private temporary directory. Check the source terminal’s current agent before submitting paths through `hc`. A sandbox agent receives files inside its own VM.
- Reinstalling preserves unrelated mods, link handlers and layout customizations. Closing and reopening a preview uses the currently installed renderer and helpers.

## Docker Sandbox routing

For a named URL such as `http://my-sandbox.sbx:3000/todos`, resolve the exact name through the host’s `sbx ls -q`. The link can originate in an outer agent chat and refer to a detached sandbox.

For ordinary localhost links, use the clicked terminal’s `sbx run --name NAME` or `sbx exec NAME` arguments. For a wrapper or unnamed launch, use `hc label TERMINAL local-browser.sbx=NAME` on the host. Clear it with `hc label TERMINAL local-browser.sbx=` before reusing the terminal outside the sandbox. Look up a name explicitly with `sbx ls` when uncertain.

Bind the sandbox’s dev server to a guest network interface, such as `0.0.0.0`. Reuse an existing loopback TCP mapping or run `sbx port publish NAME GUEST_PORT/tcp4` to let Docker reserve an available host port. Explicit IPv6 links use TCP6 and `::1`. Preserve the remainder of the URL and open it in the preview. Release a mapping with `sbx port unpublish NAME HOST_PORT:GUEST_PORT` when finished. [Docker port commands](https://docs.docker.com/reference/cli/sbx/port/)

## Remote host routing

Use the machine-qualified terminal address from the click to identify the remote host. Split the clicked pane to the right, in its original tab. In a remote space, show the local browser terminal inside that sibling pane. A plain SSH session in a local terminal can launch the browser directly in its right-hand split. Forward the remote loopback service through an available local loopback port and release that listener when the preview closes. Preserve the URL scheme, path, query, and fragment.

For a reported agent in a remote Herdr space, copy annotation files into a private directory on its machine and send their paths to its qualified terminal address.

## Verify on a target host

1. Click an ordinary local app URL and check the displayed page, scroll position and reload control.
2. Start a different app on the same port inside a named local sandbox. Click its URL from that agent and confirm that the sandbox app opens. Inspect `sbx port ls NAME` to verify the selected host port.
3. Send an element note and a region note. Confirm the agent opens both temporary files inside its environment.
4. Reopen the same URL after focus moves. The host mapping and annotation recipient should still belong to the originating terminal.
5. From a remote Herdr machine or a foreground SSH session, click the remote service’s loopback URL while its port is occupied on the desktop. Verify that the remote app appears to the agent’s right in the same tab. Close the preview pane and confirm the agent stays open and the forwarded host port is released.
