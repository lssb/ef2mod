// One entry point for every injected tool.
//
// Before this, each panel was its own floating box pinned to top:36/left:6. Both drew a handle in
// the same corner, so the recruit bar and the fossil bar covered each other, and a third tool would
// have made it worse. The dock replaces the per-panel chrome: a single round toggle owns the
// corner, and the panels become tabs inside one frame.
//
// Rules that keep it out of the way:
// - A tool tab is only selectable while its screen is open (`isAvailable`), so the recruit tab is
//   dead on the shop screen instead of starting a run against nothing.
// - If the selected tab stops being available the dock falls back to the first live one, and closes
//   when none are left. It never floats over an unrelated screen.
// - Open/closed and the last tab are remembered, so coming back to a screen picks up where it left.
// - A busy tool is visible from the toggle alone, without opening anything.
const STYLE = {
  frame: "#241d16",
  edge: "#bba16c",
  text: "#fff3d4",
  dim: "#cbb98f",
};

const TAB_ORDER = ["recruit", "shop", "rest", "guide", "status"];

export function createDock() {
  if (window.__ef2dock) return window.__ef2dock;

  const root = document.createElement("div");
  root.id = "ef2-dock";
  // 36px put the toggle inside the system status bar on a 720x1280 screen (the bar is ~52px there), so
  // the top half of a 26px circle was unreachable and the panel looked like it had no entry at all.
  // 100px clears the status bar and the avatar on a 360x616 CSS viewport (density 320, measured).
  //
  // The z-index is the maximum a 32-bit field allows: the dock sat at 100000 and was present, laid out
  // and `display:block` — the self-report proved it — yet nothing was painted, because the game's own
  // stage sits above that. There is no reason to be shy here; nothing else in the page uses the slot.
  root.style.cssText =
    "--dock-top:min(100px,20vh);position:fixed;top:var(--dock-top);left:6px;z-index:2147483647;" +
    "display:none;box-sizing:border-box";

  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.id = "ef2-dock-toggle";
  toggle.style.cssText =
    "display:block;box-sizing:border-box;width:26px;height:26px;padding:0;border-radius:13px;" +
    `border:1px solid ${STYLE.edge};background:${STYLE.frame};color:${STYLE.text};` +
    "font:14px/1 monospace;cursor:pointer;box-shadow:0 2px 6px #0006";

  const panel = document.createElement("div");
  panel.id = "ef2-dock-panel";
  panel.hidden = true;
  // Only the content scrolls. The header keeps its natural height when tabs wrap.
  panel.style.cssText =
    `display:none;flex-direction:column;margin-top:5px;width:268px;max-width:calc(100vw - 12px);` +
    `max-height:calc(100vh - var(--dock-top) - 37px);max-height:calc(100dvh - var(--dock-top) - 37px);` +
    `box-sizing:border-box;background:${STYLE.frame};color:${STYLE.text};` +
    `border:1px solid ${STYLE.edge};border-radius:8px;padding:8px;font:12px/1.45 monospace;` +
    "box-shadow:0 3px 12px #0008;overflow:hidden";

  const bar = document.createElement("div");
  bar.style.cssText = "display:flex;flex:none;align-items:flex-start;gap:4px;margin-bottom:7px";

  const tabsBox = document.createElement("div");
  tabsBox.style.cssText = "display:flex;flex:1;min-width:0;flex-wrap:wrap;gap:4px";

  const hide = document.createElement("button");
  hide.type = "button";
  hide.title = "收起";
  hide.textContent = "×";
  hide.style.cssText =
    "flex:none;padding:1px 6px;font:bold 14px/1.2 monospace;color:#eba9a0";

  const body = document.createElement("div");
  body.style.cssText = "min-height:0;min-width:0;overflow-y:auto;overscroll-behavior:contain";

  bar.append(tabsBox, hide);
  panel.append(bar, body);
  root.append(toggle, panel);
  document.body.append(root);

  // The dock floats over a canvas game that listens for pointer events on the document, so a tap on
  // empty panel space was landing on the game as well — aiming at nothing opened a menu behind the
  // panel. The buttons already stop propagation for themselves; the frame has to do it for the rest.
  for (const type of ["pointerdown", "pointerup", "click"]) {
    root.addEventListener(type, event => event.stopPropagation());
  }

  const tools = [];
  const nativeActivities = [];
  const buttons = new Map();
  let current = null;
  let open = false;
  let available = false;
  let reported = false;

  const remember = (key, value) => {
    try {
      window.localStorage.setItem(key, value);
    } catch (_) {
      /* private mode — the dock still works for this session, it just forgets */
    }
  };
  const recall = (key, fallback) => {
    try {
      const value = window.localStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (_) {
      return fallback;
    }
  };

  const paintToggle = () => {
    const busy = tools.find(tool => tool.isBusy?.()) ?? nativeActivities.find(tool => tool.isBusy());
    toggle.textContent = busy ? "▶" : "⚙";
    toggle.style.color = busy ? "#d7ffc4" : STYLE.text;
    toggle.style.borderColor = busy ? "#8fbf6a" : STYLE.edge;
    toggle.title = busy ? `${busy.label} 正在运行` : "工具";
  };

  const select = id => {
    const tool = tools.find(entry => entry.id === id);
    if (!tool || !tool.isAvailable()) return false;
    const changed = current !== id;
    current = id;
    remember("ef2ui.dock.tab", id);
    for (const [key, button] of buttons) {
      const active = key === id;
      button.style.background = active ? "#4a3a24" : "transparent";
      button.style.color = active ? "#ffe9b8" : STYLE.dim;
      button.style.borderColor = active ? STYLE.edge : "#5c4a33";
    }
    body.replaceChildren(tool.element);
    if (changed) body.scrollTop = 0;
    tool.refresh && tool.refresh();
    return true;
  };

  const setOpen = next => {
    open = next;
    remember("ef2ui.dock.open", next ? "1" : "0");
    panel.hidden = !next;
    panel.style.display = next ? "flex" : "none";
    if (!next) {
      if (current && tools.find(t => t.id === current && t.isBusy && t.isBusy())) paintToggle();
      return;
    }
    if (!current || !select(current)) {
      const first = tools.find(tool => tool.isAvailable());
      if (first) select(first.id);
    }
  };

  toggle.onpointerdown = event => event.stopPropagation();
  toggle.onclick = event => {
    event.stopPropagation();
    setOpen(!open);
  };
  hide.onpointerdown = event => event.stopPropagation();
  hide.onclick = event => {
    event.stopPropagation();
    setOpen(false);
  };

  const pump = () => {
    const live = tools.filter(tool => {
      let ok = false;
      try {
        ok = tool.isAvailable();
      } catch (_) {
        ok = false;
      }
      return ok;
    });
    for (const [id, button] of buttons) {
      const ok = live.some(tool => tool.id === id);
      button.disabled = !ok;
      button.style.opacity = ok ? "1" : "0.35";
      button.style.cursor = ok ? "pointer" : "default";
    }
    available = live.length > 0;
    // The toggle stays on screen even when every tool reports itself unavailable. It used to hide at
    // that point, which turned a broken install into an invisible one: the status tab — the only place
    // that says *why* nothing works — was behind the same entrance that had just disappeared. The tabs
    // that are unavailable are greyed out inside the panel instead.
    root.style.display = "block";

    // Self report. There is no console and no debug socket on a retail build, so when the dock is not
    // where it should be the only way to ask "is it the DOM, the viewport or the layering" is to leave
    // the answer somewhere readable afterwards.
    //
    // It refreshes instead of firing once: a one-shot report only says the dock was correct *at boot*,
    // which is exactly when the game has not drawn its stage yet. The counter tells a later reader
    // whether they are looking at the first paint or the steady state.
    //
    // `hit` is the deciding probe. `elementFromPoint` walks the real paint order over the toggle's
    // centre, so it separates the two failure modes that look identical on a screenshot:
    //   hit = our button  -> the DOM stack is right and nothing is painted: a compositing problem
    //   hit = someone else -> something is genuinely on top, and that element is named
    // Without it, "invisible but laid out" is a guess in both directions.
    if (reported < 40) {
      reported += 1;
      try {
        const rect = root.getBoundingClientRect();
        const button = toggle.getBoundingClientRect();
        const cs = window.getComputedStyle(toggle);
        const cx = button.left + button.width / 2;
        const cy = button.top + button.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        const name = node => (node ? `${node.tagName.toLowerCase()}#${node.id || "-"}.${(node.className && node.className.toString().slice(0, 24)) || "-"}` : "null");
        window.localStorage.setItem("ef2ui.diag", JSON.stringify({
          n: reported,
          live: live.length,
          tools: tools.map(tool => tool.id),
          display: root.style.display,
          rect: [Math.round(rect.left), Math.round(rect.top), Math.round(rect.width), Math.round(rect.height)],
          toggle: [Math.round(button.left), Math.round(button.top), Math.round(button.width), Math.round(button.height)],
          style: [cs.display, cs.visibility, cs.opacity, cs.backgroundColor, cs.borderTopWidth, cs.color, toggle.textContent],
          hit: name(hit),
          hitIsUs: hit === toggle || root.contains(hit),
          // The layer above the canvas is the whole question; the parent chain of whatever is on top
          // says how the game promoted it.
          hitZ: hit ? window.getComputedStyle(hit).zIndex : "-",
          hitPos: hit ? window.getComputedStyle(hit).position : "-",
          viewport: [window.innerWidth, window.innerHeight],
          dpr: window.devicePixelRatio,
          inBody: !!root.isConnected,
          parent: root.parentNode ? root.parentNode.tagName : "-",
        }));
      } catch (_) { /* storage may be closed; the visual check still stands */ }
    }
    paintToggle();
    if (!available) {
      if (open) setOpen(false);
      return;
    }
    if (open && (!current || !live.some(tool => tool.id === current))) select(live[0].id);
  };

  const dock = {
    // `element` must already be detached from the document; the dock owns where it gets mounted.
    register(tool) {
      if (tools.some(entry => entry.id === tool.id)) return;
      tools.push(tool);
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = tool.label;
      button.style.cssText =
        `flex:none;padding:2px 5px;border-radius:4px;border:1px solid #5c4a33;background:transparent;` +
        `color:${STYLE.dim};font:11px/1.3 monospace;cursor:pointer;white-space:nowrap`;
      button.onpointerdown = event => event.stopPropagation();
      button.onclick = event => {
        event.stopPropagation();
        select(tool.id);
      };
      buttons.set(tool.id, button);
      tabsBox.append(button);
      const rank = id => {
        const index = TAB_ORDER.indexOf(id);
        return index < 0 ? TAB_ORDER.length : index;
      };
      for (const [id, node] of [...buttons.entries()].sort((a, b) => rank(a[0]) - rank(b[0]))) {
        tabsBox.append(node);
      }
    },

    registerActivity(label, isBusy) {
      nativeActivities.push({ label, isBusy });
    },

    // Opens straight onto a tool — used by a panel that wants to announce itself on entry.
    focus(id) {
      if (!open) setOpen(true);
      select(id);
    },

    isOpen: () => open,
    close: () => setOpen(false),

    // Whether any tool is mid-run. The loader asks before applying an update, because applying one
    // reloads the page and a reload between two purchases of a 20-round run destroys the run — the
    // panel is gone, the account is somewhere in the middle, and nothing recorded where.
    isBusy() {
      return [...tools, ...nativeActivities].some(tool => {
        try {
          return !!(tool.isBusy && tool.isBusy());
        } catch (_) {
          return false;
        }
      });
    },
    start() {
      // Every bootstrap calls this and they all get the same singleton; only the first one may
      // install the poll loop, or availability would be recomputed once per bootstrap per tick.
      if (dock.started) return dock;
      dock.started = true;
      const saved = recall("ef2ui.dock.tab", "");
      if (saved) current = saved;
      if (recall("ef2ui.dock.open", "0") === "1") setOpen(true);
      pump();
      setInterval(pump, 400);
      return dock;
    },
  };

  window.__ef2dock = dock;
  return dock;
}

// Every panel is only good while its own screen is up, and getting there by hand costs two or three
// taps (菜单 → 英雄 → 招募) that the panel cannot do for the player. So each panel gets a button
// that just walks there — but *how* to walk is the game's business (`goHeroHire`, `MinePopup.show`),
// not this file's: those paths also refresh the sub-view data, move the bottom tab's selection and
// play the click sound, all of which a hand-rolled `currentView = ...` would leave behind.
//
// Shared here rather than copied into both panels so the give-up rule stays identical: both
// `show()` and `goHeroHire()` resolve *before* the view is mounted (the popup animates in, the
// sub-view switch waits on a menu click), so the promise resolving is not proof. Poll the same
// predicate the rest of the panel uses.
export async function openToolScreen(adapter, options = {}) {
  const timeout = options.timeout ?? 4000;
  const interval = options.interval ?? 120;
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const now = options.now ?? (() => Date.now());

  const onScreen = () => {
    try {
      return !!adapter.onScreen();
    } catch (_) {
      return false;
    }
  };

  if (onScreen()) return { ok: true, already: true };

  try {
    await adapter.openScreen();
  } catch (error) {
    return { ok: false, message: "打开失败：" + ((error && error.message) || error) };
  }

  const deadline = now() + timeout;
  while (now() < deadline) {
    if (onScreen()) return { ok: true };
    await sleep(interval);
  }
  // Still not there: usually the player is mid-battle, where the game keeps the menu bar hidden.
  // Saying so beats a silent no-op.
  return { ok: false, message: "没能打开，请先退回主界面再试" };
}
