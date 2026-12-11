const clipSources = new WeakMap();
const CLIP_MARK = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M6.5 11a5.5 5.5 0 0 0 11 0M12 16.5V20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;
const CLIP_PLAY = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7.2v9.6l8-4.8-8-4.8z" fill="currentColor"/></svg>`;

export function paintClip(clip, src = "") {
  if (src) clipSources.set(clip, src);
  clip.className = "clip";
  clip.contentEditable = "false";
  clip.innerHTML = `<span class="clip-mark" aria-hidden="true">${CLIP_MARK}</span><button type="button" class="clip-play" data-act="play-clip" title="재생">${CLIP_PLAY}</button>`;
}

export function clipSource(clip) {
  return clip ? clipSources.get(clip) || "" : "";
}

export const RECORDING_MARKER = "stikies-recording";
let stagedRecording = null;

export function recordingPayload(clip) {
  const match = /^data:(audio\/[^;,]+)(?:;[^,]*)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(clipSource(clip));
  if (!match) return null;
  return { mime: match[1], dataBase64: match[2].replace(/\s/g, "") };
}

export function isRecordingPaste(text, html) {
  const plain = (text || "").replace(/\u00a0/g, " ").trim();
  if (plain === RECORDING_MARKER) return true;
  return (html || "").includes("data-stikies-recording");
}

export function takeRecordingMarker(editor) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  let found = false;
  for (const node of nodes) {
    const value = node.nodeValue || "";
    const index = value.indexOf(RECORDING_MARKER);
    if (index < 0) continue;
    found = true;
    const range = document.createRange();
    range.setStart(node, index);
    range.setEnd(node, index + RECORDING_MARKER.length);
    range.deleteContents();
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  if (found) clearClipSelection(editor);
  return found;
}

