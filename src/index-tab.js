import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { COLORS } from "./colors.js";

export async function mountIndex(root, id) {
  document.body.classList.add("index-host");
  const swatches = COLORS.map(
    (color) =>
      `<button type="button" class="swatch" data-color="${color.id}">${escapeHtml(color.name)}</button>`,
  ).join("");
  root.innerHTML = `
    <div class="index-shell" data-edge="left">
      <div class="index-face"><div class="index-tab" data-color="sun" role="button" tabindex="0"><span class="index-label">${escapeHtml("기본")}</span></div></div>
      <form class="index-editor" hidden>
        <input data-name type="text" maxlength="24" aria-label="그룹 이름" />
        <label class="index-check"><input data-pin type="checkbox" /> 항상위</label>
        <label class="index-check"><input data-hide type="checkbox" /> 숨김</label>
        <label class="index-check"><input data-spaces type="checkbox" /> 모든화면</label>
        <div class="index-swatches">${swatches}</div>
      </form>
    </div>
  `;
  const shell = root.querySelector(".index-shell");
  const tab = root.querySelector(".index-tab");
  const label = root.querySelector(".index-label");
  const form = root.querySelector(".index-editor");
  const nameInput = root.querySelector("[data-name]");
  const pinInput = root.querySelector("[data-pin]");
  const hideInput = root.querySelector("[data-hide]");
  const spacesInput = root.querySelector("[data-spaces]");
  let group = null;
  let selectedId = "";
  let editorOpen = false;
  let lastDown = 0;
  let hiddenAtDown = false;
  let showTimer = 0;
  let tail = Promise.resolve();
  let tucked = false;
  let peekReady = false;
  let dragging = false;
  let settling = false;
  let peekGen = 0;
  let hideTimer = 0;
  let watching = false;
  let formPointer = false;

  const paint = (next) => {
    group = next;
    if (!next) return;
    shell.dataset.edge = next.edge === "right" ? "right" : "left";
    tab.dataset.color = next.color;
    label.textContent = next.name || "그룹";
    tab.title = next.name || "그룹";
    tab.classList.toggle("is-shown", !next.hidden && selectedId === id);
    if (document.activeElement !== nameInput) nameInput.value = next.name || "";
    root.querySelectorAll(".index-swatches .swatch").forEach((swatch) => {
      swatch.classList.toggle("on", swatch.dataset.color === next.color);
    });
    if (!formPointer) {
      pinInput.checked = next.alwaysOnTop !== false;
      hideInput.checked = Boolean(next.autoHide);
      spacesInput.checked = Boolean(next.allSpaces);
    }
    if (!peekReady && next.autoHide) {
      tucked = true;
      shell.classList.add("is-peek");
    }
    peekReady = true;
  };

  const load = async () => {
    const [groups, selected] = await Promise.all([
      invoke("list_groups"),
      invoke("selected_group").catch(() => ""),
    ]);
    selectedId = String(selected || "");
    paint(groups.find((item) => item.id === id) || null);
  };

  const setEditor = async (open) => {
    editorOpen = open;
    form.hidden = !open;
    if (open) {
      window.clearTimeout(hideTimer);
      shell.classList.remove("is-peek");
      tucked = false;
    }
    await invoke("set_index_editor", { id, open });
    if (!open && tucked && group?.autoHide) {
      await invoke("set_index_peek", { id, editor: false, peeked: true });
      shell.classList.add("is-peek");
    }
    if (open) nameInput.focus();
  };

  const enqueue = (task) => {
    const run = tail.then(task, task);
    tail = run.then(
      () => {},
      () => {},
    );
    return run;
  };

  tab.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const now = Date.now();
    const isDouble = now - lastDown < 450;
    lastDown = now;
    if (isDouble) {
      window.clearTimeout(showTimer);
      const wasHidden = hiddenAtDown;
      void enqueue(() => invoke(wasHidden ? "show_group" : "toggle_group_hidden", { id }));
      return;
    }
    hiddenAtDown = Boolean(group?.hidden);
    window.clearTimeout(showTimer);
    showTimer = window.setTimeout(() => {
      void enqueue(() => invoke("show_group", { id }));
    }, 230);
    void dragOrClick(event);
  });
  tab.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    void setEditor(!editorOpen);
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void commit(group?.color);
  });
  form.addEventListener("pointerdown", () => {
    formPointer = true;
  });
  form.addEventListener("pointerup", () => {
    window.setTimeout(() => {
      formPointer = false;
    }, 0);
  });
  form.addEventListener("pointercancel", () => {
    formPointer = false;
  });
  form.addEventListener("click", (event) => {
    const swatch = event.target.closest?.(".swatch");
    if (!swatch || !group) return;
    event.preventDefault();
    void commit(swatch.dataset.color);
  });
  pinInput.addEventListener("change", () => void saveOptions());
  hideInput.addEventListener("change", () => void saveOptions());
  spacesInput.addEventListener("change", () => void saveOptions());
  nameInput.addEventListener("focusout", (event) => {
    if (closing || !editorOpen || formPointer) return;
    if (event.relatedTarget?.closest?.(".index-editor")) return;
    void commit(group?.color);
  });
  window.addEventListener("pointerdown", (event) => {
    if (!editorOpen || event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(".index-editor")) return;
    hideEditor();
  });
  void getCurrentWindow()
    .onFocusChanged(({ payload: focused }) => {
      if (!focused) hideEditor();
    })
    .catch(() => {});

  let closing = false;
  function hideEditor() {
    if (!editorOpen || closing) return;
    if (!group) {
      void setEditor(false);
      return;
    }
    void commit(group.color);
  }

  function armTuck() {
    if (hideTimer || tucked || !group?.autoHide || dragging || settling) return;
    hideTimer = window.setTimeout(() => void tuck(), 2000);
  }

  function ensureWatch() {
    if (watching || !group?.autoHide) return;
    watching = true;
    const tick = async () => {
      if (!group?.autoHide) {
        watching = false;
        return;
      }
      if (!dragging && !settling) {
        let inside = false;
        try {
          inside = await invoke("cursor_over_index");
        } catch {
          inside = false;
        }
        if (!group?.autoHide) {
          watching = false;
          return;
        }
        if (inside) {
          window.clearTimeout(hideTimer);
          hideTimer = 0;
          if (tucked) void reveal();
        } else if (!tucked) {
          armTuck();
        }
      }
      if (group?.autoHide) window.setTimeout(tick, 100);
      else watching = false;
    };
    window.setTimeout(tick, 100);
  }

  function applyChrome(alwaysOnTop, autoHide, allSpaces) {
    if (group) {
      group.alwaysOnTop = alwaysOnTop;
      group.autoHide = autoHide;
      group.allSpaces = allSpaces;
    }
    pinInput.checked = alwaysOnTop;
    hideInput.checked = autoHide;
    spacesInput.checked = allSpaces;
    if (!autoHide) {
      window.clearTimeout(hideTimer);
      hideTimer = 0;
      watching = false;
      if (tucked) void reveal();
      return;
    }
    ensureWatch();
  }

  async function reveal() {
    const gen = ++peekGen;
    window.clearTimeout(hideTimer);
    hideTimer = 0;
    settling = true;
    tucked = false;
    shell.classList.remove("is-peek");
    try {
      await invoke("set_index_peek", { id, editor: editorOpen, peeked: false });
    } finally {
      window.setTimeout(() => {
        if (gen !== peekGen) return;
        settling = false;
      }, 400);
    }
  }

  async function tuck() {
    hideTimer = 0;
    if (!group?.autoHide || dragging || settling || tucked) return;
    let inside = false;
    try {
      inside = await invoke("cursor_over_index");
    } catch {
      inside = false;
    }
    if (inside || !group?.autoHide) return;
    const gen = ++peekGen;
    tucked = true;
    editorOpen = false;
    form.hidden = true;
    shell.classList.add("is-peek");
    try {
      await invoke("set_index_peek", { id, editor: false, peeked: true });
      if (gen !== peekGen) return;
    } catch {
      if (gen === peekGen) tucked = false;
    }
  }

  async function saveOptions() {
    await invoke("set_index_options", {
      alwaysOnTop: pinInput.checked,
      autoHide: hideInput.checked,
      allSpaces: spacesInput.checked,
    });
  }
  async function commit(color) {
    if (!group || closing) return;
    closing = true;
    try {
      await invoke("update_group", { id, name: nameInput.value, color: color || group.color });
      await load();
      await setEditor(false);
    } catch {
      /* 저장에 실패하면 메뉴를 닫지 않습니다. */
    } finally {
      closing = false;
    }
  }

  async function dragOrClick(event) {
    dragging = true;
    window.clearTimeout(hideTimer);
    shell.classList.remove("is-peek");
    tucked = false;
    const originX = event.screenX;
    const originY = event.screenY;
    let moved = false;
    let stop = false;
    let last = null;
    const finish = () => {
      stop = true;
    };
    const onMove = (ev) => {
      if (Math.hypot(ev.screenX - originX, ev.screenY - originY) > 8) moved = true;
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("mouseup", finish);
    try {
      while (!stop) {
        const sample = await invoke("pointer_sample");
        last = sample;
        if (moved) await invoke("drag_index", { id, x: sample.x, y: sample.y, commit: false });
        if (stop) break;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    } finally {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("mouseup", finish);
      dragging = false;
    }
    if (!moved || !last) return;
    await invoke("drag_index", { id, x: last.x, y: last.y, commit: true });
    await load();
  }

  await listen("group-selected", (event) => {
    selectedId = String(event.payload || "");
    paint(group);
    if (selectedId && selectedId !== id) hideEditor();
  });
  await listen("index-chrome", (event) => {
    const payload = event.payload || {};
    const alwaysOnTop = typeof payload.alwaysOnTop === "boolean" ? payload.alwaysOnTop : payload.always_on_top !== false;
    const autoHide = typeof payload.autoHide === "boolean" ? payload.autoHide : Boolean(payload.auto_hide);
    const allSpaces = typeof payload.allSpaces === "boolean" ? payload.allSpaces : Boolean(payload.all_spaces);
    applyChrome(alwaysOnTop, autoHide, allSpaces);
  });
  await listen("group-meta", () => void load());
  await listen("library-changed", () => void load());
  await load();
  if (group?.autoHide) ensureWatch();
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}
