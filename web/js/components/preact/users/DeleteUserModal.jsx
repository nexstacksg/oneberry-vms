import { useI18n } from '../../../i18n.js';
import { ConfirmDialog } from '../../ui/index.js';

/**
 * Delete User Modal Component
 * @param {Object} props - Component props
 * @param {Object} props.currentUser - Current user being deleted
 * @param {Function} props.handleDeleteUser - Function to handle user deletion
 * @param {Function} props.onClose - Function to close the modal
 * @returns {JSX.Element} Delete user modal
 */
export function DeleteUserModal({ currentUser, handleDeleteUser, onClose }) {
  const { t } = useI18n();

  return (
    <ConfirmDialog tone="danger" title={t('users.deleteUser')} confirmLabel={t('users.deleteUser')}
      cancelLabel={t('common.cancel')} onConfirm={() => handleDeleteUser()} onClose={onClose}>
      <p>{t('users.deleteUserConfirmation', { username: currentUser.username })}</p>
    </ConfirmDialog>
  );
}