export function selectClip(clip) {
  const editor = clip?.closest(".editor");
  editor?.querySelectorAll(".clip.is-selected").forEach((item) => {
    if (item !== clip) item.classList.remove("is-selected");
  });
  clip.classList.add("is-selected");
  const range = document.createRange();
  range.selectNode(clip);
  const selection = getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

export function selectedClip(editor) {
  return editor.querySelector(".clip.is-selected");
}

export function clearClipSelection(editor) {
  editor.querySelectorAll(".clip.is-selected").forEach((item) => item.classList.remove("is-selected"));
}

export function removeClip(clip) {
  const editor = clip.closest(".editor");
  const assetId = clip.dataset.assetId || "";
  const root = editor?.closest(".paper, .finder-preview")?.parentElement;
  clip.remove();
  if (editor && assetId && !editor.querySelector(`.clip[data-asset-id="${CSS.escape(assetId)}"]`)) {
    const pop = root?.querySelector('[data-pop="clip"]');
    if (pop?.dataset.assetId === assetId) {
      pop.hidden = true;
      pop.querySelector("audio")?.pause();
    }
  }
  if (editor) editor.classList.toggle("is-empty", editorIsEmpty(editor));
}

export async function stageClip(clip, invoke) {
  const payload = recordingPayload(clip);
  if (!payload) return false;
  stagedRecording = payload;
  try {
    await invoke("copy_recording", payload);
  } catch {
    /* 이 창에서는 방금 복사한 녹음을 그대로 붙입니다. */
  }
  return true;
}

export async function pasteRecording(editor, noteId, invoke, toast) {
  const clip = selectedClip(editor);
  if (clip) {
    const range = document.createRange();
    range.setStartAfter(clip);
    range.collapse(true);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    clearClipSelection(editor);
  }
  try {
    let saved;
    try {
      saved = await invoke("paste_recording", { noteId });
    } catch (error) {
      if (!stagedRecording) throw error;
      saved = await invoke("save_asset", {
        noteId,
        mime: stagedRecording.mime,
        dataBase64: stagedRecording.dataBase64,
      });
    }
    const node = document.createElement("div");
    node.dataset.assetId = saved.id;
    paintClip(node, `data:${saved.mime};base64,${saved.dataBase64}`);
    insertAtCaret(editor, node);
    editor.classList.toggle("is-empty", editorIsEmpty(editor));
  } catch (error) {
    toast(String(error));
  }
}

export async function editClip(action, clip, editor, noteId, invoke, toast, scheduleSave) {
  if (!editor) return;
  if (action === "clip-delete") {
    if (!clip) return;
    removeClip(clip);
    scheduleSave();
    return;
  }
  if (action === "clip-copy" || action === "clip-cut") {
    if (!clip) return;
    const ok = await stageClip(clip, invoke);
    if (!ok) {
      toast("녹음을 복사하지 못했습니다");
      return;
    }
    writeRecordingMarker();
    if (action === "clip-cut") {
      removeClip(clip);
      scheduleSave();
    }
    return;
  }
  if (action === "clip-paste") {
    await pasteRecording(editor, noteId, invoke, toast);
    scheduleSave();
  }
}

export function writeRecordingMarker() {
  const mark = (event) => {
    event.preventDefault();
    event.stopPropagation();
    event.clipboardData?.setData("text/plain", RECORDING_MARKER);
    event.clipboardData?.setData("text/html", `<div data-stikies-recording="1"></div>`);
    document.removeEventListener("copy", mark, true);
  };
  document.addEventListener("copy", mark, true);
  document.execCommand("copy");
}

export function editorIsEmpty(editor) {
  if (editor.querySelector("img, table, .sheet, .task, .num, audio, .clip")) return false;
  return !(editor.innerText || "").replace(/\u00a0/g, " ").trim();
}

export function handleEditorEnter(editor, event) {
  if (event.isComposing || event.keyCode === 229) return false;
  if (event.key !== "Enter" || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
  const anchor = anchorElement();
  if (!anchor || !editor.contains(anchor)) return false;

  const cell = anchor.closest("td, th");
  if (cell && editor.contains(cell)) {
    event.preventDefault();
    insertLineBreak();
    return true;
  }

  const task = anchor.closest(".task");
  if (task && editor.contains(task)) {
    event.preventDefault();
    const taskText = task.querySelector(".task-text");
    if (breakNestedLine(task, taskText)) return true;
    try {
      continueTask(taskText);
    } catch {
      insertParagraphAfter(task);
    }
    return true;
  }

  const item = anchor.closest(".num");
  if (item && editor.contains(item)) {
    event.preventDefault();
    const numText = item.querySelector(".num-text");
    if (breakNestedLine(item, numText)) return true;
    try {
      continueNumber(numText);
    } catch {
      insertParagraphAfter(item);
    }
    return true;
  }
  return false;
}

const BLOCK_TAGS = new Set(["DIV", "P", "LI", "H1", "H2", "H3", "BLOCKQUOTE", "PRE", "UL", "OL", "TABLE", "FIGURE"]);

export function insertEditorContent(editor, node) {
  editor.focus();
  const selection = getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) {
    editor.appendChild(node);
    return;
  }
  const range = selection.getRangeAt(0);
  if (!range.collapsed) range.deleteContents();
  const fresh = selection.rangeCount ? selection.getRangeAt(0) : null;
  if (!fresh || !editor.contains(fresh.startContainer)) {
    editor.appendChild(node);
    return;
  }
  const textEl = elementFrom(fresh.startContainer)?.closest(".num-text, .task-text");
  if (textEl && editor.contains(textEl)) {
    const content = unwrapSingleLineBlock(node);
    if (isMultiline(content)) {
      insertLinesAfterItem(textEl.closest(".num, .task"), textEl, content);
      return;
    }
    insertAtRange(fresh, selection, content);
    return;
  }
  insertAtRange(fresh, selection, node);
}

function elementFrom(node) {
  if (!node) return null;
  return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
}

function insertAtRange(range, selection, node) {
  const last = node.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? node.lastChild : node;
  range.insertNode(node);
  if (!last?.parentNode) return;
  range.setStartAfter(last);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function topNodes(node) {
  return node.nodeType === Node.DOCUMENT_FRAGMENT_NODE ? [...node.childNodes] : [node];
}

function isBlock(node) {
  return node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(node.tagName);
}

function isKeptBlock(node) {
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  return node.classList.contains("num")
    || node.classList.contains("task")
    || node.classList.contains("sheet")
    || node.classList.contains("clip")
    || node.tagName === "TABLE";
}

function hasInternalBreak(el) {
  return [...el.childNodes].some((child) => {
    if (child.nodeType !== Node.ELEMENT_NODE) return false;
    if (child.tagName === "BR") return true;
    if (isBlock(child) || isKeptBlock(child)) return true;
    return hasInternalBreak(child);
  });
}

function isMultiline(node) {
  const roots = topNodes(node).filter((child) => !(child.nodeType === Node.TEXT_NODE && !(child.textContent || "")));
  if (roots.some((child) => child.nodeType === Node.ELEMENT_NODE && child.tagName === "BR")) return true;
  const blocks = roots.filter((child) => isBlock(child) || isKeptBlock(child));
  if (blocks.length > 1) return true;
  if (blocks.length === 1 && roots.length > 1) return true;
  if (blocks.length === 1 && isBlock(blocks[0]) && hasInternalBreak(blocks[0])) return true;
  return false;
}

function unwrapSingleLineBlock(node) {
  const roots = topNodes(node);
  if (roots.length !== 1 || !isBlock(roots[0]) || isKeptBlock(roots[0])) return node;
  const block = roots[0];
  if (hasInternalBreak(block) || block.querySelector("table, img, .num, .task, .sheet, .clip")) return node;
  const frag = document.createDocumentFragment();
  while (block.firstChild) frag.appendChild(block.firstChild);
  return frag;
}

function insertLinesAfterItem(item, textEl, node) {
  if (!item) return;
  let tail = document.createDocumentFragment();
  if (selectionInside(textEl)) {
    try {
      tail = takeAfterCaret(textEl);
    } catch {
      tail = document.createDocumentFragment();
    }
  }
  const lines = linesFrom(node);
  if (!lines.length) {
    insertParagraphAfter(item);
    return;
  }
  let cursor = item;
  const inserted = [];
  for (const line of lines) {
    cursor.after(line);
    cursor = line;
    inserted.push(line);
  }
  if (!isFragmentBlank(tail)) {
    const rest = document.createElement("div");
    rest.append(tail);
    cursor.after(rest);
  }
  let last = inserted[inserted.length - 1];
  for (const line of inserted) {
    const promoted = promotePlainNumber(line);
    if (line === last) last = promoted;
  }
  placeAtEnd(last);
}

function linesFrom(node) {
  const source = document.createDocumentFragment();
  if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) source.append(node);
  else source.append(node);
  const lines = [];
  let bucket = document.createDocumentFragment();
  const flush = () => {
    if (!bucket.childNodes.length) {
      const empty = document.createElement("div");
      empty.appendChild(document.createElement("br"));
      lines.push(empty);
      return;
    }
    if (bucket.childNodes.length === 1 && isKeptBlock(bucket.firstChild)) {
      lines.push(bucket.firstChild);
    } else {
      const line = document.createElement("div");
      line.append(bucket);
      lines.push(line);
    }
    bucket = document.createDocumentFragment();
  };
  const visit = (parent) => {
    for (const child of [...parent.childNodes]) {
      if (child.nodeType === Node.ELEMENT_NODE && child.tagName === "BR") {
        flush();
        continue;
      }
      if (isKeptBlock(child)) {
        if (bucket.childNodes.length) flush();
        lines.push(child);
        continue;
      }
      if (isBlock(child)) {
        if (bucket.childNodes.length) flush();
        if (hasInternalBreak(child)) {
          visit(child);
          continue;
        }
        const line = document.createElement("div");
        while (child.firstChild) line.appendChild(child.firstChild);
        if (!line.childNodes.length) line.appendChild(document.createElement("br"));
        lines.push(line);
        continue;
      }
      bucket.appendChild(child);
    }
  };
  visit(source);
  if (bucket.childNodes.length) flush();
  while (lines.length > 1 && isEmptyLine(lines[lines.length - 1]) && isEmptyLine(lines[lines.length - 2])) lines.pop();
  return lines;
}

function isEmptyLine(line) {
  return !(line.textContent || "").replace(/\u00a0/g, "").trim();
}

function promotePlainNumber(line) {
  if (!line || line.nodeType !== Node.ELEMENT_NODE || line.tagName !== "DIV" || line.classList.length) return line;
  if ([...line.children].some((el) => el.tagName !== "BR")) return line;
  const match = /^(\d+)\.\s/.exec(line.textContent || "");
  if (!match) return line;
  const item = makeNumber(match[1], (line.textContent || "").slice(match[0].length));
  line.replaceWith(item);
  return item;
}

function placeAtEnd(block) {
  const text = block.matches?.(".num, .task") ? block.querySelector(".num-text, .task-text") : block;
  placeCaret(text || block, false);
}

function selectionInside(container) {
  if (!container) return false;
  const selection = getSelection();
  if (!selection?.rangeCount) return false;
  const node = selection.getRangeAt(0).endContainer;
  return node === container || container.contains(node);
}

function breakNestedLine(item, textEl) {
  const selection = getSelection();
  if (!item || !textEl || !selection?.rangeCount) return false;
  const node = selection.getRangeAt(0).endContainer;
  if (node !== textEl && !textEl.contains(node)) return false;
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const nested = el?.closest("div, p, li, blockquote, pre, h1, h2, h3");
  if (!nested || nested === textEl || !textEl.contains(nested)) return false;
  try {
    const right = takeAfterCaret(nested);
    const line = document.createElement("div");
    if (!isFragmentBlank(right)) line.append(right);
    else line.appendChild(document.createElement("br"));
    const rest = document.createDocumentFragment();
    let sibling = nested.nextSibling;
    while (sibling) {
      const next = sibling.nextSibling;
      rest.append(sibling);
      sibling = next;
    }
    if (isBlank(nested)) nested.remove();
    if (!textEl.childNodes.length) textEl.appendChild(document.createElement("br"));
    item.after(line);
    if (rest.childNodes.length) line.after(rest);
    placeCaret(line, true);
  } catch {
    insertParagraphAfter(item);
  }
  return true;
}

function insertParagraphAfter(item) {
  const line = document.createElement("div");
  line.appendChild(document.createElement("br"));
  item.after(line);
  placeCaret(line, true);
}

export function promoteNumberedLine(editor) {
  const selection = getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) return false;
  const node = selection.anchorNode;
  const parent = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!parent || parent.closest(".task, .num, .sheet, td, th")) return false;

  if (node.nodeType === Node.TEXT_NODE && node.parentElement === editor) {
    return promoteText(node);
  }

  let block = parent;
  while (block.parentElement && block.parentElement !== editor) block = block.parentElement;
  if (!block || block === editor) return false;
  if ([...block.children].some((el) => el.tagName !== "BR")) return false;
  const match = /^(\d+)\.\s/.exec(block.textContent || "");
  if (!match) return false;
  const caret = caretOffset(block);
  const item = makeNumber(match[1], (block.textContent || "").slice(match[0].length));
  block.replaceWith(item);
  placeCaretOffset(item.querySelector(".num-text"), Math.max(0, caret - match[0].length));
  return true;
}

