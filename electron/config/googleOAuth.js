
'use strict';

/**
 * electron/config/googleOAuth.js
 * Google OAuth configuration for Haven POS.
 */

const GOOGLE_OAUTH_CONFIG = {
  clientId: process.env.HAVEN_GOOGLE_CLIENT_ID || '',
  clientSecret: process.env.HAVEN_GOOGLE_CLIENT_SECRET || '',

  scopes: [
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/userinfo.email',
  ],

  backupFolderName: 'Haven POS Backups',
  backupFileName: 'pos_backup.db',
  autoBackupIntervalMs: 15 * 60 * 1000,
};

function isOAuthConfigured() {
  return (
    Boolean(GOOGLE_OAUTH_CONFIG.clientId) &&
    Boolean(GOOGLE_OAUTH_CONFIG.clientSecret)
  );
}

module.exports = { GOOGLE_OAUTH_CONFIG, isOAuthConfigured };
