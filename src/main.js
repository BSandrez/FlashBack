// API Tauri exposées en global (withGlobalTauri: true) — pas de bundler, fichiers servis bruts.
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const { getCurrentWebview } = window.__TAURI__.webview;
const { open } = window.__TAURI__.dialog;

const VIDEO_EXTS = ["mp4", "mov", "avi", "mkv", "webm", "wmv", "mpeg", "mpg", "m4v", "flv", "3gp", "ts"];
const PRESETS_KEY = "flashback-presets-v1";

let queue = [];
let outputDir = "";
let converting = false;
let currentCodec = "flv1"; // "flv1" | "h264"

const dropzone     = document.getElementById("dropzone");
const queueSection = document.getElementById("queueSection");
const queueEl      = document.getElementById("queue");
const queueCount   = document.getElementById("queueCount");
const vbr          = document.getElementById("vbr");
const vbrval       = document.getElementById("vbrval");
const crfSlider    = document.getElementById("crfSlider");
const crfval       = document.getElementById("crfval");
const convertBtn   = document.getElementById("convertBtn");
const btnCount     = document.getElementById("btnCount");
const bitrateRow   = document.getElementById("bitrateRow");
const crfRow       = document.getElementById("crfRow");

// ─── Helpers ───────────────────────────────────────────────────────────────

function basename(path) { return path.split(/[\\/]/).pop(); }
function stripExt(name) { return name.replace(/\.[^.]+$/, ""); }
function dirname(path) {
  const parts = path.split(/[\\/]/);
  parts.pop();
  return parts.join(path.includes("\\") ? "\\" : "/");
}
function hasVideoExt(path) {
  return VIDEO_EXTS.includes(path.split(".").pop().toLowerCase());
}
function genId() { return Math.random().toString(36).slice(2, 10); }

// ─── Queue ─────────────────────────────────────────────────────────────────

function addFiles(paths) {
  let added = 0;
  for (const p of paths) {
    if (!hasVideoExt(p)) continue;
    if (queue.some((q) => q.inputPath === p)) continue;
    queue.push({ id: genId(), inputPath: p, name: basename(p), status: "pending", percent: 0 });
    added++;
  }
  if (added > 0) renderQueue();
}

function renderQueue() {
  queueCount.textContent = queue.length;
  btnCount.textContent = queue.length ? `(${queue.length})` : "";
  convertBtn.disabled = queue.length === 0 || converting;
  queueSection.style.display = queue.length ? "block" : "none";

  queueEl.innerHTML = "";
  for (const item of queue) {
    const div = document.createElement("div");
    div.className = "queue-item";
    div.dataset.id = item.id;

    let statusText = "En attente", statusClass = "", statusTitle = "";
    if (item.status === "converting") statusText = `${Math.round(item.percent)}% · ${item.speed || ""}`;
    else if (item.status === "done")  { statusText = "Terminé"; statusClass = "done"; }
    else if (item.status === "error") { statusText = "Erreur"; statusClass = "error"; statusTitle = item.error || ""; }

    const removable = item.status === "pending" || item.status === "error";
    div.innerHTML = `
      <div class="qi-head">
        <span class="qi-name" title="${item.name}">${item.name}</span>
        <span class="qi-status ${statusClass}" title="${statusTitle.replace(/"/g, "&quot;")}">${statusText}</span>
        ${removable ? `<button class="qi-remove" data-remove="${item.id}">×</button>` : ""}
      </div>
      <div class="progress-track">
        <div class="progress-fill ${statusClass}" style="width:${item.percent}%"></div>
      </div>
    `;
    queueEl.appendChild(div);
  }

  queueEl.querySelectorAll("[data-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      queue = queue.filter((q) => q.id !== btn.dataset.remove);
      renderQueue();
    });
  });
}

function updateItem(id, patch) {
  const item = queue.find((q) => q.id === id);
  if (!item) return;
  Object.assign(item, patch);
  const div = queueEl.querySelector(`[data-id="${id}"]`);
  if (!div) return;
  const fill   = div.querySelector(".progress-fill");
  const status = div.querySelector(".qi-status");
  fill.style.width = `${item.percent}%`;
  if (item.status === "converting") {
    status.textContent = `${Math.round(item.percent)}% · ${item.speed || ""}`;
    status.className = "qi-status";
  } else if (item.status === "done") {
    status.textContent = "Terminé";
    status.className = "qi-status done";
    fill.className = "progress-fill done";
  } else if (item.status === "error") {
    status.textContent = "Erreur";
    status.className = "qi-status error";
    fill.className = "progress-fill error";
  }
}