export function insertTask(editor) {
  const task = makeTask();
  insertAtCaret(editor, task);
  placeCaret(task.querySelector(".task-text"), true);
}

export function insertSheet(editor) {
  const sheet = makeSheet();
  insertAtCaret(editor, sheet);
  placeCaret(sheet.querySelector("td"), true);
}

export function onEditorPointerDown(editor, event) {
  const box = event.target.closest?.(".box");
  if (box && editor.contains(box)) {
    event.preventDefault();
    const checked = box.dataset.checked !== "true";
    box.dataset.checked = checked ? "true" : "false";
    box.closest(".task")?.classList.toggle("done", checked);
    return true;
  }
  const add = event.target.closest?.(".sheet-add");
  if (!add || !editor.contains(add)) return false;
  event.preventDefault();
  const sheet = add.closest(".sheet");
  if (!sheet) return false;
  if (add.classList.contains("sheet-add-col")) addSheetColumn(sheet);
  else addSheetRow(sheet);
  return true;
}

function continueTask(taskText) {
  if (!taskText) return;
  const task = taskText.closest(".task");
  if (isBlank(taskText)) {
    exitItem(task);
    return;
  }
  const next = makeTask();
  moveTail(taskText, next.querySelector(".task-text"));
  task.after(next);
  placeCaret(next.querySelector(".task-text"), true);
}

