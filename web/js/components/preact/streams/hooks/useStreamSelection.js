import { useEffect, useState } from 'preact/hooks';
import { fetchJSON, useQueryClient } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { showStatusMessage } from '../../ToastContainer.jsx';

const messages = {
  enable: ['streams.enabledStreams', 'streams.enabledSomeStreams'],
  disable: ['streams.disabledStreams', 'streams.disabledSomeStreams'],
  delete: ['streams.deletedStreams', 'streams.deletedSomeStreams']
};

function applyBulkAction(name, action) {
  const url = `/api/streams/${encodeURIComponent(name)}`;
  if (action === 'enable') {
    return fetchJSON(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      // The worker needs both flags to persist the enabled state.
      body: JSON.stringify({ enable_disabled: true, enabled: true }),
      timeout: 15000
    });
  }
  return fetchJSON(action === 'delete' ? `${url}?permanent=true` : url, {
    method: 'DELETE',
    timeout: 15000
  });
}

export function useStreamSelection({ visibleStreams, isSearchingStreams }) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedStreams, setSelectedStreams] = useState(new Set());
  const [isBulkWorking, setIsBulkWorking] = useState(false);
  const [bulkActionModal, setBulkActionModal] = useState(null);

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelectedStreams(new Set());
  };

  const toggleSelect = (e, name) => {
    e.stopPropagation();
    setSelectedStreams(prev => {
      const next = new Set(prev);
      next.has(name) ? next.delete(name) : next.add(name);
      return next;
    });
  };

  const toggleSelectAll = (e) => {
    e.stopPropagation();
    if (selectedStreams.size > 0) {
      setSelectedStreams(new Set());
    } else {
      // Only the cameras shown (all of them, or those matching the search)
      setSelectedStreams(new Set(visibleStreams.map(s => s.name)));
    }
  };

  // Bulk actions only apply to cameras that are shown
  useEffect(() => {
    if (!isSearchingStreams) return;
    const shown = new Set(visibleStreams.map(stream => stream.name));
    setSelectedStreams(previous => {
      const next = new Set([...previous].filter(name => shown.has(name)));
      return next.size === previous.size ? previous : next;
    });
  }, [isSearchingStreams, visibleStreams]);

  const requestAction = (action) => {
    if (selectedStreams.size && !isBulkWorking) setBulkActionModal(action);
  };

  const confirmAction = async () => {
    if (!bulkActionModal || isBulkWorking || !selectedStreams.size) return;
    const names = [...selectedStreams];
    const [successMessage, partialMessage] = messages[bulkActionModal];
    setIsBulkWorking(true);
    const results = await Promise.allSettled(names.map(name => applyBulkAction(name, bulkActionModal)));
    setIsBulkWorking(false);
    setBulkActionModal(null);
    setSelectedStreams(new Set());
    queryClient.invalidateQueries({ queryKey: ['streams'] });

    const failed = results.filter(result => result.status === 'rejected').length;
    if (failed) {
      showStatusMessage(t(partialMessage, { success: names.length - failed, failed }), 'warning', 5000);
    } else {
      showStatusMessage(t(successMessage, { count: names.length }), 'success');
    }
  };

  return {
    selectionMode,
    enterSelectionMode: () => setSelectionMode(true),
    exitSelectionMode,
    selectedStreams,
    toggleSelect,
    toggleSelectAll,
    isBulkWorking,
    bulkActionModal,
    requestAction,
    confirmAction,
    cancelAction: () => setBulkActionModal(null)
  };
}
