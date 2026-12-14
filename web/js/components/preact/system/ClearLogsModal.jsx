/**
 * ClearLogsModal Component
 * A confirmation dialog for clearing logs
 */

import { useI18n } from '../../../i18n.js';
import { ConfirmDialog } from '../../ui/index.js';

/**
 * ClearLogsModal component
 * @param {Object} props Component props
 * @param {boolean} props.isOpen Whether the modal is open
 * @param {Function} props.onClose Function to close the modal
 * @param {Function} props.onConfirm Function to call when clear is confirmed
 * @returns {JSX.Element} ClearLogsModal component
 */
export function ClearLogsModal({ isOpen, onClose, onConfirm }) {
  const { t } = useI18n();

  if (!isOpen) return null;

  const handleConfirm = () => {
    onConfirm();
    onClose();
  };

  return (
    <ConfirmDialog portal tone="danger" title={t('system.clearLogs')} confirmLabel={t('system.clearLogs')}
      cancelLabel={t('common.cancel')} onConfirm={handleConfirm} onClose={onClose}>
      <p class="font-medium text-foreground">{t('system.actionCannotBeUndone')}</p>
      <p>{t('system.clearLogsConfirmation')}</p>
    </ConfirmDialog>
  );
}
