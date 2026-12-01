'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// This local view has no generic IPC, URL, file-path or script-execution bridge.
contextBridge.exposeInMainWorld('petDiagnostics', {
  getSnapshot: () => ipcRenderer.invoke('pet-shell:diagnostics-snapshot'),
  clearCache: () => ipcRenderer.invoke('pet-shell:diagnostics-clear'),
});
