/**
 * TOTP MFA Setup Modal Component
 */

import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import QRCode from 'qrcode';
import { useI18n } from '../../../i18n.js';
import { Banner, Button, Dialog, DialogBody, DialogFooter, Field, Input, Spinner } from '../../ui/index.js';

/**
 * TOTP Setup Modal Component
 * @param {Object} props - Component props
 * @param {Object} props.user - User to configure TOTP for
 * @param {Function} props.onClose - Function to close the modal
 * @param {Function} props.onSuccess - Function called after TOTP is enabled/disabled
 * @param {Function} props.getAuthHeaders - Function to get auth headers
 * @returns {JSX.Element} TOTP setup modal
 */
export function TotpSetupModal({ user, onClose, onSuccess, getAuthHeaders }) {
  const [step, setStep] = useState('loading'); // 'loading', 'status', 'setup', 'verify', 'enabled'
  const [otpauthUri, setOtpauthUri] = useState('');
  const [secret, setSecret] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [error, setError] = useState('');
  const [totpEnabled, setTotpEnabled] = useState(false);
  const canvasRef = useRef(null);
  const { t } = useI18n();

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch(`/api/auth/users/${user.id}/totp/status`, {
        headers: getAuthHeaders()
      });
      if (res.ok) {
        const data = await res.json();
        setTotpEnabled(data.totp_enabled);
        setStep('status');
      } else {
        // TOTP columns may not exist yet
        setTotpEnabled(false);
        setStep('status');
      }
    } catch (err) {
      console.error('Error fetching TOTP status:', err);
      setStep('status');
    }
  }, [user.id, getAuthHeaders]);

  // Fetch current TOTP status on mount or when dependencies change
  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  // Render QR code when otpauthUri changes
  useEffect(() => {
    if (otpauthUri && canvasRef.current) {
      QRCode.toCanvas(canvasRef.current, otpauthUri, {
        width: 256,
        margin: 2,
        color: { dark: '#000000', light: '#ffffff' }
      }).catch(err => console.error('QR Code error:', err));
    }
  }, [otpauthUri, step]);

  const handleSetup = async () => {
    setError('');
    try {
      const res = await fetch(`/api/auth/users/${user.id}/totp/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() }
      });
      if (res.ok) {
        const data = await res.json();
        setOtpauthUri(data.otpauth_uri);
        setSecret(data.secret);
        setStep('setup');
      } else {
        const data = await res.json();
        setError(data.error || t('users.mfaSetupFailed'));
      }
    } catch (err) {
      setError(t('users.networkErrorDuringMfaSetup'));
    }
  };

  const handleVerify = async (e) => {
    e.preventDefault();
    setError('');
    if (verifyCode.length !== 6) {
      setError(t('users.enterSixDigitCode'));
      return;
    }
    try {
      const res = await fetch(`/api/auth/users/${user.id}/totp/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() },
        body: JSON.stringify({ code: verifyCode })
      });
      if (res.ok) {
        setStep('enabled');
        if (onSuccess) onSuccess();
      } else {
        const data = await res.json();
        setError(data.error || t('users.invalidVerificationCode'));
        setVerifyCode('');
      }
    } catch (err) {
      setError(t('users.networkErrorDuringVerification'));
    }
  };

  const handleDisable = async () => {
    setError('');
    try {
      const res = await fetch(`/api/auth/users/${user.id}/totp/disable`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeaders() }
      });
      if (res.ok) {
        setTotpEnabled(false);
        setStep('status');
        if (onSuccess) onSuccess();
      } else {
        const data = await res.json();
        setError(data.error || t('users.disableMfaFailed'));
      }
    } catch (err) {
      setError(t('users.networkErrorDuringDisableMfa'));
    }
  };

  return (
    <Dialog size="md" title={t('users.mfaSetupNamed', { username: user.username })} onClose={onClose}
      dismissOnBackdrop={step !== 'setup'}>
      <DialogBody className="space-y-4">
        {error && <Banner tone="danger">{error}</Banner>}

        {step === 'loading' && (
          <div className="flex justify-center py-4"><Spinner label={t('common.loading')} /></div>
        )}

        {step === 'status' && !totpEnabled && (
          <>
            <p className="text-sm text-muted-foreground">{t('users.mfaDescription')}</p>
            <Button variant="primary" class="w-full" onClick={handleSetup}>
              {t('users.setupTwoFactorAuthentication')}
            </Button>
          </>
        )}

        {step === 'status' && totpEnabled && (
          <>
            <Banner tone="success">{t('users.twoFactorEnabled')}</Banner>
            <Button variant="danger" class="w-full" onClick={handleDisable}>
              {t('users.disableTwoFactorAuthentication')}
            </Button>
          </>
        )}

        {step === 'setup' && (
          <>
            <p className="text-sm">{t('users.scanQrCode')}</p>
            <div className="ui-card flex justify-center p-2">
              <canvas ref={canvasRef}></canvas>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-1">{t('users.enterKeyManually')}</p>
              <code className="block p-2 bg-muted text-foreground rounded text-sm font-mono break-all select-all">
                {secret}
              </code>
            </div>
            <form onSubmit={handleVerify} className="space-y-3">
              <Field label={t('users.enterVerificationCode')} htmlFor="totp-verify-code">
                <Input id="totp-verify-code" type="text" inputMode="numeric" autoComplete="one-time-code"
                  class="text-center text-xl tracking-widest" placeholder="000000" value={verifyCode}
                  onChange={(e) => setVerifyCode(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                  maxLength="6" autoFocus required />
              </Field>
              <Button type="submit" variant="primary" class="w-full" disabled={verifyCode.length !== 6}>
                {t('users.verifyAndEnable')}
              </Button>
            </form>
          </>
        )}

        {step === 'enabled' && (
          <>
            <Banner tone="success">{t('users.twoFactorEnabledSuccess')}</Banner>
            <p className="text-sm text-muted-foreground">{t('users.mfaNowRequired')}</p>
          </>
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{step === 'enabled' ? t('common.done') : t('common.close')}</Button>
      </DialogFooter>
    </Dialog>
  );
}
