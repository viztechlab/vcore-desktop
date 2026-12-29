/**
 * vcore-workspace - preload bridge between the renderer UI and Electron main.
 * Exposes a minimal, safe API to the page (no Node in the renderer).
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('workspaceAPI', {
    getConfig: () => ipcRenderer.invoke('config:get'),
    getRoots: () => ipcRenderer.invoke('config:roots'),
    getVersion: () => ipcRenderer.invoke('app:version'),
    start: (cfg) => ipcRenderer.invoke('server:start', cfg),
    stop: () => ipcRenderer.invoke('server:stop'),
    status: () => ipcRenderer.invoke('server:status'),
    getAutoStart: () => ipcRenderer.invoke('autostart:get'),
    setAutoStart: (enabled) => ipcRenderer.invoke('autostart:set', enabled),
    // Self-update: the offer is advertised by VCORE; the main process downloads
    // it (progress over `update:state`) and the user presses Restart to install.
    getUpdateInfo: () => ipcRenderer.invoke('update:info'),
    updateNow: () => ipcRenderer.invoke('update:now'),
    updateApply: () => ipcRenderer.invoke('update:apply'),
    // Session card: which Windows session this app lives in, and the manual
    // console reclaim (tscon). Both are read-only probes plus one elevated call.
    sessionInfo: () => ipcRenderer.invoke('session:info'),
    reclaimConsole: () => ipcRenderer.invoke('session:reclaim'),
    // The AUTOMATIC counterpart: register (or remove) the SYSTEM task that runs
    // tscon on every RDP disconnect. The script ships with the app; the main
    // process stages it in ProgramData and runs it elevated once.
    reclaimTaskStatus: () => ipcRenderer.invoke('session:reclaim-task-status'),
    reclaimTaskSetup: (options) => ipcRenderer.invoke('session:reclaim-task-setup', options || {}),
    // The DirectShow loopback filter: status, per-user install, undo. No
    // elevation anywhere - the keys live in HKCU.
    audioCapturerStatus: () => ipcRenderer.invoke('audio:capturer-status'),
    audioCapturerSetup: () => ipcRenderer.invoke('audio:capturer-setup'),
    audioCapturerRemove: () => ipcRenderer.invoke('audio:capturer-remove'),
    onUpdateState: (cb) => ipcRenderer.on('update:state', (_e, p) => cb(p)),
    copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
    onServerStarted: (cb) => ipcRenderer.on('server-started', (_e, p) => cb(p)),
    onServerStopped: (cb) => ipcRenderer.on('server-stopped', (_e, p) => cb(p)),
});
