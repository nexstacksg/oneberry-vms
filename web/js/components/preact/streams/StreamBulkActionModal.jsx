/**
 * LightNVR Web Interface Stream Bulk Action Modal Component
 * Confirmation modal for bulk disable / bulk delete of streams.
 */

import { useI18n } from '../../../i18n.js';
import { ConfirmDialog } from '../../ui/index.js';

/**
 * StreamBulkActionModal component
 * @param {Object}   props
 * @param {'enable'|'disable'|'delete'} props.action  Which bulk action is being confirmed
 * @param {string[]} props.streamNames                 Names of the streams being acted on
 * @param {Function} props.onClose                    Called when the user cancels
 * @param {Function} props.onConfirm                  Called when the user confirms
 * @param {boolean}  props.isWorking                  Whether the operation is in progress
 */
export function StreamBulkActionModal({ action, streamNames, onClose, onConfirm, isWorking }) {
  const { t } = useI18n();
  const count = streamNames.length;
  const isDelete = action === 'delete';
  const isEnable = action === 'enable';

  // Show up to 5 names inline; collapse the rest into "+ N more"
  const MAX_LISTED = 5;
  const listedNames  = streamNames.slice(0, MAX_LISTED);
  const hiddenCount  = count - listedNames.length;

  const title = isWorking
    ? (isDelete ? t('streams.deletingStreams') : isEnable ? t('streams.enablingStreams') : t('streams.disablingStreams'))
    : (isDelete ? t('streams.confirmPermanentDeletion') : isEnable ? t('streams.confirmEnable') : t('streams.confirmDisable'));

  return (
    <ConfirmDialog
      title={title}
      tone={isDelete ? 'danger' : isEnable ? 'success' : 'warning'}
      busy={isWorking}
      confirmLabel={isDelete ? t('streams.deletePermanently') : isEnable ? t('streams.enableSelected') : t('streams.disableSelected')}
      cancelLabel={t('common.cancel')}
      onConfirm={onConfirm}
      onClose={onClose}
    >
      {isWorking ? (
        <>
          <p>{isDelete ? t('streams.permanentlyDeletingStreams') : isEnable ? t('streams.enablingStreamsProgress') : t('streams.disablingStreamsProgress')}</p>
          <p>{t('streams.thisMayTakeAFewSeconds')}</p>
        </>
      ) : (
        <>
          <p class="font-medium text-foreground">
            {isDelete
              ? t('streams.confirmDeleteCount', { count })
              : isEnable
                ? t('streams.confirmEnableCount', { count })
                : t('streams.confirmDisableCount', { count })}
          </p>
          <p>
            {isDelete
              ? t('streams.bulkDeleteExplanation')
              : isEnable
                ? t('streams.bulkEnableExplanation')
                : t('streams.bulkDisableExplanation')}
          </p>
          <ul class="space-y-1 bg-muted/30 rounded-lg px-4 py-3 max-h-36 overflow-y-auto">
            {listedNames.map(name => (
              <li key={name} class="truncate">• {name}</li>
            ))}
            {hiddenCount > 0 && (
              <li class="text-muted-foreground/70 italic">{t('streams.plusMoreCount', { count: hiddenCount })}</li>
            )}
          </ul>
        </>
      )}
    </ConfirmDialog>
  );
}
