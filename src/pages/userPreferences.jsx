
import { useState } from 'react';
import SettingsLayout from '../components/SettingsLayout.jsx';
import { api } from '../lib/electronAPI.js';

export default function UserPreferences() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [pwSubmitting, setPwSubmitting] = useState(false);
  const [pwSaved, setPwSaved] = useState(false);
  const [pwError, setPwError] = useState('');

  const changePassword = async (e) => {
    e.preventDefault();

    setPwError('');
    setPwSaved(false);

    if (!currentPassword.trim()) {
      setPwError('Please enter your current password.');
      return;
    }

    if (newPassword.length < 8) {
      setPwError('New password must be at least 8 characters.');
      return;
    }

    if (newPassword !== confirmPassword) {
      setPwError('New passwords do not match.');
      return;
    }

    if (currentPassword === newPassword) {
      setPwError('New password must be different from your current password.');
      return;
    }

    setPwSubmitting(true);

    try {
      const { error } = await api.auth.changePassword({
        currentPassword,
        newPassword
      });

      if (error) {
        throw new Error(error);
      }

      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPwSaved(true);

    } catch (err) {
      console.error('CHANGE PASSWORD ERROR:', err);

      setPwError(
        err?.message || 'Could not update password.'
      );

    } finally {
      setPwSubmitting(false);
    }
  };

  return (
    <SettingsLayout
      title="My Security"
      subtitle="Update your account password and security settings."
    >
      <form onSubmit={changePassword} className="settings-form">

        <section className="settings-card">

          <div className="settings-card-header">
            <h2>Change Password</h2>
          </div>

          <div className="settings-card-body">

            <div className="settings-grid">

              <div className="settings-field">
                <label>Current password</label>
                <input
                  className="settings-input"
                  type="password"
                  value={currentPassword}
                  onChange={(e) => {
                    setCurrentPassword(e.target.value);
                    setPwSaved(false);
                  }}
                  required
                  autoComplete="current-password"
                />
              </div>

              <div className="settings-field">
                <label>New password</label>
                <input
                  className="settings-input"
                  type="password"
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    setPwSaved(false);
                  }}
                  required
                  autoComplete="new-password"
                />
              </div>

              <div className="settings-field">
                <label>Confirm new password</label>
                <input
                  className="settings-input"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    setPwSaved(false);
                  }}
                  required
                  autoComplete="new-password"
                />
              </div>

            </div>

            {pwError && (
              <div
                className="error-text"
                style={{ marginTop: 14 }}
              >
                {pwError}
              </div>
            )}

          </div>

          <div className="settings-actions">

            {pwSaved && (
              <span
                className="badge badge-success"
                style={{
                  marginRight: 'auto',
                  padding: '6px 12px'
                }}
              >
                Password updated successfully.
              </span>
            )}

            <button
              type="submit"
              className="btn btn-primary"
              disabled={pwSubmitting}
            >
              {pwSubmitting ? 'Updating…' : 'Update password'}
            </button>

          </div>

        </section>

      </form>
    </SettingsLayout>
  );
}
