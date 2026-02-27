const ERROR_MESSAGES = {
  NO_AUDIO: "No audio detected in this tab.",
  NO_MIC_PERMISSION: "Microphone permission is required to capture your voice.",
  CODEC_NOT_SUPPORTED: "Your browser does not support required audio codecs.",
  RECORDING_FAILED: "Recording failed. Please try again.",
  SAVE_FAILED: "Failed to save recording. Check your download settings."
};
const BUILD_TAG = "offscreen-2026-02-27-3";

const supportedMimeTypes = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg;codecs=opus",
  "audio/mp4"
];

const recordingState = {
  isRecording: false,
  mediaRecorder: null,
  recordedChunks: [],
  startTime: null,
  stream: null,
  tabStream: null,
  micStream: null,
  audioContext: null,
  mimeType: null,
  totalBytes: 0
};

function getSupportedMimeType() {
  if (typeof MediaRecorder === "undefined") {
    return null;
  }
  for (const mimeType of supportedMimeTypes) {
    if (MediaRecorder.isTypeSupported(mimeType)) {
      return mimeType;
    }
  }
  return null;
}

async function getTabAudioStream(streamId) {
  const baseMandatory = {
    chromeMediaSource: "tab",
    chromeMediaSourceId: streamId
  };
  return navigator.mediaDevices.getUserMedia({
    audio: { mandatory: baseMandatory },
    video: false
  });
}

async function getMicrophoneStream() {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 2,
      sampleRate: 48000,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    },
    video: false
  });
}

async function createMixedAudioStream(tabStream, micStream) {
  const AudioContextCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextCtor) {
    throw new Error(ERROR_MESSAGES.RECORDING_FAILED);
  }

  const audioContext = new AudioContextCtor({ sampleRate: 48000 });
  const destination = audioContext.createMediaStreamDestination();

  if (tabStream?.getAudioTracks().length) {
    const tabSource = audioContext.createMediaStreamSource(tabStream);
    tabSource.connect(destination);
  }
  if (micStream?.getAudioTracks().length) {
    const micSource = audioContext.createMediaStreamSource(micStream);
    micSource.connect(destination);
  }

  if (!destination.stream.getAudioTracks().length) {
    await audioContext.close().catch(() => undefined);
    throw new Error(ERROR_MESSAGES.NO_AUDIO);
  }

  return {
    mixedStream: destination.stream,
    audioContext
  };
}

async function cleanupMediaResources() {
  recordingState.stream?.getTracks().forEach((track) => track.stop());
  recordingState.tabStream?.getTracks().forEach((track) => track.stop());
  recordingState.micStream?.getTracks().forEach((track) => track.stop());
  if (recordingState.audioContext && recordingState.audioContext.state !== "closed") {
    await recordingState.audioContext.close().catch(() => undefined);
  }
}

function clearState() {
  recordingState.isRecording = false;
  recordingState.mediaRecorder = null;
  recordingState.recordedChunks = [];
  recordingState.startTime = null;
  recordingState.stream = null;
  recordingState.tabStream = null;
  recordingState.micStream = null;
  recordingState.audioContext = null;
  recordingState.mimeType = null;
  recordingState.totalBytes = 0;
}

function normalizeErrorMessage(error, fallback) {
  const message = error instanceof Error ? error.message : "";
  if (!message) {
    return fallback;
  }
  if (/audio/i.test(message)) {
    return ERROR_MESSAGES.NO_AUDIO;
  }
  if (/permission|notallowed|denied/i.test(message)) {
    return ERROR_MESSAGES.NO_MIC_PERMISSION;
  }
  if (/codec|mime/i.test(message)) {
    return ERROR_MESSAGES.CODEC_NOT_SUPPORTED;
  }
  return message;
}

