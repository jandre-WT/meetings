import { Storage } from "./utils/storage.js";

const ERROR_MESSAGES = {
  NO_PERMISSION: "Please grant tab and microphone permissions to record audio.",
  INVALID_TAB: "Cannot record from this tab. Try a Teams meeting tab.",
  NO_AUDIO: "No audio detected in this tab.",
  CODEC_NOT_SUPPORTED: "Your browser does not support required audio codecs.",
  RECORDING_FAILED: "Recording failed. Please try again.",
  SAVE_FAILED: "Failed to save recording. Check your download settings."
};
const BUILD_TAG = "background-2026-02-27-4";

const recordingState = {
  isRecording: false,
  startTime: null,
  tabId: null,
  bitrate: 128000
};

let keepAliveInterval = null;
const OFFSCREEN_DOCUMENT_PATH = "offscreen/offscreen.html";

function getMediaStreamId(tabId) {
  return new Promise((resolve, reject) => {
    if (!chrome.tabCapture?.getMediaStreamId) {
      reject(new Error(ERROR_MESSAGES.NO_PERMISSION));
      return;
    }
    chrome.tabCapture.getMediaStreamId({ targetTabId: tabId }, (streamId) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(streamId);
    });
  });
}

function normalizeErrorMessage(error, fallback) {
  const message = error instanceof Error ? error.message : "";
  if (!message) {
    return fallback;
  }
  if (/permission/i.test(message)) {
    return ERROR_MESSAGES.NO_PERMISSION;
  }
  if (/audio/i.test(message)) {
    return ERROR_MESSAGES.NO_AUDIO;
  }
  if (/codec|mime/i.test(message)) {
    return ERROR_MESSAGES.CODEC_NOT_SUPPORTED;
  }
  return message;
}

function swallowPromise(maybePromise) {
  if (maybePromise && typeof maybePromise.catch === "function") {
    maybePromise.catch(() => undefined);
  }
}

async function hasOffscreenDocument() {
  if (chrome.offscreen.hasDocument) {
    return chrome.offscreen.hasDocument();
  }
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)]
  });
  return contexts.length > 0;
}

