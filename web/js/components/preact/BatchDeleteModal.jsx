/**
 * LightNVR Web Interface Batch Delete Modal Component
 * Preact component for displaying progress of batch delete operations
 */

import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { showStatusMessage } from './ToastContainer.jsx';
import { useQueryClient } from '../../query-client.js';
import { Banner, Button, ConfirmDialog, Dialog, DialogBody, DialogFooter, ProgressBar } from '../ui/index.js';

/**
 * BatchDeleteModal component
 *
 * Two-phase modal:
 *  1. Confirmation — shows warning and Proceed / Cancel buttons
 *  2. Progress    — shows progress bar with no cancel (operation cannot be stopped)
 *
 * @returns {JSX.Element} BatchDeleteModal component
 */
export function BatchDeleteModal() {
  const queryClient = useQueryClient();

  // Modal phase: 'hidden' | 'confirm' | 'progress'
  const [phase, setPhase] = useState('hidden');

  // Pending delete params (stored during confirm phase, used when user clicks Proceed)
  const pendingParamsRef = useRef(null);
  const pendingResolveRef = useRef(null);
  const pendingRejectRef = useRef(null);

  // Progress state
  const [progress, setProgress] = useState({
    current: 0,
    total: 0,
    succeeded: 0,
    failed: 0,
    status: 'Preparing to delete recordings...',
    complete: false,
    error: false
  });

  // Poll timer ref
  const pollTimerRef = useRef(null);
  const isRunningRef = useRef(false);

  /** Derive a human-readable description for the confirm dialog */
  const getConfirmDescription = () => {
    const params = pendingParamsRef.current;
    if (!params) return '';
    if (params.ids) return `${params.ids.length} selected recording${params.ids.length !== 1 ? 's' : ''}`;
    if (params.totalCount) return `${params.totalCount} filtered recording${params.totalCount !== 1 ? 's' : ''}`;
    return 'all matching recordings';
  };

  /**
   * Close/reset the modal (only allowed when not running, or when complete)
   */
  const closeModal = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPhase('hidden');
    pendingParamsRef.current = null;
    pendingResolveRef.current = null;
    pendingRejectRef.current = null;
  }, []);

  /**
   * Cancel during the confirmation phase (before delete starts)
   */
  const cancelConfirm = useCallback(() => {
    closeModal();
    showStatusMessage('Batch delete cancelled', 'info', 3000);
  }, [closeModal]);

  /**
   * Open the modal in confirmation phase. The actual HTTP request is only
   * fired when the user clicks "Proceed".
   *
   * @param {Object} params - Delete parameters (ids or filter)
   * @returns {Promise<Object>} Resolves when the operation completes
   */
  const batchDeleteRecordingsByHttpRequest = useCallback((params) => {
    console.log('Batch delete requested with params:', params);

    return new Promise((resolve, reject) => {
      pendingParamsRef.current = params;
      pendingResolveRef.current = resolve;
      pendingRejectRef.current = reject;
      setPhase('confirm');
    });
  }, []);

  /**
   * User confirmed — start the actual delete operation.
   */
  const proceedWithDelete = useCallback(() => {
    const params = pendingParamsRef.current;
    const resolve = pendingResolveRef.current;
    const reject = pendingRejectRef.current;
    if (!params) return;

    // Switch to progress phase
    setProgress({
      current: 0,
      total: 0,
      succeeded: 0,
      failed: 0,
      status: 'Preparing to delete recordings...',
      complete: false,
      error: false
    });
    setPhase('progress');
    isRunningRef.current = true;

    // Calculate total count for progress bar
    let totalCount = 0;
    if (params.ids) {
      totalCount = params.ids.length;
    } else if (params.filter && params.totalCount) {
      totalCount = params.totalCount;
    }

    setProgress(prev => ({
      ...prev,
      total: totalCount,
      status: 'Starting batch delete operation...'
    }));

    // Send HTTP request to start the batch delete job
    fetch('/api/recordings/batch-delete', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(params)
      })
      .then(response => {
        if (!response.ok) {
          throw new Error(`HTTP error ${response.status}: ${response.statusText}`);
        }
        return response.json();
      })
      .then(result => {
        console.log('Batch delete job started:', result);

        if (!result.job_id) {
          throw new Error('No job_id received from server');
        }

        const jobId = result.job_id;

        // Start polling for progress
        const pollInterval = 500; // Poll every 500ms

        const pollProgress = () => {
          // Check if we've been cancelled
          if (!isRunningRef.current) {
            if (pollTimerRef.current) {
              clearInterval(pollTimerRef.current);
              pollTimerRef.current = null;
            }
            return;
          }

          fetch(`/api/recordings/batch-delete/progress/${jobId}`)
            .then(response => {
              if (!response.ok) {
                throw new Error(`HTTP error ${response.status}: ${response.statusText}`);
              }
              return response.json();
            })
            .then(progressData => {
              console.log('Progress update:', progressData);

              // Update progress UI
              setProgress(prev => ({
                ...prev,
                current: progressData.current || 0,
                total: progressData.total || totalCount,
                succeeded: progressData.succeeded || 0,
                failed: progressData.failed || 0,
                status: progressData.status_message || 'Processing...',
                complete: progressData.complete || false
              }));

              // Check if complete
              if (progressData.complete) {
                // Stop polling
                if (pollTimerRef.current) {
                  clearInterval(pollTimerRef.current);
                  pollTimerRef.current = null;
                }

                isRunningRef.current = false;

                // Show status message
                const succeeded = progressData.succeeded || 0;
                const failed = progressData.failed || 0;
                const message = failed === 0
                  ? `Successfully deleted ${succeeded} recordings`
                  : `Deleted ${succeeded} recordings with ${failed} failures`;

                showStatusMessage(message, failed === 0 ? 'success' : 'warning', 5000);

                // Invalidate the recordings query cache so the list re-fetches immediately
                queryClient.invalidateQueries({ queryKey: ['recordings'] });

                resolve(progressData);
              }
            })
            .catch(error => {
              console.error('Progress polling error:', error);

              // Stop polling
              if (pollTimerRef.current) {
                clearInterval(pollTimerRef.current);
                pollTimerRef.current = null;
              }

              isRunningRef.current = false;

              // Update progress UI to show error
              setProgress({
                current: 0,
                total: 0,
                succeeded: 0,
                failed: 0,
                status: `Error: ${error.message || 'Unknown error'}`,
                complete: true,
                error: true
              });

              // Show error message
              showStatusMessage(`Error: ${error.message || 'Unknown error'}`, 'error', 5000);

              reject(error);
            });
        };

        // Start polling immediately and then at intervals
        pollProgress();
        pollTimerRef.current = setInterval(pollProgress, pollInterval);
      })
      .catch(error => {
        console.error('Batch delete start error:', error);

        isRunningRef.current = false;

        // Update progress UI to show error
        setProgress({
          current: 0,
          total: 0,
          succeeded: 0,
          failed: 0,
          status: `Error: ${error.message || 'Unknown error'}`,
          complete: true,
          error: true
        });

        // Show error message
        showStatusMessage(`Error: ${error.message || 'Unknown error'}`, 'error', 5000);

        reject(error);
      });
  }, []);

  // Component initialization - register global functions
  useEffect(() => {
    console.log('BatchDeleteModal initialized');

    // Make functions globally available
    window.closeBatchDeleteModal = closeModal;
    window.batchDeleteRecordingsByHttpRequest = batchDeleteRecordingsByHttpRequest;

    // Cleanup on unmount
    return () => {
      if (pollTimerRef.current) {
        clearInterval(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      delete window.closeBatchDeleteModal;
      delete window.batchDeleteRecordingsByHttpRequest;
    };
  }, [closeModal, batchDeleteRecordingsByHttpRequest]);

  // Calculate progress percentage
  const getProgressPercentage = () => {
    if (progress.total > 0) {
      return Math.round((progress.current / progress.total) * 100);
    } else if (progress.complete) {
      return 100;
    } else if (progress.current > 0) {
      return Math.min(90, progress.current / 10);
    } else {
      return 50; // Indeterminate
    }
  };

  // Get count text
  const getCountText = () => {
    if (progress.total > 0) {
      return `${progress.current} / ${progress.total}`;
    } else {
      return `${progress.current} / ?`;
    }
  };

  // Get percentage text
  const getPercentageText = () => {
    if (progress.total > 0) {
      return `${Math.round((progress.current / progress.total) * 100)}%`;
    } else if (progress.complete) {
      return '100%';
    } else {
      return 'In progress';
    }
  };

  // If hidden, don't render anything
  if (phase === 'hidden') {
    return null;
  }

  if (phase === 'confirm') {
    return (
      <ConfirmDialog id="batch-delete-modal" tone="danger" title="Confirm Batch Delete"
        confirmLabel={`Delete ${getConfirmDescription()}`} onConfirm={proceedWithDelete} onClose={cancelConfirm}>
        <p class="font-medium text-destructive">This action cannot be undone</p>
        <p>
          You are about to permanently delete <strong>{getConfirmDescription()}</strong>.
          Once started, this operation cannot be cancelled or reversed.
        </p>
      </ConfirmDialog>
    );
  }

  // Progress: cannot be closed until the operation completes
  return (
    <Dialog id="batch-delete-modal" size="md" title={progress.complete ? 'Batch Delete Complete' : 'Deleting Recordings…'}
      onClose={progress.complete ? closeModal : undefined}>
      <DialogBody class="space-y-4">
        <ProgressBar value={getProgressPercentage()} label="Delete progress" tone={progress.error ? 'danger' : 'success'}
          class={!progress.complete && progress.total === 0 ? 'animate-pulse' : ''} />

        <div class="flex justify-between text-sm text-muted-foreground">
          <div>{getCountText()}</div>
          <div>{getPercentageText()}</div>
        </div>

        <dl class="space-y-2 text-sm">
          <div class="flex justify-between">
            <dt class="text-muted-foreground">Succeeded:</dt>
            <dd class="font-bold text-success">{progress.succeeded}</dd>
          </div>
          <div class="flex justify-between">
            <dt class="text-muted-foreground">Failed:</dt>
            <dd class="font-bold text-destructive">{progress.failed}</dd>
          </div>
        </dl>

        {!progress.complete && (
          <Banner tone="info">This operation cannot be cancelled once started.</Banner>
        )}
      </DialogBody>
      <DialogFooter>
        {progress.complete ? (
          <Button variant="primary" onClick={closeModal}>Done</Button>
        ) : (
          <span class="text-sm text-muted-foreground italic">Please wait…</span>
        )}
      </DialogFooter>
    </Dialog>
  );
}

/**
 * Delete multiple recordings by IDs.
 * Opens the confirmation modal — no browser confirm() used.
 * @param {Array<number>} ids - Recording IDs to delete
 */
export function batchDeleteRecordings(ids) {
  if (!ids || ids.length === 0) {
    showStatusMessage('No recordings selected for deletion', 'warning', 5000);
    return;
  }

  if (typeof window.batchDeleteRecordingsByHttpRequest === 'function') {
    window.batchDeleteRecordingsByHttpRequest({ ids })
      .catch(error => {
        console.error('Error in batch delete:', error);
        showStatusMessage(`Error: ${error.message || 'Failed to start batch delete operation'}`, 'error', 5000);
        if (typeof window.closeBatchDeleteModal === 'function') {
          window.closeBatchDeleteModal();
        }
      });
  } else {
    showStatusMessage('Batch delete function not available', 'error', 5000);
  }
}

/**
 * Delete recordings by filter.
 * Opens the confirmation modal — no browser confirm() used.
 * @param {Object} filter - Filter to delete by
 */
export function batchDeleteRecordingsByFilter(filter) {
  if (!filter) {
    showStatusMessage('No filter specified for deletion', 'warning', 5000);
    return;
  }

  if (typeof window.batchDeleteRecordingsByHttpRequest === 'function') {
    window.batchDeleteRecordingsByHttpRequest({ filter })
      .catch(error => {
        console.error('Error in batch delete:', error);
        showStatusMessage(`Error: ${error.message || 'Failed to start batch delete operation'}`, 'error', 5000);
        if (typeof window.closeBatchDeleteModal === 'function') {
          window.closeBatchDeleteModal();
        }
      });
  } else {
    showStatusMessage('Batch delete function not available', 'error', 5000);
  }
}

// Export for global use
if (typeof window !== 'undefined') {
  window.batchDeleteRecordings = batchDeleteRecordings;
  window.batchDeleteRecordingsByFilter = batchDeleteRecordingsByFilter;
}