// ─── Codec ─────────────────────────────────────────────────────────────────

const INFO_CONTENT = {
  flv1: {
    title: "C'est quoi « Sorenson Spark » ?",
    text: `Sorenson Spark est le format de compression vidéo utilisé à l'intérieur
des fichiers FLV. C'est lui qui rend tes vidéos lisibles par les anciens
lecteurs Flash.<br><br>
En clair : FlashBack ré-encode tes vidéos dans ce format historique pour
qu'un vieux Flash Player puisse les ouvrir sans souci.<br><br>
Compatible avec Flash Player 6 et versions ultérieures.`,
  },
  h264: {
    title: "C'est quoi « H.264 » dans un FLV ?",
    text: `Le H.264 (aussi appelé AVC) est un codec vidéo moderne, bien plus efficace
que Sorenson Spark : meilleure qualité à débit égal, fichiers plus légers.<br><br>
FlashBack peut l'encapsuler dans un fichier FLV — le lecteur Flash le lira
exactement comme un FLV classique.<br><br>
<strong>Attention :</strong> nécessite Flash Player 9.0.115 ou plus récent
(sorti fin 2007). Si ton lecteur Flash est plus ancien, utilise Sorenson Spark.`,
  },
};

function setCodec(codec) {
  currentCodec = codec;

  document.querySelectorAll(".codec-btn").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.codec === codec);
  });

  const isH264 = codec === "h264";
  bitrateRow.style.display = isH264 ? "none" : "";
  crfRow.style.display     = isH264 ? ""     : "none";

  // Mise à jour du bouton info dans le header
  const sparkBtn = document.getElementById("sparkInfo");
  sparkBtn.textContent = isH264 ? "H.264-in-FLV" : "Sorenson Spark";

  // Mise à jour des descriptions des cartes de préréglage
  document.querySelectorAll(".preset-card").forEach((card) => {
    const desc = isH264 ? card.dataset.descH264 : card.dataset.descFlv1;
    card.querySelector(".pdesc").textContent = desc || "";
  });

  // Applique les valeurs du préréglage actuellement sélectionné
  const selected = document.querySelector(".preset-card.selected");
  if (selected) applyPresetCard(selected);
}

document.querySelectorAll(".codec-btn").forEach((btn) => {
  btn.addEventListener("click", () => setCodec(btn.dataset.codec));
});

// ─── Qualité : préréglages et sliders ──────────────────────────────────────

// CRF slider est INVERSÉ : valeur gauche (min=15) = basse qualité, droite (max=35) = haute qualité.
// Valeur interne slider → CRF réel : crf = 50 - sliderValue
function getCrf() { return 50 - parseInt(crfSlider.value); }
function setCrfSlider(crf) { crfSlider.value = 50 - crf; }

function crfLabel(crf) {
  if (crf <= 18) return `CRF ${crf} · Excellent`;
  if (crf <= 22) return `CRF ${crf} · Très bon`;
  if (crf <= 25) return `CRF ${crf} · Bon`;
  if (crf <= 28) return `CRF ${crf} · Standard`;
  return `CRF ${crf} · Web`;
}

function updateBitrateDisplay() {
  vbrval.textContent = parseInt(vbr.value).toLocaleString("fr-FR") + " kbps";
}

function updateCrfDisplay() {
  crfval.textContent = crfLabel(getCrf());
}

function applyPresetCard(card) {
  if (currentCodec === "h264") {
    setCrfSlider(parseInt(card.dataset.crf));
    updateCrfDisplay();
  } else {
    vbr.value = card.dataset.bitrate;
    updateBitrateDisplay();
  }
}

document.querySelectorAll(".preset-card").forEach((card) => {
  card.addEventListener("click", () => {
    document.querySelectorAll(".preset-card").forEach((c) => c.classList.remove("selected"));
    card.classList.add("selected");
    applyPresetCard(card);
  });
});

vbr.addEventListener("input", () => {
  document.querySelectorAll(".preset-card").forEach((c) => c.classList.remove("selected"));
  updateBitrateDisplay();
});

