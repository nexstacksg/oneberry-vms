/**
 * RestartModal Component
 * A styled modal for confirming and showing restart progress
 */

import { useState, useEffect } from 'preact/hooks';
import { useI18n } from '../../../i18n.js';
import { Button, ConfirmDialog, Dialog, DialogBody, Spinner } from '../../ui/index.js';

/**
 * RestartModal component
 * @param {Object} props Component props
 * @param {boolean} props.isOpen Whether the modal is open
 * @param {Function} props.onClose Function to close the modal
 * @param {Function} props.onConfirm Function to call when restart is confirmed
 * @param {boolean} props.isRestarting Whether the system is currently restarting
 * @returns {JSX.Element} RestartModal component
 */
export function RestartModal({ isOpen, onClose, onConfirm, isRestarting }) {
  const [reconnectAttempts, setReconnectAttempts] = useState(0);
  const [reconnectStatus, setReconnectStatus] = useState('');
  const [serverDown, setServerDown] = useState(false);
  const maxReconnectAttempts = 60; // Try for up to 2 minutes (2s intervals)
  const { t } = useI18n();

  // Handle reconnection attempts after restart
  useEffect(() => {
    if (!isRestarting) {
      setReconnectAttempts(0);
      setReconnectStatus('');
      setServerDown(false);
      return;
    }

    setReconnectStatus(t('system.initiatingRestart'));

    // First, detect when the server goes down
    const detectShutdown = setInterval(async () => {
      try {
        const response = await fetch('/api/system/status', {
          method: 'GET',
          cache: 'no-store',
          signal: AbortSignal.timeout(1000)
        });

        if (!response.ok) {
          // Server is shutting down
          setServerDown(true);
          setReconnectStatus(t('system.serverShuttingDown'));
          clearInterval(detectShutdown);
        }
      } catch (error) {
        // Server is down or unreachable
        setServerDown(true);
        setReconnectStatus(t('system.serverShuttingDown'));
        clearInterval(detectShutdown);
      }
    }, 500); // Check every 500ms for shutdown

    // Start checking for server to come back online
    const checkInterval = setInterval(async () => {
      // Only start counting attempts after server is confirmed down
      if (serverDown) {
        setReconnectAttempts(prev => {
          const newAttempts = prev + 1;
          if (newAttempts >= maxReconnectAttempts) {
            setReconnectStatus(t('system.serverTakingLonger'));
            clearInterval(checkInterval);
            return newAttempts;
          }
          return newAttempts;
        });
      }

      try {
        const response = await fetch('/api/system/status', {
          method: 'GET',
          cache: 'no-store',
          signal: AbortSignal.timeout(2000)
        });

        if (response.ok) {
          setReconnectStatus(t('system.serverBackOnline'));
          clearInterval(detectShutdown);
          clearInterval(checkInterval);
          setTimeout(() => {
            window.location.reload();
          }, 1000);
        } else if (serverDown) {
          // Server is down, waiting for it to come back
          setReconnectStatus(t('system.waitingForServerRestart', { seconds: reconnectAttempts }));
        }
      } catch (error) {
        if (serverDown) {
          // Server is down, waiting for it to come back
          setReconnectStatus(t('system.waitingForServerRestart', { seconds: reconnectAttempts * 2 }));
        }
      }
    }, 2000); // Check every 2 seconds

    return () => {
      clearInterval(detectShutdown);
      clearInterval(checkInterval);
    };
  }, [isRestarting, reconnectAttempts, serverDown, t]);

  if (!isOpen) return null;

  if (!isRestarting) {
    return (
      <ConfirmDialog portal tone="warning" icon="refresh" title={t('system.restartLightNvr')}
        confirmLabel={t('system.restart')} cancelLabel={t('common.cancel')} onConfirm={onConfirm} onClose={onClose}>
        <p class="font-medium text-foreground">{t('system.restartServiceDescription')}</p>
        <p>{t('system.restartConfirmation')}</p>
      </ConfirmDialog>
    );
  }

  // Restarting: cannot be closed until the server is back (the page reloads)
  return (
    <Dialog portal size="md" header={false} aria-label={t('system.restartingLightNvr')}>
      <DialogBody class="flex flex-col items-center py-8 text-center">
        <Spinner size="lg" class="mb-6 text-primary" />
        <h3 class="text-lg font-semibold mb-2">{t('system.restartingLightNvr')}</h3>
        <p class="text-sm text-muted-foreground mb-2" role="status">
          {reconnectStatus || t('system.initiatingRestart')}
        </p>
        {!serverDown && (
          <p class="text-xs text-muted-foreground/70">{t('system.restartMayTakeOneToTwoMinutes')}</p>
        )}
        {reconnectAttempts >= maxReconnectAttempts && (
          <Button variant="primary" class="mt-6" onClick={() => window.location.reload()}>
            {t('system.refreshPage')}
          </Button>
        )}
      </DialogBody>
    </Dialog>
  );
}
