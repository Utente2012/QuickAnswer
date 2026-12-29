const path = require('path');
const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  globalShortcut,
  ipcMain,
  screen,
  shell,
  clipboard,
  nativeImage
} = require('electron');

const store = require('./store');
const { captureForegroundWindowBase64 } = require('./capture');
const { DEFAULT_MODEL, listVisionModels, testConnection, answerScreenshot } = require('./gemini');

// Single instance lock
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let tray = null;
let settingsWindow = null;
let historyWindow = null;
let popupWindow = null;
let detailWindow = null;
let popupDismissTimer = null;
let isPopupHovered = false;
let isProcessing = false;
let registeredHotkey = null;

function getIconPath(filename = 'icon.png') {
  return path.join(__dirname, '..', 'assets', filename);
}

function getTrayIcon() {
  const icon = nativeImage.createFromPath(getIconPath('tray.png'));
  if (!icon.isEmpty()) return icon;
  return nativeImage.createFromPath(getIconPath('icon.png'));
}

function formatHotkeyForDisplay(accelerator) {
  if (!accelerator) return 'Ctrl+Enter';
  return accelerator
    .replace(/CommandOrControl/g, 'Ctrl')
    .replace(/Control/g, 'Ctrl')
    .replace(/Return/g, 'Enter');
}

function syncLoginItem(enabled) {
  try {
    app.setLoginItemSettings({
      openAtLogin: Boolean(enabled),
      path: process.execPath
    });
  } catch {
    // Ignore in dev mode if unsupported
  }
}

function registerAppHotkey(hotkey) {
  try {
    if (registeredHotkey) {
      globalShortcut.unregister(registeredHotkey);
    }
    globalShortcut.unregisterAll();
  } catch {}
  registeredHotkey = null;

  const target = hotkey || 'CommandOrControl+Return';
  try {
    const ok = globalShortcut.register(target, () => {
      triggerAnswerFlow(false);
    });
    if (ok) {
      registeredHotkey = target;
      return true;
    }
  } catch {}
  return false;
}

function buildTrayMenu() {
  const settings = store.loadSettings();
  const mode = settings.answerMode || 'choice';

  return Menu.buildFromTemplate([
    {
      label: `Rispondi ora (${formatHotkeyForDisplay(settings.hotkey)})`,
      click: () => triggerAnswerFlow(true)
    },
    {
      label: 'Modalità risposta',
      submenu: [
        {
          label: 'Solo lettera',
          type: 'radio',
          checked: mode === 'letter',
          click: () => setAnswerMode('letter')
        },
        {
          label: 'Scelta',
          type: 'radio',
          checked: mode === 'choice',
          click: () => setAnswerMode('choice')
        },
        {
          label: 'Spiegazione breve',
          type: 'radio',
          checked: mode === 'short',
          click: () => setAnswerMode('short')
        },
        {
          label: 'Dettagliata',
          type: 'radio',
          checked: mode === 'detailed',
          click: () => setAnswerMode('detailed')
        }
      ]
    },
    { type: 'separator' },
    {
      label: 'Cronologia',
      click: () => openHistoryWindow()
    },
    {
      label: 'Impostazioni',
      click: () => openSettingsWindow()
    },
    { type: 'separator' },
    {
      label: 'Esci',
      click: () => {
        app.isQuitting = true;
        app.quit();
      }
    }
  ]);
}

function refreshTrayMenu() {
  if (tray) {
    const settings = store.loadSettings();
    tray.setToolTip(`QuickAnswer — Premi ${formatHotkeyForDisplay(settings.hotkey)} per rispondere`);
    tray.setContextMenu(buildTrayMenu());
  }
}

function setAnswerMode(mode) {
  store.saveSettings({ answerMode: mode });
  refreshTrayMenu();
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.webContents.send('settings:changed', store.loadSettings());
  }
}

function createTray() {
  const settings = store.loadSettings();
  tray = new Tray(getTrayIcon());
  tray.setToolTip(`QuickAnswer — Premi ${formatHotkeyForDisplay(settings.hotkey)} per rispondere`);
  refreshTrayMenu();
  tray.on('double-click', () => openSettingsWindow());
}

