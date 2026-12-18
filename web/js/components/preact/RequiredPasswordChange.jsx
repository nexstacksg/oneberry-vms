/**
 * Shown instead of the app while the signed-in user must replace the default
 * password. The server rejects every other API call until this succeeds.
 */

import { useEffect, useState } from 'preact/hooks';

import { useI18n } from '../../i18n.js';
import { clearAuthState } from '../../utils/auth-utils.js';
import { validateForcedPasswordChange } from './forcedPasswordChange.js';

export function RequiredPasswordChange({ session }) {
  const { t } = useI18n();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    document.title = `${t('passwordChangeRequired.title')} - Oneberry`;
  }, [t]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const validationError = validateForcedPasswordChange(currentPassword, newPassword, confirmation);
    if (validationError) {
      setError(t(`passwordChangeRequired.error.${validationError}`));
      return;
    }

    setSaving(true);
    setError('');
    try {
      const response = await fetch(`/api/auth/users/${session.id}/password`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ old_password: currentPassword, new_password: newPassword }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || t('passwordChangeRequired.error.generic'));
      }
      // The server revokes the session on a password change: sign in again.
      clearAuthState();
      window.location.assign('/login.html?password_changed=true');
    } catch (requestError) {
      setError(requestError.message || t('passwordChangeRequired.error.generic'));
      setSaving(false);
    }
  };

  return (
    <section id="password-change-page" className="page flex items-center justify-center">
      <div className="ui-dialog login-container w-full max-w-md p-6">
        <div className="text-center mb-8">
          <h1 className="text-2xl font-bold">{t('passwordChangeRequired.title')}</h1>
          <p className="text-muted-foreground mt-2">{t('passwordChangeRequired.description')}</p>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-lg badge-danger" role="alert">
            {error}
          </div>
        )}

        <form className="space-y-6" onSubmit={handleSubmit}>
          <div className="form-group">
            <label htmlFor="required-current-password" className="block text-sm font-medium mb-1">
              {t('passwordChangeRequired.currentPassword')}
            </label>
            <input
              id="required-current-password"
              type="password"
              className="input w-full"
              autoComplete="current-password"
              value={currentPassword}
              onInput={(event) => setCurrentPassword(event.currentTarget.value)}
              disabled={saving}
              autoFocus
            />
          </div>
          <div className="form-group">
            <label htmlFor="required-new-password" className="block text-sm font-medium mb-1">
              {t('passwordChangeRequired.newPassword')}
            </label>
            <input
              id="required-new-password"
              type="password"
              className="input w-full"
              autoComplete="new-password"
              minLength="8"
              value={newPassword}
              onInput={(event) => setNewPassword(event.currentTarget.value)}
              disabled={saving}
            />
            <span className="hint text-sm text-muted-foreground block mt-1">
              {t('passwordChangeRequired.passwordHelp')}
            </span>
          </div>
          <div className="form-group">
            <label htmlFor="required-confirm-password" className="block text-sm font-medium mb-1">
              {t('passwordChangeRequired.confirmPassword')}
            </label>
            <input
              id="required-confirm-password"
              type="password"
              className="input w-full"
              autoComplete="new-password"
              value={confirmation}
              onInput={(event) => setConfirmation(event.currentTarget.value)}
              disabled={saving}
            />
          </div>
          <div className="form-group">
            <button type="submit" className="btn btn-primary w-full" disabled={saving}>
              {saving ? t('passwordChangeRequired.saving') : t('passwordChangeRequired.submit')}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
