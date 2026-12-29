const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('quickAnswer', {
  // Settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  testConnection: (apiKey, model) => ipcRenderer.invoke('gemini:test', { apiKey, model }),
  listModels: (apiKey) => ipcRenderer.invoke('gemini:list-models', apiKey),
  onSettingsChanged: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('settings:changed', listener);
    return () => ipcRenderer.removeListener('settings:changed', listener);
  },
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),

  // History
  getHistory: () => ipcRenderer.invoke('history:get'),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  deleteHistoryItem: (id) => ipcRenderer.invoke('history:delete', id),

  // Popup
  onPopupUpdate: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('popup:update', listener);
    return () => ipcRenderer.removeListener('popup:update', listener);
  },
  dismissPopup: () => ipcRenderer.send('popup:dismiss'),
  resizePopup: (height) => ipcRenderer.send('popup:resize', height),
  openDetailFromPopup: (payload) => ipcRenderer.send('popup:open-detail', payload),
  setPopupHover: (hovered) => ipcRenderer.send('popup:hover', hovered),

  // Detail window
  onDetailData: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('detail:data', listener);
    return () => ipcRenderer.removeListener('detail:data', listener);
  },
  copyText: (text) => ipcRenderer.invoke('app:copy', text),

  // Window controls
  closeWindow: () => ipcRenderer.send('window:close')
});
