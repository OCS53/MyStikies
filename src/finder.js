import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { LogicalPosition, LogicalSize } from "@tauri-apps/api/dpi";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { COLORS, formatNoteDates, formatNoteDateTitle, formatWhen } from "./colors.js";
import { claimUrlOpen, clearClipSelection, clipSource, editClip, editorIsEmpty, handleEditorEnter, isRecordingPaste, onEditorPointerDown, paintClip, pasteRecording, promoteNumberedLine, RECORDING_MARKER, removeClip, selectClip, selectedClip, stageClip, takeRecordingMarker, urlAtPoint, watchUrlHover } from "./editor-input.js";
import { matchesQuery } from "./search.js";
import { packTags, tagCounts } from "./tag-cloud.js";

export function mountFinder(root) {
  const swatches = COLORS.map(
    (color) => `<button type="button" class="swatch" data-color="${color.id}" title="${color.name}"></button>`,
  ).join("");
  root.innerHTML = `
    <section class="panel finder">
      <div class="finder-main">
      <header class="top" data-tauri-drag-region>
        <p class="eyebrow" data-tauri-drag-region>Stikies</p>
        <button type="button" class="icon close" id="close" title="닫기">×</button>
      </header>
      <div class="search-row">
        <div class="scope">
          <button type="button" id="scope" class="scope-button" aria-haspopup="listbox" aria-expanded="false">
            <span class="scope-label">전체</span>
            <span class="scope-caret" aria-hidden="true">▾</span>
          </button>
          <div class="scope-menu" id="scope-menu" role="listbox" hidden></div>
        </div>
        <input id="query" type="search" placeholder="제목, 태그, 내용, 숫자 검색" autocomplete="off" spellcheck="false" />
      </div>
      <form id="group-form" class="search-row" hidden>
        <input id="group-name" type="text" maxlength="24" placeholder="그룹 이름" autocomplete="off" />
        <button type="submit" class="primary">추가</button>
      </form>
      <div class="segments" role="tablist">
        <button type="button" class="on" data-archive="false">노트</button>
        <button type="button" data-archive="true">휴지통</button>
        <button type="button" id="create" class="note-add" title="새 노트" aria-label="새 노트">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3.5" y="4" width="12.5" height="16" rx="2" fill="none" stroke="currentColor" stroke-width="1.6"/>
            <path d="M13.4 14.6 18.7 9.3a1.45 1.45 0 0 1 2 2l-5.3 5.3-2.7.7z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
      <button type="button" id="tag-list" class="tag-strip" title="태그 모아 보기">
        <strong>태그</strong>
        <span class="tag-strip-chips"></span>
      </button>
      <div id="list" class="list"></div>
      <div class="popover group-editor" id="group-editor" hidden>
        <input id="rename-group" type="text" maxlength="24" aria-label="그룹 이름" />
        <div class="index-swatches">${swatches}</div>
        <button type="button" id="save-group" class="primary">저장</button>
      </div>
      <div class="popover context" id="row-menu" hidden>
        <button type="button" id="row-archive" class="danger">휴지통으로</button>
      </div>
      <div class="popover context" id="group-menu" hidden>
        <button type="button" id="group-delete" class="danger">그룹삭제</button>
      </div>
      <div class="modal" id="group-confirm" hidden>
        <div class="modal-card" role="alertdialog" aria-modal="true">
          <p>그룹에 포함된 모든 메모가 휴지통으로 이동됩니다. 정말 삭제하시겠습니까?</p>
          <div class="confirm-actions">
            <button type="button" id="group-confirm-delete" class="danger">삭제</button>
            <button type="button" id="group-confirm-cancel">취소</button>
          </div>
        </div>
      </div>
      <div class="popover tag-popup" id="tag-popup" hidden>
        <div data-pane="cloud">
          <svg aria-label="태그"></svg>
          <p class="empty tag-empty" hidden>태그가 없습니다.</p>
        </div>
        <div data-pane="notes" hidden>
          <button type="button" class="tag-back" data-act="tag-back">← 태그</button>
          <p class="tag-notes-title"></p>
          <div class="tag-note-list"></div>
        </div>
      </div>
      <footer class="panel-foot">
        <button type="button" id="add-group" class="text">새 그룹</button>
        <span>↑↓ 이동 · Enter 열기</span>
        <button type="button" id="empty" class="text danger" hidden>휴지통 비우기</button>
      </footer>
      </div>
      <div class="finder-split" title="목록 너비"></div>
      <aside class="finder-preview note" data-color="sun" hidden>
        <header class="preview-top">
          <input class="preview-title" type="text" maxlength="80" placeholder="제목" spellcheck="false" aria-label="제목" />
          <button type="button" class="icon preview-pop" id="popout" title="메모 창으로" aria-label="메모 창으로">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 3.6h8.1L19.4 8.9V19a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 19V5.1A1.5 1.5 0 0 1 6 3.6z" fill="currentColor" fill-opacity=".18" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
              <path d="M14 3.8V9h5.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
            </svg>
          </button>
          <button type="button" class="icon preview-close" id="preview-close" title="접기">×</button>
        </header>
        <form class="seal-gate" id="seal-gate" hidden>
          <p>암호를 입력하면 이 메모가 화면에 나타납니다.</p>
          <input id="seal-password" type="password" maxlength="64" placeholder="암호" autocomplete="off" spellcheck="false" />
          <button type="submit">열기</button>
          <p class="warn" id="seal-error" hidden></p>
        </form>
        <div class="editor preview-editor" contenteditable="true" spellcheck="true"></div>
        <div class="preview-tags"></div>
        <p class="preview-dates"></p>
      </aside>
      <div class="popover context" data-pop="clip-menu" hidden>
        <button type="button" data-act="clip-copy">복사하기</button>
        <button type="button" data-act="clip-cut">오려두기</button>
        <button type="button" data-act="clip-paste">붙여넣기</button>
        <button type="button" class="danger" data-act="clip-delete">삭제하기</button>
      </div>
      <div class="popover clip-player" data-pop="clip" hidden>
        <audio data-clip-audio controls preload="auto"></audio>
      </div>
      <div class="edge n" data-dir="North"></div>
      <div class="edge e" data-dir="East"></div>
      <div class="edge s" data-dir="South"></div>
      <div class="edge w" data-dir="West"></div>
      <div class="edge ne" data-dir="NorthEast"></div>
      <div class="edge nw" data-dir="NorthWest"></div>
      <div class="edge se" data-dir="SouthEast"></div>
      <div class="edge sw" data-dir="SouthWest"></div>
    </section>
  `;

  const query = root.querySelector("#query");
  const list = root.querySelector("#list");
  const empty = root.querySelector("#empty");
  const groupForm = root.querySelector("#group-form");
  const groupName = root.querySelector("#group-name");
  const editor = root.querySelector("#group-editor");
  const rowMenu = root.querySelector("#row-menu");
  const groupMenu = root.querySelector("#group-menu");
  const groupConfirm = root.querySelector("#group-confirm");
  const renameInput = root.querySelector("#rename-group");
  const scopeButton = root.querySelector("#scope");
  const scopeMenu = root.querySelector("#scope-menu");
  const scopeLabel = root.querySelector(".scope-label");
  let archived = false;
  let previewId = "";
  let previewNote = null;
  let previewTimer = 0;
  let collapsedWidth = 440;
  const preview = root.querySelector(".finder-preview");
  const previewEditor = preview.querySelector(".preview-editor");
  const previewTitle = preview.querySelector(".preview-title");
  const sealGate = preview.querySelector("#seal-gate");
  const sealPassword = preview.querySelector("#seal-password");
  const sealError = preview.querySelector("#seal-error");
  let notes = [];
  let liveNotes = [];
  let groups = [];
  let active = 0;
  let activeGroup = "";
  let scopeId = "";
  let editingGroup = "";
  let rowMenuId = "";
  let groupMenuId = "";
  let drag = null;
  let suppressClick = false;
  const folded = new Set();

  const visibleNotes = () => {
    const needle = query.value.trim();
    const matched = needle
      ? notes.filter((note) =>
          matchesQuery(note.searchText || `${note.title} ${(note.tags || []).join(" ")} ${note.snippet}`, needle),
        )
      : notes;
    const source = scopeId ? matched.filter((note) => note.groupId === scopeId) : matched;
    if (archived) return source;
    const ordered = [];
    for (const group of groups) {
      if (!needle && folded.has(group.id)) continue;
      ordered.push(...source.filter((note) => note.groupId === group.id));
    }
    const known = new Set(groups.map((group) => group.id));
    ordered.push(...source.filter((note) => !known.has(note.groupId)));
    return ordered;
  };

  const paint = () => {
    const items = visibleNotes();
    if (active >= items.length) active = Math.max(0, items.length - 1);
    empty.hidden = !archived || notes.length === 0;
    root.querySelector("#add-group").hidden = archived;
    const needle = query.value.trim();
    root.querySelector(".eyebrow").textContent = archived
      ? `휴지통 ${notes.length}개`
      : `노트 ${notes.length}개 · 그룹 ${groups.length}개`;
    paintTagStrip();
    paintScope();
    if (archived) {
      list.innerHTML = items.length
        ? items.map((note, index) => noteRow(note, index, active, note.id === previewId)).join("")
        : `<p class="empty">${needle ? "찾는 노트가 없습니다." : "휴지통이 비어 있습니다."}</p>`;
      return;
    }
    if (!groups.length && !items.length) {
      list.innerHTML = `<p class="empty">${needle ? "찾는 노트가 없습니다." : "노트가 없습니다. 새 노트로 시작하세요."}</p>`;
      return;
    }
    const shownGroups = scopeId ? groups.filter((group) => group.id === scopeId) : groups;
    const branches = shownGroups
      .map((group) => {
        const children = items.filter((note) => note.groupId === group.id);
        if (needle && !children.length && group.id !== scopeId) return "";
        const open = needle || !folded.has(group.id);
        const rows = open ? children.map((note) => noteRow(note, items.indexOf(note), active, note.id === previewId)).join("") : "";
        return `
          <section class="branch" data-group="${group.id}">
            <div class="group-head ${group.id === activeGroup ? "on" : ""}" data-group="${group.id}">
              <button type="button" class="twist" data-twist aria-label="${open ? "접기" : "펼치기"}">${open ? "▾" : "▸"}</button>
              <i data-color="${group.color}"></i>
              <strong>${escapeHtml(group.name)}</strong>
              <small>${children.length}${group.hidden ? " · 숨김" : ""}</small>
            </div>
            <div class="branch-notes">${rows}</div>
          </section>`;
      })
      .join("");
    const loose = scopeId ? [] : items.filter((note) => !groups.some((group) => group.id === note.groupId));
    list.innerHTML =
      branches +
      (loose.length ? `<section class="branch"><div class="branch-notes">${loose.map((note) => noteRow(note, items.indexOf(note), active, note.id === previewId)).join("")}</div></section>` : "");
    if (!list.innerHTML.trim()) list.innerHTML = `<p class="empty">찾는 노트가 없습니다.</p>`;
  };

  const load = async () => {
    [notes, groups] = await Promise.all([
      invoke("list_notes", { archived }),
      invoke("list_groups"),
    ]);
    if (!archived) liveNotes = notes;
    if (!activeGroup || !groups.some((group) => group.id === activeGroup)) {
      const selected = await invoke("selected_group").catch(() => "");
      activeGroup = groups.some((group) => group.id === selected) ? selected : groups[0]?.id || "";
    }
    if (scopeId && !groups.some((group) => group.id === scopeId)) scopeId = "";
    paint();
  };

  const showGroupForm = () => {
    groupForm.hidden = false;
    groupName.focus();
    groupName.select();
  };

  root.querySelector("#close").addEventListener("click", () => {
    void getCurrentWindow().close();
  });
  root.querySelectorAll(".finder > .edge").forEach((edge) => {
    edge.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      void resizeFinder(edge.dataset.dir);
    });
  });
  scopeButton.addEventListener("click", (event) => {
    event.stopPropagation();
    const open = scopeMenu.hidden;
    scopeMenu.hidden = !open;
    scopeButton.setAttribute("aria-expanded", open ? "true" : "false");
  });
  scopeMenu.addEventListener("click", (event) => {
    event.stopPropagation();
    const option = event.target.closest("[data-scope]");
    if (!option) return;
    scopeId = option.dataset.scope || "";
    scopeMenu.hidden = true;
    scopeButton.setAttribute("aria-expanded", "false");
    active = 0;
    paint();
  });
  root.querySelector("#create").addEventListener("click", async (event) => {
    event.stopPropagation();
    scopeMenu.hidden = true;
    scopeButton.setAttribute("aria-expanded", "false");
    const id = await invoke("create_note", { groupId: scopeId || activeGroup || null, open: false });
    previewId = id;
    await load();
    await showPreview(id);
  });
  root.querySelector("#add-group").addEventListener("click", showGroupForm);
  groupForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = groupName.value.trim();
    if (!name) return;
    const created = await invoke("create_group", { name });
    groupName.value = "";
    groupForm.hidden = true;
    activeGroup = created.id;
    await load();
  });
  root.querySelectorAll(".segments [data-archive]").forEach((button) => {
    button.addEventListener("click", () => {
      archived = button.dataset.archive === "true";
      root.querySelectorAll(".segments [data-archive]").forEach((item) => item.classList.toggle("on", item === button));
      editor.hidden = true;
      active = 0;
      void load();
    });
  });
  query.addEventListener("input", () => {
    active = 0;
    paint();
  });
  query.addEventListener("keydown", (event) => {
    const items = visibleNotes();
    if (event.key === "ArrowDown") {
      active = Math.min(active + 1, Math.max(0, items.length - 1));
      paint();
      event.preventDefault();
    } else if (event.key === "ArrowUp") {
      active = Math.max(active - 1, 0);
      paint();
      event.preventDefault();
    } else if (event.key === "Enter" && items[active]) {
      void openNote(items[active]);
    }
  });
  list.addEventListener("click", (event) => {
    const twist = event.target.closest("[data-twist]");
    const head = event.target.closest(".group-head");
    if (twist && head) {
      const id = head.dataset.group;
      if (folded.has(id)) folded.delete(id);
      else folded.add(id);
      activeGroup = id;
      paint();
      return;
    }
    if (head) {
      activeGroup = head.dataset.group;
      paint();
      void invoke("select_group", { id: activeGroup });
      return;
    }
    const row = event.target.closest(".row");
    if (!row) return;
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const note = notes.find((item) => item.id === row.dataset.id);
    if (note) {
      activeGroup = note.groupId || activeGroup;
      void openNote(note);
    }
  });
  list.addEventListener("contextmenu", (event) => {
    const row = event.target.closest(".row");
    if (row) {
      event.preventDefault();
      editor.hidden = true;
      hideGroupMenu();
      if (archived) {
        hideRowMenu();
        return;
      }
      rowMenuId = row.dataset.id;
      rowMenu.hidden = false;
      rowMenu.style.left = `${Math.max(8, event.clientX)}px`;
      rowMenu.style.top = `${Math.max(8, event.clientY)}px`;
      return;
    }
    hideRowMenu();
    const head = event.target.closest(".group-head");
    if (!head || archived || event.target.closest(".twist")) {
      hideGroupMenu();
      return;
    }
    event.preventDefault();
    editor.hidden = true;
    groupMenuId = head.dataset.group;
    groupMenu.hidden = false;
    groupMenu.style.left = `${Math.max(8, event.clientX)}px`;
    groupMenu.style.top = `${Math.max(8, event.clientY)}px`;
  });
  list.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const row = event.target.closest(".row");
    if (!row) return;
    event.preventDefault();
    const note = notes.find((item) => item.id === row.dataset.id);
    if (!note) return;
    activeGroup = note.groupId || activeGroup;
    void openNote(note);
  });
  list.addEventListener("dragstart", (event) => event.preventDefault());
  const beginDrag = (event) => {
    if (drag || archived || event.button !== 0) return;
    const row = event.target.closest?.(".row");
    if (!row?.dataset.id) return;
    drag = {
      id: row.dataset.id,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      pointer: event.pointerId ?? null,
      groupId: "",
    };
  };
  const moveDrag = (event) => {
    if (!sameDrag(event)) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return;
    if (!drag.moved) {
      drag.moved = true;
      suppressClick = true;
      list.querySelector(`[data-id="${cssEscape(drag.id)}"]`)?.classList.add("dragging");
    }
    drag.x = event.clientX;
    drag.y = event.clientY;
    markDrop(event.clientX, event.clientY, drag.id);
    showDragGhost(drag.id, event.clientX, event.clientY);
  };
  const finishDrag = async (event) => {
    if (!sameDrag(event)) return;
    const current = drag;
    drag = null;
    clearDragVisuals();
    if (!current.moved) return;
    const groupId = current.groupId || groupUnder(event.clientX, event.clientY, current.id);
    const note = notes.find((item) => item.id === current.id);
    if (!groupId || !note || note.groupId === groupId) return;
    folded.delete(groupId);
    await invoke("assign_note_group", { noteId: current.id, groupId });
    activeGroup = groupId;
    await invoke("select_group", { id: groupId });
    await load();
  };
  list.addEventListener("pointerdown", beginDrag);
  list.addEventListener("mousedown", beginDrag);
  window.addEventListener("pointermove", moveDrag);
  window.addEventListener("mousemove", moveDrag);
  window.addEventListener("pointerup", (event) => void finishDrag(event));
  window.addEventListener("mouseup", (event) => void finishDrag(event));
  root.querySelector("#save-group").addEventListener("click", () => void saveGroup());
  editor.addEventListener("click", (event) => {
    const swatch = event.target.closest(".swatch");
    if (!swatch) return;
    editor.querySelectorAll(".swatch").forEach((item) => item.classList.toggle("on", item === swatch));
  });
  renameInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void saveGroup();
    }
  });
  empty.addEventListener("click", async () => {
    if (!confirm("휴지통의 노트와 이미지를 완전히 지울까요?")) return;
    await invoke("empty_trash");
    await load();
  });
  root.addEventListener("click", (event) => {
    if (!event.target.closest("#group-editor")) editor.hidden = true;
    if (!event.target.closest("#row-menu")) hideRowMenu();
    if (!event.target.closest("#group-menu")) hideGroupMenu();
    if (!event.target.closest("#tag-popup, #tag-list")) tagPopup.hidden = true;
    if (!event.target.closest(".scope")) {
      scopeMenu.hidden = true;
      scopeButton.setAttribute("aria-expanded", "false");
    }
    if (!event.target.closest("[data-pop='clip'], .clip")) closeClipPlayer();
    if (!event.target.closest("[data-pop='clip-menu']")) root.querySelector("[data-pop='clip-menu']").hidden = true;
  });

  function hideRowMenu() {
    rowMenu.hidden = true;
    rowMenuId = "";
  }

  rowMenu.addEventListener("click", async (event) => {
    event.stopPropagation();
    const id = rowMenuId;
    hideRowMenu();
    if (!id) return;
    if (previewId === id) await collapsePreview();
    await invoke("archive_note", { id });
    await load();
  });

  function hideGroupMenu() {
    groupMenu.hidden = true;
    groupMenuId = "";
  }

  groupMenu.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!event.target.closest("#group-delete")) return;
    const id = groupMenuId;
    hideGroupMenu();
    if (!id) return;
    groupConfirm.dataset.group = id;
    groupConfirm.hidden = false;
  });
  root.querySelector("#group-confirm-cancel").addEventListener("click", () => {
    groupConfirm.hidden = true;
    delete groupConfirm.dataset.group;
  });
  root.querySelector("#group-confirm-delete").addEventListener("click", async () => {
    const id = groupConfirm.dataset.group || "";
    groupConfirm.hidden = true;
    delete groupConfirm.dataset.group;
    if (!id) return;
    if (previewNote?.groupId === id) await collapsePreview();
    await invoke("delete_group", { id });
    await load();
  });

  function paintScope() {
    const current = groups.find((group) => group.id === scopeId);
    scopeLabel.textContent = current?.name || "전체";
    const options = [{ id: "", name: "전체" }, ...groups.map((group) => ({ id: group.id, name: group.name }))];
    scopeMenu.innerHTML = options
      .map(
        (option) => `
          <button type="button" class="scope-option ${option.id === scopeId ? "on" : ""}" data-scope="${option.id}" role="option">
            ${escapeHtml(option.name)}
          </button>`,
      )
      .join("");
  }

  function sameDrag(event) {
    if (!drag) return false;
    if (drag.pointer == null || event.pointerId == null) return true;
    return event.pointerId === drag.pointer;
  }

  function groupUnder(x, y, noteId) {
    if (archived || !noteId) return "";
    const stack = document.elementsFromPoint?.(x, y) || [document.elementFromPoint(x, y)].filter(Boolean);
    const hit = stack.find((element) => element.closest && !element.closest(".row.dragging, .note-drag-ghost") && element.closest(".branch"));
    const groupId = hit?.closest(".branch")?.dataset.group || "";
    if (!groupId) return "";
    const note = notes.find((item) => item.id === noteId);
    if (!note || note.groupId === groupId) return "";
    return groupId;
  }

  function showDragGhost(noteId, x, y) {
    const note = notes.find((item) => item.id === noteId);
    let ghost = document.querySelector("#note-drag-ghost");
    if (!ghost) {
      ghost = document.createElement("div");
      ghost.id = "note-drag-ghost";
      ghost.className = "note-drag-ghost";
      document.body.append(ghost);
    }
    ghost.textContent = note?.title || "빈 노트";
    ghost.style.left = `${x + 12}px`;
    ghost.style.top = `${y + 12}px`;
  }

  function clearDragVisuals() {
    list.querySelectorAll(".dragging, .drop-target").forEach((el) => el.classList.remove("dragging", "drop-target"));
    document.querySelector("#note-drag-ghost")?.remove();
  }

  function markDrop(x, y, noteId) {
    const groupId = groupUnder(x, y, noteId);
    if (drag) drag.groupId = groupId;
    list.querySelectorAll(".branch.drop-target").forEach((el) => {
      if (el.dataset.group !== groupId) el.classList.remove("drop-target");
    });
    if (!groupId) return;
    list.querySelector(`.branch[data-group="${cssEscape(groupId)}"]`)?.classList.add("drop-target");
  }

  const tagPopup = root.querySelector("#tag-popup");
  const tagSvg = tagPopup.querySelector("svg");

  function paintTagStrip() {
    const counts = tagCounts(liveNotes);
    const chips = root.querySelector(".tag-strip-chips");
    chips.innerHTML = counts.length
      ? counts.slice(0, 6).map((tag) => `<em>#${escapeHtml(tag.name)}</em>`).join("")
      : `<em>없음</em>`;
  }

  function drawTagCloud() {
    const counts = tagCounts(liveNotes);
    const cloud = tagPopup.querySelector("[data-pane='cloud']");
    const notesPane = tagPopup.querySelector("[data-pane='notes']");
    const empty = tagPopup.querySelector(".tag-empty");
    cloud.hidden = false;
    notesPane.hidden = true;
    if (!counts.length) {
      tagSvg.replaceChildren();
      tagSvg.hidden = true;
      empty.hidden = false;
      return;
    }
    tagSvg.hidden = false;
    empty.hidden = true;
    const width = 320;
    const height = 240;
    tagSvg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    tagSvg.replaceChildren();
    for (const bubble of packTags(counts, width, height)) {
      const group = document.createElementNS("http://www.w3.org/2000/svg", "g");
      group.setAttribute("class", "bubble");
      group.dataset.tag = bubble.name;
      group.setAttribute("transform", `translate(${bubble.x} ${bubble.y})`);
      const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      circle.setAttribute("r", String(bubble.r));
      circle.setAttribute("fill", bubble.fill);
      const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
      text.setAttribute("fill", bubble.ink);
      text.setAttribute("text-anchor", "middle");
      text.setAttribute("dominant-baseline", "middle");
      text.setAttribute("font-size", String(Math.max(10, Math.min(18, bubble.r * 0.42))));
      text.textContent = bubble.name;
      group.append(circle, text);
      tagSvg.append(group);
    }
  }

  function showTaggedNotes(name) {
    const matches = liveNotes.filter((note) => (note.tags || []).includes(name));
    tagPopup.querySelector("[data-pane='cloud']").hidden = true;
    const pane = tagPopup.querySelector("[data-pane='notes']");
    pane.hidden = false;
    pane.querySelector(".tag-notes-title").textContent = `#${name} · ${matches.length}개`;
    const holder = pane.querySelector(".tag-note-list");
    holder.innerHTML = matches.length
      ? matches.map((note) => `
          <button type="button" class="row" data-note="${note.id}">
            <i data-color="${note.color}"></i>
            <span><strong>${escapeHtml(note.title || "빈 노트")}</strong><small>${escapeHtml(note.snippet || "내용 없음")}</small></span>
          </button>`).join("")
      : `<p class="empty">이 태그의 노트가 없습니다.</p>`;
  }

  root.querySelector("#tag-list").addEventListener("click", (event) => {
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    tagPopup.hidden = false;
    tagPopup.style.left = `${Math.max(8, rect.left)}px`;
    tagPopup.style.top = `${rect.bottom + 6}px`;
    drawTagCloud();
  });
  tagPopup.addEventListener("click", (event) => {
    event.stopPropagation();
    if (event.target.closest("[data-act='tag-back']")) {
      drawTagCloud();
      return;
    }
    const bubble = event.target.closest(".bubble");
    if (bubble) {
      showTaggedNotes(bubble.dataset.tag);
      return;
    }
    const row = event.target.closest("[data-note]");
    if (!row) return;
    tagPopup.hidden = true;
    void showPreview(row.dataset.note);
  });

  async function saveGroup() {
    const group = groups.find((item) => item.id === editingGroup);
    if (!group) return;
    const color = editor.querySelector(".swatch.on")?.dataset.color || group.color;
    await invoke("update_group", { id: group.id, name: renameInput.value, color });
    editor.hidden = true;
    await load();
  }

  async function openNote(note) {
    if (archived) {
      await invoke("restore_note", { id: note.id });
      archived = false;
      root.querySelectorAll(".segments [data-archive]").forEach((item) => {
        item.classList.toggle("on", item.dataset.archive !== "true");
      });
      previewId = note.id;
      await load();
    }
    await showPreview(note.id);
  }

  function showSealGate(next) {
    previewNote = null;
    preview.dataset.color = next.color || "sun";
    previewTitle.value = next.title || "";
    previewTitle.readOnly = true;
    previewEditor.hidden = true;
    preview.querySelector(".preview-tags").hidden = true;
    preview.querySelector(".preview-dates").hidden = true;
    root.querySelector("#popout").hidden = true;
    sealPassword.value = "";
    sealError.hidden = true;
    sealGate.hidden = false;
  }

  function hideSealGate() {
    sealGate.hidden = true;
    previewTitle.readOnly = false;
    previewEditor.hidden = false;
    preview.querySelector(".preview-tags").hidden = false;
    preview.querySelector(".preview-dates").hidden = false;
    root.querySelector("#popout").hidden = false;
  }

  async function showPreview(id) {
    if (!id) return;
    if (previewNote && previewNote.id !== id) await flushPreview();
    const next = await invoke("get_note", { id });
    previewId = id;
    if (next.sealed) {
      showSealGate(next);
      await expandWindow();
      paint();
      sealPassword.focus();
      return;
    }
    hideSealGate();
    previewNote = next;
    preview.dataset.color = next.color || "sun";
    if (document.activeElement !== previewTitle) previewTitle.value = next.title || "";
    const html = next.bodyHtml || "";
    if (document.activeElement !== previewEditor && previewEditor.innerHTML !== html) {
      previewEditor.innerHTML = html;
      await loadPreviewAssets(id);
    }
    paintPreviewFont(previewEditor, next);
    preview.querySelector(".preview-tags").innerHTML = (next.tags || [])
      .map((tag) => `<span>#${escapeHtml(tag)}</span>`)
      .join("");
    paintPreviewDates(preview, next);
    previewEditor.classList.toggle("is-empty", editorIsEmpty(previewEditor));
    await expandWindow();
    paint();
  }

  async function flushPreview() {
    if (!previewNote) return;
    clearTimeout(previewTimer);
    const title = previewTitle.value.trim();
    const bodyHtml = serialiseEditor(previewEditor);
    if (previewNote.title === title && (previewNote.bodyHtml || "") === bodyHtml) return;
    await invoke("save_note", { id: previewNote.id, title, bodyHtml });
    previewNote = { ...previewNote, title, bodyHtml, updatedAtMs: Date.now() };
    paintPreviewDates(preview, previewNote);
  }

  function schedulePreviewSave() {
    previewEditor.classList.toggle("is-empty", editorIsEmpty(previewEditor));
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => void flushPreview(), 220);
  }

  async function loadPreviewAssets(id) {
    const assets = await invoke("note_assets", { noteId: id });
    const map = new Map(assets.map((asset) => [asset.id, asset]));
    previewEditor.querySelectorAll("img").forEach((img) => {
      const asset = map.get(img.dataset.assetId || "");
      if (!asset) {
        if (!img.src.startsWith("data:") && !img.src.startsWith("blob:")) img.remove();
        return;
      }
      img.src = `data:${asset.mime};base64,${asset.dataBase64}`;
    });
    previewEditor.querySelectorAll(".clip").forEach((clip) => {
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
  }

  async function expandWindow() {
    const section = root.querySelector(".finder");
    const opening = preview.hidden;
    if (opening) {
      collapsedWidth = section.clientWidth || collapsedWidth;
      section.style.setProperty("--list-width", `${Math.round(collapsedWidth)}px`);
    }
    preview.hidden = false;
    section.classList.add("has-preview");
    try {
      const win = getCurrentWindow();
      const scale = await win.scaleFactor();
      const inner = await win.innerSize();
      const outer = await win.outerPosition();
      const width = inner.width / scale;
      const height = inner.height / scale;
      if (opening) {
        collapsedWidth = width;
        section.style.setProperty("--list-width", `${Math.round(width)}px`);
      }
      const target = Math.max(width, collapsedWidth + 420);
      const grow = (target - width) * scale;
      let x = outer.x;
      if (grow > 1) {
        const monitor = await currentMonitor();
        const area = monitor?.workArea;
        if (area) {
          const right = outer.x + inner.width + grow;
          const limit = area.position.x + area.size.width;
          if (right > limit) x = Math.max(area.position.x, x - (right - limit));
        }
      }
      await win.setSize(new LogicalSize(target, height));
      if (x !== outer.x) await win.setPosition(new LogicalPosition(x / scale, outer.y / scale));
    } catch {
      /* 브라우저 확인에서는 창 크기만 건너뜁니다. */
    }
  }

  async function collapsePreview() {
    await flushPreview();
    closeClipPlayer();
    hideSealGate();
    preview.hidden = true;
    previewNote = null;
    previewId = "";
    root.querySelector(".finder").classList.remove("has-preview");
    root.querySelector(".finder").style.removeProperty("--list-width");
    paint();
    try {
      const win = getCurrentWindow();
      const scale = await win.scaleFactor();
      const inner = await win.innerSize();
      await win.setSize(new LogicalSize(collapsedWidth || 440, inner.height / scale));
    } catch {
      /* 창 크기를 되돌리지 못해도 미리보기는 닫습니다. */
    }
  }

  previewTitle.addEventListener("input", schedulePreviewSave);
  previewTitle.addEventListener("focusout", () => void flushPreview());
  previewEditor.addEventListener("input", (event) => {
    if (!event.isComposing && previewNote && takeRecordingMarker(previewEditor)) {
      void pasteRecording(previewEditor, previewNote.id, invoke, () => {}).then(() => schedulePreviewSave());
    }
    if (!event.isComposing) promoteNumberedLine(previewEditor);
    schedulePreviewSave();
  });
  previewEditor.addEventListener("compositionend", () => {
    promoteNumberedLine(previewEditor);
    schedulePreviewSave();
  });
  let clipMenuClip = null;
  const clipMenu = root.querySelector("[data-pop='clip-menu']");
  previewEditor.addEventListener("keydown", (event) => {
    if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) {
      const clip = selectedClip(previewEditor);
      if (clip) {
        event.preventDefault();
        removeClip(clip);
        schedulePreviewSave();
        return;
      }
    }
    if (handleEditorEnter(previewEditor, event)) schedulePreviewSave();
  });
  previewEditor.addEventListener("copy", (event) => {
    const clip = selectedClip(previewEditor);
    if (!clip) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", RECORDING_MARKER);
    event.clipboardData?.setData("text/html", `<div data-stikies-recording="1"></div>`);
    void stageClip(clip, invoke);
  });
  previewEditor.addEventListener("cut", (event) => {
    const clip = selectedClip(previewEditor);
    if (!clip) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", RECORDING_MARKER);
    event.clipboardData?.setData("text/html", `<div data-stikies-recording="1"></div>`);
    void stageClip(clip, invoke).then((ok) => {
      if (!ok) return;
      removeClip(clip);
      schedulePreviewSave();
    });
  });
  previewEditor.addEventListener("paste", (event) => {
    const data = event.clipboardData;
    if (!isRecordingPaste(data?.getData("text/plain") || "", data?.getData("text/html") || "")) return;
    event.preventDefault();
    if (!previewNote) return;
    void pasteRecording(previewEditor, previewNote.id, invoke, () => {}).then(() => schedulePreviewSave());
  });
  previewEditor.addEventListener("mousedown", (event) => {
    const play = event.target.closest?.("[data-act='play-clip']");
    if (play) {
      event.preventDefault();
      openPreviewClip(play.closest(".clip"));
      return;
    }
    const clip = event.target.closest?.(".clip");
    if (clip) {
      event.preventDefault();
      previewEditor.focus();
      selectClip(clip);
      return;
    }
    clearClipSelection(previewEditor);
    if (onEditorPointerDown(previewEditor, event)) schedulePreviewSave();
  });
  previewEditor.addEventListener("contextmenu", (event) => {
    const clip = event.target.closest?.(".clip");
    if (!clip) return;
    event.preventDefault();
    selectClip(clip);
    clipMenuClip = clip;
    placeClipMenu(clipMenu, event.clientX, event.clientY);
  });
  clipMenu.addEventListener("click", (event) => {
    event.stopPropagation();
    const action = event.target.closest("[data-act]")?.dataset.act;
    const clip = clipMenuClip || selectedClip(previewEditor);
    clipMenu.hidden = true;
    if (!action || !previewNote) return;
    void editClip(action, clip, previewEditor, previewNote.id, invoke, () => {}, schedulePreviewSave);
  });
  watchUrlHover(previewEditor);
  const openPreviewUrl = (event) => {
    if (!event.ctrlKey) return false;
    const url = urlAtPoint(previewEditor, event);
    if (!url) return false;
    event.preventDefault();
    if (claimUrlOpen(url)) invoke("open_url", { url }).catch(() => {});
    return true;
  };
  previewEditor.addEventListener("click", (event) => {
    const clip = event.target.closest?.(".clip");
    if (clip && event.target.closest("[data-act='play-clip']")) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    openPreviewUrl(event);
  });
  previewEditor.addEventListener("contextmenu", (event) => {
    if (openPreviewUrl(event)) event.stopPropagation();
  });
  previewEditor.addEventListener("focusout", () => void flushPreview());
  root.querySelector("#popout").addEventListener("click", async () => {
    if (!previewId) return;
    await flushPreview();
    await invoke("focus_note", { id: previewId });
  });
  root.querySelector("#preview-close").addEventListener("click", () => void collapsePreview());
  sealGate.addEventListener("submit", async (event) => {
    event.preventDefault();
    const password = sealPassword.value.trim();
    if (!password || !previewId) {
      sealError.hidden = false;
      sealError.textContent = "암호를 입력하세요";
      return;
    }
    try {
      await invoke("unseal_note", { id: previewId, password });
      sealPassword.value = "";
      await load();
      await showPreview(previewId);
    } catch (error) {
      sealError.hidden = false;
      sealError.textContent = String(error);
    }
  });
  root.querySelector(".finder-split").addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || preview.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    const section = root.querySelector(".finder");
    const list = root.querySelector(".finder-main");
    const startX = event.clientX;
    const startWidth = list.getBoundingClientRect().width;
    const move = (sample) => {
      const total = section.clientWidth;
      const next = startWidth + (sample.clientX - startX);
      const width = Math.round(Math.min(Math.max(next, 300), total - 290));
      section.style.setProperty("--list-width", `${width}px`);
      collapsedWidth = width;
    };
    const finish = () => {
      section.classList.remove("is-splitting");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("mouseup", finish);
    };
    section.classList.add("is-splitting");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("mouseup", finish);
  });

  void listen("library-changed", () => void load());
  void listen("prompt-new-group", showGroupForm);
  void listen("group-selected", (event) => {
    const id = String(event.payload || "");
    if (!groups.some((group) => group.id === id)) return;
    activeGroup = id;
    paint();
  });
  void listen("preview-note", (event) => {
    const id = String(event.payload || "");
    void invoke("consume_preview_note").catch(() => "");
    if (id) void showPreview(id);
  });
  void load().then(async () => {
    query.focus();
    const pending = await invoke("consume_preview_note").catch(() => "");
    if (pending) await showPreview(pending);
    else if (await invoke("consume_group_prompt")) showGroupForm();
  });
}

