'use strict';

/**
 * electron/ipc/backup.ipc.js
 *
 * IPC handlers for Google Drive Backup & Restore:
 *   - backup:getStatus
 *   - backup:connect
 *   - backup:disconnect
 *   - backup:setAutoBackup
 *   - backup:runNow
 *   - backup:restore
 */

const { ipcMain } = require('electron');
const backupService = require('../backup/googleDriveBackup');

function registerBackupHandlers() {
  ipcMain.handle('backup:getStatus', async () => {
    try {
      const data = backupService.getStatus();
      return { data, error: null };
    } catch (err) {
      return { data: null, error: err.message };
    }
  });

  ipcMain.handle('backup:connect', async () => {
    try {
      const data = await backupService.connectGoogleAccount();
      return { data, error: null };
    } catch (err) {
      return { data: null, error: err.message };
    }
  });

  ipcMain.handle('backup:disconnect', async () => {
    try {
      const data = backupService.disconnectGoogleAccount();
      return { data, error: null };
    } catch (err) {
      return { data: null, error: err.message };
    }
  });

  ipcMain.handle('backup:setAutoBackup', async (_e, enabled) => {
    try {
      const data = backupService.setAutoBackupEnabled(enabled);
      return { data, error: null };
    } catch (err) {
      return { data: null, error: err.message };
    }
  });

  ipcMain.handle('backup:runNow', async () => {
    try {
      const data = await backupService.backupNow({ onlyIfChanged: false });
      return { data, error: null };
    } catch (err) {
      return { data: null, error: err.message };
    }
  });

  ipcMain.handle('backup:restore', async () => {
    try {
      const data = await backupService.restoreFromDrive();
      return { data, error: null };
    } catch (err) {
      return { data: null, error: err.message };
    }
  });
}

module.exports = { registerBackupHandlers };

