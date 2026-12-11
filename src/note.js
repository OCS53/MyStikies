import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { COLORS, formatNoteDates, formatNoteDateTitle, formatWhen } from "./colors.js";
import { claimUrlOpen, clearClipSelection, clipSource, editClip, editorIsEmpty, handleEditorEnter, insertEditorContent, insertSheet, insertTask, isRecordingPaste, onEditorPointerDown, paintClip, pasteRecording, promoteNumberedLine, RECORDING_MARKER, removeClip, selectClip, selectedClip, stageClip, takeRecordingMarker, urlAtPoint, watchUrlHover } from "./editor-input.js";

const FONT_SIZES = [10, 11, 12, 13, 14, 15, 16, 18, 20, 22, 24, 28, 32, 36, 48];

export async function mountNote(root, id) {
  root.innerHTML = noteTemplate();
  const paper = root.querySelector(".paper");
  const editor = root.querySelector(".editor");
  const pin = root.querySelector('[data-act="pin"]');
  const status = root.querySelector(".status");
  const reminder = root.querySelector(".reminder");
  let note = null;
  let ready = false;
  let saveTimer = 0;
  let saving = false;
  let sliderRoom = null;
  let sliderTicket = 0;
  let frameChain = Promise.resolve();

  const toast = (message, ms = 2600) => {
    const el = root.querySelector(".toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("show"), ms);
  };

  const showAiBusy = async (message) => {
    const panel = root.querySelector("[data-ai-busy]");
    panel.querySelector("[data-ai-busy-text]").textContent = message;
    panel.hidden = false;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  };
  const hideAiBusy = () => {
    const panel = root.querySelector("[data-ai-busy]");
    if (panel) panel.hidden = true;
  };

  const apply = (next) => {
    note = next;
    paper.dataset.color = next.color;
    paper.classList.toggle("collapsed", next.collapsed);
    paper.classList.toggle("is-locked", next.locked);
    if (!next.collapsed) sliderRoom = null;
    paintFont(editor, next);
    const alpha = clampOpacity(next.opacity);
    paper.style.setProperty("--note-alpha", String(alpha));
    const slider = root.querySelector("[data-opacity]");
    const opacityLabel = root.querySelector("[data-opacity-label]");
    if (slider && document.activeElement !== slider) slider.value = String(Math.round(alpha * 100));
    if (opacityLabel) opacityLabel.textContent = `${Math.round(alpha * 100)}%`;
    const opacityButton = root.querySelector('[data-act="opacity"]');
    if (opacityButton) opacityButton.title = `투명도 ${Math.round(alpha * 100)}%`;
    pin.classList.toggle("on", next.pinned);
    pin.title = next.pinned ? "항상 위 해제" : "항상 위";
    root.querySelectorAll('[data-act="lock"]').forEach((lock) => {
      lock.classList.toggle("on", next.locked);
      lock.title = next.locked ? "잠금 해제" : "잠금";
    });
    const titleInput = root.querySelector("[data-title]");
    const titleFrozen = Boolean(next.collapsed || next.locked);
    if (titleInput) {
      titleInput.readOnly = titleFrozen;
      titleInput.tabIndex = titleFrozen ? -1 : 0;
      if (titleFrozen && document.activeElement === titleInput) titleInput.blur();
      if (document.activeElement !== titleInput) titleInput.value = next.title || "";
    }
    const tagInput = root.querySelector("[data-tag-input]");
    if (tagInput) tagInput.disabled = Boolean(next.locked);
    if (next.locked && document.activeElement === editor) editor.blur();
    paintTags(root, next.tags || []);
    editor.classList.toggle("is-empty", editorIsEmpty(editor));
    if (next.remindAtMs) {
      reminder.hidden = false;
      reminder.textContent = `${formatWhen(next.remindAtMs)}에 다시 열기`;
    } else {
      reminder.hidden = true;
    }
    status.textContent = formatNoteDates(next.createdAtMs, next.updatedAtMs);
    status.title = formatNoteDateTitle(next.createdAtMs, next.updatedAtMs);
  };

  const loadAssets = async () => {
    const assets = await invoke("note_assets", { noteId: id });
    const map = new Map(assets.map((asset) => [asset.id, asset]));
    editor.querySelectorAll("img").forEach((img) => {
      const asset = map.get(img.dataset.assetId || "");
      if (!asset) {
        if (!img.src.startsWith("data:") && !img.src.startsWith("blob:")) img.remove();
        return;
      }
      img.src = `data:${asset.mime};base64,${asset.dataBase64}`;
    });
    editor.querySelectorAll(".clip").forEach((clip) => {
      const asset = map.get(clip.dataset.assetId || "");
      if (asset?.mime?.startsWith("audio/")) {
        paintClip(clip, `data:${asset.mime};base64,${asset.dataBase64}`);
        return;
      }
      const audio = clip.querySelector("audio");
      const inline = audio?.getAttribute("src") || "";
      if (inline.startsWith("data:audio/") || inline.startsWith("blob:")) {
        paintClip(clip, inline);
        return;
      }
      if (clipSource(clip)) {
        paintClip(clip);
        return;
      }
      clip.remove();
    });
    syncTasks(editor);
  };

  const reload = async () => {
    const next = await invoke("get_note", { id });
    const hadFocus = document.activeElement === editor;
    const html = next.bodyHtml || "";
    if (editor.innerHTML !== html && document.activeElement !== editor) {
      editor.innerHTML = html;
      await loadAssets();
    } else if (!ready) {
      editor.innerHTML = html;
      await loadAssets();
    }
    apply(next);
    if (hadFocus) editor.focus();
  };

  try {
    await reload();
    ready = true;
  } catch (error) {
    paper.innerHTML = `<p class="load-error">노트를 열지 못했습니다.<br>${escapeHtml(String(error))}</p>`;
    return;
  }

  const flushSave = async () => {
    if (!ready || saving) return;
    clearTimeout(saveTimer);
    const bodyHtml = serialise(editor);
    const title = root.querySelector("[data-title]")?.value.trim() || "";
    if (note && note.bodyHtml === bodyHtml && note.title === title) return;
    saving = true;
    try {
      await invoke("save_note", { id, title, bodyHtml });
      note = { ...note, title, bodyHtml, updatedAtMs: Date.now() };
      status.textContent = formatNoteDates(note.createdAtMs, note.updatedAtMs);
      status.title = formatNoteDateTitle(note.createdAtMs, note.updatedAtMs);
    } catch (error) {
      toast(String(error));
    } finally {
      saving = false;
    }
  };

  const scheduleSave = () => {
    editor.classList.toggle("is-empty", editorIsEmpty(editor));
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void flushSave(), 220);
  };

  const titleFrozen = () => Boolean(note?.collapsed || note?.locked);
  editor.addEventListener("beforeinput", (event) => {
    if (note?.locked) event.preventDefault();
  }, true);
  editor.addEventListener("input", (event) => {
    if (note?.locked) return;
    if (!event.isComposing && takeRecordingMarker(editor)) {
      void pasteRecording(editor, id, invoke, toast).then(() => {
        if (ready) scheduleSave();
      });
    }
    if (!event.isComposing) promoteNumberedLine(editor);
    if (ready) scheduleSave();
  });
  editor.addEventListener("compositionend", () => {
    if (note?.locked) return;
    promoteNumberedLine(editor);
    if (ready) scheduleSave();
  });
  editor.addEventListener("keydown", (event) => {
    if (note?.locked) {
      const typing = !event.metaKey && !event.ctrlKey && !event.altKey && event.key.length === 1;
      const editing = event.key === "Backspace" || event.key === "Delete" || event.key === "Enter" || typing;
      const command = (event.metaKey || event.ctrlKey) && !["a", "c", "A", "C"].includes(event.key);
      if (editing || command) event.preventDefault();
      return;
    }
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const clip = selectedClip(editor);
      if (clip) {
        event.preventDefault();
        removeClip(clip);
        if (ready) scheduleSave();
        return;
      }
    }
    if (handleEditorEnter(editor, event) && ready) scheduleSave();
  });
  editor.addEventListener("copy", (event) => {
    const clip = selectedClip(editor);
    if (!clip) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", RECORDING_MARKER);
    event.clipboardData?.setData("text/html", `<div data-stikies-recording="1"></div>`);
    void stageClip(clip, invoke);
  });
  editor.addEventListener("cut", (event) => {
    if (note?.locked) {
      event.preventDefault();
      return;
    }
    const clip = selectedClip(editor);
    if (!clip) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", RECORDING_MARKER);
    event.clipboardData?.setData("text/html", `<div data-stikies-recording="1"></div>`);
    void stageClip(clip, invoke).then((ok) => {
      if (!ok) {
        toast("녹음을 복사하지 못했습니다");
        return;
      }
      removeClip(clip);
      if (ready) scheduleSave();
    });
  });
  editor.addEventListener("focusout", () => void flushSave());

  editor.addEventListener("paste", (event) => {
    if (note?.locked) {
      event.preventDefault();
      toast("잠긴 메모는 수정할 수 없습니다");
      return;
    }
    void onPaste(event, editor, id, toast, scheduleSave);
  });
  let pendingLinkId = "";
  const recentLinks = new Set();
  const allowNoteDrop = (event) => {
    const types = [...event.dataTransfer?.types || []];
    const file = types.includes("Files");
    const text = types.includes("text/plain") || types.includes("text/uri-list");
    return Boolean(pendingLinkId) || file || text;
  };
  paper.addEventListener("dragenter", (event) => {
    if (!allowNoteDrop(event)) return;
    event.preventDefault();
  });
  paper.addEventListener("dragover", (event) => {
    if (!allowNoteDrop(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    paper.classList.add("drop-target");
    const types = [...event.dataTransfer?.types || []];
    const text = types.includes("text/plain") || types.includes("text/uri-list") || pendingLinkId;
    if (!text || !editor.contains(event.target)) return;
    const range = document.caretRangeFromPoint?.(event.clientX, event.clientY);
    if (!range || !editor.contains(range.startContainer)) return;
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  paper.addEventListener("dragleave", (event) => {
    if (!paper.contains(event.relatedTarget)) paper.classList.remove("drop-target");
  });
  paper.addEventListener("drop", (event) => {
    paper.classList.remove("drop-target");
    if (note?.locked) {
      event.preventDefault();
      toast("잠긴 메모는 수정할 수 없습니다");
      return;
    }
    void onNoteDrop(event);
  });
  let clipMenuClip = null;
  editor.addEventListener("mousedown", (event) => {
    const play = event.target.closest?.("[data-act='play-clip']");
    if (play) {
      event.preventDefault();
      openClip(play.closest(".clip"));
      return;
    }
    const clip = event.target.closest?.(".clip");
    if (clip && editor.contains(clip)) {
      event.preventDefault();
      editor.focus();
      selectClip(clip);
      return;
    }
    if (note?.locked && event.target.closest?.(".box, .sheet-add")) {
      event.preventDefault();
      return;
    }
    clearClipSelection(editor);
    if (onEditorPointerDown(editor, event) && ready && !note?.locked) scheduleSave();
  });
  watchUrlHover(editor);
  const openCtrlUrl = (event) => {
    if (!event.ctrlKey) return false;
    const url = urlAtPoint(editor, event);
    if (!url) return false;
    event.preventDefault();
    if (claimUrlOpen(url)) invoke("open_url", { url }).catch((error) => toast(String(error)));
    return true;
  };
  editor.addEventListener("click", (event) => {
    const link = event.target.closest?.("a");
    if (link?.classList.contains("note-link") && editor.contains(link)) {
      event.preventDefault();
      const targetId = link.dataset.noteId;
      if (targetId && targetId !== id) {
        invoke("focus_note", { id: targetId }).catch((error) => toast(String(error)));
      }
      return;
    }
    if (link && editor.contains(link)) event.preventDefault();
    openCtrlUrl(event);
  });

  root.querySelectorAll(".edge").forEach((edge) => {
    edge.addEventListener("pointerdown", (event) => {
      if (paper.classList.contains("collapsed") || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const dir = edge.dataset.dir;
      const mac = /Mac/i.test(navigator.platform);
      void (async () => {
        if (mac) {
          await resizeManually(dir);
          return;
        }
        try {
          await getCurrentWindow().startResizeDragging(dir);
        } catch {
          await resizeManually(dir);
        }
      })();
    });
  });
  const menuTip = root.querySelector("[data-menu-tip]");
  const menuToggle = root.querySelector("[data-act='toolbar']");
  const placeMenuTip = () => {
    const button = menuToggle.getBoundingClientRect();
    const host = paper.getBoundingClientRect();
    menuTip.style.top = `${button.bottom - host.top + 6}px`;
    menuTip.style.left = `${button.right - host.left}px`;
  };
  menuToggle.addEventListener("pointerenter", () => {
    placeMenuTip();
    menuTip.hidden = false;
  });
  menuToggle.addEventListener("pointerleave", () => {
    menuTip.hidden = true;
  });
  root.querySelector(".top").addEventListener("dblclick", (event) => {
    if (event.target.closest("button, .link-handle, .opacity-toggle")) return;
    if (event.target.closest("[data-title]")) event.preventDefault();
    const collapsed = !note.collapsed;
    invoke("set_note_collapsed", { id, collapsed })
      .then(() => apply({ ...note, collapsed }))
      .catch((error) => toast(String(error)));
  });

  const enqueueFrame = (task) => {
    frameChain = frameChain.then(task, task);
    return frameChain;
  };
  const growForOpacity = async (pop, anchor) => {
    if (sliderRoom || !note?.collapsed) return false;
    const full = opacityPopoverHeight(pop);
    const rect = anchor.getBoundingClientRect();
    const needed = Math.ceil(rect.bottom + 6 + full + 16);
    const geom = await invoke("window_geom");
    const scale = geom.scale || 1;
    if (needed * scale <= geom.height + scale) return false;
    const win = getCurrentWindow();
    const monitor = await currentMonitor().catch(() => null);
    let top = geom.y;
    if (monitor?.workArea) {
      const workTop = monitor.workArea.position.y;
      const workBottom = workTop + monitor.workArea.size.height;
      if (top + needed * scale > workBottom) top = Math.max(workTop, workBottom - needed * scale);
    }
    sliderRoom = {
      height: geom.height / scale,
      dy: (top - geom.y) / scale,
    };
    if (Math.abs(top - geom.y) > 0.5) await win.setPosition(new LogicalPosition(geom.x / scale, top / scale));
    await win.setSize(new LogicalSize(geom.width / scale, needed));
    return true;
  };
  const restoreSliderRoom = async () => {
    const room = sliderRoom;
    sliderRoom = null;
    if (!room || !note?.collapsed) return;
    const geom = await invoke("window_geom");
    const scale = geom.scale || 1;
    const win = getCurrentWindow();
    if (Math.abs(room.dy) > 0.5) {
      await win.setPosition(new LogicalPosition(geom.x / scale, geom.y / scale - room.dy));
    }
    await win.setSize(new LogicalSize(geom.width / scale, room.height));
  };
  const closePopovers = () => {
    const opacityOpen = !root.querySelector('[data-pop="opacity"]')?.hidden;
    sliderTicket += 1;
    root.querySelectorAll(".popover").forEach((el) => {
      el.hidden = true;
    });
    const clipAudio = root.querySelector("[data-clip-audio]");
    clipAudio?.pause();
    root.querySelector('[data-act="opacity"]')?.classList.remove("on");
    if (opacityOpen) void enqueueFrame(() => restoreSliderRoom());
  };

  document.addEventListener("pointerdown", (event) => {
    const pop = root.querySelector('[data-pop="opacity"]');
    if (!pop || pop.hidden) return;
    const el = event.target instanceof Element ? event.target : event.target?.parentElement;
    if (el?.closest('[data-pop="opacity"], [data-act="opacity"]')) return;
    closePopovers();
  });

  const openClip = (clip) => {
    const src = clipSource(clip);
    const pop = root.querySelector('[data-pop="clip"]');
    const audio = pop?.querySelector("audio");
    if (!pop || !audio || !clip) return;
    if (!src) {
      toast("녹음을 찾지 못했습니다");
      return;
    }
    const same = !pop.hidden && pop.dataset.assetId === (clip.dataset.assetId || "");
    closePopovers();
    if (same) return;
    pop.dataset.assetId = clip.dataset.assetId || "";
    audio.src = src;
    const rect = clip.getBoundingClientRect();
    placeContext(pop, rect.left, rect.bottom + 6);
    audio.play().catch(() => toast("이 녹음은 재생할 수 없습니다"));
  };
  const togglePopover = async (name, anchor) => {
    const pop = root.querySelector(`[data-pop="${name}"]`);
    const willOpen = pop.hidden;
    closePopovers();
    if (!willOpen) return;
    const ticket = sliderTicket;
    let preferFull = false;
    if (name === "opacity" && note?.collapsed) {
      try {
        preferFull = await enqueueFrame(() => growForOpacity(pop, anchor));
      } catch {
        preferFull = false;
      }
      if (ticket !== sliderTicket) {
        await enqueueFrame(() => restoreSliderRoom());
        return;
      }
    }
    placePopover(pop, anchor, preferFull);
  };

  root.addEventListener("click", (event) => {
    const action = event.target.closest?.("[data-act]")?.dataset.act;
    if (!action) {
      if (!event.target.closest(".popover")) closePopovers();
      return;
    }
    if (action === "play-clip") {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (action === "untag") {
      event.stopPropagation();
      if (note?.locked) {
        toast("잠긴 메모는 수정할 수 없습니다");
        return;
      }
      const tag = event.target.closest("[data-tag]")?.dataset.tag;
      const next = (note.tags || []).filter((item) => item !== tag);
      invoke("set_note_tags", { id, tags: next })
        .then((tags) => apply({ ...note, tags }))
        .catch((error) => toast(String(error)));
      return;
    }
    if (action === "font-size") {
      event.stopPropagation();
      const anchor = event.target.closest("[data-act]");
      const menu = root.querySelector('[data-pop="sizes"]');
      const rect = anchor.getBoundingClientRect();
      const willOpen = menu.hidden;
      closePopovers();
      if (!willOpen) return;
      const size = currentSize(note);
      menu.querySelectorAll("[data-act]").forEach((button) => {
        button.classList.toggle("on", Number(button.dataset.act.slice(5)) === size);
      });
      placeContext(menu, rect.left, rect.bottom + 6);
      return;
    }
    if (action === "seal") {
      event.stopPropagation();
      closePopovers();
      const pop = root.querySelector('[data-pop="seal"]');
      const label = pop.querySelector("[data-seal-label]");
      label.value = "보호된 메모";
      pop.querySelector("[data-seal-a]").value = "";
      pop.querySelector("[data-seal-b]").value = "";
      const err = pop.querySelector("[data-seal-error]");
      err.hidden = true;
      err.textContent = "";
      placePopover(pop, event.target.closest("[data-act]") || event.target);
      label.focus();
      label.select();
      return;
    }
    if (action === "seal-save") {
      event.stopPropagation();
      const label = root.querySelector("[data-seal-label]").value.trim() || "보호된 메모";
      const first = root.querySelector("[data-seal-a]").value.trim();
      const second = root.querySelector("[data-seal-b]").value.trim();
      const err = root.querySelector("[data-seal-error]");
      if (!first || !second) {
        err.hidden = false;
        err.textContent = "암호를 입력하세요";
        return;
      }
      if (first !== second) {
        err.hidden = false;
        err.textContent = "암호가 서로 다릅니다";
        return;
      }
      invoke("seal_note", { id, label, password: first }).catch((error) => {
        err.hidden = false;
        err.textContent = String(error);
      });
      return;
    }
    if (action === "opacity" || action === "color") {
      if (action === "color" && note?.locked) {
        event.stopPropagation();
        toast("잠긴 메모는 수정할 수 없습니다");
        return;
      }
      event.stopPropagation();
      const anchor = event.target.closest("[data-act]") || event.target;
      void togglePopover(action, anchor).then(() => {
        const opacityOpen = action === "opacity" && !root.querySelector('[data-pop="opacity"]').hidden;
        root.querySelector('[data-act="opacity"]')?.classList.toggle("on", opacityOpen);
        if (opacityOpen) root.querySelector("[data-opacity]")?.focus();
      });
      return;
    }
    if (action === "clip-copy" || action === "clip-cut" || action === "clip-paste" || action === "clip-delete") {
      event.preventDefault();
      event.stopPropagation();
      const clip = clipMenuClip || selectedClip(editor);
      closePopovers();
      void editClip(action, clip, editor, id, invoke, toast, () => {
        if (ready) scheduleSave();
      });
      return;
    }
    if (action === "toolbar") {
      event.preventDefault();
      event.stopPropagation();
      const bar = root.querySelector(".toolbar");
      const collapsed = bar.classList.toggle("is-collapsed");
      const button = bar.querySelector("[data-act='toolbar']");
      button.setAttribute("aria-label", "메뉴확장");
      button.setAttribute("aria-expanded", String(!collapsed));
      return;
    }
    if (action === "remind") {
      event.stopPropagation();
      fillRemindFields();
      const rect = (event.target.closest("[data-act]") || event.target).getBoundingClientRect();
      closePopovers();
      placeContext(root.querySelector('[data-pop="remind"]'), rect.left, rect.bottom + 6);
      return;
    }
    closePopovers();
    void runAction(action);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closePopovers();
    if (event.altKey || event.isComposing || !(event.metaKey || event.ctrlKey)) return;
    const plus = event.key === "+" || event.key === "=" || event.code === "NumpadAdd";
    const minus = event.key === "-" || event.key === "_" || event.code === "NumpadSubtract";
    if (!plus && !minus) return;
    event.preventDefault();
    if (note?.locked) {
      toast("잠긴 메모는 수정할 수 없습니다");
      return;
    }
    const next = Math.min(96, Math.max(8, currentSize(note) + (plus ? 1 : -1)));
    void setFontSize(next);
  });

  let fontWatch = 0;
  const setFontSize = async (size) => {
    const style = fontPayload(note, { size });
    await invoke("set_note_font", { id, style });
    apply({ ...note, fontStyle: style });
  };
  const watchFontPanel = () => {
    clearInterval(fontWatch);
    fontWatch = setInterval(() => {
      invoke("note_font_panel_state")
        .then((state) => {
          if (!state) return;
          if (state.open || state.style?.size) apply({ ...note, fontStyle: state.style });
          if (!state.open) clearInterval(fontWatch);
        })
        .catch(() => clearInterval(fontWatch));
    }, 140);
  };

  let mediaRecorder = null;
  let recordStream = null;
  let recordContext = null;
  let recordingBusy = false;
  const recordButton = root.querySelector('[data-act="record"]');
  const setRecording = (on) => {
    recordButton.classList.toggle("recording", on);
    recordButton.title = on ? "녹음 중지" : "녹음";
    root.querySelector("[data-act='toolbar']")?.classList.toggle("recording", on);
  };
  async function toggleRecording() {
    if (mediaRecorder?.state === "recording") {
      mediaRecorder.stop();
      return;
    }
    if (recordingBusy) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast("이 환경에서는 녹음할 수 없습니다");
      return;
    }
    recordingBusy = true;
    let stream;
    try {
      const profile = await recordingProfile();
      const opened = await openMic(profile);
      stream = opened.recorded;
      const mime = recorderMime();
      const recorder = createRecorder(opened.recorded, mime, profile.bits);
      const chunks = [];
      mediaRecorder = recorder;
      recordStream = opened.mic;
      recordContext = opened.context;
      setRecording(true);
      const release = () => {
        opened.mic.getTracks().forEach((track) => track.stop());
        if (opened.recorded !== opened.mic) opened.recorded.getTracks().forEach((track) => track.stop());
        opened.context?.close().catch(() => {});
        if (recordStream === opened.mic) recordStream = null;
        if (recordContext === opened.context) recordContext = null;
      };
      recorder.addEventListener("dataavailable", (event) => {
        if (event.data?.size) chunks.push(event.data);
      });
      recorder.addEventListener("stop", () => {
        release();
        if (mediaRecorder === recorder) mediaRecorder = null;
        recordingBusy = false;
        setRecording(false);
        const blob = new Blob(chunks, { type: (recorder.mimeType || mime || "audio/webm").split(";")[0] });
        void saveRecording(blob);
      });
      recorder.start();
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop());
      recordStream?.getTracks().forEach((track) => track.stop());
      recordContext?.close().catch(() => {});
      recordStream = null;
      recordContext = null;
      recordingBusy = false;
      setRecording(false);
      toast(error?.name === "NotAllowedError" ? "마이크 사용을 허용해 주세요" : "녹음을 시작하지 못했습니다");
    }
  }
  async function saveRecording(blob) {
    if (note?.locked) {
      toast("잠긴 메모는 수정할 수 없습니다");
      return;
    }
    if (!blob.size) {
      toast("녹음된 소리가 없습니다");
      return;
    }
    try {
      const dataBase64 = await blobToBase64(blob);
      const mime = blob.type.startsWith("audio/") ? blob.type : "audio/webm";
      const saved = await invoke("save_asset", { noteId: id, mime, dataBase64 });
      insertClip(editor, saved.id, `data:${saved.mime};base64,${dataBase64}`);
      scheduleSave();
    } catch (error) {
      toast(String(error));
    }
  }
  window.addEventListener("pagehide", () => {
    recordStream?.getTracks().forEach((track) => track.stop());
    recordContext?.close().catch(() => {});
  });

  const refreshAiIcons = async () => {
    let aiOn = false;
    let autoTitle = false;
    try {
      const settings = await invoke("get_settings");
      aiOn = Boolean(settings?.aiEnabled);
      autoTitle = Boolean(settings?.aiAutoTitle);
    } catch {
      aiOn = false;
      autoTitle = false;
    }
    const titleButton = root.querySelector('[data-act="title"]');
    const summaryButton = root.querySelector('[data-act="summary"]');
    if (titleButton) titleButton.hidden = !(aiOn && autoTitle);
    if (summaryButton) summaryButton.hidden = !aiOn;
  };
  window.addEventListener("focus", () => void refreshAiIcons());
  void refreshAiIcons();

  async function suggestTitle() {
    const titleInput = root.querySelector("[data-title]");
    const writeTitle = async (value) => {
      titleInput.value = value;
      if (saving) scheduleSave();
      else await flushSave();
    };
    const text = (editor.innerText || "").replace(/\u00a0/g, " ").trim();
    if (editorIsEmpty(editor) || !text) {
      await writeTitle("빈 메모");
      return;
    }
    await showAiBusy("제목을 만드는 중입니다");
    try {
      const title = String(await invoke("suggest_title", { text })).trim();
      await writeTitle([...title].slice(0, 20).join("") || "빈 메모");
      toast("제목을 넣었습니다");
    } catch (error) {
      toast(String(error));
    } finally {
      hideAiBusy();
    }
  }

  async function summarizeNote() {
    const text = (editor.innerText || "").replace(/\u00a0/g, " ").trim();
    if (editorIsEmpty(editor) || !text) {
      toast("요약할 글이 없습니다");
      return;
    }
    const title = root.querySelector("[data-title]")?.value.trim() || "";
    await showAiBusy("요약하는 중입니다");
    try {
      await flushSave();
      await invoke("summarize_note", { id, text, title });
      toast("요약을 새 메모로 만들었습니다");
    } catch (error) {
      toast(String(error));
    } finally {
      hideAiBusy();
    }
  }

  async function polishSelection() {
    const text = polishRange?.toString().replace(/\u00a0/g, " ").trim() || "";
    if (!text || !polishRange || !editor.contains(polishRange.startContainer)) {
      toast("다듬을 글을 선택하세요");
      return;
    }
    await showAiBusy("글을 다듬는 중입니다");
    try {
      const polished = await invoke("polish_selection", { text });
      if (!editor.contains(polishRange.startContainer)) {
        toast("선택을 유지하지 못했습니다");
        return;
      }
      polishRange.deleteContents();
      polishRange.insertNode(document.createTextNode(polished));
      polishRange.collapse(false);
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(polishRange);
      scheduleSave();
      toast("다듬었습니다");
    } catch (error) {
      toast(String(error));
    } finally {
      hideAiBusy();
    }
  }

  async function runAction(action) {
    const changesNote = action === "record"
      || action === "task"
      || action === "table"
      || action === "paste"
      || action === "polish"
      || action === "title"
      || action === "font"
      || action === "remind-save"
      || action === "remind-clear"
      || action.startsWith("size-")
      || action.startsWith("color-");
    if (note?.locked && changesNote) {
      toast("잠긴 메모는 수정할 수 없습니다");
      return;
    }
    try {
      if (action === "record") {
        await toggleRecording();
      } else if (action === "lock") {
        const locked = !note.locked;
        if (locked) {
          await flushSave();
          closePopovers();
          const bar = root.querySelector(".toolbar");
          bar?.classList.add("is-collapsed");
          bar?.querySelector("[data-act='toolbar']")?.setAttribute("aria-expanded", "false");
          const tip = root.querySelector("[data-menu-tip]");
          if (tip) tip.hidden = true;
        }
        await invoke("set_note_locked", { id, locked });
        apply({ ...note, locked });
      } else if (action === "pin") {
        const pinned = !note.pinned;
        await invoke("set_note_pinned", { id, pinned });
        apply({ ...note, pinned });
      } else if (action === "close") {
        await flushSave();
        await invoke("dismiss_note", { id });
      } else if (action === "task") {
        insertTask(editor);
        scheduleSave();
      } else if (action === "table") {
        insertSheet(editor);
        scheduleSave();
      } else if (action === "paste") {
        await pasteFromSystem(editor, id, toast);
        scheduleSave();
      } else if (action === "polish") {
        await polishSelection();
      } else if (action === "title") {
        await suggestTitle();
      } else if (action === "summary") {
        await summarizeNote();
      } else if (action === "duplicate") {
        await flushSave();
        await invoke("duplicate_note", { id });
      } else if (action === "list") {
        await flushSave();
        await invoke("dock_note", { id });
      } else if (action === "font") {
        const live = await invoke("open_note_font_panel", { id });
        if (live) watchFontPanel();
        else apply(await invoke("get_note", { id }));
      } else if (action.startsWith("size-")) {
        await setFontSize(Number(action.slice(5)));
      } else if (action === "remind-save") {
        const hour = Number(root.querySelector("[data-remind-hour]").value);
        const minute = Number(root.querySelector("[data-remind-minute]").value);
        await setReminder(nextClock(hour, minute));
      } else if (action === "remind-clear") {
        await setReminder(null);
      } else if (action === "archive") {
        await flushSave();
        await invoke("archive_note", { id });
      } else if (action.startsWith("color-")) {
        const color = action.slice("color-".length);
        await invoke("set_note_color", { id, color });
        apply({ ...note, color });
      }
    } catch (error) {
      toast(String(error));
    }
  }

  function fillRemindFields() {
    const when = note.remindAtMs ? new Date(note.remindAtMs) : new Date(Date.now() + 60 * 1000);
    root.querySelector("[data-remind-hour]").value = String(when.getHours());
    root.querySelector("[data-remind-minute]").value = String(when.getMinutes());
  }

  async function setReminder(remindAtMs) {
    await invoke("set_reminder", { id, remindAtMs });
    apply({ ...note, remindAtMs });
  }

  const slider = root.querySelector("[data-opacity]");
  let opacityTimer = 0;
  const sealPop = root.querySelector('[data-pop="seal"]');
  sealPop.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    root.querySelector("[data-act='seal-save']").click();
  });
  sealPop.querySelectorAll("input").forEach((input) => {
    input.addEventListener("pointerdown", (event) => event.stopPropagation());
  });
  slider.addEventListener("pointerdown", (event) => event.stopPropagation());
  slider.addEventListener("input", () => {
    const opacity = clampOpacity(Number(slider.value) / 100);
    apply({ ...note, opacity });
    clearTimeout(opacityTimer);
    opacityTimer = setTimeout(() => {
      invoke("set_note_opacity", { id, opacity }).catch((error) => toast(String(error)));
    }, 120);
  });

  const titleInput = root.querySelector("[data-title]");
  titleInput.addEventListener("input", () => {
    if (ready && !titleFrozen()) scheduleSave();
  });
  titleInput.addEventListener("focus", () => {
    if (!titleFrozen()) return;
    setTimeout(() => {
      if (titleFrozen() && document.activeElement === titleInput) titleInput.blur();
    }, 0);
  });
  titleInput.addEventListener("focusout", () => void flushSave());
  titleInput.addEventListener("keydown", (event) => {
    if (titleFrozen()) {
      event.preventDefault();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      editor.focus();
    }
  });
  titleInput.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    if (titleFrozen()) {
      event.preventDefault();
      titleInput.blur();
      void dragNoteFromTitle();
      return;
    }
    if (document.activeElement === titleInput) return;
    event.preventDefault();
    void dragNoteFromTitle();
  });

  async function dragNoteFromTitle() {
    let before = null;
    try {
      before = await invoke("window_geom");
      await getCurrentWindow().startDragging();
    } catch {
      if (!titleFrozen()) titleInput.focus();
      return;
    }
    const after = await invoke("window_geom").catch(() => null);
    const stayed = !before || !after || (Math.abs(after.x - before.x) < 3 && Math.abs(after.y - before.y) < 3);
    if (stayed && !titleFrozen()) titleInput.focus();
  }

  const tagInput = root.querySelector("[data-tag-input]");
  const commitTag = async () => {
    if (note?.locked) {
      tagInput.value = "";
      return;
    }
    const value = tagInput.value.trim().replace(/^#/, "").trim();
    tagInput.value = "";
    if (!value) return;
    try {
      const tags = await invoke("set_note_tags", { id, tags: [...(note.tags || []), value] });
      apply({ ...note, tags });
    } catch (error) {
      toast(String(error));
    }
  };
  tagInput.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      void commitTag();
    } else if (event.key === "Backspace" && !tagInput.value && note.tags?.length) {
      event.preventDefault();
      invoke("set_note_tags", { id, tags: note.tags.slice(0, -1) })
        .then((tags) => apply({ ...note, tags }))
        .catch((error) => toast(String(error)));
    }
  });
  tagInput.addEventListener("blur", () => void commitTag());

  const grip = root.querySelector(".link-handle");
  grip.addEventListener("dragstart", (event) => {
    const payload = `stikies://note/${id}`;
    event.dataTransfer.setData("text/plain", payload);
    event.dataTransfer.setData("text/uri-list", payload);
    event.dataTransfer.effectAllowed = "copy";
    const ghost = document.createElement("div");
    ghost.className = "drag-ghost";
    ghost.textContent = titleInput.value.trim() || "노트";
    document.body.appendChild(ghost);
    event.dataTransfer.setDragImage(ghost, 10, 10);
    setTimeout(() => ghost.remove(), 0);
    void invoke("begin_note_drag", { id });
  });
  grip.addEventListener("dragend", () => {
    void finishNoteDrag();
  });
  await listen("note-drag", (event) => {
    pendingLinkId = typeof event.payload === "string" ? event.payload : "";
    if (!pendingLinkId) paper.classList.remove("drop-target");
  });
  await listen("insert-note-link", (event) => {
    const linkId = typeof event.payload === "string" ? event.payload : "";
    if (linkId) void acceptNoteLink(linkId);
  });

  let polishRange = null;
  paper.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (note?.locked) {
      closePopovers();
      return;
    }
    polishRange = null;
    const selection = getSelection();
    if (selection?.rangeCount && editor.contains(selection.anchorNode)) {
      polishRange = selection.getRangeAt(0).cloneRange();
    }
    if (openCtrlUrl(event)) return;
    const clip = event.target.closest?.(".clip");
    if (clip && editor.contains(clip)) {
      selectClip(clip);
      clipMenuClip = clip;
      closePopovers();
      placeContext(root.querySelector('[data-pop="clip-menu"]'), event.clientX, event.clientY);
      return;
    }
    clipMenuClip = null;
    const menu = root.querySelector('[data-pop="context"]');
    closePopovers();
    placeContext(menu, event.clientX, event.clientY);
  });

  const refreshLinks = async () => {
    const items = await invoke("list_notes", { archived: false });
    const names = new Map(items.map((item) => [item.id, item.title]));
    editor.querySelectorAll("a.note-link").forEach((link) => {
      const name = names.get(link.dataset.noteId || "");
      link.textContent = name || "없는 노트";
      link.classList.toggle("missing", !name);
    });
  };
  await refreshLinks();
  await listen("library-changed", () => void refreshLinks());
  await listen("note-meta", () => {
    invoke("get_note", { id }).then(apply).catch(() => {});
  });

  async function finishNoteDrag() {
    try {
      let sample = await invoke("pointer_sample");
      let guard = 0;
      while (sample.down && guard < 900) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        sample = await invoke("pointer_sample");
        guard += 1;
      }
      await invoke("finish_note_drag", { x: sample.x, y: sample.y });
    } catch {
      await invoke("end_note_drag").catch(() => {});
    }
  }

  async function acceptNoteLink(linkId) {
    if (!linkId || recentLinks.has(linkId)) return;
    if (linkId === id) {
      toast("같은 노트에는 링크할 수 없습니다");
      return;
    }
    if (editor.querySelector(`a.note-link[data-note-id="${cssEscape(linkId)}"]`)) {
      toast("이미 연결된 노트입니다");
      return;
    }
    recentLinks.add(linkId);
    setTimeout(() => recentLinks.delete(linkId), 700);
    try {
      const target = await invoke("get_note", { id: linkId });
      insertNoteLink(editor, linkId, target.title?.trim() || "빈 노트");
      await refreshLinks();
      scheduleSave();
    } catch (error) {
      recentLinks.delete(linkId);
      toast(String(error));
    }
  }

  async function onNoteDrop(event) {
    const fromPayload = noteIdFromTransfer(event.dataTransfer);
    const linkId = fromPayload || pendingLinkId;
    if (linkId) {
      event.preventDefault();
      await invoke("end_note_drag").catch(() => {});
      await acceptNoteLink(linkId);
      return;
    }
    const files = [...event.dataTransfer?.files || []].filter((file) => file.type.startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    for (const file of files) await insertImageFile(editor, id, file, toast);
    scheduleSave();
  }

  async function resizeManually(dir) {
    const east = dir.endsWith("East");
    const west = dir.endsWith("West");
    const north = dir.startsWith("North");
    const south = dir.startsWith("South");
    const geom = await invoke("window_geom");
    const origin = await invoke("pointer_sample");
    const minW = 280 * geom.scale;
    const minH = 168 * geom.scale;
    let stop = false;
    const finish = () => {
      stop = true;
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("mouseup", finish);
    window.addEventListener("blur", finish);
    let seenDown = origin.down;
    try {
      while (!stop) {
        const sample = await invoke("pointer_sample");
        if (sample.down) seenDown = true;
        if (stop || (seenDown && !sample.down)) break;
        const dx = sample.x - origin.x;
        const dy = sample.y - origin.y;
        let x = geom.x;
        let y = geom.y;
        let width = geom.width;
        let height = geom.height;
        if (east) width = Math.max(minW, geom.width + dx);
        if (west) {
          width = Math.max(minW, geom.width - dx);
          x = geom.x + (geom.width - width);
        }
        if (south) height = Math.max(minH, geom.height + dy);
        if (north) {
          height = Math.max(minH, geom.height - dy);
          y = geom.y + (geom.height - height);
        }
        await invoke("set_window_bounds", { x, y, width, height });
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    } finally {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("mouseup", finish);
      window.removeEventListener("blur", finish);
    }
  }
}

function noteTemplate() {
  const swatches = COLORS.map(
    (color) =>
      `<button type="button" class="swatch" data-act="color-${color.id}" data-color="${color.id}" title="${color.name}"></button>`,
  ).join("");
  const hours = Array.from({ length: 24 }, (_, hour) => `<option value="${hour}">${String(hour).padStart(2, "0")}</option>`).join("");
  const minutes = Array.from({ length: 60 }, (_, minute) => `<option value="${minute}">${String(minute).padStart(2, "0")}</option>`).join("");
  return `
    <article class="paper note" data-color="sun">
      <header class="top">
        <div class="drag-fill" data-tauri-drag-region></div>
        <div class="grip" data-tauri-drag-region title="끌어서 이동 · 두 번 누르면 접기"><span></span><span></span><span></span></div>
        <input class="title-input" data-title type="text" maxlength="80" placeholder="제목" spellcheck="false" aria-label="제목" />
        <div class="head-tools">
          <button type="button" class="icon lock-toggle" data-act="lock" title="잠금 해제">${svg.lock}</button>
          <div class="ai-marks">
            <button type="button" class="icon summary-gen" data-act="summary" title="요약" hidden>요</button>
            <button type="button" class="icon title-gen" data-act="title" title="자동 제목" hidden>제</button>
          </div>
          <div class="toolbar is-collapsed">
            <div class="toolbar-panel">
              <button type="button" class="icon opacity-toggle" data-act="opacity" title="투명도">${svg.opacity}</button>
              <div class="actions">
                <button type="button" class="icon" data-act="record" title="녹음">${svg.mic}</button>
                <div class="link-handle" draggable="true" title="이 노트를 끌어 다른 노트에 놓으면 링크됩니다">${svg.link}</div>
                <button type="button" class="icon" data-act="list" title="노트 목록으로 보내기">${svg.list}</button>
                <button type="button" class="icon" data-act="color" title="색">${svg.color}</button>
                <button type="button" class="icon" data-act="lock" title="잠금">${svg.lock}</button>
                <button type="button" class="icon" data-act="seal" title="암호로 감추기">${svg.key}</button>
              <button type="button" class="icon" data-act="pin" title="항상 위">${svg.pin}</button>
                <button type="button" class="icon close" data-act="close" title="노트 닫기">${svg.minus}</button>
              </div>
            </div>
            <button type="button" class="icon toolbar-toggle" data-act="toolbar" aria-label="메뉴확장" aria-expanded="false">${svg.chevron}</button>
          </div>
        </div>
        <div class="menu-tip" data-menu-tip hidden>메뉴확장</div>
      </header>
      <div class="editor" contenteditable="true" spellcheck="true"></div>
      <div class="tags">
        <div class="tag-list"></div>
        <input class="tag-input" data-tag-input type="text" maxlength="24" placeholder="태그 추가" spellcheck="false" aria-label="태그" />
      </div>
      <footer>
        <span class="status">새 노트</span>
        <button type="button" class="reminder" data-act="remind" hidden></button>
      </footer>
      <div class="fold"></div>
      <div class="toast"></div>
      <div class="ai-busy" data-ai-busy hidden>
        <div class="ai-busy-card" role="status" aria-live="polite">
          <span class="ai-busy-spin" aria-hidden="true"></span>
          <p data-ai-busy-text>작업 중입니다</p>
        </div>
      </div>
      <div class="edge se" data-dir="SouthEast"></div>
    </article>
    <div class="popover seal-setup" data-pop="seal" hidden>
      <p>표시명과 암호를 입력합니다.</p>
      <input data-seal-label type="text" maxlength="80" placeholder="보호된 메모" autocomplete="off" spellcheck="false" />
      <input data-seal-a type="password" maxlength="64" placeholder="암호" autocomplete="off" spellcheck="false" />
      <input data-seal-b type="password" maxlength="64" placeholder="암호 확인" autocomplete="off" spellcheck="false" />
      <div class="seal-actions">
        <button type="button" data-act="seal-save">설정</button>
        <button type="button" data-act="seal-cancel">취소</button>
      </div>
      <p class="warn" data-seal-error hidden></p>
    </div>
    <div class="popover opacity" data-pop="opacity" hidden>
      <input data-opacity type="range" min="40" max="100" value="100" aria-label="투명도" />
      <b data-opacity-label>100%</b>
    </div>
    <div class="popover colors" data-pop="color" hidden>${swatches}</div>
    <div class="popover clip-player" data-pop="clip" hidden>
      <audio data-clip-audio controls preload="auto"></audio>
    </div>
    <div class="popover remind" data-pop="remind" hidden>
      <label class="clock">
        <select data-remind-hour aria-label="시">${hours}</select><span>시</span>
        <select data-remind-minute aria-label="분">${minutes}</select><span>분</span>
      </label>
      <div class="remind-actions">
        <button type="button" data-act="remind-save">설정</button>
        <button type="button" data-act="remind-clear">끄기</button>
      </div>
    </div>
    <div class="popover context" data-pop="clip-menu" hidden>
      <button type="button" data-act="clip-copy">복사하기</button>
      <button type="button" data-act="clip-cut">오려두기</button>
      <button type="button" data-act="clip-paste">붙여넣기</button>
      <button type="button" class="danger" data-act="clip-delete">삭제하기</button>
    </div>
    <div class="popover context" data-pop="context" hidden>
      <button type="button" data-act="task">체크리스트</button>
      <button type="button" data-act="table">표</button>
      <button type="button" data-act="paste">붙여넣기</button>
      <button type="button" data-act="polish">다듬기</button>
      <button type="button" data-act="duplicate">복제</button>
      <button type="button" data-act="font-size">글자 크기 ▶</button>
      <button type="button" data-act="font">폰트</button>
      <button type="button" data-act="remind">알림</button>
      <button type="button" class="danger" data-act="archive">휴지통</button>
    </div>
    <div class="popover sizes" data-pop="sizes" hidden>
      ${FONT_SIZES.map((size) => `<button type="button" data-act="size-${size}">${size}</button>`).join("")}
    </div>
  `;
}

async function onPaste(event, editor, noteId, toast, scheduleSave) {
  const data = event.clipboardData;
  const html = data?.getData("text/html") || "";
  const text = data?.getData("text/plain") || "";
  if (isRecordingPaste(text, html)) {
    event.preventDefault();
    await pasteRecording(editor, noteId, invoke, toast);
    scheduleSave();
    return;
  }
  const items = [...data?.items || []];
  const files = items
    .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter(Boolean);
  if (!files.length && !html.trim() && !text && items.length === 0) {
    event.preventDefault();
    await pasteFromSystem(editor, noteId, toast);
    scheduleSave();
    return;
  }
  if (files.length && !html.trim() && !text.trim()) {
    event.preventDefault();
    for (const file of files) await insertImageFile(editor, noteId, file, toast);
    scheduleSave();
    return;
  }
  if (html.trim()) {
    event.preventDefault();
    insertNode(editor, sanitizeFragment(html));
    await adoptImages(editor, noteId, toast);
    scheduleSave();
    return;
  }
  if (text) {
    event.preventDefault();
    insertPlain(editor, text);
    scheduleSave();
    return;
  }
  if (files.length) {
    event.preventDefault();
    for (const file of files) await insertImageFile(editor, noteId, file, toast);
    scheduleSave();
  }
}

async function pasteFromSystem(editor, noteId, toast) {
  const clip = await invoke("read_clipboard");
  if (clip.kind === "image") {
    const saved = await invoke("save_asset", {
      noteId,
      mime: clip.mime || "image/png",
      dataBase64: clip.dataBase64,
    });
    insertImage(editor, saved.id, `data:${saved.mime};base64,${clip.dataBase64}`);
    return;
  }
  if (clip.kind === "text" && clip.text) {
    if (isRecordingPaste(clip.text, "")) {
      await pasteRecording(editor, noteId, invoke, toast);
      return;
    }
    insertPlain(editor, clip.text);
    return;
  }
  toast("클립보드가 비어 있습니다");
}

async function insertImageFile(editor, noteId, file, toast) {
  try {
    const dataBase64 = await blobToBase64(file);
    const saved = await invoke("save_asset", {
      noteId,
      mime: file.type || "image/png",
      dataBase64,
    });
    insertImage(editor, saved.id, `data:${saved.mime};base64,${dataBase64}`);
  } catch (error) {
    toast(String(error));
  }
}

async function adoptImages(editor, noteId, toast) {
  const images = [...editor.querySelectorAll("img")].filter((img) => !img.dataset.assetId);
  for (const img of images) {
    const src = img.getAttribute("src") || "";
    if (!src.startsWith("data:image/") && !src.startsWith("blob:")) {
      img.replaceWith(document.createTextNode(img.alt || ""));
      continue;
    }
    try {
      const blob = src.startsWith("blob:") ? await (await fetch(src)).blob() : dataUrlToBlob(src);
      const dataBase64 = await blobToBase64(blob);
      const saved = await invoke("save_asset", {
        noteId,
        mime: blob.type || "image/png",
        dataBase64,
      });
      img.dataset.assetId = saved.id;
      img.src = `data:${saved.mime};base64,${dataBase64}`;
    } catch (error) {
      toast(String(error));
      img.remove();
    }
  }
}

function insertImage(editor, id, src) {
  const img = document.createElement("img");
  img.dataset.assetId = id;
  img.src = src;
  img.alt = "";
  insertNode(editor, img);
}

function insertClip(editor, id, src) {
  const clip = document.createElement("div");
  clip.dataset.assetId = id;
  paintClip(clip, src);
  insertNode(editor, clip);
}

const RECORD_PROFILES = {
  low: { rate: 16000, bits: 32000, noise: false, gain: false },
  mid: { rate: 24000, bits: 48000, noise: false, gain: false },
  high: { rate: 44100, bits: 96000, noise: true, gain: true },
};

function recordProfile(quality) {
  return RECORD_PROFILES[quality] || RECORD_PROFILES.low;
}

function recordVolume(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return 100;
  return Math.min(200, Math.max(0, number));
}

async function recordingProfile() {
  try {
    const settings = await invoke("get_settings");
    return { ...recordProfile(settings?.recordQuality), volume: recordVolume(settings?.recordVolume) };
  } catch {
    return { ...recordProfile("low"), volume: 100 };
  }
}

function micConstraints(profile) {
  return {
    channelCount: { exact: 1 },
    sampleRate: { ideal: profile.rate },
    sampleSize: { ideal: 16 },
    echoCancellation: false,
    noiseSuppression: profile.noise,
    autoGainControl: profile.gain,
  };
}

async function openMic(profile) {
  const attempts = [
    { audio: micConstraints(profile) },
    {
      audio: {
        channelCount: { exact: 1 },
        echoCancellation: false,
        noiseSuppression: profile.noise,
        autoGainControl: profile.gain,
      },
    },
    { audio: { channelCount: { exact: 1 }, echoCancellation: false } },
  ];
  let last;
  for (const constraints of attempts) {
    try {
      const mic = await navigator.mediaDevices.getUserMedia(constraints);
      try {
        return await prepareRecording(mic, profile);
      } catch (error) {
        mic.getTracks().forEach((track) => track.stop());
        throw error;
      }
    } catch (error) {
      last = error;
      if (error?.name === "NotAllowedError" || error?.name === "NotFoundError") throw error;
    }
  }
  throw last;
}

async function prepareRecording(mic, profile) {
  const track = mic.getAudioTracks()[0];
  if (!track) return { mic, recorded: mic, context: null };
  track.contentHint = "speech";
  const lean = {
    channelCount: { exact: 1 },
    echoCancellation: false,
    noiseSuppression: profile.noise,
    autoGainControl: profile.gain,
  };
  let accepted = false;
  try {
    await track.applyConstraints({ ...lean, sampleRate: profile.rate });
    accepted = true;
  } catch {
    try {
      await track.applyConstraints(lean);
      accepted = true;
    } catch {
      accepted = false;
    }
  }
  const channels = track.getSettings?.().channelCount;
  const mono = channels === 1 || (accepted && channels == null);
  const level = recordVolume(profile.volume) / 100;
  if (mono && level === 1) return { mic, recorded: mic, context: null };
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return { mic, recorded: mic, context: null };
  const context = new Ctx({ sampleRate: profile.rate });
  const source = context.createMediaStreamSource(mic);
  const dest = context.createMediaStreamDestination();
  dest.channelCount = 1;
  dest.channelCountMode = "explicit";
  const gain = context.createGain();
  gain.gain.value = level;
  source.connect(gain);
  gain.connect(dest);
  const recordedTrack = dest.stream.getAudioTracks()[0];
  if (recordedTrack) recordedTrack.contentHint = "speech";
  return { mic, recorded: dest.stream, context };
}

function createRecorder(stream, mime, bits) {
  const options = {};
  if (mime) options.mimeType = mime;
  if (bits) options.audioBitsPerSecond = bits;
  try {
    return new MediaRecorder(stream, options);
  } catch {
    return mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  }
}

function recorderMime() {
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
  const probe = document.createElement("audio");
  const types = ["audio/mp4", "audio/aac", "audio/webm;codecs=opus", "audio/webm"];
  const playable = types.find((type) => MediaRecorder.isTypeSupported(type) && probe.canPlayType(type.split(";")[0]));
  return playable || types.find((type) => MediaRecorder.isTypeSupported(type)) || "";
}

function insertPlain(editor, text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const frag = document.createDocumentFragment();
  lines.forEach((line, index) => {
    if (index) frag.appendChild(document.createElement("br"));
    frag.appendChild(document.createTextNode(line));
  });
  insertNode(editor, frag);
}

function insertNode(editor, node) {
  insertEditorContent(editor, node);
}

function sanitizeFragment(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return cleanChildren(template.content);
}

const ALLOWED = new Set([
  "B", "STRONG", "I", "EM", "U", "S", "STRIKE", "A", "P", "BR", "DIV", "SPAN",
  "UL", "OL", "LI", "IMG", "AUDIO", "H1", "H2", "H3", "CODE", "PRE", "BLOCKQUOTE", "FIGURE", "BUTTON",
  "TABLE", "THEAD", "TBODY", "TR", "TD", "TH",
]);

function cleanChildren(node) {
  const frag = document.createDocumentFragment();
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) {
      frag.appendChild(document.createTextNode(child.textContent));
      continue;
    }
    if (child.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = child.tagName;
    if (["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "META", "LINK", "FORM"].includes(tag)) continue;
    if (!ALLOWED.has(tag)) {
      frag.appendChild(cleanChildren(child));
      continue;
    }
    const el = document.createElement(tag.toLowerCase());
    let skipChildren = false;
    if (tag === "A") {
      const href = child.getAttribute("href") || "";
      const noteMatch = /^stikies:\/\/note\/([0-9a-f-]{36})$/i.exec(href);
      if (noteMatch) {
        el.className = "note-link";
        if (child.classList.contains("missing")) el.classList.add("missing");
        el.dataset.noteId = noteMatch[1];
        el.setAttribute("href", `stikies://note/${noteMatch[1]}`);
        el.setAttribute("contenteditable", "false");
      } else if (/^(https?:|mailto:)/i.test(href)) {
        el.setAttribute("href", href);
        el.setAttribute("rel", "noreferrer");
        el.title = "(ctrl+클릭)";
      }
    } else if (tag === "IMG") {
      if (child.dataset.assetId) el.dataset.assetId = child.dataset.assetId;
      const src = child.getAttribute("src") || "";
      if (src.startsWith("data:image/") || src.startsWith("blob:")) el.setAttribute("src", src);
      el.alt = "";
    } else if (tag === "AUDIO") {
      el.controls = true;
      el.preload = "metadata";
      const src = child.getAttribute("src") || "";
      if (src.startsWith("data:audio/") || src.startsWith("blob:")) el.setAttribute("src", src);
    } else if (tag === "DIV" && child.classList.contains("clip")) {
      el.className = "clip";
      el.setAttribute("contenteditable", "false");
      if (child.dataset.assetId) el.dataset.assetId = child.dataset.assetId;
      const inline = child.querySelector("audio")?.getAttribute("src") || "";
      paintClip(el, inline.startsWith("data:audio/") || inline.startsWith("blob:") ? inline : clipSource(child));
      skipChildren = true;
    } else if (tag === "BUTTON") {
      el.type = "button";
      el.tabIndex = -1;
      el.setAttribute("contenteditable", "false");
      if (child.classList.contains("sheet-add-col") || child.classList.contains("sheet-add-row")) {
        el.className = child.classList.contains("sheet-add-col") ? "sheet-add sheet-add-col" : "sheet-add sheet-add-row";
        el.textContent = "+";
        skipChildren = true;
      } else {
        el.className = "box";
        el.dataset.checked = child.dataset.checked === "true" ? "true" : "false";
      }
    } else if (tag === "DIV" && child.classList.contains("task")) {
      el.className = "task";
      if (child.classList.contains("done")) el.classList.add("done");
    } else if (tag === "DIV" && child.classList.contains("task-text")) {
      el.className = "task-text";
    } else if (tag === "DIV" && child.classList.contains("num")) {
      el.className = "num";
    } else if (tag === "DIV" && child.classList.contains("num-text")) {
      el.className = "num-text";
    } else if (tag === "DIV" && child.classList.contains("sheet")) {
      el.className = "sheet";
      el.setAttribute("contenteditable", "false");
    } else if (tag === "SPAN" && child.classList.contains("num-mark")) {
      el.className = "num-mark";
      el.setAttribute("contenteditable", "false");
    } else if (tag === "TD" || tag === "TH") {
      el.setAttribute("contenteditable", "true");
    }
    if (!skipChildren) el.appendChild(cleanChildren(child));
    frag.appendChild(el);
  }
  return frag;
}

function serialise(editor) {
  const clone = editor.cloneNode(true);
  clone.querySelectorAll("img").forEach((img) => {
    if (!img.dataset.assetId) {
      img.remove();
      return;
    }
    img.removeAttribute("src");
  });
  clone.querySelectorAll(".clip").forEach((clip) => {
    if (!clip.dataset.assetId) {
      clip.remove();
      return;
    }
    paintClip(clip, clipSource(clip));
  });
  return clone.innerHTML;
}

function syncTasks(editor) {
  editor.querySelectorAll(".task").forEach((task) => {
    const box = task.querySelector(".box");
    task.classList.toggle("done", box?.dataset.checked === "true");
  });
}

function nextClock(hour, minute) {
  const when = new Date();
  when.setSeconds(0, 0);
  when.setHours(hour, minute, 0, 0);
  if (when.getTime() <= Date.now()) when.setDate(when.getDate() + 1);
  return when.getTime();
}

function currentSize(note) {
  const size = Number(note?.fontStyle?.size);
  if (size >= 8) return Math.round(size);
  return Math.round(16 * (note?.fontScale || 1));
}

function fontPayload(note, patch) {
  const style = note?.fontStyle || {};
  return {
    family: style.family || "",
    size: currentSize(note),
    color: style.color || "",
    background: style.background || "",
    strike: Boolean(style.strike),
    underline: Boolean(style.underline),
    bold: Boolean(style.bold),
    italic: Boolean(style.italic),
    ...patch,
  };
}

function paintFont(editor, note) {
  const style = note?.fontStyle || {};
  const lines = [];
  if (style.strike) lines.push("line-through");
  if (style.underline) lines.push("underline");
  editor.style.fontSize = `${currentSize(note)}px`;
  editor.style.fontFamily = style.family ? cssFamily(style.family) : "";
  editor.style.color = style.color || "";
  editor.style.backgroundColor = style.background || "";
  editor.style.textDecorationLine = lines.join(" ");
  editor.style.fontWeight = style.bold ? "700" : "";
  editor.style.fontStyle = style.italic ? "italic" : "";
}

function cssFamily(family) {
  const cleaned = String(family).replace(/["\\]/g, "").trim();
  return cleaned ? `"${cleaned}", sans-serif` : "";
}

function paintTags(root, tags) {
  const list = root.querySelector(".tag-list");
  if (!list) return;
  const next = tags.join("\n");
  const current = [...list.querySelectorAll("[data-tag]")].map((el) => el.dataset.tag).join("\n");
  if (current === next) return;
  list.innerHTML = tags
    .map(
      (tag) =>
        `<span class="tag" data-tag="${escapeAttr(tag)}"><em>#${escapeHtml(tag)}</em><button type="button" data-act="untag" data-tag="${escapeAttr(tag)}" title="태그 삭제">×</button></span>`,
    )
    .join("");
}

function insertNoteLink(editor, noteId, title) {
  const link = document.createElement("a");
  link.className = "note-link";
  link.href = `stikies://note/${noteId}`;
  link.dataset.noteId = noteId;
  link.textContent = title || "빈 노트";
  link.contentEditable = "false";
  insertNode(editor, link);
}

function noteIdFromTransfer(dataTransfer) {
  const raw = `${dataTransfer?.getData("text/plain") || ""}\n${dataTransfer?.getData("text/uri-list") || ""}`;
  const match = raw.match(/stikies:\/\/note\/([0-9a-f-]{36})/i);
  return match?.[1] || "";
}

function placeContext(menu, x, y) {
  const margin = 6;
  menu.hidden = false;
  menu.style.right = "auto";
  menu.style.bottom = "auto";
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  const maxTop = Math.max(margin, window.innerHeight - height - margin);
  menu.style.left = `${Math.min(Math.max(margin, x), maxLeft)}px`;
  menu.style.top = `${Math.min(Math.max(margin, y), maxTop)}px`;
}

function opacityPopoverHeight(pop) {
  const hidden = pop.hidden;
  const visibility = pop.style.visibility;
  pop.hidden = false;
  pop.style.visibility = "hidden";
  pop.style.maxHeight = "none";
  const height = pop.scrollHeight;
  pop.style.visibility = visibility;
  if (hidden) pop.hidden = true;
  return height;
}

function placePopover(pop, anchor, preferFull = false) {
  const margin = 8;
  pop.hidden = false;
  pop.style.left = "auto";
  pop.style.bottom = "auto";
  pop.style.maxHeight = "none";
  pop.style.top = "0px";
  pop.style.right = `${margin}px`;
  const rect = anchor.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const width = Math.min(pop.offsetWidth, vw - margin * 2);
  let right = vw - rect.right;
  if (right + width > vw - margin) right = vw - margin - width;
  pop.style.right = `${Math.max(margin, right)}px`;
  const full = pop.scrollHeight;
  if (preferFull || full + margin * 2 <= vh) {
    let top = rect.bottom + 6;
    if (!preferFull && top + full > vh - margin) top = vh - margin - full;
    pop.style.top = `${Math.max(margin, top)}px`;
    pop.style.maxHeight = `${full}px`;
    return;
  }
  pop.style.top = `${margin}px`;
  pop.style.maxHeight = `${Math.max(72, vh - margin * 2)}px`;
}

function clampOpacity(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1;
  return Math.min(1, Math.max(0.4, number));
}


function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function dataUrlToBlob(src) {
  const [meta, data] = src.split(",");
  const mime = /data:(.*?);/.exec(meta)?.[1] || "image/png";
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  return new Blob([bytes], { type: mime });
}

function escapeHtml(value) {
  return value.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/'/g, "&#39;");
}

function cssEscape(value) {
  return window.CSS?.escape ? window.CSS.escape(value) : value.replace(/"/g, "");
}

const svg = {
  list: '<svg viewBox="0 0 24 24"><path d="M8 7h11M8 12h11M8 17h11" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="4.6" cy="7" r="1.15" fill="currentColor"/><circle cx="4.6" cy="12" r="1.15" fill="currentColor"/><circle cx="4.6" cy="17" r="1.15" fill="currentColor"/></svg>',
  color: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="5.4" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="2.1" fill="currentColor"/></svg>',
  link: '<svg viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M14 11a5 5 0 0 0-7.1-.1l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M9 4.5h6l-.4 5.2 2.9 2.3H13V20l-1 1-1-1v-8H6.5l2.9-2.3L9 4.5Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
  lock: '<svg viewBox="0 0 24 24"><rect x="6" y="10.5" width="12" height="9" rx="1.8" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  key: '<svg viewBox="0 0 24 24"><circle cx="8.2" cy="14.2" r="3.1" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M10.8 12.6 18.2 5.2M14.8 8.2l2.3 2.3M12.6 10.4l1.8 1.8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><path d="M6 12h12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
  opacity: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="6.2" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 5.8a6.2 6.2 0 0 1 0 12.4Z" fill="currentColor"/></svg>',
  mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3.5" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M6.5 11a5.5 5.5 0 0 0 11 0M12 16.5V20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path d="M16.2 5.2 7 12l9.2 6.8Z" fill="currentColor"/></svg>',
};