function continueNumber(numText) {
  if (!numText) return;
  const item = numText.closest(".num");
  if (isBlank(numText)) {
    exitItem(item);
    return;
  }
  const current = parseInt(item.querySelector(".num-mark").textContent, 10) || 1;
  const next = makeNumber(current + 1, "");
  moveTail(numText, next.querySelector(".num-text"));
  item.after(next);
  renumberFrom(item);
  placeCaret(next.querySelector(".num-text"), true);
}

function exitItem(item) {
  const plain = document.createElement("div");
  plain.appendChild(document.createElement("br"));
  item.replaceWith(plain);
  placeCaret(plain, true);
}

function moveTail(source, dest) {
  const carried = takeAfterCaret(source);
  if (!isFragmentBlank(carried)) dest.replaceChildren(carried);
}

function renumberFrom(item) {
  let number = parseInt(item.querySelector(".num-mark").textContent, 10) || 1;
  let next = item.nextElementSibling;
  while (next?.classList.contains("num")) {
    number += 1;
    next.querySelector(".num-mark").textContent = `${number}.`;
    next = next.nextElementSibling;
  }
}

function promoteText(node) {
  const match = /^(\d+)\.\s/.exec(node.textContent || "");
  if (!match) return false;
  const caret = caretOffset(node);
  const item = makeNumber(match[1], node.textContent.slice(match[0].length));
  node.replaceWith(item);
  placeCaretOffset(item.querySelector(".num-text"), Math.max(0, caret - match[0].length));
  return true;
}

