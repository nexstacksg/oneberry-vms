/**
 * The add, edit, clone, delete and bulk camera dialogs, for any page that shows
 * cameras: the Cameras page, and Live View (through CameraDialogs).
 */

import { useState } from 'preact/hooks';
import { showStatusMessage } from '../ToastContainer.jsx';
import { StreamDeleteModal } from './StreamDeleteModal.jsx';
import { StreamConfigModal } from './config/StreamConfigModal.jsx';
import { AddCameraDialog } from './add/AddCameraDialog.jsx';
import { useQuery } from '../../../query-client.js';
import { useStreamForm } from './config/useStreamForm.js';
import { useBulkCameraActions } from './hooks/useBulkCameraActions.jsx';
import { useStreamMutations } from './hooks/useStreamMutations.js';
import { useI18n } from '../../../i18n.js';

const queryOptions = { timeout: 10000, retries: 1, retryDelay: 1000 };

export function useCameraDialogs({ streams, canCreateStreams, hideCredentials }) {
  const { t } = useI18n();
  // Add Camera dialog: null = closed, else {view, host, folderId} to open it with
  const [addCameraRequest, setAddCameraRequest] = useState(null);
  const [streamToDelete, setStreamToDelete] = useState(null);

  const { data: locationCatalog = { buildings: [] } } = useQuery(['locations'], '/api/locations', queryOptions);
  const { data: detectionModelsData } = useQuery(['detectionModels'], '/api/detection/models', { ...queryOptions, timeout: 5000 });
  // Same cache key as the sidebar, so both stay in sync
  const { data: cameraFoldersData } = useQuery(['camera-folders'], '/api/camera-folders', queryOptions);
  const cameraFolders = Array.isArray(cameraFoldersData?.folders) ? cameraFoldersData.folders : [];
  // Per-camera display settings (forced picture shape), shared with Live View
  const { data: cameraDisplayData } = useQuery(['camera-display'], '/api/camera-display', queryOptions);

  const closeDeleteModal = () => setStreamToDelete(null);
  const mutations = useStreamMutations({ canCreateStreams, cameraFolders, closeDeleteModal });
  const { modalVisible, modalProps, openEditStreamModal, openCloneStreamModal } =
    useStreamForm({ canCreateStreams, cameraDisplayData, saveStream: mutations.saveStream });

  const { bulkDialog, isBulkWorking, openBulkAction } = useBulkCameraActions(streams);

  const openAddCameraDialog = ({ view = 'discover', host = '', folderId = '' } = {}) => {
    if (!canCreateStreams) {
      showStatusMessage(t('streams.createStreamForbidden'), 'error', 5000);
      return;
    }
    setAddCameraRequest({ view, host, folderId });
  };

  const dialogs = (
    <>
      {streamToDelete && (
        <StreamDeleteModal
          streamId={streamToDelete.name}
          streamName={streamToDelete.name}
          onClose={closeDeleteModal}
          onDisable={mutations.disableStream}
          onDelete={mutations.deleteStream}
          isDeleting={mutations.isDeleting}
          isDisabling={mutations.isDisabling}
        />
      )}
      {modalVisible && (
        <StreamConfigModal
          {...modalProps}
          isSaving={mutations.isSaving}
          detectionModels={detectionModelsData?.models || []}
          cameraFolders={cameraFolders}
          hideCredentials={hideCredentials}
          streams={streams}
          locationCatalog={locationCatalog}
        />
      )}
      <AddCameraDialog
        isOpen={addCameraRequest !== null}
        initialView={addCameraRequest?.view}
        initialHost={addCameraRequest?.host}
        initialFolderId={addCameraRequest?.folderId}
        onClose={() => setAddCameraRequest(null)}
        existingNames={streams.map((stream) => stream.name)}
        folders={cameraFolders}
        onCamerasAdded={mutations.handleCamerasAdded}
        onEditCamera={(name) => { setAddCameraRequest(null); openEditStreamModal(name); }}
      />
      {bulkDialog}
    </>
  );

  return {
    dialogs,
    mutations,
    openAddCameraDialog,
    openEditStreamModal,
    openCloneStreamModal,
    openDeleteModal: setStreamToDelete,
    openBulkAction,
    isBulkWorking,
  };
}
