const INDICATOR_ID = "teams-recorder-indicator";

function detectTeamsMeeting() {
  const selectors = [
    '[data-tid="calling-modal"]',
    '[data-tid="toggle-video"]',
    '[data-tid="toggle-mute"]',
    '[data-tid="meeting-chat-button"]',
    '[data-tid="participant-list-button"]',
    ".ts-calling-screen"
  ];

  const isInMeeting = selectors.some((selector) => Boolean(document.querySelector(selector)));
  const titleElement = document.querySelector("[data-tid='meeting-title'], title");
  const title = titleElement ? titleElement.textContent?.trim() : document.title;

  return {
    isInMeeting,
    meetingId: extractMeetingIdFromUrl(window.location.href),
    title: title || "Teams Meeting",
    url: window.location.href
  };
}

function extractMeetingIdFromUrl(url) {
  try {
    const parsed = new URL(url);
    const maybeMeetingPath = parsed.pathname.match(/\/meeting\/([^/]+)/i);
    return maybeMeetingPath ? maybeMeetingPath[1] : null;
  } catch (_error) {
    return null;
  }
}

function showRecordingIndicator() {
  if (document.getElementById(INDICATOR_ID)) {
    return;
  }

  const indicator = document.createElement("div");
  indicator.id = INDICATOR_ID;
  indicator.className = "teams-recorder-indicator";
  indicator.textContent = "Recording in progress";
  document.body.appendChild(indicator);
}

function hideRecordingIndicator() {
  const indicator = document.getElementById(INDICATOR_ID);
  if (indicator) {
    indicator.remove();
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  switch (message.action) {
    case "SHOW_INDICATOR":
      showRecordingIndicator();
      sendResponse({ ok: true });
      break;
    case "HIDE_INDICATOR":
      hideRecordingIndicator();
      sendResponse({ ok: true });
      break;
    case "GET_MEETING_INFO":
      sendResponse(detectTeamsMeeting());
      break;
    default:
      break;
  }
});

const observer = new MutationObserver(() => {
  const meetingInfo = detectTeamsMeeting();
  chrome.runtime.sendMessage({
    action: "MEETING_STATE_CHANGED",
    payload: meetingInfo
  });
});

observer.observe(document.documentElement, {
  childList: true,
  subtree: true
});