function noteRow(note, index, active, reading) {
  const when = note.remindAtMs ? `<em>${escapeHtml(formatWhen(note.remindAtMs))}</em>` : "";
  const tags = (note.tags || []).map((tag) => `#${tag}`).join(" ");
  const preview = note.sealed
    ? "암호로 보호됨"
    : [tags, note.snippet || "내용 없음"].filter(Boolean).join(" · ");
  return `
    <div role="button" tabindex="0" draggable="false" class="row ${reading ? "reading" : ""} ${index === active ? "active" : ""}" data-id="${note.id}">
      <i data-color="${note.color}"></i>
      <span>
        <strong>${escapeHtml(note.title || "빈 노트")}</strong>
        <small>${escapeHtml(preview)}${note.isOpen ? " · 화면에 있음" : ""}</small>
      </span>
      ${when}
    </div>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}

function closeClipPlayer() {
  document.querySelectorAll("[data-pop='clip']").forEach((pop) => {
    pop.hidden = true;
    pop.querySelector("audio")?.pause();
  });
}

function placeClipMenu(menu, x, y) {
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

function openPreviewClip(clip) {
  const pop = clip.closest(".window")?.querySelector("[data-pop='clip']");
  const audio = pop?.querySelector("audio");
  const src = clipSource(clip);
  if (!pop || !audio || !src) return;
  const same = !pop.hidden && pop.dataset.assetId === (clip.dataset.assetId || "");
  closeClipPlayer();
  if (same) return;
  pop.dataset.assetId = clip.dataset.assetId || "";
  audio.src = src;
  const margin = 6;
  pop.hidden = false;
  pop.style.right = "auto";
  pop.style.bottom = "auto";
  const rect = clip.getBoundingClientRect();
  const width = pop.offsetWidth;
  const height = pop.offsetHeight;
  const maxLeft = Math.max(margin, window.innerWidth - width - margin);
  const maxTop = Math.max(margin, window.innerHeight - height - margin);
  pop.style.left = `${Math.min(Math.max(margin, rect.left), maxLeft)}px`;
  pop.style.top = `${Math.min(Math.max(margin, rect.bottom + 6), maxTop)}px`;
  audio.play().catch(() => {
    pop.hidden = true;
  });
}

function cssEscape(value) {
  if (window.CSS?.escape) return CSS.escape(value);
  return String(value).replace(/[^a-zA-Z0-9_-]/g, "\\$&");
}

function serialiseEditor(editor) {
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

function paintPreviewDates(root, note) {
  const dates = root.querySelector(".preview-dates");
  if (!dates) return;
  dates.textContent = formatNoteDates(note?.createdAtMs, note?.updatedAtMs);
  dates.title = formatNoteDateTitle(note?.createdAtMs, note?.updatedAtMs);
}

function paintPreviewFont(editor, note) {
  const style = note?.fontStyle || {};
  const size = Number(style.size);
  editor.style.fontSize = `${size >= 8 ? Math.round(size) : Math.round(16 * (note?.fontScale || 1))}px`;
  const family = String(style.family || "").replace(/["\\]/g, "").trim();
  editor.style.fontFamily = family ? `"${family}", sans-serif` : "";
  editor.style.fontWeight = style.bold ? "700" : "";
  editor.style.fontStyle = style.italic ? "italic" : "";
}

async function resizeFinder(dir) {
  const east = dir.endsWith("East");
  const west = dir.endsWith("West");
  const north = dir.startsWith("North");
  const south = dir.startsWith("South");
  const geom = await invoke("window_geom");
  const origin = await invoke("pointer_sample");
  const previewing = document.querySelector(".finder.has-preview");
  const listWidth = previewing?.querySelector(".finder-main")?.getBoundingClientRect().width || 0;
  const minLogicalW = previewing ? Math.ceil(listWidth) + 290 : 380;
  const minW = minLogicalW * geom.scale;
  const minH = 460 * geom.scale;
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
