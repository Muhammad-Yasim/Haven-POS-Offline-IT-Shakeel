'use strict';

/**
 * electron/backup/googleDriveBackup.js
 *
 * Google Drive Backup & Restore service for Haven POS.
 *
 * Key design guarantees:
 *   - Uses node:sqlite's built-in online `backup()` API so WAL-mode writes
 *     are safely included in a consistent point-in-time snapshot without
 *     modifying or locking the live database.
 *   - Each installation authorizes its own Google account via OAuth 2.0
 *     loopback redirect + PKCE, with tokens encrypted via Electron safeStorage.
 *   - Maintains ONE backup file (`Haven POS Backups/pos_backup.db`) per
 *     installation by updating the stored Google Drive file ID in place.
 *   - Runs a 15-minute background check that only uploads when the database
 *     has actually changed since the last successful backup.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, shell } = require('electron');
const { google } = require('googleapis');
const { backup: sqliteBackup, DatabaseSync } = require('node:sqlite');

const { GOOGLE_OAUTH_CONFIG, isOAuthConfigured } = require('../config/googleOAuth');
const { getDb, getDbPath, closeDb } = require('../database/db');
const backupStore = require('./backupStore');

let autoBackupTimer = null;
let activeOperation = null; // 'backup' | 'restore' | 'auth' | null

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function createOAuthClient(redirectUri) {
  return new google.auth.OAuth2(
    GOOGLE_OAUTH_CONFIG.clientId,
    GOOGLE_OAUTH_CONFIG.clientSecret,
    redirectUri
  );
}

function getAuthenticatedClient() {
  if (!isOAuthConfigured()) {
    throw new Error(
      'Google OAuth Client ID and Secret are not configured in electron/config/googleOAuth.js.'
    );
  }
  const tokens = backupStore.getTokens();
  if (!tokens || (!tokens.refresh_token && !tokens.access_token)) {
    throw new Error('Google account is not connected.');
  }

  const oauth2Client = createOAuthClient('http://127.0.0.1');
  oauth2Client.setCredentials(tokens);

  // Persist refreshed access tokens automatically
  oauth2Client.on('tokens', (newTokens) => {
    const existing = backupStore.getTokens() || {};
    backupStore.saveTokens({
      ...existing,
      ...newTokens,
      refresh_token: newTokens.refresh_token || existing.refresh_token,
    });
  });

  return oauth2Client;
}

function getDbFileStatsSignature() {
  const dbPath = getDbPath();
  const walPath = `${dbPath}-wal`;

  const statOrZero = (p) => {
    try {
      const s = fs.statSync(p);
      return `${s.size}:${Math.floor(s.mtimeMs)}`;
    } catch {
      return '0:0';
    }
  };

  return `${statOrZero(dbPath)}|${statOrZero(walPath)}`;
}

async function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function createConsistentSnapshot() {
  const tempDir = app && typeof app.getPath === 'function' ? app.getPath('temp') : require('os').tmpdir();
  const tempPath = path.join(tempDir, `haven-pos-snapshot-${Date.now()}.db`);

  const db = getDb();
  await sqliteBackup(db, tempPath);

  const stats = fs.statSync(tempPath);
  const sha256 = await computeFileSha256(tempPath);

  return {
    filePath: tempPath,
    sizeBytes: stats.size,
    sha256,
  };
}

function removeFileQuietly(filePath) {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (_) {
    // ignore cleanup errors
  }
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

function getStatus() {
  const state = backupStore.loadState();
  const tokens = backupStore.getTokens();
  const isConnected = Boolean(state.connectedEmail && tokens && (tokens.refresh_token || tokens.access_token));

  return {
    oauthConfigured: isOAuthConfigured(),
    isConnected,
    connectedEmail: isConnected ? state.connectedEmail : null,
    autoBackupEnabled: Boolean(state.autoBackupEnabled),
    driveFolderId: state.driveFolderId,
    driveFileId: state.driveFileId,
    backupFileName: GOOGLE_OAUTH_CONFIG.backupFileName,
    backupFolderName: GOOGLE_OAUTH_CONFIG.backupFolderName,
    lastBackupAt: state.lastBackupAt,
    lastBackupStatus: state.lastBackupStatus,
    lastBackupError: state.lastBackupError,
    lastBackupSize: state.lastBackupSize,
    activeOperation,
  };
}

// ---------------------------------------------------------------------------
// OAuth 2.0 Loopback Flow
// ---------------------------------------------------------------------------

async function connectGoogleAccount() {
  if (!isOAuthConfigured()) {
    throw new Error(
      'Google OAuth Client ID and Secret are not configured. Please add them to electron/config/googleOAuth.js.'
    );
  }
  if (activeOperation) {
    throw new Error(`Cannot connect while ${activeOperation} is in progress.`);
  }

  activeOperation = 'auth';

  return new Promise((resolve, reject) => {
    const stateToken = crypto.randomBytes(24).toString('hex');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    let server = null;
    let timeoutId = null;
    let settled = false;

    const finish = (err, result) => {
      if (settled) return;
      settled = true;
      activeOperation = null;
      if (timeoutId) clearTimeout(timeoutId);
      if (server) {
        try {
          server.close();
        } catch (_) {
          // ignore
        }
      }
      if (err) reject(err);
      else resolve(result);
    };

    server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url, 'http://127.0.0.1');
        if (reqUrl.pathname !== '/callback') {
          res.writeHead(404);
          res.end('Not found');
          return;
        }

        const errorParam = reqUrl.searchParams.get('error');
        const code = reqUrl.searchParams.get('code');
        const returnedState = reqUrl.searchParams.get('state');

        if (errorParam) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Authorization Cancelled</h2><p>You may close this window and return to Haven POS.</p>');
          finish(new Error(`Google authorization failed: ${errorParam}`));
          return;
        }

        if (!code || returnedState !== stateToken) {
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<h2>Invalid Request</h2><p>State mismatch or missing code. Please try again in Haven POS.</p>');
          finish(new Error('Invalid OAuth callback state or missing authorization code.'));
          return;
        }

        const address = server.address();
        const redirectUri = `http://127.0.0.1:${address.port}/callback`;
        const oauth2Client = createOAuthClient(redirectUri);

        const { tokens } = await oauth2Client.getToken({
          code,
          codeVerifier,
        });

        oauth2Client.setCredentials(tokens);

        const oauth2 = google.oauth2({ version: 'v2', auth: oauth2Client });
        const userInfo = await oauth2.userinfo.get();
        const email = userInfo?.data?.email || 'Connected Google Account';

        // Reset file/folder IDs if switching accounts
        const prevState = backupStore.loadState();
        const accountChanged = prevState.connectedEmail && prevState.connectedEmail !== email;

        backupStore.saveTokens(tokens);
        backupStore.saveState({
          connectedEmail: email,
          ...(accountChanged
            ? {
                driveFolderId: null,
                driveFileId: null,
                lastBackupHash: null,
                lastDbFileSignature: null,
                lastBackupAt: null,
                lastBackupStatus: null,
                lastBackupError: null,
                lastBackupSize: null,
              }
            : {}),
        });

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          `<!doctype html>
          <html>
            <body style="font-family: Arial, sans-serif; text-align: center; padding: 48px; color: #0f172a;">
              <h2 style="color: #059669;">Google Drive Connected</h2>
              <p>Connected as <strong>${email}</strong>.</p>
              <p>You can close this browser tab and return to <strong>Haven POS</strong>.</p>
            </body>
          </html>`,
          () => {
            setTimeout(() => finish(null, getStatus()), 300);
          }
        );
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<h2>Connection Error</h2><p>Could not complete Google authorization. Return to Haven POS to see details.</p>');
        finish(err);
      }
    });

    server.on('error', (err) => finish(err));

    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const redirectUri = `http://127.0.0.1:${address.port}/callback`;
      const oauth2Client = createOAuthClient(redirectUri);

      const authUrl = oauth2Client.generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        scope: GOOGLE_OAUTH_CONFIG.scopes,
        state: stateToken,
        code_challenge: codeChallenge,
        code_challenge_method: 'S256',
      });

      shell.openExternal(authUrl);

      timeoutId = setTimeout(() => {
        finish(new Error('Google sign-in timed out after 5 minutes. Please try again.'));
      }, 5 * 60 * 1000);
    });
  });
}

function disconnectGoogleAccount() {
  if (activeOperation) {
    throw new Error(`Cannot disconnect while ${activeOperation} is in progress.`);
  }
  backupStore.clearAccount();
  return getStatus();
}

function setAutoBackupEnabled(enabled) {
  backupStore.saveState({ autoBackupEnabled: Boolean(enabled) });
  return getStatus();
}

// ---------------------------------------------------------------------------
// Google Drive Folder & Single-File Upsert
// ---------------------------------------------------------------------------

async function ensureBackupFolder(drive) {
  const state = backupStore.loadState();

  if (state.driveFolderId) {
    try {
      const res = await drive.files.get({
        fileId: state.driveFolderId,
        fields: 'id, name, trashed',
      });
      if (res?.data?.id && !res.data.trashed) {
        return res.data.id;
      }
    } catch (_) {
      // Folder may have been deleted or belongs to another account
    }
  }

  const query = [
    `name = '${GOOGLE_OAUTH_CONFIG.backupFolderName.replace(/'/g, "\\'")}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    'trashed = false',
  ].join(' and ');

  const listRes = await drive.files.list({
    q: query,
    fields: 'files(id, name)',
    spaces: 'drive',
    pageSize: 1,
  });

  if (listRes?.data?.files?.length > 0) {
    const folderId = listRes.data.files[0].id;
    backupStore.saveState({ driveFolderId: folderId });
    return folderId;
  }

  const createRes = await drive.files.create({
    requestBody: {
      name: GOOGLE_OAUTH_CONFIG.backupFolderName,
      mimeType: 'application/vnd.google-apps.folder',
    },
    fields: 'id',
  });

  const folderId = createRes.data.id;
  backupStore.saveState({ driveFolderId: folderId });
  return folderId;
}

async function findExistingBackupFile(drive, folderId) {
  const state = backupStore.loadState();

  if (state.driveFileId) {
    try {
      const res = await drive.files.get({
        fileId: state.driveFileId,
        fields: 'id, name, trashed',
      });
      if (res?.data?.id && !res.data.trashed) {
        return res.data.id;
      }
    } catch (_) {
      // File may have been deleted in Drive
    }
  }

  const query = [
    `name = '${GOOGLE_OAUTH_CONFIG.backupFileName.replace(/'/g, "\\'")}'`,
    `'${folderId}' in parents`,
    'trashed = false',
  ].join(' and ');

  const listRes = await drive.files.list({
    q: query,
    fields: 'files(id, name)',
    spaces: 'drive',
    pageSize: 1,
  });

  if (listRes?.data?.files?.length > 0) {
    const fileId = listRes.data.files[0].id;
    backupStore.saveState({ driveFileId: fileId });
    return fileId;
  }

  return null;
}

async function backupNow({ onlyIfChanged = false } = {}) {
  if (activeOperation) {
    return { skipped: true, reason: `Another operation (${activeOperation}) is already in progress.`, status: getStatus() };
  }

  const stateBefore = backupStore.loadState();
  const dbSignature = getDbFileStatsSignature();

  if (onlyIfChanged && stateBefore.lastDbFileSignature === dbSignature && stateBefore.driveFileId) {
    return { skipped: true, reason: 'No database file changes detected.', status: getStatus() };
  }

  activeOperation = 'backup';
  let snapshot = null;

  try {
    const auth = getAuthenticatedClient();
    const drive = google.drive({ version: 'v3', auth });

    snapshot = await createConsistentSnapshot();

    if (onlyIfChanged && stateBefore.lastBackupHash === snapshot.sha256 && stateBefore.driveFileId) {
      backupStore.saveState({ lastDbFileSignature: dbSignature });
      return { skipped: true, reason: 'Database contents unchanged since last backup.', status: getStatus() };
    }

    const folderId = await ensureBackupFolder(drive);
    const existingFileId = await findExistingBackupFile(drive, folderId);

    const media = {
      mimeType: 'application/x-sqlite3',
      body: fs.createReadStream(snapshot.filePath),
    };

    let finalFileId = existingFileId;

    if (existingFileId) {
      const updateRes = await drive.files.update({
        fileId: existingFileId,
        media,
        fields: 'id, modifiedTime, size',
      });
      finalFileId = updateRes.data.id;
    } else {
      const createRes = await drive.files.create({
        requestBody: {
          name: GOOGLE_OAUTH_CONFIG.backupFileName,
          parents: [folderId],
        },
        media,
        fields: 'id, modifiedTime, size',
      });
      finalFileId = createRes.data.id;
    }

    const nowIso = new Date().toISOString();
    backupStore.saveState({
      driveFolderId: folderId,
      driveFileId: finalFileId,
      lastBackupAt: nowIso,
      lastBackupStatus: 'success',
      lastBackupError: null,
      lastBackupHash: snapshot.sha256,
      lastBackupSize: snapshot.sizeBytes,
      lastDbFileSignature: dbSignature,
    });

    return { skipped: false, fileId: finalFileId, status: getStatus() };
  } catch (err) {
    const message = err?.message || 'Backup failed.';
    backupStore.saveState({
      lastBackupStatus: 'error',
      lastBackupError: message,
    });
    throw err;
  } finally {
    removeFileQuietly(snapshot?.filePath);
    activeOperation = null;
  }
}

// ---------------------------------------------------------------------------
// Restore from Google Drive
// ---------------------------------------------------------------------------

function validateSqliteBackupFile(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const bytesRead = fs.readSync(fd, header, 0, 16, 0);
    if (bytesRead < 16 || header.toString('utf8', 0, 15) !== 'SQLite format 3') {
      throw new Error('Downloaded file is not a valid SQLite database.');
    }
  } finally {
    fs.closeSync(fd);
  }

  const testDb = new DatabaseSync(filePath, { readOnly: true });
  try {
    const check = testDb.prepare('PRAGMA quick_check;').get();
    const result = check ? Object.values(check)[0] : null;
    if (result !== 'ok') {
      throw new Error(`SQLite integrity check failed: ${result || 'unknown error'}`);
    }

    const tables = testDb
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('businesses', 'users')")
      .all()
      .map((r) => r.name);

    if (!tables.includes('businesses') || !tables.includes('users')) {
      throw new Error('Downloaded database does not appear to be a valid Haven POS database.');
    }
  } finally {
    testDb.close();
  }
}

async function restoreFromDrive() {
  if (activeOperation) {
    throw new Error(`Cannot restore while ${activeOperation} is in progress.`);
  }

  activeOperation = 'restore';
  const tempDir = app && typeof app.getPath === 'function' ? app.getPath('temp') : require('os').tmpdir();
  const downloadPath = path.join(tempDir, `haven-pos-restore-${Date.now()}.db`);

  try {
    const auth = getAuthenticatedClient();
    const drive = google.drive({ version: 'v3', auth });

    const folderId = await ensureBackupFolder(drive);
    const fileId = await findExistingBackupFile(drive, folderId);

    if (!fileId) {
      throw new Error(`No backup file (${GOOGLE_OAUTH_CONFIG.backupFileName}) was found in Google Drive.`);
    }

    const res = await drive.files.get(
      { fileId, alt: 'media' },
      { responseType: 'stream' }
    );

    await new Promise((resolve, reject) => {
      const dest = fs.createWriteStream(downloadPath);
      res.data
        .on('error', reject)
        .pipe(dest)
        .on('finish', resolve)
        .on('error', reject);
    });

    validateSqliteBackupFile(downloadPath);

    const dbPath = getDbPath();
    const safetyCopyPath = `${dbPath}.pre-restore-${Date.now()}.bak`;

    // Close live DB cleanly before replacing
    closeDb();

    if (fs.existsSync(dbPath)) {
      fs.copyFileSync(dbPath, safetyCopyPath);
    }

    removeFileQuietly(`${dbPath}-wal`);
    removeFileQuietly(`${dbPath}-shm`);
    fs.copyFileSync(downloadPath, dbPath);

    backupStore.saveState({
      lastBackupHash: await computeFileSha256(dbPath),
      lastDbFileSignature: getDbFileStatsSignature(),
      lastBackupError: null,
    });

    // Relaunch app so all repositories & UI state reload cleanly against restored DB
    setTimeout(() => {
      app.relaunch();
      app.exit(0);
    }, 350);

    return { restored: true, relaunching: true };
  } finally {
    removeFileQuietly(downloadPath);
    activeOperation = null;
  }
}

// ---------------------------------------------------------------------------
// 15-Minute Auto-Backup Scheduler
// ---------------------------------------------------------------------------

function startAutoBackupScheduler() {
  if (autoBackupTimer) return;

  autoBackupTimer = setInterval(async () => {
    try {
      const state = backupStore.loadState();
      const tokens = backupStore.getTokens();
      if (!state.autoBackupEnabled || !state.connectedEmail || !tokens) return;
      if (!isOAuthConfigured()) return;

      const result = await backupNow({ onlyIfChanged: true });
      if (!result.skipped) {
        console.log('[AUTO BACKUP] Completed Google Drive backup:', result.fileId);
      }
    } catch (err) {
      console.warn('[AUTO BACKUP] Scheduled backup failed:', err.message);
    }
  }, GOOGLE_OAUTH_CONFIG.autoBackupIntervalMs);
}

function stopAutoBackupScheduler() {
  if (autoBackupTimer) {
    clearInterval(autoBackupTimer);
    autoBackupTimer = null;
  }
}

module.exports = {
  getStatus,
  connectGoogleAccount,
  disconnectGoogleAccount,
  setAutoBackupEnabled,
  backupNow,
  restoreFromDrive,
  startAutoBackupScheduler,
  stopAutoBackupScheduler,
};

