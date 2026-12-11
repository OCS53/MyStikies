import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { COLORS, formatBytes } from "./colors.js";

const RELEASED = "2026.11.15";
const RECORD_HINT = {
  low: "배터리를 가장 적게 사용합니다.",
  mid: "말소리를 더 분명히 녹음합니다.",
  high: "가장 높은 음질로 녹음합니다.",
};

function recordVolume(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return 100;
  return Math.min(200, Math.max(0, number));
}

export async function mountSettings(root) {
  root.innerHTML = `
    <section class="panel settings">
      <header class="top" data-tauri-drag-region>
        <div data-tauri-drag-region>
          <p class="eyebrow">Stikies</p>
          <h1 data-tauri-drag-region>설정</h1>
        </div>
        <button type="button" class="icon close" id="close" title="닫기">×</button>
      </header>
      <div class="settings-body">
        <section>
          <h2>데이터 폴더</h2>
          <p class="path" id="path"></p>
          <p class="muted" id="stats"></p>
          <p class="muted">노트는 notes.parquet, 붙여 넣은 이미지는 assets.parquet 로 저장됩니다. 설정은 AppData\\Stikies\\config.parquet 에 남습니다.</p>
          <div class="row-actions">
            <button type="button" id="pick" class="primary">폴더 변경</button>
            <button type="button" id="open-dir" class="ghost">폴더 열기</button>
          </div>
          <div class="choice" id="choice" hidden>
            <p id="choice-path"></p>
            <div class="row-actions">
              <button type="button" id="move" class="primary">현재 노트를 이 폴더로 옮기기</button>
              <button type="button" id="switch" class="ghost">이 폴더의 노트 열기</button>
              <button type="button" id="cancel" class="text">취소</button>
            </div>
          </div>
          <p class="warn" id="message" hidden></p>
        </section>
        <section>
          <h2>시작</h2>
          <label class="checkline"><input type="checkbox" id="login"> 윈도우 시작 시 자동 실행</label>
          <label class="checkline"><input type="checkbox" id="restore"> 실행할 때 열어 둔 노트 복원</label>
        </section>
        <section>
          <h2>녹음</h2>
          <label class="field">음질
            <select id="record-quality" aria-label="녹음 음질">
              <option value="low">낮음</option>
              <option value="mid">보통</option>
              <option value="high">높음</option>
            </select>
          </label>
          <p class="muted" id="record-hint"></p>
          <label class="field volume">볼륨
            <input id="record-volume" type="range" min="0" max="200" step="1" value="100" aria-label="녹음 볼륨" />
            <b id="record-volume-label">100%</b>
          </label>
          <p class="muted">모노로 녹음합니다.</p>
        </section>
        <section>
          <h2>AI</h2>
          <label class="checkline"><input type="checkbox" id="ai"> AI 사용</label>
          <label class="checkline sub"><input type="checkbox" id="ai-title"> 자동제목 생성</label>
          <p class="muted">선택한 글을 이 컴퓨터에서 다듬습니다. 자동제목 생성을 켜면 메모의 제로 20자 이내 제목을 만듭니다. 상단의 요를 누르면 전체 내용을 개조식으로 정리한 새 메모를 만들고 제목 앞에 [요약]을 붙입니다. 모델을 누르면 받아서 로컬에서 실행합니다. 2GB 안쪽의 공개 모델은 제미나이 계열입니다.</p>
          <div class="ai-models" id="ai-models"></div>
        </section>
        <section>
          <h2>새 노트 색</h2>
          <div class="swatches" id="colors"></div>
        </section>
        <section>
          <h2>단축키</h2>
          <ul class="keys">
            <li><span>새 노트</span><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>N</kbd></li>
            <li><span>노트 목록</span><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>F</kbd></li>
            <li><span>모두 숨기기 / 보이기</span><kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>H</kbd></li>
          </ul>
          <p class="muted">트레이 아이콘을 누르면 메뉴가 열립니다. 노트를 닫아도 Stikies는 종료되지 않습니다.</p>
        </section>
      </div>
      <p class="settings-version" id="version"></p>
    </section>
  `;

  const message = root.querySelector("#message");
  const choice = root.querySelector("#choice");
  let pendingPath = "";
  let settings = null;
  let aiModels = [];
  let aiProgress = null;

  const showMessage = (text) => {
    message.hidden = !text;
    message.textContent = text || "";
  };

  const paint = () => {
    root.querySelector("#path").textContent = settings.dataDir;
    root.querySelector("#stats").textContent =
      `노트 ${settings.noteCount}개 · notes.parquet ${formatBytes(settings.notesBytes)} · assets.parquet ${formatBytes(settings.assetsBytes)}`;
    root.querySelector("#login").checked = settings.openOnLogin;
    root.querySelector("#restore").checked = settings.restoreOnStart;
    const quality = RECORD_HINT[settings.recordQuality] ? settings.recordQuality : "low";
    root.querySelector("#record-quality").value = quality;
    root.querySelector("#record-hint").textContent = RECORD_HINT[quality];
    const volume = recordVolume(settings.recordVolume);
    const volumeSlider = root.querySelector("#record-volume");
    if (document.activeElement !== volumeSlider) volumeSlider.value = String(volume);
    root.querySelector("#record-volume-label").textContent = `${volume}%`;
    const aiOn = Boolean(settings.aiEnabled);
    root.querySelector("#ai").checked = aiOn;
    const titleBox = root.querySelector("#ai-title");
    titleBox.disabled = !aiOn;
    titleBox.checked = Boolean(settings.aiAutoTitle);
    root.querySelector("#ai-models").innerHTML = aiModels
      .map((model) => {
        const live = aiProgress?.id === model.id ? aiProgress : null;
        let state = "받기";
        if (live && !live.done && !live.error) {
          const total = Number(live.total) || 0;
          const received = Number(live.received) || 0;
          const percent = total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0;
          state = live.phase === "engine" ? `실행 환경 ${percent}%` : `${percent}%`;
        } else if (model.downloaded && settings.aiEnabled && model.selected) {
          state = "사용 중";
        } else if (model.downloaded) {
          state = "받음";
        }
        return `<button type="button" class="ai-model${model.selected ? " on" : ""}" data-ai="${model.id}">
          <b>${model.name}</b>
          <small>${model.family} · ${model.memory}</small>
          <em>${state}</em>
        </button>`;
      })
      .join("");
    root.querySelector("#colors").innerHTML = COLORS.map(
      (color) =>
        `<button type="button" class="swatch ${settings.defaultColor === color.id ? "on" : ""}" data-color="${color.id}" title="${color.name}"></button>`,
    ).join("");
  };

  const load = async () => {
    settings = await invoke("get_settings");
    aiModels = await invoke("ai_models");
    paint();
    const version = await getVersion().catch(() => "");
    root.querySelector("#version").textContent = version ? `ver.${version}(${RELEASED})` : "";
  };

  root.querySelector("#close").addEventListener("click", () => void getCurrentWindow().close());
  root.querySelector("#open-dir").addEventListener("click", () => {
    invoke("open_data_dir").catch((error) => showMessage(String(error)));
  });
  root.querySelector("#pick").addEventListener("click", async () => {
    showMessage("");
    const picked = await invoke("pick_data_dir");
    if (!picked) return;
    pendingPath = picked;
    root.querySelector("#choice-path").textContent = picked;
    choice.hidden = false;
  });
  root.querySelector("#cancel").addEventListener("click", () => {
    choice.hidden = true;
    pendingPath = "";
  });
  root.querySelector("#move").addEventListener("click", () => void change("move"));
  root.querySelector("#switch").addEventListener("click", () => void change("switch"));
  root.querySelector("#login").addEventListener("change", async (event) => {
    try {
      await invoke("set_open_on_login", { enabled: event.target.checked });
    } catch (error) {
      event.target.checked = !event.target.checked;
      showMessage(String(error));
    }
  });
  root.querySelector("#restore").addEventListener("change", async (event) => {
    await invoke("set_restore_on_start", { enabled: event.target.checked });
  });
  root.querySelector("#ai").addEventListener("change", async (event) => {
    try {
      await invoke("set_ai_enabled", { enabled: event.target.checked });
      settings.aiEnabled = event.target.checked;
      paint();
    } catch (error) {
      event.target.checked = !event.target.checked;
      showMessage(String(error));
    }
  });
  root.querySelector("#ai-title").addEventListener("change", async (event) => {
    try {
      await invoke("set_ai_auto_title", { enabled: event.target.checked });
      settings.aiAutoTitle = event.target.checked;
      paint();
    } catch (error) {
      event.target.checked = !event.target.checked;
      showMessage(String(error));
    }
  });
  root.querySelector("#ai-models").addEventListener("click", async (event) => {
    const button = event.target.closest("[data-ai]");
    if (!button) return;
    showMessage("");
    try {
      await invoke("download_ai_model", { id: button.dataset.ai });
      aiProgress = { id: button.dataset.ai, phase: "model", received: 0, total: 0, done: false, error: "" };
      const current = aiModels.find((model) => model.id === button.dataset.ai);
      if (current?.downloaded) {
        aiProgress = null;
        await load();
      } else {
        paint();
      }
    } catch (error) {
      showMessage(String(error));
    }
  });
  const volumeSlider = root.querySelector("#record-volume");
  volumeSlider.addEventListener("input", () => {
    root.querySelector("#record-volume-label").textContent = `${recordVolume(volumeSlider.value)}%`;
  });
  volumeSlider.addEventListener("change", async () => {
    const volume = recordVolume(volumeSlider.value);
    const previous = recordVolume(settings.recordVolume);
    try {
      await invoke("set_record_volume", { volume });
      settings.recordVolume = volume;
      paint();
    } catch (error) {
      volumeSlider.value = String(previous);
      root.querySelector("#record-volume-label").textContent = `${previous}%`;
      showMessage(String(error));
    }
  });
  root.querySelector("#record-quality").addEventListener("change", async (event) => {
    const previous = settings.recordQuality;
    const quality = event.target.value;
    try {
      await invoke("set_record_quality", { quality });
      settings.recordQuality = quality;
      paint();
    } catch (error) {
      event.target.value = previous || "low";
      showMessage(String(error));
    }
  });
  root.querySelector("#colors").addEventListener("click", async (event) => {
    const swatch = event.target.closest(".swatch");
    if (!swatch) return;
    await invoke("set_default_color", { color: swatch.dataset.color });
    settings.defaultColor = swatch.dataset.color;
    paint();
  });

  async function change(mode) {
    try {
      settings = await invoke("change_data_dir", { path: pendingPath, mode });
      choice.hidden = true;
      pendingPath = "";
      paint();
      showMessage(mode === "move" ? "노트를 새 폴더로 옮겼습니다." : "선택한 폴더의 노트를 열었습니다.");
    } catch (error) {
      showMessage(String(error));
    }
  }

  await load();
  listen("ai-download", (event) => {
    const data = event.payload || {};
    if (data.error) {
      aiProgress = null;
      showMessage(String(data.error));
      void load();
      return;
    }
    aiProgress = data;
    if (data.done) {
      aiProgress = null;
      void load();
      return;
    }
    paint();
  }).catch(() => {});
}
