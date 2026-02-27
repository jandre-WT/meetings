const RECORDINGS_KEY = "recordings";
const SETTINGS_KEY = "settings";
const MAX_RECORDINGS = 50;

const DEFAULT_SETTINGS = {
  audioBitrate: 128000,
  autoFilename: true,
  showIndicator: true
};

function getLocalStorage(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(result);
    });
  });
}

function setLocalStorage(items) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.set(items, () => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve();
    });
  });
}

export const Storage = {
  /**
   * Save recording metadata and keep newest 50 entries.
   * @param {{id: string, filename: string, duration: number, timestamp: string, tabUrl: string, tabTitle: string}} recording
   */
  async saveRecording(recording) {
    const { [RECORDINGS_KEY]: existing = [] } = await getLocalStorage([RECORDINGS_KEY]);
    const nextRecordings = [recording, ...existing]
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, MAX_RECORDINGS);
    await setLocalStorage({ [RECORDINGS_KEY]: nextRecordings });
    return nextRecordings;
  },

  /**
   * Get recordings sorted newest first.
   * @returns {Promise<Array>}
   */
  async getRecordings() {
    const { [RECORDINGS_KEY]: recordings = [] } = await getLocalStorage([RECORDINGS_KEY]);
    return [...recordings].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  },

  /**
   * Delete a recording metadata entry by id.
   * @param {string} id
   */
  async deleteRecording(id) {
    const recordings = await this.getRecordings();
    const nextRecordings = recordings.filter((recording) => recording.id !== id);
    await setLocalStorage({ [RECORDINGS_KEY]: nextRecordings });
    return nextRecordings;
  },

  /**
   * Save user settings.
   * @param {{audioBitrate?: number, autoFilename?: boolean, showIndicator?: boolean}} settings
   */
  async saveSettings(settings) {
    const current = await this.getSettings();
    const merged = {
      ...current,
      ...settings
    };
    await setLocalStorage({ [SETTINGS_KEY]: merged });
    return merged;
  },

  /**
   * Get user settings with defaults.
   * @returns {Promise<{audioBitrate: number, autoFilename: boolean, showIndicator: boolean}>}
   */
  async getSettings() {
    const { [SETTINGS_KEY]: saved = {} } = await getLocalStorage([SETTINGS_KEY]);
    return {
      ...DEFAULT_SETTINGS,
      ...saved
    };
  }
};

export { DEFAULT_SETTINGS };
