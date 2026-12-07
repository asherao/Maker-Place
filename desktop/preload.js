'use strict';

/*
 * Maker Place — desktop preload bridge.
 *
 * Exposes a deliberately MINIMAL surface to the web app as
 * window.mpDesktop: just the in-app-update controls and the shell
 * version. The web app feature-detects it (its Settings page shows a
 * "Desktop updates" section only when this bridge exists), so the
 * same build runs unchanged in a browser / as a PWA.
 *
 * contextIsolation stays ON and nodeIntegration stays OFF in the
 * window; this script runs in the preload context and only ever
 * forwards the calls below over IPC.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mpDesktop', {
  // -> Promise<{checkOnLaunch, updatesDisabled, skippedVersion}>
  getUpdateSettings: function () {
    return ipcRenderer.invoke('mp:get-update-settings');
  },
  // patch: any subset of the settings -> Promise<full settings>
  setUpdateSettings: function (patch) {
    return ipcRenderer.invoke('mp:set-update-settings', patch || {});
  },
  // -> Promise<{status: 'up-to-date'|'update-available'|'error'|'disabled', version?, message?}>
  checkForUpdatesNow: function () {
    return ipcRenderer.invoke('mp:check-for-updates');
  },
  // -> Promise<string> the desktop shell's own version
  getVersion: function () {
    return ipcRenderer.invoke('mp:get-version');
  },
  // Subscribe to update status events pushed from the main process
  // ({status, version?, message?, percent?}). Returns an unsubscribe
  // function.
  onUpdateStatus: function (cb) {
    if (typeof cb !== 'function') return function () {};
    var listener = function (event, status) { cb(status); };
    ipcRenderer.on('mp:update-status', listener);
    return function () { ipcRenderer.removeListener('mp:update-status', listener); };
  }
});