crfSlider.addEventListener("input", () => {
  document.querySelectorAll(".preset-card").forEach((c) => c.classList.remove("selected"));
  updateCrfDisplay();
});

// ─── Préréglages sauvegardés (localStorage) ────────────────────────────────

function loadSavedPresets() {
  try { return JSON.parse(localStorage.getItem(PRESETS_KEY) || "[]"); } catch { return []; }
}
function storeSavedPresets(list) {
  localStorage.setItem(PRESETS_KEY, JSON.stringify(list));
}
function refreshPresetDropdown() {
  const sel = document.getElementById("savedPresets");
  const current = sel.value;
  while (sel.options.length > 1) sel.remove(1);
  for (const p of loadSavedPresets()) {
    const opt = document.createElement("option");
    opt.value = p.name;
    opt.textContent = p.name;
    sel.appendChild(opt);
  }
  sel.value = current;
}

// Modale « nommer un préréglage »
const savePresetModal = document.getElementById("savePresetModal");
const presetNameInput = document.getElementById("presetNameInput");

function openSavePresetModal() {
  presetNameInput.value = "";
  savePresetModal.style.display = "flex";
  setTimeout(() => presetNameInput.focus(), 50);
}
function closeSavePresetModal() {
  savePresetModal.style.display = "none";
}
function confirmSavePreset() {
  const name = presetNameInput.value.trim();
  if (!name) return;
  closeSavePresetModal();
  const presets = loadSavedPresets();
  const preset = {
    name,
    codec:   currentCodec,
    bitrate: parseInt(vbr.value),
    crf:     getCrf(),
    audio:   document.getElementById("abr").value,
    scale:   document.getElementById("scale").value,
  };
  const idx = presets.findIndex((p) => p.name === name);
  if (idx >= 0) presets[idx] = preset; else presets.push(preset);
  storeSavedPresets(presets);
  refreshPresetDropdown();
  document.getElementById("savedPresets").value = name;
}

document.getElementById("savePreset").addEventListener("click", openSavePresetModal);
document.getElementById("savePresetConfirm").addEventListener("click", confirmSavePreset);
presetNameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") confirmSavePreset();
  if (e.key === "Escape") closeSavePresetModal();
});
savePresetModal.addEventListener("click", (e) => {
  if (e.target === savePresetModal || e.target.closest("[data-close-preset]")) closeSavePresetModal();
});

document.getElementById("deletePreset").addEventListener("click", () => {
  const sel = document.getElementById("savedPresets");
  if (!sel.value) return;
  storeSavedPresets(loadSavedPresets().filter((p) => p.name !== sel.value));
  refreshPresetDropdown();
});

document.getElementById("savedPresets").addEventListener("change", () => {
  const sel   = document.getElementById("savedPresets");
  const name  = sel.value;
  if (!name) return;
  const preset = loadSavedPresets().find((p) => p.name === name);
  if (!preset) return;
  setCodec(preset.codec);
  vbr.value = preset.bitrate;
  setCrfSlider(preset.crf);
  document.getElementById("abr").value   = preset.audio;
  document.getElementById("scale").value = preset.scale;
  updateBitrateDisplay();
  updateCrfDisplay();
  document.querySelectorAll(".preset-card").forEach((c) => c.classList.remove("selected"));
});

// ─── Drag-and-drop et sélecteur de fichiers ────────────────────────────────

dropzone.addEventListener("click", async () => {
  const selected = await open({ multiple: true, filters: [{ name: "Vidéos", extensions: VIDEO_EXTS }] });
  if (selected) addFiles(Array.isArray(selected) ? selected : [selected]);
});

getCurrentWebview().onDragDropEvent((event) => {
  if (event.payload.type === "over") {
    dropzone.classList.add("over");
  } else if (event.payload.type === "drop") {
    dropzone.classList.remove("over");
    addFiles(event.payload.paths);
  } else {
    dropzone.classList.remove("over");
  }
});

document.getElementById("pickDir").addEventListener("click", async () => {
  const dir = await open({ directory: true, multiple: false });
  if (dir) {
    outputDir = dir;
    document.getElementById("outdir").value = dir;
  }
});

// ─── Événements de conversion ─────────────────────────────────────────────

listen("convert-progress", (event) => {
  const { id, percent, speed } = event.payload;
  updateItem(id, { status: "converting", percent, speed });
});

