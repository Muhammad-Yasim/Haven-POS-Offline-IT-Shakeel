'use strict';

/**
 * electron/backup/backupStore.js
 *
 * Persists Google Drive backup metadata and OAuth tokens in:
 *   %APPDATA%\HavenPOS\google-drive-backup.json
 *
 * Sensitive OAuth tokens (access_token, refresh_token, etc.) are encrypted
 * using Electron's safeStorage (Windows DPAPI) before being written to disk.
 * Keeping this outside pos-database.db ensures restoring a database backup
 * never overwrites or leaks machine-bound OAuth credentials.
 */

const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const STORE_FILENAME = 'google-drive-backup.json';

function getStorePath() {
  const userDataPath = (app && typeof app.getPath === 'function')
    ? app.getPath('userData')
    : path.join(process.env.APPDATA || '.', 'HavenPOS');
  return path.join(userDataPath, STORE_FILENAME);
}

const DEFAULT_STATE = {
  connectedEmail: null,
  driveFolderId: null,
  driveFileId: null,
  autoBackupEnabled: true,
  lastBackupAt: null,
  lastBackupStatus: null, // 'success' | 'error' | null
  lastBackupError: null,
  lastBackupHash: null,
  lastBackupSize: null,
  lastDbFileSignature: null,
  encryptedTokens: null,
  tokensEncryptedWithSafeStorage: false,
};

function loadState() {
  const storePath = getStorePath();
  if (!fs.existsSync(storePath)) {
    return { ...DEFAULT_STATE };
  }
  try {
    const raw = fs.readFileSync(storePath, 'utf8');
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_STATE, ...parsed };
  } catch (err) {
    console.error('[BACKUP STORE] Failed to read state, using defaults:', err.message);
    return { ...DEFAULT_STATE };
  }
}

function writeState(nextState) {
  const storePath = getStorePath();
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  const tempPath = `${storePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(nextState, null, 2), 'utf8');
  fs.renameSync(tempPath, storePath);
  return nextState;
}

function saveState(patch) {
  const current = loadState();
  return writeState({ ...current, ...patch });
}

function saveTokens(tokens) {
  if (!tokens) {
    return saveState({
      encryptedTokens: null,
      tokensEncryptedWithSafeStorage: false,
    });
  }

  const json = JSON.stringify(tokens);
  if (safeStorage && typeof safeStorage.isEncryptionAvailable === 'function' && safeStorage.isEncryptionAvailable()) {
    const encryptedBuf = safeStorage.encryptString(json);
    return saveState({
      encryptedTokens: encryptedBuf.toString('base64'),
      tokensEncryptedWithSafeStorage: true,
    });
  }

  // Fallback if OS keyring/DPAPI is unavailable
  return saveState({
    encryptedTokens: Buffer.from(json, 'utf8').toString('base64'),
    tokensEncryptedWithSafeStorage: false,
  });
}

function getTokens() {
  const state = loadState();
  if (!state.encryptedTokens) return null;

  try {
    const buf = Buffer.from(state.encryptedTokens, 'base64');
    if (state.tokensEncryptedWithSafeStorage) {
      if (!safeStorage || !safeStorage.isEncryptionAvailable()) {
        throw new Error('OS safeStorage is unavailable to decrypt Google tokens.');
      }
      const decrypted = safeStorage.decryptString(buf);
      return JSON.parse(decrypted);
    }
    return JSON.parse(buf.toString('utf8'));
  } catch (err) {
    console.error('[BACKUP STORE] Failed to decrypt tokens:', err.message);
    return null;
  }
}

function clearAccount() {
  return writeState({
    ...DEFAULT_STATE,
    autoBackupEnabled: loadState().autoBackupEnabled,
  });
}

module.exports = {
  loadState,
  saveState,
  saveTokens,
  getTokens,
  clearAccount,
};

