/**
 * Camera dialogs for Live View, so a camera can be added, edited or deleted
 * without leaving it.
 */

import { useEffect } from 'preact/hooks';
import { useSessionRole } from '../../../hooks/use-session-role.js';
import { showStatusMessage } from '../ToastContainer.jsx';
import { useCameraDialogs } from './useCameraDialogs.jsx';

/**
 * @param {Object} props
 * @param {Object} props.request { action: 'add'|'edit'|'delete', cameraName, view, host, folderId }, or
 *   { action: 'recording'|'delete', cameraNames } for several cameras; a new object opens the dialog
 * @param {Object[]} props.streams all cameras
 */
export function CameraDialogs({ request, streams }) {
  const { userRole, roleLoading, isDemoMode } = useSessionRole();
  const { dialogs, openAddCameraDialog, openEditStreamModal, openDeleteModal, openBulkAction } = useCameraDialogs({
    streams,
    canCreateStreams: roleLoading || userRole === 'admin',
    hideCredentials: isDemoMode || userRole === 'viewer',
  });

  useEffect(() => {
    if (!request || roleLoading) return;
    if (request.action === 'add') {
      openAddCameraDialog(request);
    } else if (userRole !== 'admin' && userRole !== 'user') {
      showStatusMessage('You do not have permission to edit or delete cameras.', 'error', 5000);
    } else if (request.cameraNames) {
      openBulkAction(request.action, request.cameraNames);
    } else if (request.action === 'edit') {
      openEditStreamModal(request.cameraName);
    } else {
      openDeleteModal({ name: request.cameraName });
    }
  }, [request, roleLoading]);

  return dialogs;
}