function makeTask() {
  const task = document.createElement("div");
  task.className = "task";
  const box = document.createElement("button");
  box.type = "button";
  box.className = "box";
  box.dataset.checked = "false";
  box.tabIndex = -1;
  box.contentEditable = "false";
  const text = document.createElement("div");
  text.className = "task-text";
  text.appendChild(document.createElement("br"));
  task.append(box, text);
  return task;
}

function makeNumber(number, text) {
  const item = document.createElement("div");
  item.className = "num";
  const mark = document.createElement("span");
  mark.className = "num-mark";
  mark.contentEditable = "false";
  mark.textContent = `${number}.`;
  const body = document.createElement("div");
  body.className = "num-text";
  if (text) body.textContent = text;
  else body.appendChild(document.createElement("br"));
  item.append(mark, body);
  return item;
}

function makeSheet() {
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  sheet.contentEditable = "false";
  const table = document.createElement("table");
  table.appendChild(makeRow(1));
  sheet.append(table, makeAddButton("sheet-add sheet-add-col"), makeAddButton("sheet-add sheet-add-row"));
  return sheet;
}

function makeAddButton(className) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.textContent = "+";
  button.tabIndex = -1;
  button.contentEditable = "false";
  return button;
}

function makeRow(columns) {
  const row = document.createElement("tr");
  for (let index = 0; index < columns; index += 1) row.appendChild(makeCell());
  return row;
}

function makeCell() {
  const cell = document.createElement("td");
  cell.contentEditable = "true";
  cell.appendChild(document.createElement("br"));
  return cell;
}

function addSheetColumn(sheet) {
  const rows = [...sheet.querySelectorAll("tr")];
  if (!rows.length) {
    sheet.querySelector("table").appendChild(makeRow(1));
  }
  let focus = null;
  sheet.querySelectorAll("tr").forEach((row, index) => {
    const cell = makeCell();
    row.appendChild(cell);
    if (index === 0) focus = cell;
  });
  if (focus) placeCaret(focus, true);
}

function addSheetRow(sheet) {
  const table = sheet.querySelector("table");
  const columns = Math.max(1, table.querySelector("tr")?.children.length || 1);
  const row = makeRow(columns);
  table.appendChild(row);
  placeCaret(row.querySelector("td"), true);
}

