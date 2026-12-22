import { useState } from 'preact/hooks';
import { fetchJSON, useMutation, useQueryClient } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { showStatusMessage } from '../../ToastContainer.jsx';

export function useStreamMutations({ canCreateStreams, cameraFolders, closeDeleteModal }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  // Camera waiting on the user's answer in the disable confirmation dialog
  const [streamToDisable, setStreamToDisable] = useState(null);

  const saveCameraDisplayAspect = async (cameraName, aspectRatio) => {
    try {
      const saved = await fetchJSON(`/api/camera-display/${encodeURIComponent(cameraName)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aspectRatio }),
        timeout: 10000,
        retries: 0
      });
      queryClient.setQueryData(['camera-display'], saved);
    } catch (error) {
      showStatusMessage(`Camera saved, but its aspect ratio could not be saved: ${error.message}`, 'error', 8000);
    }
  };

  // Put a newly created camera into the folder chosen in the Add Camera form
  const addCameraToFolder = async (cameraName, folderId) => {
    const folders = queryClient.getQueryData(['camera-folders'])?.folders || cameraFolders;
    if (!cameraName || !folders.some(folder => folder.id === folderId)) {
      return;
    }
    const nextFolders = folders.map(folder => ({
      ...folder,
      cameras: folder.id === folderId
        ? [...(folder.cameras || []).filter(name => name !== cameraName), cameraName]
        : (folder.cameras || []).filter(name => name !== cameraName),
    }));
    try {
      const saved = await fetchJSON('/api/camera-folders', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folders: nextFolders }),
        timeout: 10000,
        retries: 1,
        retryDelay: 1000
      });
      queryClient.setQueryData(['camera-folders'], saved);
    } catch (error) {
      showStatusMessage(`Camera added, but it could not be put in the folder: ${error.message}`, 'warning', 8000);
    }
  };

  // Cameras created in the Add Camera dialog: put them in the chosen folder
  // and refresh the list
  const handleCamerasAdded = async (names, folderId) => {
    if (folderId) {
      for (const name of names) {
        await addCameraToFolder(name, folderId);
      }
    }
    await queryClient.invalidateQueries({ queryKey: ['streams'] });
    showStatusMessage(names.length === 1 ? `Added ${names[0]}` : `Added ${names.length} cameras`, 'success', 4000);
  };

  // Unified mutation that internally decides between create and update
  const saveStreamMutation = useMutation({
    mutationFn: async ({ streamData, isEditing }) => {
      const { originalName, ...payload } = streamData;

      if (isEditing) {
        // A changed name is a rename: do it first, everywhere, then save the
        // remaining settings under the new name
        if (originalName && originalName !== payload.name) {
          await fetchJSON(`/api/streams/${encodeURIComponent(originalName)}/rename`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: payload.name }),
            timeout: 30000,
            retries: 0
          });
          // Live View keeps showing the camera under its new name
          window.dispatchEvent(new CustomEvent('oneberry:camera-renamed', {
            detail: { from: originalName, to: payload.name }
          }));
        }
        // Update existing stream via PUT
        const url = `/api/streams/${encodeURIComponent(payload.name)}`;
        // `name` is used as the stream identifier in the URL path and must not be included in the request body
        const { name, ...rest } = payload;
        return await fetchJSON(url, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(rest),
          timeout: 15000,
          retries: 1,
          retryDelay: 1000
        });
      }
      if (!canCreateStreams) {
        throw new Error(t('streams.createStreamForbidden'));
      }
      // Create new stream via POST
      return await fetchJSON('/api/streams', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload),
        timeout: 45000,
        retries: 1,
        retryDelay: 1000
      });
    },
    onSuccess: (data, { streamData, isEditing, folderId, aspectRatio }) => {
      if (isEditing) {
        showStatusMessage(
          t('streams.streamUpdatedSuccessfully', { name: streamData.name }),
          'success',
          3000
        );
      } else {
        showStatusMessage(t('streams.streamAddedSuccessfully'));
        if (data?.warning_message) {
          showStatusMessage(data.warning_message, 'warning', 9000);
        }
        if (folderId) {
          addCameraToFolder(streamData.name, folderId);
        }
      }
      if (streamData.name && aspectRatio !== undefined) {
        saveCameraDisplayAspect(streamData.name, aspectRatio);
      }
      // Invalidate and refetch streams data (and what refers to cameras by name)
      queryClient.invalidateQueries({ queryKey: ['streams'] });
      if (isEditing && streamData.originalName && streamData.originalName !== streamData.name) {
        queryClient.invalidateQueries({ queryKey: ['camera-folders'] });
        queryClient.invalidateQueries({ queryKey: ['live-layouts'] });
      }
    },
    onError: (error, { isEditing }) => {
      if (!isEditing) {
        showStatusMessage(
          t('streams.errorAddingStream', { message: error.message }),
          'error',
          5000
        );
      } else {
        showStatusMessage(
          t('streams.errorUpdatingStream', { message: error.message }),
          'error',
          5000
        );
      }
    }
  });

  // Mutation for deleting stream
  const deleteStreamMutation = useMutation({
    mutationFn: async (params) => {
      const { streamId } = params;
      const url = `/api/streams/${encodeURIComponent(streamId)}?permanent=true`;
      return await fetchJSON(url, {
        method: 'DELETE',
        timeout: 15000,
        retries: 1,
        retryDelay: 1000
      });
    },
    onSuccess: () => {
      showStatusMessage(t('streams.streamSuccessfullyDeleted'));
      // Invalidate and refetch streams data
      queryClient.invalidateQueries({ queryKey: ['streams'] })
        .then(() => {
          // Close the modal after the query invalidation is complete
          closeDeleteModal();
        });
    },
    onError: (error) => {
      showStatusMessage(t('streams.errorDeletingStream', { message: error.message }), 'error', 5000);
      closeDeleteModal();
    }
  });

  const disableStreamMutation = useMutation({
    mutationFn: async (params) => {
      const { streamId } = params;
      const url = `/api/streams/${encodeURIComponent(streamId)}`;
      return await fetchJSON(url, {
        method: 'DELETE',
        timeout: 15000,
        retries: 1,
        retryDelay: 1000
      });
    },
    onSuccess: () => {
      setStreamToDisable(null);
      showStatusMessage(t('streams.streamSuccessfullyDisabled'));
      // Invalidate and refetch streams data
      queryClient.invalidateQueries({ queryKey: ['streams'] })
        .then(() => {
          // Close the modal after the query invalidation is complete
          closeDeleteModal();
        });
    },
    onError: (error) => {
      setStreamToDisable(null);
      showStatusMessage(t('streams.errorDisablingStream', { message: error.message }), 'error', 5000);
      closeDeleteModal();
    }
  });

  const enableStreamMutation = useMutation({
    mutationFn: async (streamId) => {
      return await fetchJSON(`/api/streams/${encodeURIComponent(streamId)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enable_disabled: true, enabled: true }),
        timeout: 15000,
        retries: 1,
        retryDelay: 1000
      });
    },
    onSuccess: () => {
      showStatusMessage(t('streams.streamSuccessfullyEnabled'));
      queryClient.invalidateQueries({ queryKey: ['streams'] });
    },
    onError: (error) => {
      showStatusMessage(t('streams.errorEnablingStream', { message: error.message }), 'error', 5000);
    }
  });

  const handleToggleStreamEnabled = (stream) => {
    if (stream.enabled) {
      setStreamToDisable(stream.name);
    } else if (!enableStreamMutation.isLoading) {
      enableStreamMutation.mutate(stream.name);
    }
  };

  const confirmDisableStream = () => {
    if (streamToDisable) {
      disableStreamMutation.mutate({ streamId: streamToDisable });
    }
  };

  const cancelDisableStream = () => {
    if (!disableStreamMutation.isLoading) {
      setStreamToDisable(null);
    }
  };

  // Disable stream (soft delete)
  const disableStream = (streamId) => {
    disableStreamMutation.mutate({
      streamId,
    });
  };

  // Delete stream (permanent)
  const deleteStream = (streamId) => {
    deleteStreamMutation.mutate({
      streamId,
    });
  };

  return {
    saveStream: saveStreamMutation.mutate,
    handleCamerasAdded,
    handleToggleStreamEnabled,
    disableStream,
    deleteStream,
    streamToDisable,
    confirmDisableStream,
    cancelDisableStream,
    isSaving: saveStreamMutation.isLoading,
    enablingStream: enableStreamMutation.isLoading ? enableStreamMutation.variables : null,
    isDeleting: deleteStreamMutation.isLoading,
    isDisabling: disableStreamMutation.isLoading
  };
}
