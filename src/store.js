const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const DEFAULT_SETTINGS = {
  apiKey: '',
  model: 'gemini-3.5-flash-lite',
  hotkey: 'CommandOrControl+Return',
  answerMode: 'choice', // 'letter' | 'choice' | 'short' | 'detailed'
  saveHistory: true,
  startWithWindows: false
};

const MAX_HISTORY_ITEMS = 500;

function getDataDir() {
  return app.getPath('userData');
}

function getSettingsPath() {
  return path.join(getDataDir(), 'settings.json');
}

function getHistoryPath() {
  return path.join(getDataDir(), 'history.json');
}

function encryptSecret(plainText) {
  if (!plainText) return '';
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      const buf = safeStorage.encryptString(plainText);
      return 'enc:' + buf.toString('base64');
    }
  } catch {
    // Fallback if safeStorage is unavailable
  }
  return 'plain:' + Buffer.from(plainText, 'utf8').toString('base64');
}

function decryptSecret(stored) {
  if (!stored || typeof stored !== 'string') return '';
  try {
    if (stored.startsWith('enc:')) {
      if (safeStorage && safeStorage.isEncryptionAvailable()) {
        const buf = Buffer.from(stored.slice(4), 'base64');
        return safeStorage.decryptString(buf);
      }
      return '';
    }
    if (stored.startsWith('plain:')) {
      return Buffer.from(stored.slice(6), 'base64').toString('utf8');
    }
  } catch {
    return '';
  }
  return stored;
}

function loadSettings() {
  const filePath = getSettingsPath();
  try {
    if (!fs.existsSync(filePath)) {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const sanitizedModel =
      !raw.model || raw.model === 'gemini-2.5-flash'
        ? DEFAULT_SETTINGS.model
        : raw.model;
    const savedHotkey =
      typeof raw.hotkey === 'string' && raw.hotkey.trim().length > 0
        ? raw.hotkey.trim()
        : DEFAULT_SETTINGS.hotkey;
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      model: sanitizedModel,
      hotkey: savedHotkey,
      apiKey: decryptSecret(raw.apiKeyEncrypted || raw.apiKey || '')
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(newSettings) {
  const existing = loadSettings();
  const merged = { ...existing, ...newSettings };
  const resolvedHotkey =
    typeof merged.hotkey === 'string' && merged.hotkey.trim().length > 0
      ? merged.hotkey.trim()
      : DEFAULT_SETTINGS.hotkey;
  const toPersist = {
    model: merged.model || DEFAULT_SETTINGS.model,
    hotkey: resolvedHotkey,
    answerMode: merged.answerMode || DEFAULT_SETTINGS.answerMode,
    saveHistory: typeof merged.saveHistory === 'boolean' ? merged.saveHistory : true,
    startWithWindows: Boolean(merged.startWithWindows),
    apiKeyEncrypted: encryptSecret((merged.apiKey || '').trim())
  };

  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.writeFileSync(getSettingsPath(), JSON.stringify(toPersist, null, 2), 'utf8');
  return { ...merged, hotkey: resolvedHotkey };
}

function loadHistory() {
  const filePath = getHistoryPath();
  try {
    if (!fs.existsSync(filePath)) return [];
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function addHistoryItem(item) {
  const settings = loadSettings();
  if (!settings.saveHistory) return loadHistory();

  const history = loadHistory();
  const entry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
    mode: item.mode,
    model: item.model,
    answer: item.answer,
    fullExplanation: item.fullExplanation || item.answer
  };

  history.unshift(entry);
  if (history.length > MAX_HISTORY_ITEMS) {
    history.length = MAX_HISTORY_ITEMS;
  }

  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.writeFileSync(getHistoryPath(), JSON.stringify(history, null, 2), 'utf8');
  return history;
}

function clearHistory() {
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.writeFileSync(getHistoryPath(), '[]', 'utf8');
  return [];
}

function deleteHistoryItem(id) {
  const history = loadHistory().filter((item) => item.id !== id);
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.writeFileSync(getHistoryPath(), JSON.stringify(history, null, 2), 'utf8');
  return history;
}

module.exports = {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  loadHistory,
  addHistoryItem,
  clearHistory,
  deleteHistoryItem
};
