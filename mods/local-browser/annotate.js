(() => {
  if (window !== window.top || globalThis.herdrAnnotationResult ||
      !["http:", "https:"].includes(location.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return;

  function mount() {
    if (globalThis.herdrAnnotationResult || !document.documentElement) return;
    const nativeToolbar = typeof globalThis.herdrAnnotationState === "function";
    const host = document.createElement("div");
    host.style.cssText = "all:initial!important;display:block!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important";
    const root = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host { color-scheme:dark; --blue:#309aff; --surface:#2c2c2e }
      * { box-sizing:border-box; font:400 13px/1.45 system-ui,sans-serif; letter-spacing:normal }
      [hidden] { display:none!important }
      button { display:inline-flex; align-items:center; justify-content:center; flex:none;
        border:0; border-radius:7px; margin:0; padding:0; background:transparent;
        color:inherit; cursor:pointer; font:inherit; white-space:nowrap }
      button:hover { background:#ffffff1c }
      button:disabled { opacity:.4; cursor:default }
      button:focus-visible,textarea:focus-visible { outline:2px solid #7dbbff; outline-offset:1px }
      button svg { width:16px; height:16px; fill:none; stroke:currentColor; stroke-width:1.7;
        stroke-linecap:round; stroke-linejoin:round; pointer-events:none }
      .shield,.markers { position:fixed; inset:0 }
      .shield { pointer-events:auto; cursor:crosshair; touch-action:none; user-select:none; outline:none }
      .outline,.marker { position:fixed; pointer-events:none; margin:0 }
      .outline { box-shadow:0 0 0 2px #1675ff; outline:1px solid #fff; outline-offset:-1px }
      .marker.region,.marker.captured { outline:1.5px dashed #1675ff; outline-offset:-1px }
      .badge,.marker button { position:fixed; width:27px; height:27px; border:1.5px solid white;
        border-radius:55% 55% 55% 16%; background:var(--blue); color:white; box-shadow:0 1px 2px #15233524;
        font:600 12px/1 system-ui,sans-serif }
      .badge { pointer-events:none }
      .marker button { pointer-events:auto }
      .marker.captured button { opacity:1 }
      .marker button:hover { background:#147dea }
      .hint,.controls,.editor,.entry,.status { position:fixed; color:#fafafa; text-align:left;
        box-shadow:0 3px 12px #10181e26,0 0 0 1px #0001; margin:0 }
      .hint { display:grid; grid-template-columns:auto minmax(0,1fr); gap:1px 12px;
        width:min(240px,calc(100vw - 16px)); border-radius:12px; padding:8px 10px;
        background:#182034f5; pointer-events:none }
      .hint span { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
      .hint .key { color:#a5aab7 }
      .hint .value { text-align:right; font:12px/1.55 ui-monospace,monospace }
      .controls,.editor,.entry,.status { background:var(--surface) }
      .controls,.entry,.editor { display:flex; align-items:center; pointer-events:auto }
      .entry { right:12px; bottom:12px; padding:6px 11px; gap:6px; border-radius:16px }
      .entry:hover { background:#3a3a3c }
      .controls,.status { left:50%; transform:translateX(-50%); max-width:calc(100vw - 12px) }
      .controls { bottom:max(10px,env(safe-area-inset-bottom)); gap:3px; padding:5px 6px; border-radius:12px }
      .count { white-space:nowrap; padding:0 5px; font-variant-numeric:tabular-nums }
      .icon { width:30px; height:30px }
      .grip { width:20px; height:30px; cursor:grab; color:#aaa; touch-action:none; user-select:none }
      .grip:active { cursor:grabbing }
      .icon[aria-pressed=true] { color:#a5d3ff; background:#ffffff17 }
      .icon.confirm { width:auto; padding:0 5px; color:#ffc1c1 }
      button.primary { color:#171717; background:#fff; border-radius:9px; padding:5px 11px; height:30px;
        font-weight:500 }
      button.primary:hover { background:#e9e9ec }
      .status { bottom:62px; border-radius:9px; padding:5px 10px; width:max-content;
        pointer-events:none; text-align:center }
      .editor { width:min(294px,calc(100vw - 16px)); gap:5px; padding:6px 8px; border-radius:22px }
      .editor .icon { border-radius:50%; width:27px; height:27px; color:#ceced1 }
      .editor textarea { display:block; flex:1; min-width:0; min-height:30px; max-height:92px; resize:none;
        border:0; border-radius:5px; color:#fff; background:transparent; margin:0; padding:5px 2px;
        font:400 14px/20px system-ui,sans-serif }
      textarea::placeholder { color:#b7b7bc }
      .editor .primary { width:28px; height:28px; border-radius:50%; padding:0 }
      @media (max-width:340px) { .count .prefix {display:none} .controls {gap:1px} .controls .icon {width:25px} }
    `);
    root.adoptedStyleSheets = [sheet];

    function el(tag, parent, cls, text) {
      const node = document.createElement(tag);
      node.className = cls;
      if (text) node.textContent = text;
      parent.append(node);
      return node;
    }
    const paths = {
      pick:"M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m3-10 9 3-4 2-2 4z",
      eye:"M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
      trash:"M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
      close:"m6 6 12 12M18 6 6 18", up:"M12 19V5m-6 6 6-6 6 6",
      grip:"M8 5h.2m7.8 0h.2M8 12h.2m7.8 0h.2M8 19h.2m7.8 0h.2"
    };
    function label(button, text) {
      button.title = text;
      button.setAttribute("aria-label", text);
    }
    function iconButton(parent, cls, text, icon) {
      const button = el("button", parent, cls);
      button.type = "button";
      label(button, text);
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("d", paths[icon]);
      svg.append(path);
      button.append(svg);
      return button;
    }
    function onClick(button, fn) {
      button.addEventListener("click", e => { if (e.isTrusted && !button.disabled) fn(); });
    }

    const shield = el("div", root, "shield");
    shield.tabIndex = -1;
    const markers = el("div", root, "markers");
    const outline = el("div", root, "outline");
    const badge = el("div", root, "badge");
    const hint = el("div", root, "hint");
    hint.setAttribute("aria-hidden","true");
    const tagText = el("span", hint, "");
    const sizeText = el("span", hint, "value");
    el("span", hint, "key", "color");
    const colorText = el("span", hint, "value");
    el("span", hint, "key", "font");
    const fontText = el("span", hint, "value");
    const status = el("div", root, "status");
    status.setAttribute("role", "status");

    const entry = nativeToolbar ? null : iconButton(root, "entry", "Annotate", "pick");
    if (entry) entry.append("Annotate");
    const toolbar = el("div", root, "controls");
    toolbar.setAttribute("role", "toolbar");
    toolbar.setAttribute("aria-label", "Herdr preview annotations");
    const grip = iconButton(toolbar, "grip", "Move annotation toolbar", "grip");
    grip.title = "Drag to move the toolbar, or click to switch between top and bottom.";
    grip.firstChild.style.strokeWidth = "3.8";
    const counter = el("span", toolbar, "count");
    el("span", counter, "prefix", "Annotating · ");
    const count = el("span", counter, "", "0");
    const interact = iconButton(toolbar, "icon", "Interact with page", "pick");
    const visibility = iconButton(toolbar, "icon", "Hide annotations", "eye");
    const clear = iconButton(toolbar, "icon", "Clear annotations", "trash");
    const confirmText = el("span", clear, "", "Clear?");
    const send = el("button", toolbar, "primary", "Send");
    label(send, "Send to agent");
    const close = iconButton(toolbar, "icon", "Exit annotation mode", "close");

    const editor = el("form", root, "editor");
    editor.setAttribute("aria-label", "Annotation editor");
    const cancel = iconButton(editor, "icon", "Cancel editing", "close");
    const remove = iconButton(editor, "icon", "Delete note", "trash");
    const input = el("textarea", editor, "");
    input.rows = 1;
    input.maxLength = 2000;
    input.setAttribute("aria-label", "Annotation");
    input.placeholder = "Add a note…";
    const save = iconButton(editor, "primary", "Save note", "up");
    save.type = "submit";
    document.documentElement.append(host);

    let active = false, passing = false, interacting = false, showPins = true, confirming = false;
    let sending = false, capturing = false, redrawPending = false;
    let start = null, editing = null, hover = null;
    let notes = [], route = location.href, statusTimer;
    let toolbarPosition = null, drag = null, dragged = false;
    let lastReported, describedTarget;
    const swatch = document.createElement("canvas");
    swatch.width = swatch.height = 1;
    const swatchContext = swatch.getContext("2d",{willReadFrequently:true});
    function hexColor(color) {
      const rgb = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(color);
      let bytes;
      if (rgb) {
        bytes = rgb.slice(1,4).map(Number);
        if (rgb[4] !== undefined && Number(rgb[4]) < 1) bytes.push(Number(rgb[4]) * 255);
      } else {
        // Convert color spaces such as display-p3 using the browser's sRGB canvas.
        if (!swatchContext) return color;
        swatchContext.clearRect(0,0,1,1);
        swatchContext.fillStyle = color;
        swatchContext.fillRect(0,0,1,1);
        bytes = Array.from(swatchContext.getImageData(0,0,1,1).data);
        if (bytes[3] === 255) bytes.pop();
      }
      return "#" + bytes.map(v => Math.round(v).toString(16).padStart(2,"0")).join("").toUpperCase();
    }
    function showStatus(message) {
      clearTimeout(statusTimer);
      status.textContent = message;
      status.hidden = !message || capturing;
      if (message) statusTimer = setTimeout(() => { status.textContent = ""; status.hidden = true; }, 4500);
    }
    function reportMode() {
      if (nativeToolbar && lastReported !== active) {
        lastReported = active;
        globalThis.herdrAnnotationState(active);
      }
    }
    function rectFor(item) {
      if (item.target?.isConnected) return item.target.getBoundingClientRect();
      return { x:item.pageRect.x - scrollX, y:item.pageRect.y - scrollY,
        width:item.pageRect.width, height:item.pageRect.height };
    }
    function box(rect) {
      return { x:Math.round(rect.x), y:Math.round(rect.y),
        width:Math.round(rect.width), height:Math.round(rect.height) };
    }
    function place(node, rect) {
      Object.assign(node.style, { left:rect.x + "px", top:rect.y + "px",
        width:rect.width + "px", height:rect.height + "px" });
    }
    function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
    function pinPoint(rect) {
      return {x:clamp(rect.x + rect.width - 10, 0, innerWidth - 27),
        y:clamp(Math.max(rect.y,0) + Math.min(rect.height / 2,24) - 13, 0, innerHeight - 27)};
    }
    function move(node, x, y) { node.style.left = x + "px"; node.style.top = y + "px"; }
    function positionToolbar() {
      if (!toolbarPosition || toolbar.hidden) return;
      const x = clamp(toolbarPosition.x,6,innerWidth-toolbar.offsetWidth-6);
      const y = clamp(toolbarPosition.y,6,innerHeight-toolbar.offsetHeight-6);
      toolbar.style.transform = "none";
      toolbar.style.bottom = "auto";
      move(toolbar,x,y);
    }
    grip.addEventListener("pointerdown", e => {
      if (!e.isTrusted || !e.isPrimary || e.button !== 0) return;
      const rect = toolbar.getBoundingClientRect();
      drag = {id:e.pointerId, x:e.clientX, y:e.clientY, left:rect.left, top:rect.top};
      dragged = false;
      grip.setPointerCapture(e.pointerId);
    });
    window.addEventListener("pointermove", e => {
      if (!drag || drag.id !== e.pointerId || !e.isTrusted) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!dragged && Math.hypot(dx,dy) < 4) return;
      e.stopImmediatePropagation();
      dragged = true;
      toolbarPosition = {x:drag.left+dx, y:drag.top+dy};
      positionToolbar();
    }, true);
    function endDrag(e) {
      if (drag?.id === e.pointerId) drag = null;
    }
    window.addEventListener("pointerup", endDrag, true);
    window.addEventListener("pointercancel", endDrag, true);
    grip.addEventListener("click", e => {
      if (!e.isTrusted || (dragged && e.detail > 0)) return;
      const towardTop = toolbar.getBoundingClientRect().top + toolbar.offsetHeight / 2 > innerHeight / 2;
      toolbarPosition = {x:(innerWidth-toolbar.offsetWidth)/2, y:towardTop ? 10 : innerHeight-toolbar.offsetHeight-10};
      positionToolbar();
    });

    function refresh() {
      const browse = passing || interacting;
      shield.hidden = !active || browse || sending;
      toolbar.hidden = !active || capturing;
      if (entry) entry.hidden = active || capturing;
      reportMode();
      count.textContent = String(notes.length);
      counter.setAttribute("aria-label", "Annotating, " + notes.length + " notes");
      interact.setAttribute("aria-pressed", String(interacting));
      visibility.setAttribute("aria-pressed", String(!showPins));
      label(visibility, showPins ? "Hide annotations" : "Show annotations");
      interact.disabled = visibility.disabled = sending || !!editing;
      clear.disabled = send.disabled = sending || !!editing || !notes.length;
      close.disabled = sending;
      label(clear, confirming ? "Confirm clear" : "Clear annotations");
      confirmText.hidden = !confirming;
      clear.firstChild.style.display = confirming ? "none" : "";
      clear.classList.toggle("confirm", confirming);
      send.textContent = sending ? "Sending…" : "Send";
      positionToolbar();
      editor.hidden = !active || !editing || capturing;
      remove.hidden = !editing?.existing;
      save.disabled = !input.value.trim();
      const selection = editing?.item || hover;
      outline.hidden = !active || !selection || capturing || browse;
      badge.hidden = outline.hidden;
      hint.hidden = outline.hidden || !!editing || !selection?.target;
      if (!outline.hidden) {
        const rect = rectFor(selection);
        const target = selection.target;
        const pin = pinPoint(rect);
        place(outline, rect);
        move(badge, pin.x, pin.y);
        if (target !== describedTarget) {
          describedTarget = target;
          const style = target && getComputedStyle(target);
          outline.style.borderRadius = style?.borderRadius || "2px";
          if (style) {
            tagText.textContent = selection.tag;
            colorText.textContent = hexColor(style.color);
            fontText.textContent = style.fontSize + " " + style.fontFamily;
          }
        }
        if (!hint.hidden) {
          sizeText.textContent = Math.round(rect.width) + "×" + Math.round(rect.height);
          const above = rect.y - hint.offsetHeight - 8;
          move(hint,clamp(rect.x,8,innerWidth-hint.offsetWidth-8),
            clamp(above >= 8 ? above : rect.y + Math.min(rect.height,42) + 8,8,innerHeight-hint.offsetHeight-8));
        }
        if (!editor.hidden) {
          const left = pin.x - editor.offsetWidth - 8;
          const x = left >= 8 ? left : pin.x + 35;
          let y = pin.y + 13 - editor.offsetHeight / 2;
          if (left < 8 && x + editor.offsetWidth > innerWidth - 8) {
            const below = pin.y + 35;
            y = below + editor.offsetHeight <= innerHeight - 8 ? below : pin.y - editor.offsetHeight - 8;
          }
          move(editor,clamp(x,8,innerWidth-editor.offsetWidth-8),
            clamp(y,8,innerHeight-editor.offsetHeight-8));
        }
      }
      markers.hidden = !capturing && (!active || !showPins);
      notes.forEach((note, i) => {
        const rect = rectFor(note), pin = pinPoint(rect), marker = note.marker;
        marker.hidden = rect.y + rect.height <= 0 || rect.y >= innerHeight || rect.x + rect.width <= 0 || rect.x >= innerWidth || (!capturing && editing?.item === note);
        place(marker, rect);
        marker.classList.toggle("captured", capturing);
        const button = marker.firstChild;
        move(button,pin.x,pin.y);
        button.textContent = String(i + 1);
        button.setAttribute("aria-label", "Edit annotation " + (i + 1));
        button.title = note.note;
        button.disabled = sending || !!editing || browse;
        button.style.pointerEvents = browse ? "none" : "auto";
      });
    }
    function scheduleRefresh() {
      if (!redrawPending && (active || editing || notes.length)) {
        redrawPending = true;
        requestAnimationFrame(() => { redrawPending = false; refresh(); });
      }
    }
    function selectorOf(target) {
      const parts = [];
      for (let node = target; node && parts.length < 10; node = node.parentElement) {
        if (node.id) {
          const id = "#" + CSS.escape(node.id);
          if (document.querySelectorAll(id).length === 1) { parts.unshift(id); break; }
        }
        let index = 1;
        for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling)
          if (prev.localName === node.localName) index++;
        parts.unshift(CSS.escape(node.localName) + ":nth-of-type(" + index + ")");
      }
      return parts.join(" > ");
    }
    function pick(x, y) {
      return document.elementsFromPoint(x,y).find(node => node !== host && !root.contains(node));
    }
    function selection(target, rect) {
      return { target, tag:target?.localName || "", pageRect:box({
        x:rect.x + scrollX, y:rect.y + scrollY, width:rect.width, height:rect.height }) };
    }
    function area(a, b) {
      return selection(null, {x:Math.min(a.x,b.x), y:Math.min(a.y,b.y),
        width:Math.max(1,Math.abs(a.x-b.x)), height:Math.max(1,Math.abs(a.y-b.y))});
    }
    function syncRoute() {
      if (route === location.href) return;
      for (const note of notes) note.marker.remove();
      notes = []; editing = null; start = null; hover = null; sending = false;
      confirming = false; describedTarget = null;
      route = location.href;
      showStatus("");
      refresh();
    }
    function openEditor(item, existing = false) {
      editing = {item, existing};
      input.value = item.note || "";
      confirming = false;
      showStatus("");
      refresh();
      fitInput();
      input.focus({preventScroll:true});
    }
    function fitInput() {
      input.style.height = "auto";
      input.style.height = Math.min(92, input.scrollHeight) + "px";
      refresh();
    }
    function finishEditing() {
      editing = null;
      hover = null;
      refresh();
      shield.focus({preventScroll:true});
    }
    function toggleMode() {
      if (sending) return;
      syncRoute();
      active = !active;
      passing = interacting = confirming = false;
      start = hover = null;
      showStatus("");
      refresh();
      if (active) (editing ? input : shield).focus({preventScroll:true});
      else entry?.focus({preventScroll:true});
    }
    globalThis.herdrAnnotationToggle = toggleMode;
    if (entry) onClick(entry, toggleMode);
    onClick(close, toggleMode);
    onClick(interact, () => {
      interacting = !interacting; passing = confirming = false; start = hover = null;
      refresh();
    });
    onClick(visibility, () => {
      showPins = !showPins; confirming = false;
      refresh();
    });
    onClick(clear, () => {
      if (confirming) {
        for (const note of notes) note.marker.remove();
        notes = [];
      }
      confirming = !confirming;
      refresh();
    });
    shield.addEventListener("pointerdown", e => {
      if (!e.isTrusted || e.button !== 0 || !e.isPrimary || editing) return;
      e.preventDefault();
      syncRoute();
      confirming = false;
      showStatus("");
      start = {x:e.clientX, y:e.clientY, target:pick(e.clientX, e.clientY)};
      shield.setPointerCapture(e.pointerId);
    });
    shield.addEventListener("pointermove", e => {
      if (editing || !e.isPrimary || !e.isTrusted) return;
      if (start) hover = area(start, {x:e.clientX,y:e.clientY});
      else {
        const target = pick(e.clientX, e.clientY);
        hover = target && selection(target, target.getBoundingClientRect());
      }
      scheduleRefresh();
    });
    shield.addEventListener("pointerleave", () => {
      if (!start) { hover = null; scheduleRefresh(); }
    });
    shield.addEventListener("pointercancel", () => { start = hover = null; refresh(); });
    shield.addEventListener("pointerup", e => {
      if (!start || !e.isTrusted || !e.isPrimary) return;
      const down = start;
      start = null;
      const region = Math.hypot(e.clientX - down.x, e.clientY - down.y) >= 5;
      const target = down.target;
      if (!region && !target) return;
      const item = region ? area(down, {x:e.clientX,y:e.clientY}) : selection(target, target.getBoundingClientRect());
      item.selector = region ? "" : selectorOf(target);
      item.text = region ? "" : (target.getAttribute("aria-label") || target.innerText || target.getAttribute("alt") || "")
        .trim().replace(/\s+/g," ").slice(0,240);
      openEditor(item);
    });
    onClick(cancel, finishEditing);
    onClick(remove, () => {
      notes = notes.filter(note => note !== editing.item);
      editing.item.marker.remove();
      finishEditing();
    });
    input.addEventListener("input", fitInput);
    editor.addEventListener("submit", e => {
      e.preventDefault();
      syncRoute();
      if (!editing || !input.value.trim()) return;
      const {item, existing} = editing;
      item.note = input.value.trim();
      if (!existing) {
        if (notes.length >= 20) { showStatus("Send the current 20 notes before adding another."); return; }
        item.marker = el("div", markers, item.target ? "marker" : "marker region");
        const pin = el("button", item.marker, "");
        pin.addEventListener("click", e => { if (e.isTrusted && !sending && !editing) openEditor(item, true); });
        notes.push(item);
      }
      finishEditing();
    });
    window.addEventListener("keydown", e => {
      if (!active || sending || !e.isTrusted) return;
      if (e.isComposing) return;
      if (e.key === "Escape") {
        e.preventDefault(); e.stopImmediatePropagation();
        if (editing) finishEditing();
        else if (confirming) { confirming = false; refresh(); }
        else toggleMode();
      } else if (editing && root.activeElement === input && e.key === "Enter" && !e.shiftKey) {
        e.preventDefault(); e.stopImmediatePropagation(); editor.requestSubmit();
      } else if (e.code === "Space" && !editing && !interacting && !start && !e.repeat &&
                 root.activeElement?.localName !== "button" &&
                 !["INPUT","TEXTAREA","SELECT"].includes(document.activeElement?.tagName) &&
                 !document.activeElement?.isContentEditable) {
        e.preventDefault(); e.stopImmediatePropagation();
        passing = true; hover = null; refresh();
      }
    }, true);
    window.addEventListener("keyup", e => {
      if (e.code === "Space" && passing) { passing = false; refresh(); }
    }, true);
    window.addEventListener("blur", () => { passing = false; start = drag = null; refresh(); });
    window.addEventListener("resize", scheduleRefresh);
    window.addEventListener("scroll", scheduleRefresh, true);
    window.addEventListener("popstate", syncRoute);
    window.addEventListener("hashchange", syncRoute);
    window.navigation?.addEventListener("currententrychange", syncRoute);
    window.addEventListener("pageshow", e => {
      if (e.persisted) { lastReported = undefined; syncRoute(); refresh(); }
    });

    globalThis.herdrAnnotationCapture = hidden => {
      capturing = !!hidden;
      status.hidden = capturing || !status.textContent;
      refresh();
    };
    globalThis.herdrAnnotationResult = (ok, message) => {
      sending = false;
      if (ok) {
        for (const note of notes) note.marker.remove();
        notes = []; active = false; passing = interacting = confirming = false; hover = null;
      }
      capturing = false;
      showStatus(message || (ok ? "Sent to the agent." : "Could not send. Try again."));
      refresh();
    };
    send.addEventListener("click", e => {
      if (!e.isTrusted || editing || sending) return;
      syncRoute();
      if (!notes.length) return;
      const annotations = notes.map(item => {
        const rect = box(rectFor(item));
        return {kind:item.target ? "element" : "region", note:item.note, selector:item.selector,
          tag:item.tag, text:item.text, rect, pageRect:{...rect, x:rect.x+scrollX, y:rect.y+scrollY}};
      });
      sending = true; hover = null; showStatus(""); refresh();
      try {
        globalThis.herdrAnnotationSend(JSON.stringify({url:location.href,title:document.title,
          viewport:{width:innerWidth,height:innerHeight,scrollX,scrollY},annotations}));
      } catch (error) {
        globalThis.herdrAnnotationResult(false, "Preview connection unavailable. Reopen the preview to reconnect.");
      }
    });
    showStatus("");
    refresh();
  }
  if (document.documentElement) mount();
  else document.addEventListener("DOMContentLoaded", mount, {once:true});
})()
