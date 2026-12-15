import { useEffect, useState } from 'preact/hooks';
import { fetchJSON, useQueryClient } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { EMPTY_SELECTION, clickSelection, toggleAllSelection } from '../../../../utils/range-selection.js';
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
  const [selection, setSelection] = useState(EMPTY_SELECTION);
  const selectedStreams = selection.selected;
  const [isBulkWorking, setIsBulkWorking] = useState(false);
  const [bulkActionModal, setBulkActionModal] = useState(null);

  const order = visibleStreams.map(stream => stream.name);
  const orderKey = JSON.stringify(order);

  const exitSelectionMode = () => {
    setSelectionMode(false);
    setSelection(EMPTY_SELECTION);
  };

  // A click on a camera's card or row (or Space on its checkbox, which the
  // browser also sends as a click)
  const selectStream = (event, name) => {
    const { shiftKey } = event;
    setSelection(current => clickSelection(current, name, { shiftKey, order }));
  };

  // Only the cameras shown (all of them, or those matching the search)
  const toggleSelectAll = () => setSelection(current => toggleAllSelection(current, order));

  // A range must not span an order the user has not seen: start over when the
  // search, sort or list changes. Bulk actions only apply to cameras that are
  // shown, so a search also drops the hidden ones.
  useEffect(() => {
    const shown = new Set(order);
    setSelection(({ selected }) => ({
      selected: isSearchingStreams ? new Set([...selected].filter(name => shown.has(name))) : selected,
      anchor: null,
      rangeAdded: [],
    }));
  }, [isSearchingStreams, orderKey]);

  // Escape leaves selection mode, unless a dialog or a field wants the key
  useEffect(() => {
    if (!selectionMode) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      if (event.target.closest?.('input:not([type="checkbox"]), textarea, select')) return;
      exitSelectionMode();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectionMode]);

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
    setSelection(EMPTY_SELECTION);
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
    selectStream,
    toggleSelectAll,
    isBulkWorking,
    bulkActionModal,
    requestAction,
    confirmAction,
    cancelAction: () => setBulkActionModal(null)
  };
}
