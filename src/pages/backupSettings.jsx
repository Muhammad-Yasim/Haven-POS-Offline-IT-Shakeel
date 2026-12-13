import { useCallback, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import SettingsLayout from '../components/SettingsLayout.jsx';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { api } from '../lib/electronAPI.js';

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export default function BackupSettings() {
  const { profile } = useAuth();
  const isOwner = Boolean(profile?.is_owner);

  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState(''); // 'connect' | 'backup' | 'restore' | 'disconnect' | 'toggle'
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [confirmState, setConfirmState] = useState(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await api.backup.getStatus();
      if (res?.error) throw new Error(res.error);
      setStatus(res?.data || null);
    } catch (err) {
      setError(err.message || 'Could not load backup status.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOwner) {
      loadStatus();
    }
  }, [isOwner, loadStatus]);

  if (!isOwner) {
    return <Navigate to="/settings/preferences" replace />;
  }

  const handleConnect = async () => {
    setError('');
    setNotice('');
    setBusyAction('connect');
    try {
      const res = await api.backup.connect();
      if (res?.error) throw new Error(res.error);
      setStatus(res.data);
      setNotice(`Connected Google account: ${res.data?.connectedEmail || 'Success'}.`);
    } catch (err) {
      setError(err.message || 'Could not connect Google account.');
    } finally {
      setBusyAction('');
    }
  };

  const handleDisconnect = () => {
    setConfirmState({
      title: 'Disconnect Google Account?',
      message: 'Automatic backups to Google Drive will stop until you reconnect a Google account. Your local POS database will not be affected.',
      confirmLabel: 'Disconnect',
      danger: true,
      onConfirm: async () => {
        setConfirmState(null);
        setError('');
        setNotice('');
        setBusyAction('disconnect');
        try {
          const res = await api.backup.disconnect();
          if (res?.error) throw new Error(res.error);
          setStatus(res.data);
          setNotice('Google account disconnected.');
        } catch (err) {
          setError(err.message || 'Could not disconnect Google account.');
        } finally {
          setBusyAction('');
        }
      },
    });
  };

  const handleToggleAuto = async (e) => {
    const enabled = e.target.checked;
    setError('');
    setNotice('');
    setBusyAction('toggle');
    try {
      const res = await api.backup.setAutoBackup(enabled);
      if (res?.error) throw new Error(res.error);
      setStatus(res.data);
      setNotice(enabled ? 'Automatic 15-minute backups enabled.' : 'Automatic backups paused.');
    } catch (err) {
      setError(err.message || 'Could not update auto-backup setting.');
    } finally {
      setBusyAction('');
    }
  };

  const handleBackupNow = async () => {
    setError('');
    setNotice('');
    setBusyAction('backup');
    try {
      const res = await api.backup.runNow();
      if (res?.error) throw new Error(res.error);
      if (res?.data?.status) setStatus(res.data.status);
      else await loadStatus();
      setNotice('Backup uploaded to Google Drive successfully.');
    } catch (err) {
      setError(err.message || 'Backup failed.');
      await loadStatus();
    } finally {
      setBusyAction('');
    }
  };

  const handleRestore = () => {
    setConfirmState({
      title: 'Restore Database from Google Drive?',
      message:
        'This will download pos_backup.db from your Google Drive, validate it, save a local safety copy of your current database, replace the current database, and restart Haven POS. Any unsaved changes made after the last backup will be replaced.',
      confirmLabel: 'Restore & Restart',
      danger: true,
      onConfirm: async () => {
        setConfirmState(null);
        setError('');
        setNotice('');
        setBusyAction('restore');
        try {
          const res = await api.backup.restore();
          if (res?.error) throw new Error(res.error);
          setNotice('Database restored! Haven POS is restarting…');
        } catch (err) {
          setError(err.message || 'Restore failed.');
          setBusyAction('');
        }
      },
    });
  };

  if (loading) {
    return (
      <SettingsLayout title="Google Drive Backup" subtitle="Back up and restore your POS database with Google Drive.">
        <div className="muted">Loading backup settings…</div>
      </SettingsLayout>
    );
  }

  const isBusy = Boolean(busyAction);

  return (
    <SettingsLayout
      title="Google Drive Backup"
      subtitle="Connect your own Google account to keep an encrypted, automatic backup of your offline POS database."
    >
      <div className="settings-form">
        {!status?.oauthConfigured && (
          <div
            style={{
              padding: '12px 16px',
              borderRadius: 8,
              background: '#fffbeb',
              border: '1px solid #f59e0b',
              color: '#92400e',
              fontSize: 13,
            }}
          >
            <strong>Google OAuth credentials required:</strong> Add your Google Cloud Desktop OAuth{' '}
            <code>clientId</code> and <code>clientSecret</code> in{' '}
            <code>electron/config/googleOAuth.js</code> (or via environment variables{' '}
            <code>HAVEN_GOOGLE_CLIENT_ID</code> / <code>HAVEN_GOOGLE_CLIENT_SECRET</code>) before connecting.
          </div>
        )}

        {error && (
          <div
            style={{
              padding: '12px 16px',
              borderRadius: 8,
              background: '#fef2f2',
              border: '1px solid #ef4444',
              color: '#991b1b',
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}

        {notice && (
          <div
            style={{
              padding: '12px 16px',
              borderRadius: 8,
              background: '#ecfdf5',
              border: '1px solid #10b981',
              color: '#065f46',
              fontSize: 13,
            }}
          >
            {notice}
          </div>
        )}

        {/* 1. Google Account Connection */}
        <section className="settings-card">
          <div className="settings-card-header">
            <h2>Google Account</h2>
          </div>
          <div className="settings-card-body">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <div>
                <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--navy-900)' }}>
                  {status?.isConnected ? status.connectedEmail : 'No Google account connected'}
                </div>
                <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                  {status?.isConnected
                    ? 'Authorized with drive.file scope. Tokens are encrypted locally on this Windows device.'
                    : 'Each installation authorizes its own Google Drive account. Your data stays in your own Drive.'}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                {status?.isConnected ? (
                  <>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={handleConnect}
                      disabled={isBusy || !status?.oauthConfigured}
                    >
                      {busyAction === 'connect' ? 'Waiting for browser…' : 'Switch Account'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={handleDisconnect}
                      disabled={isBusy}
                    >
                      Disconnect
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleConnect}
                    disabled={isBusy || !status?.oauthConfigured}
                  >
                    {busyAction === 'connect' ? 'Waiting for Google sign-in…' : 'Connect Google Account'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* 2. Backup Schedule & Status */}
        <section className="settings-card">
          <div className="settings-card-header">
            <h2>Backup Schedule &amp; Status</h2>
          </div>
          <div className="settings-card-body">
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                cursor: status?.isConnected ? 'pointer' : 'not-allowed',
                marginBottom: 16,
              }}
            >
              <input
                type="checkbox"
                checked={Boolean(status?.autoBackupEnabled)}
                onChange={handleToggleAuto}
                disabled={isBusy || !status?.isConnected}
              />
              <span>
                <strong>Enable automatic backup</strong> (checks every 15 minutes and uploads only when database changes)
              </span>
            </label>

            <div className="settings-grid" style={{ marginBottom: 16 }}>
              <div className="settings-field">
                <label>Drive Destination</label>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  {status?.backupFolderName || 'Haven POS Backups'} / {status?.backupFileName || 'pos_backup.db'}
                </div>
              </div>

              <div className="settings-field">
                <label>Last Successful Backup</label>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  {formatDateTime(status?.lastBackupAt)}
                </div>
              </div>

              <div className="settings-field">
                <label>Last Backup Size</label>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  {formatBytes(status?.lastBackupSize)}
                </div>
              </div>

              <div className="settings-field">
                <label>Last Status</label>
                <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                  {status?.lastBackupStatus === 'success' && <span style={{ color: '#059669' }}>Success</span>}
                  {status?.lastBackupStatus === 'error' && <span style={{ color: '#dc2626' }}>Error</span>}
                  {!status?.lastBackupStatus && <span className="muted">Not yet run</span>}
                </div>
              </div>
            </div>

            {status?.lastBackupError && (
              <div className="muted" style={{ fontSize: 12.5, color: '#b91c1c', marginBottom: 12 }}>
                Last error: {status.lastBackupError}
              </div>
            )}

            <p className="muted" style={{ fontSize: 12, marginBottom: 14 }}>
              Uses SQLite&apos;s online backup snapshot so recent WAL-mode transactions are safely included. Updates a single{' '}
              <code>pos_backup.db</code> file in place so Google Drive does not accumulate hundreds of files (older snapshots
              are overwritten rather than kept as separate files).
            </p>

            <button
              type="button"
              className="btn btn-primary"
              onClick={handleBackupNow}
              disabled={isBusy || !status?.isConnected}
            >
              {busyAction === 'backup' ? 'Backing up…' : 'Backup Now'}
            </button>
          </div>
        </section>

        {/* 3. Restore from Google Drive */}
        <section className="settings-card">
          <div className="settings-card-header">
            <h2>Restore from Google Drive</h2>
          </div>
          <div className="settings-card-body">
            <p className="muted" style={{ fontSize: 13, marginTop: 0, marginBottom: 14 }}>
              Downloads <code>pos_backup.db</code> from your connected Google Drive, verifies SQLite integrity, saves a local{' '}
              <code>.bak</code> safety copy of your current database, replaces the live database, and restarts Haven POS.
            </p>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleRestore}
              disabled={isBusy || !status?.isConnected}
            >
              {busyAction === 'restore' ? 'Restoring & restarting…' : 'Restore from Google Drive'}
            </button>
          </div>
        </section>
      </div>

      {confirmState && (
        <ConfirmDialog
          {...confirmState}
          onClose={() => setConfirmState(null)}
        />
      )}
    </SettingsLayout>
  );
}

