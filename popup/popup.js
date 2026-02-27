import { Storage } from "../utils/storage.js";

const statusIndicator = document.getElementById("statusIndicator");
const statusText = document.getElementById("statusText");
const timer = document.getElementById("timer");
const duration = document.getElementById("duration");
const recordButton = document.getElementById("recordButton");
const buttonText = document.getElementById("buttonText");
const buttonIcon = document.getElementById("buttonIcon");
const tabTitle = document.getElementById("tabTitle");
const qualitySelect = document.getElementById("qualitySelect");
const autoFilenameCheckbox = document.getElementById("autoFilename");
const showIndicatorCheckbox = document.getElementById("showIndicator");
const recordingsList = document.getElementById("recordingsList");

const ERROR_MESSAGES = {
  NO_PERMISSION: "Please grant tab and microphone permissions to record audio.",
  INVALID_TAB: "Cannot record from this tab. Try a Teams meeting tab.",
  NO_AUDIO: "No audio detected in this tab.",
  CODEC_NOT_SUPPORTED: "Your browser does not support required audio codecs.",
  RECORDING_FAILED: "Recording failed. Please try again.",
  SAVE_FAILED: "Failed to save recording. Check your download settings."
};

let isRecording = false;
let recordingStartTime = null;
let timerInterval = null;
let currentTab = null;

document.addEventListener("DOMContentLoaded", async () => {
  attachEventListeners();
  await loadInitialState();
});

function attachEventListeners() {
  recordButton.addEventListener("click", handleRecordButtonClick);

  qualitySelect.addEventListener("change", async (event) => {
    await Storage.saveSettings({ audioBitrate: Number(event.target.value) });
  });

  autoFilenameCheckbox.addEventListener("change", async (event) => {
    await Storage.saveSettings({ autoFilename: event.target.checked });
  });

  showIndicatorCheckbox.addEventListener("change", async (event) => {
    await Storage.saveSettings({ showIndicator: event.target.checked });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message.action === "RECORDING_STARTED") {
      isRecording = true;
      recordingStartTime = message.payload?.startTime || Date.now();
      updateUiState();
      startTimer();
      return;
    }

    if (message.action === "RECORDING_STOPPED") {
      isRecording = false;
      recordingStartTime = null;
      stopTimer();
      updateUiState();
      loadRecentRecordings();
      return;
    }

    if (message.action === "RECORDING_ERROR") {
      alert(message.error || ERROR_MESSAGES.RECORDING_FAILED);
      isRecording = false;
      recordingStartTime = null;
      stopTimer();
      updateUiState();
    }
  });
}

async function loadInitialState() {
  await Promise.all([loadStatus(), loadSettings(), loadCurrentTab(), loadRecentRecordings()]);
}

async function loadStatus() {
  const response = await sendRuntimeMessage({ action: "GET_STATUS" });
  isRecording = Boolean(response?.isRecording);
  recordingStartTime = response?.startTime || null;
  updateUiState();
  if (isRecording) {
    startTimer();
  }
}

async function loadSettings() {
  const settings = await Storage.getSettings();
  qualitySelect.value = String(settings.audioBitrate);
  autoFilenameCheckbox.checked = Boolean(settings.autoFilename);
  showIndicatorCheckbox.checked = Boolean(settings.showIndicator);
}

async function loadCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  currentTab = tab || null;

  if (!currentTab) {
    tabTitle.textContent = "No active tab";
    return;
  }

  tabTitle.textContent = currentTab.title || "Untitled tab";
}

async function handleRecordButtonClick() {
  recordButton.disabled = true;

  try {
    if (!isRecording) {
      await startRecordingFlow();
    } else {
      await stopRecordingFlow();
    }
  } finally {
    recordButton.disabled = false;
  }
}