function ensurePopupWindow() {
  if (popupWindow && !popupWindow.isDestroyed()) {
    return popupWindow;
  }

  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const width = 360;
  const height = 84;

  popupWindow = new BrowserWindow({
    width,
    height,
    x: workArea.x + workArea.width - width - 16,
    y: workArea.y + workArea.height - height - 16,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    focusable: false,
    skipTaskbar: true,
    resizable: false,
    movable: false,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  popupWindow.setAlwaysOnTop(true, 'screen-saver');
  popupWindow.setIgnoreMouseEvents(true);
  popupWindow.loadFile(path.join(__dirname, 'ui', 'popup.html'));
  return popupWindow;
}

function positionPopup() {
  if (!popupWindow || popupWindow.isDestroyed()) return;
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const [width, height] = popupWindow.getSize();
  popupWindow.setPosition(
    workArea.x + workArea.width - width - 16,
    workArea.y + workArea.height - height - 16
  );
}

function schedulePopupDismiss(ms) {
  if (popupDismissTimer) {
    clearTimeout(popupDismissTimer);
    popupDismissTimer = null;
  }
  if (!ms) return;
  popupDismissTimer = setTimeout(() => {
    if (!isPopupHovered && popupWindow && !popupWindow.isDestroyed()) {
      popupWindow.hide();
    }
  }, ms);
}

function showPopup(payload, autoHideMs = 0) {
  const win = ensurePopupWindow();
  positionPopup();

  const sendUpdate = () => {
    if (!win.isDestroyed()) {
      win.webContents.send('popup:update', payload);
      if (!win.isVisible()) {
        win.showInactive();
      }
      schedulePopupDismiss(autoHideMs);
    }
  };

  if (win.webContents.isLoading()) {
    win.webContents.once('did-finish-load', sendUpdate);
  } else {
    sendUpdate();
  }
}

function openSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 540,
    height: 670,
    minWidth: 480,
    minHeight: 580,
    title: 'QuickAnswer — Impostazioni',
    icon: getIconPath('icon.png'),
    backgroundColor: '#0f1117',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  settingsWindow.loadFile(path.join(__dirname, 'ui', 'settings.html'));
}

function openHistoryWindow() {
  if (historyWindow && !historyWindow.isDestroyed()) {
    historyWindow.show();
    historyWindow.focus();
    return;
  }

  historyWindow = new BrowserWindow({
    width: 680,
    height: 600,
    minWidth: 520,
    minHeight: 450,
    title: 'QuickAnswer — Cronologia',
    icon: getIconPath('icon.png'),
    backgroundColor: '#0f1117',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  historyWindow.loadFile(path.join(__dirname, 'ui', 'history.html'));
}

function openDetailWindow(payload) {
  if (detailWindow && !detailWindow.isDestroyed()) {
    detailWindow.show();
    detailWindow.focus();
    detailWindow.webContents.send('detail:data', payload);
    return;
  }

  detailWindow = new BrowserWindow({
    width: 560,
    height: 520,
    minWidth: 420,
    minHeight: 360,
    title: 'QuickAnswer — Spiegazione dettagliata',
    icon: getIconPath('icon.png'),
    backgroundColor: '#0f1117',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  detailWindow.loadFile(path.join(__dirname, 'ui', 'detail.html'));
  detailWindow.webContents.once('did-finish-load', () => {
    if (!detailWindow.isDestroyed()) {
      detailWindow.webContents.send('detail:data', payload);
    }
  });
}

function getPreviewLine(text) {
  const firstLine = (text || '').split(/\r?\n/).find((l) => l.trim().length > 0) || text || '';
  return firstLine.length > 130 ? firstLine.slice(0, 127) + '...' : firstLine;
}

async function triggerAnswerFlow(fromTrayMenu = false) {
  if (isProcessing) return;
  isProcessing = true;

  try {
    // If triggered from tray menu, give Windows ~250ms to close the menu and restore focus
    if (fromTrayMenu) {
      await new Promise((r) => setTimeout(r, 250));
    }

    const settings = store.loadSettings();
    if (!settings.apiKey) {
      showPopup(
        {
          status: 'error',
          title: 'API key mancante',
          message: "Apri Impostazioni dall'icona nella tray per incollare la tua Gemini API key gratuita."
        },
        7000
      );
      return;
    }

    // 1. Cattura la finestra attiva in memoria
    const imageBase64 = await captureForegroundWindowBase64();

    // 2. Mostra indicatore "Elaborazione..." nell'angolo senza rubare il focus
    showPopup({
      status: 'thinking',
      title: 'Elaborazione...',
      message: 'Lettura della domanda con Gemini...'
    });

    // 3. Invia lo screenshot in memoria a Gemini
    const mode = settings.answerMode || 'choice';
    let model = settings.model || DEFAULT_MODEL;
    const { output: resultText, usedModel } = await answerScreenshot({
      apiKey: settings.apiKey,
      model,
      imageBase64,
      mode,
      onModelFallback: (fallbackModel) => {
        store.saveSettings({ model: fallbackModel });
      }
    });
    model = usedModel || model;

    // 4. Salva nella cronologia locale se abilitata (solo testo, mai lo screenshot)
    store.addHistoryItem({
      mode,
      model,
      answer: mode === 'detailed' ? getPreviewLine(resultText) : resultText,
      fullExplanation: resultText
    });

    // 5. Sostituisce "Elaborazione..." con la risposta
    if (mode === 'detailed') {
      showPopup(
        {
          status: 'answer',
          mode,
          title: 'Risposta pronta',
          message: getPreviewLine(resultText),
          fullText: resultText,
          hint: 'Clicca per vedere la spiegazione completa'
        },
        14000
      );
    } else {
      showPopup(
        {
          status: 'answer',
          mode,
          title: 'QuickAnswer',
          message: resultText,
          fullText: resultText
        },
        9000
      );
    }
  } catch (err) {
    showPopup(
      {
        status: 'error',
        title: 'Impossibile rispondere',
        message: err?.message || 'Si è verificato un errore. Riprova.'
      },
      8000
    );
  } finally {
    isProcessing = false;
  }
}

// IPC Handlers
ipcMain.handle('settings:get', () => store.loadSettings());

ipcMain.handle('settings:save', (_e, newSettings) => {
  const saved = store.saveSettings(newSettings);
  syncLoginItem(saved.startWithWindows);
  const hotkeyOk = registerAppHotkey(saved.hotkey);
  refreshTrayMenu();
  if (!hotkeyOk) {
    showPopup(
      {
        status: 'error',
        title: 'Scorciatoia non disponibile',
        message: `La scorciatoia ${formatHotkeyForDisplay(saved.hotkey)} è già in uso da un'altra app.`
      },
      8000
    );
  }
  return { settings: saved, hotkeyOk };
});

ipcMain.handle('gemini:test', async (_e, { apiKey, model }) => {
  return testConnection(apiKey, model);
});

ipcMain.handle('gemini:list-models', async (_e, apiKey) => {
  return listVisionModels(apiKey);
});

ipcMain.handle('app:open-external', (_e, url) => {
  if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
    shell.openExternal(url);
  }
});

ipcMain.handle('app:copy', (_e, text) => {
  clipboard.writeText(String(text || ''));
  return true;
});

ipcMain.handle('history:get', () => store.loadHistory());
ipcMain.handle('history:clear', () => store.clearHistory());
ipcMain.handle('history:delete', (_e, id) => store.deleteHistoryItem(id));

ipcMain.on('popup:dismiss', () => {
  if (popupDismissTimer) clearTimeout(popupDismissTimer);
  if (popupWindow && !popupWindow.isDestroyed()) {
    popupWindow.hide();
  }
});

ipcMain.on('popup:resize', (_e, height) => {
  if (!popupWindow || popupWindow.isDestroyed()) return;
  const clamped = Math.max(64, Math.min(200, Math.ceil(Number(height) || 84)));
  popupWindow.setSize(360, clamped);
  positionPopup();
});

ipcMain.on('popup:hover', (_e, hovered) => {
  isPopupHovered = Boolean(hovered);
  if (!isPopupHovered && popupWindow && !popupWindow.isDestroyed() && popupWindow.isVisible()) {
    schedulePopupDismiss(5000);
  }
});

ipcMain.on('popup:open-detail', (_e, payload) => {
  if (popupWindow && !popupWindow.isDestroyed()) {
    popupWindow.hide();
  }
  openDetailWindow(payload);
});

ipcMain.on('window:close', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win && !win.isDestroyed()) {
    win.close();
  }
});

app.on('second-instance', () => {
  openSettingsWindow();
});

app.on('window-all-closed', (e) => {
  // Keep running silently in the system tray
  e.preventDefault();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});

app.whenReady().then(() => {
  const settings = store.loadSettings();
  createTray();
  ensurePopupWindow();
  const hotkeyOk = registerAppHotkey(settings.hotkey);
  syncLoginItem(settings.startWithWindows);

  if (!hotkeyOk) {
    showPopup(
      {
        status: 'error',
        title: 'Scorciatoia non disponibile',
        message: `La scorciatoia ${formatHotkeyForDisplay(settings.hotkey)} è già in uso da un'altra app. Cambiala nelle Impostazioni.`
      },
      9000
    );
  }

  // On first launch (when no API key is configured yet), open Settings so the user can paste their key
  if (!settings.apiKey) {
    openSettingsWindow();
  }
});