async function ensureOffscreenDocument(forceRecreate = false) {
  const exists = await hasOffscreenDocument();
  if (exists && !forceRecreate) {
    return;
  }

  if (exists && forceRecreate) {
    await chrome.offscreen.closeDocument().catch(() => undefined);
  }

  await chrome.offscreen.createDocument({
    url: OFFSCREEN_DOCUMENT_PATH,
    reasons: ["USER_MEDIA"],
    justification: "Capture and record tab audio with MediaRecorder."
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resetOffscreenState() {
  await ensureOffscreenDocument();
  const response = await chrome.runtime.sendMessage({
    target: "offscreen",
    action: "OFFSCREEN_ABORT",
    payload: {}
  });
  return Boolean(response?.ok);
}

async function getMediaStreamIdWithRetry(tabId) {
  try {
    return await getMediaStreamId(tabId);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (!/active stream/i.test(message)) {
      throw error;
    }
    await resetOffscreenState().catch(() => undefined);
    await sleep(200);
    return getMediaStreamId(tabId);
  }
}

function sendMessageSafe(message) {
  swallowPromise(chrome.runtime.sendMessage(message));
}

function sendTabMessageSafe(tabId, message) {
  if (!tabId) {
    return;
  }
  swallowPromise(chrome.tabs.sendMessage(tabId, message));
}

function updateActionUi(isRecording) {
  if (isRecording) {
    chrome.action.setBadgeText({ text: "REC" });
    chrome.action.setBadgeBackgroundColor({ color: "#e74856" });
  } else {
    chrome.action.setBadgeText({ text: "" });
  }
}

function keepServiceWorkerAlive() {
  if (keepAliveInterval) {
    return;
  }
  keepAliveInterval = setInterval(() => {
    chrome.runtime.getPlatformInfo(() => undefined);
  }, 20_000);
}

function clearKeepAlive() {
  if (keepAliveInterval) {
    clearInterval(keepAliveInterval);
    keepAliveInterval = null;
  }
}

function generateFilename() {
  const now = new Date();
  const stamp = now
    .toISOString()
    .replace(/:/g, "-")
    .replace(/\..+/, "")
    .replace("T", "-");
  return `teams-recording-${stamp}.webm`;
}

async function saveMetadata(metadata) {
  await Storage.saveRecording(metadata);
}

function downloadFile(options) {
  return new Promise((resolve, reject) => {
    if (!chrome.downloads || typeof chrome.downloads.download !== "function") {
      reject(new Error(ERROR_MESSAGES.SAVE_FAILED));
      return;
    }

    chrome.downloads.download(options, (downloadId) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(downloadId);
    });
  });
}

function clearState() {
  recordingState.isRecording = false;
  recordingState.startTime = null;
  recordingState.tabId = null;
  recordingState.bitrate = 128000;
}

async function startRecording(tabId, bitrate = 128000) {
  if (recordingState.isRecording) {
    return { ok: false, error: "A recording is already in progress." };
  }

  if (!tabId) {
    return { ok: false, error: ERROR_MESSAGES.INVALID_TAB };
  }

  try {
    await ensureOffscreenDocument();
    await resetOffscreenState().catch(() => undefined);
    const streamId = await getMediaStreamIdWithRetry(tabId);
    const offscreenResult = await chrome.runtime.sendMessage({
      target: "offscreen",
      action: "OFFSCREEN_START",
      payload: {
        streamId,
        bitrate
      }
    });

    if (!offscreenResult?.ok) {
      return {
        ok: false,
        error: offscreenResult?.error || ERROR_MESSAGES.RECORDING_FAILED
      };
    }

    recordingState.startTime = offscreenResult.startTime || Date.now();
    recordingState.tabId = tabId;
    recordingState.bitrate = bitrate;
    recordingState.isRecording = true;

    keepServiceWorkerAlive();
    updateActionUi(true);

    const settings = await Storage.getSettings();
    if (settings.showIndicator) {
      sendTabMessageSafe(tabId, { action: "SHOW_INDICATOR" });
    }

    sendMessageSafe({
      action: "RECORDING_STARTED",
      payload: {
        startTime: recordingState.startTime,
        tabId
      }
    });

    return { ok: true, startTime: recordingState.startTime };
  } catch (error) {
    console.error(`[${BUILD_TAG}] Failed to start recording:`, error);
    clearState();
    clearKeepAlive();
    updateActionUi(false);
    return { ok: false, error: normalizeErrorMessage(error, ERROR_MESSAGES.RECORDING_FAILED) };
  }
}

async function stopRecording() {
  if (!recordingState.isRecording) {
    return { ok: false, error: "No active recording." };
  }

  const tabId = recordingState.tabId;
  const filename = generateFilename();

  try {
    const offscreenResult = await chrome.runtime.sendMessage({
      target: "offscreen",
      action: "OFFSCREEN_STOP",
      payload: {
        filename
      }
    });

    if (!offscreenResult?.ok) {
      throw new Error(offscreenResult?.error || ERROR_MESSAGES.SAVE_FAILED);
    }

    if (!offscreenResult.recordingUrl) {
      throw new Error(ERROR_MESSAGES.SAVE_FAILED);
    }

    await downloadFile({
      url: offscreenResult.recordingUrl,
      filename: offscreenResult.filename || filename,
      saveAs: false,
      conflictAction: "uniquify"
    });

    swallowPromise(
      chrome.runtime.sendMessage({
        target: "offscreen",
        action: "OFFSCREEN_RELEASE_URL",
        payload: {
          recordingUrl: offscreenResult.recordingUrl
        }
      })
    );

    const tab = tabId ? await chrome.tabs.get(tabId).catch(() => null) : null;
    const duration = offscreenResult.duration || 0;
    await saveMetadata({
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      filename: offscreenResult.filename || filename,
      duration,
      timestamp: new Date().toISOString(),
      tabUrl: tab?.url || "",
      tabTitle: tab?.title || "Unknown tab",
      sizeBytes: offscreenResult.totalBytes || 0
    });

    sendTabMessageSafe(tabId, { action: "HIDE_INDICATOR" });
    sendMessageSafe({ action: "RECORDING_STOPPED" });

    clearKeepAlive();
    updateActionUi(false);
    clearState();
    return { ok: true, filename };
  } catch (error) {
    console.error(`[${BUILD_TAG}] Failed to stop recording:`, error);
    const errorMessage = normalizeErrorMessage(error, ERROR_MESSAGES.SAVE_FAILED);
    sendMessageSafe({ action: "RECORDING_ERROR", error: errorMessage });
    clearKeepAlive();
    updateActionUi(false);
    clearState();
    return { ok: false, error: errorMessage };
  }
}

chrome.runtime.onMessage.addListener((request, _sender, sendResponse) => {
  if (request.target === "offscreen") {
    return false;
  }

  (async () => {
    try {
      switch (request.action) {
        case "START_RECORDING": {
          const result = await startRecording(request.payload?.tabId, request.payload?.bitrate);
          sendResponse(result);
          break;
        }
        case "STOP_RECORDING": {
          const result = await stopRecording();
          sendResponse(result);
          break;
        }
        case "GET_STATUS":
          sendResponse({
            isRecording: recordingState.isRecording,
            startTime: recordingState.startTime,
            tabId: recordingState.tabId
          });
          break;
        case "MEETING_STATE_CHANGED":
          sendResponse({ ok: true });
          break;
        default:
          sendResponse({ ok: false, error: "Unknown action." });
      }
    } catch (error) {
      console.error("Message handler error:", error);
      sendResponse({ ok: false, error: ERROR_MESSAGES.RECORDING_FAILED });
    }
  })();

  return true;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (recordingState.isRecording && recordingState.tabId === tabId) {
    stopRecording().catch((error) => {
      console.error("Failed to stop recording on tab close:", error);
    });
  }
});