listen("convert-done", (event) => {
  const { id, success, error } = event.payload;
  if (success) {
    updateItem(id, { status: "done", percent: 100 });
    setTimeout(() => {
      queue = queue.filter((q) => q.id !== id);
      renderQueue();
    }, 4000);
  } else {
    const item = queue.find((q) => q.id === id);
    if (item) { item.status = "error"; item.error = error || "Échec de la conversion"; }
    console.error("Conversion échouée:", error);
    renderQueue();
  }
});

// ─── Modale conflit ───────────────────────────────────────────────────────

function askConflict(count) {
  return new Promise((resolve) => {
    const modal = document.getElementById("conflictModal");
    const text  = document.getElementById("conflictText");
    text.textContent = count > 1
      ? `${count} fichiers .flv portent déjà ce nom dans le dossier de sortie. Que faire ?`
      : `Un fichier .flv porte déjà ce nom dans le dossier de sortie. Que faire ?`;
    modal.style.display = "flex";

    function cleanup() {
      modal.style.display = "none";
      modal.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    }
    function onClick(e) {
      if (e.target === modal) { cleanup(); resolve("cancel"); return; }
      const btn = e.target.closest("[data-choice]");
      if (!btn) return;
      cleanup();
      resolve(btn.dataset.choice);
    }
    function onKey(e) { if (e.key === "Escape") { cleanup(); resolve("cancel"); } }
    modal.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
  });
}

// ─── Conversion ───────────────────────────────────────────────────────────

convertBtn.addEventListener("click", async () => {
  if (converting) return;

  const videoBitrate = parseInt(vbr.value);
  const crf          = getCrf();
  const audioBitrate = document.getElementById("abr").value;
  const scaleVal     = document.getElementById("scale").value;

  const pending = queue.filter((q) => q.status === "pending" || q.status === "error");
  if (pending.length === 0) return;

  for (const item of pending) {
    const dir = outputDir || dirname(item.inputPath);
    const sep = item.inputPath.includes("\\") ? "\\" : "/";
    item.outputPath = `${dir}${sep}${stripExt(item.name)}.flv`;
  }

  const existing = await invoke("check_conflicts", { paths: pending.map((i) => i.outputPath) });
  if (existing.length > 0) {
    const choice = await askConflict(existing.length);
    if (choice === "cancel") return;
    if (choice === "keep") {
      const existingSet = new Set(existing);
      for (const item of pending) {
        if (existingSet.has(item.outputPath)) {
          item.outputPath = await invoke("unique_path", { path: item.outputPath });
        }
      }
    }
  }

  converting = true;
  convertBtn.disabled = true;
  convertBtn.textContent = "Conversion en cours…";

  for (const item of pending) {
    updateItem(item.id, { status: "converting", percent: 0 });
    try {
      await invoke("convert_video", {
        job: {
          id:            item.id,
          input_path:    item.inputPath,
          output_path:   item.outputPath,
          video_bitrate: videoBitrate,
          audio_bitrate: audioBitrate,
          scale:         scaleVal || null,
          codec:         currentCodec,
          crf:           currentCodec === "h264" ? crf : null,
        },
      });
    } catch (e) {
      updateItem(item.id, { status: "error" });
      console.error(e);
    }
  }

  converting = false;
  convertBtn.textContent = "Convertir ";
  btnCount.textContent = "";
  renderQueue();
});

// ─── Modale info codec ────────────────────────────────────────────────────

const infoModal = document.getElementById("infoModal");
document.getElementById("sparkInfo").addEventListener("click", () => {
  const content = INFO_CONTENT[currentCodec] || INFO_CONTENT.flv1;
  document.getElementById("infoModalTitle").textContent = content.title;
  document.getElementById("infoModalText").innerHTML    = content.text;
  infoModal.style.display = "flex";
});
infoModal.addEventListener("click", (e) => {
  if (e.target === infoModal || e.target.closest("[data-close]")) infoModal.style.display = "none";
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") infoModal.style.display = "none";
});

// ─── Init ─────────────────────────────────────────────────────────────────

refreshPresetDropdown();
updateBitrateDisplay();
updateCrfDisplay();
renderQueue();

// Force le recalcul des hauteurs flex au démarrage (WKWebView ne le fait pas toujours).
requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