function insertAtCaret(editor, node) {
  editor.focus();
  const selection = getSelection();
  if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) {
    editor.appendChild(node);
    return;
  }
  const range = selection.getRangeAt(0);
  range.deleteContents();
  range.insertNode(node);
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function insertLineBreak() {
  const selection = getSelection();
  if (!selection?.rangeCount) return;
  const range = selection.getRangeAt(0);
  range.deleteContents();
  const br = document.createElement("br");
  range.insertNode(br);
  range.setStartAfter(br);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function takeAfterCaret(container) {
  const selection = getSelection();
  if (!selection?.rangeCount) return document.createDocumentFragment();
  const current = selection.getRangeAt(0);
  const after = document.createRange();
  after.selectNodeContents(container);
  after.setStart(current.endContainer, current.endOffset);
  const fragment = after.extractContents();
  if (!container.childNodes.length) container.appendChild(document.createElement("br"));
  return fragment;
}

function placeCaret(el, atStart) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(atStart);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function placeCaretOffset(el, offset) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let remaining = offset;
  let node = walker.nextNode();
  if (!node) {
    placeCaret(el, true);
    return;
  }
  while (node) {
    if (remaining <= node.textContent.length) {
      const range = document.createRange();
      range.setStart(node, remaining);
      range.collapse(true);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    remaining -= node.textContent.length;
    node = walker.nextNode();
  }
  placeCaret(el, false);
}

function caretOffset(root) {
  const selection = getSelection();
  if (!selection?.rangeCount) return 0;
  const end = selection.getRangeAt(0);
  const range = end.cloneRange();
  range.selectNodeContents(root);
  range.setEnd(end.endContainer, end.endOffset);
  return range.toString().length;
}

function anchorElement() {
  const selection = getSelection();
  if (!selection?.anchorNode) return null;
  return selection.anchorNode.nodeType === Node.ELEMENT_NODE
    ? selection.anchorNode
    : selection.anchorNode.parentElement;
}

function isBlank(el) {
  return !(el.textContent || "").replace(/\u00a0/g, "").trim();
}

function isFragmentBlank(fragment) {
  return !(fragment.textContent || "").replace(/\u00a0/g, "").trim();
}

const URL_IN_TEXT = /(?:https?:\/\/|www\.)[^\s<>"'“”‘’]+/gi;

function textRangeAt(event) {
  if (document.caretRangeFromPoint) return document.caretRangeFromPoint(event.clientX, event.clientY);
  const position = document.caretPositionFromPoint?.(event.clientX, event.clientY);
  if (!position) return null;
  const range = document.createRange();
  range.setStart(position.offsetNode, position.offset);
  range.collapse(true);
  return range;
}
let lastUrlOpen = { url: "", at: 0 };

export function urlAtPoint(editor, event) {
  const link = event.target?.closest?.("a");
  if (link && editor.contains(link) && !link.classList.contains("note-link")) {
    const href = link.getAttribute("href") || "";
    if (/^(https?:\/\/|mailto:)/i.test(href)) return href;
  }
  const range = textRangeAt(event);
  const node = range?.startContainer;
  if (!node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return "";
  const text = node.textContent || "";
  const offset = range.startOffset;
  URL_IN_TEXT.lastIndex = 0;
  let match;
  while ((match = URL_IN_TEXT.exec(text))) {
    const start = match.index;
    const end = start + match[0].length;
    if (offset < start || offset > end) continue;
    let raw = match[0].replace(/[.,;:!?)]+$/g, "");
    if (/^www\./i.test(raw)) raw = `https://${raw}`;
    return raw;
  }
  return "";
}

export function claimUrlOpen(url) {
  const now = Date.now();
  if (lastUrlOpen.url === url && now - lastUrlOpen.at < 500) return false;
  lastUrlOpen = { url, at: now };
  return true;
}

const URL_TIP = "(ctrl+클릭)";

export function watchUrlHover(editor) {
  const clear = () => {
    editor.classList.remove("on-url");
    if (!editor.dataset.urlTip) return;
    delete editor.dataset.urlTip;
    editor.removeAttribute("title");
  };
  editor.addEventListener("mousemove", (event) => {
    const link = event.target?.closest?.("a");
    if (link && editor.contains(link) && !link.classList.contains("note-link") && /^(https?:\/\/|mailto:)/i.test(link.getAttribute("href") || "")) {
      link.title = URL_TIP;
      clear();
      return;
    }
    if (!urlAtPoint(editor, event)) {
      clear();
      return;
    }
    editor.classList.add("on-url");
    if (editor.dataset.urlTip) return;
    editor.dataset.urlTip = "1";
    editor.title = URL_TIP;
  });
  editor.addEventListener("mouseleave", clear);
}