async function startRecording(streamId, bitrate = 128000) {
  if (recordingState.isRecording) {
    return { ok: false, error: "A recording is already in progress." };
  }

  const mimeType = getSupportedMimeType();
  if (!mimeType) {
    return { ok: false, error: ERROR_MESSAGES.CODEC_NOT_SUPPORTED };
  }

  try {
    let tabStream = null;
    if (streamId) {
      try {
        tabStream = await getTabAudioStream(streamId);
      } catch (tabError) {
        console.warn(`[${BUILD_TAG}] Tab capture unavailable, continuing with mic:`, tabError);
      }
    }

    let micStream = null;
    try {
      micStream = await getMicrophoneStream();
    } catch (micError) {
      if (!tabStream) {
        throw micError;
      }
      console.warn(`[${BUILD_TAG}] Mic capture unavailable, continuing with tab audio only:`, micError);
    }

    if (!tabStream && !micStream) {
      return { ok: false, error: ERROR_MESSAGES.NO_AUDIO };
    }

    const { mixedStream, audioContext } = await createMixedAudioStream(tabStream, micStream);

    const mediaRecorder = new MediaRecorder(mixedStream, {
      mimeType,
      audioBitsPerSecond: bitrate
    });

    recordingState.stream = mixedStream;
    recordingState.tabStream = tabStream;
    recordingState.micStream = micStream;
    recordingState.audioContext = audioContext;
    recordingState.mediaRecorder = mediaRecorder;
    recordingState.recordedChunks = [];
    recordingState.startTime = Date.now();
    recordingState.mimeType = mimeType;
    recordingState.isRecording = true;
    recordingState.totalBytes = 0;

    mediaRecorder.ondataavailable = (event) => {
      if (event.data?.size) {
        recordingState.recordedChunks.push(event.data);
        recordingState.totalBytes += event.data.size;
      }
    };

    mediaRecorder.onerror = (event) => {
      console.error("MediaRecorder error:", event.error);
    };

    mediaRecorder.start(1000);
    return { ok: true, startTime: recordingState.startTime };
  } catch (error) {
    console.error(`[${BUILD_TAG}] Failed to start offscreen recording:`, error);
    await cleanupMediaResources();
    clearState();
    return { ok: false, error: normalizeErrorMessage(error, ERROR_MESSAGES.RECORDING_FAILED) };
  }
}

async function stopRecording(filename) {
  if (!recordingState.isRecording || !recordingState.mediaRecorder) {
    return { ok: false, error: "No active recording." };
  }

  try {
    const recorder = recordingState.mediaRecorder;
    if (!recorder || typeof recorder.stop !== "function") {
      await cleanupMediaResources();
      clearState();
      return { ok: false, error: ERROR_MESSAGES.SAVE_FAILED };
    }

    const originalOnStop = recorder.onstop;
    const stopPromise = new Promise((resolve) => {
      recorder.onstop = (...args) => {
        if (typeof originalOnStop === "function") {
          originalOnStop(...args);
        }
        resolve();
      };
    });

    if (recorder.state !== "inactive") {
      recorder.stop();
    } else {
      // If recorder already became inactive, don't wait forever for onstop.
      recorder.onstop?.();
    }

    await stopPromise;
    await cleanupMediaResources();

    const duration = Date.now() - (recordingState.startTime || Date.now());
    const blob = new Blob(recordingState.recordedChunks, {
      type: recordingState.mimeType || "audio/webm"
    });
    const totalBytes = recordingState.totalBytes || blob.size || 0;

    if (duration >= 5000 && totalBytes < 16 * 1024) {
      clearState();
      return { ok: false, error: ERROR_MESSAGES.NO_AUDIO };
    }

    const recordingUrl = URL.createObjectURL(blob);

    clearState();
    return { ok: true, filename, duration, recordingUrl, totalBytes };
  } catch (error) {
    console.error(`[${BUILD_TAG}] Failed to stop offscreen recording:`, error);
    await cleanupMediaResources();
    clearState();
    return { ok: false, error: normalizeErrorMessage(error, ERROR_MESSAGES.SAVE_FAILED) };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message.target !== "offscreen") {
    return false;
  }

  (async () => {
    const payload = message.payload || {};

    if (message.action === "OFFSCREEN_START") {
      sendResponse(await startRecording(payload.streamId, payload.bitrate));
      return;
    }

    if (message.action === "OFFSCREEN_STOP") {
      sendResponse(await stopRecording(payload.filename));
      return;
    }

    if (message.action === "OFFSCREEN_RELEASE_URL") {
      if (payload.recordingUrl) {
        URL.revokeObjectURL(payload.recordingUrl);
      }
      sendResponse({ ok: true });
      return;
    }

    if (message.action === "OFFSCREEN_ABORT") {
      await cleanupMediaResources();
      clearState();
      sendResponse({ ok: true });
      return;
    }

    if (message.action === "OFFSCREEN_STATUS") {
      sendResponse({
        ok: true,
        isRecording: recordingState.isRecording,
        startTime: recordingState.startTime
      });
      return;
    }

    sendResponse({ ok: false, error: ERROR_MESSAGES.RECORDING_FAILED });
  })();

  return true;
});