async function startRecordingFlow() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !isValidTab(tab)) {
    alert(ERROR_MESSAGES.INVALID_TAB);
    return;
  }

  const settings = await Storage.getSettings();
  const response = await sendRuntimeMessage({
    action: "START_RECORDING",
    payload: {
      tabId: tab.id,
      bitrate: settings.audioBitrate
    }
  });

  if (!response?.ok) {
    alert(response?.error || ERROR_MESSAGES.RECORDING_FAILED);
    return;
  }

  isRecording = true;
  recordingStartTime = response.startTime || Date.now();
  updateUiState();
  startTimer();
}

async function stopRecordingFlow() {
  const response = await sendRuntimeMessage({ action: "STOP_RECORDING" });
  if (!response?.ok) {
    alert(response?.error || ERROR_MESSAGES.SAVE_FAILED);
    return;
  }

  isRecording = false;
  recordingStartTime = null;
  stopTimer();
  updateUiState();
  await loadRecentRecordings();
  alert("Recording stopped and saved.");
}

function updateUiState() {
  statusIndicator.classList.toggle("recording", isRecording);
  recordButton.classList.toggle("recording", isRecording);
  timer.classList.toggle("hidden", !isRecording);

  if (isRecording) {
    statusText.textContent = "Recording in progress";
    buttonText.textContent = "Stop Recording";
    buttonIcon.textContent = "⏹️";
  } else {
    statusText.textContent = "Ready to record";
    buttonText.textContent = "Start Recording";
    buttonIcon.textContent = "🔴";
    duration.textContent = "00:00:00";
  }
}

function startTimer() {
  stopTimer();
  if (!recordingStartTime) {
    recordingStartTime = Date.now();
  }

  timerInterval = setInterval(() => {
    const elapsedMs = Date.now() - recordingStartTime;
    duration.textContent = formatDuration(elapsedMs);
  }, 1000);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function formatDuration(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600)
    .toString()
    .padStart(2, "0");
  const minutes = Math.floor((totalSeconds % 3600) / 60)
    .toString()
    .padStart(2, "0");
  const seconds = (totalSeconds % 60).toString().padStart(2, "0");
  return `${hours}:${minutes}:${seconds}`;
}

async function loadRecentRecordings() {
  const recordings = await Storage.getRecordings();
  renderRecordings(recordings);
}

function renderRecordings(recordings) {
  recordingsList.innerHTML = "";

  if (!recordings.length) {
    recordingsList.innerHTML = '<div class="empty-state">No recordings yet.</div>';
    return;
  }

  const fragment = document.createDocumentFragment();

  recordings.slice(0, 20).forEach((recording) => {
    const item = document.createElement("div");
    item.className = "recording-item";

    const meta = document.createElement("div");
    meta.className = "recording-meta";

    const name = document.createElement("div");
    name.className = "recording-name";
    name.textContent = recording.filename;

    const deleteButton = document.createElement("button");
    deleteButton.className = "delete-button";
    deleteButton.textContent = "Delete";
    deleteButton.addEventListener("click", async () => {
      await Storage.deleteRecording(recording.id);
      await loadRecentRecordings();
    });

    meta.append(name, deleteButton);

    const details = document.createElement("div");
    details.className = "recording-details";
    details.innerHTML = `
      <span>${formatDuration(recording.duration || 0)}</span>
      <span>${new Date(recording.timestamp).toLocaleString()}</span>
    `;

    item.append(meta, details);
    fragment.appendChild(item);
  });

  recordingsList.appendChild(fragment);
}

function isValidTab(tab) {
  if (!tab.url) {
    return false;
  }

  const blockedPrefixes = ["chrome://", "edge://", "about:", "chrome-extension://"];
  return !blockedPrefixes.some((prefix) => tab.url.startsWith(prefix));
}

async function sendRuntimeMessage(message) {
  try {
    return await chrome.runtime.sendMessage(message);
  } catch (_error) {
    return { ok: false, error: ERROR_MESSAGES.RECORDING_FAILED };
  }
}
