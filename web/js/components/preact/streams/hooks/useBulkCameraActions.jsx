import { useState } from 'preact/hooks';
import { fetchJSON, useQueryClient } from '../../../../query-client.js';
import { useI18n } from '../../../../i18n.js';
import { bulkRecordingFields } from '../../../../utils/bulk-recording.js';
import { settleAll } from '../../../../utils/settle-all.js';
import { showStatusMessage } from '../../ToastContainer.jsx';
import { BulkRecordingModal } from '../BulkRecordingModal.jsx';
import { StreamBulkActionModal } from '../StreamBulkActionModal.jsx';

const doneMessages = {
  enable: 'streams.enabledStreams',
  disable: 'streams.disabledStreams',
  delete: 'streams.deletedStreams',
  recording: 'bulkRecording.saved',
};
// The server answers before a change is stored, so look once more after it is
const SETTLE_MS = 2000;

const update = (name, body) => fetchJSON(`/api/streams/${encodeURIComponent(name)}`, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
  timeout: 15000,
});

const remove = (name, permanent) => fetchJSON(`/api/streams/${encodeURIComponent(name)}${permanent ? '?permanent=true' : ''}`, {
  method: 'DELETE',
  timeout: 15000,
});

const actions = {
  // The worker needs both flags to persist the enabled state.
  enable: (name) => update(name, { enable_disabled: true, enabled: true }),
  disable: (name) => remove(name, false),
  delete: (name) => remove(name, true),
};

/**
 * Enable, disable or delete several cameras, or change their recording
 * settings, after asking in a dialog.
 */
export function useBulkCameraActions(streams) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [request, setRequest] = useState(null); // { action, names, onDone }
  const [isWorking, setIsWorking] = useState(false);

  const run = async (names, apply) => {
    const { action, onDone } = request;
    setIsWorking(true);
    const results = await settleAll(names, apply);
    setIsWorking(false);
    setRequest(null);
    const refresh = () => queryClient.invalidateQueries({ queryKey: ['streams'] });
    refresh();
    setTimeout(refresh, SETTLE_MS);

    const failed = names.filter((_, index) => results[index].status === 'rejected');
    if (failed.length) {
      const { reason } = results.find((result) => result.status === 'rejected');
      showStatusMessage(t('streams.bulkSomeFailed', {
        done: names.length - failed.length,
        count: names.length,
        cameras: failed.slice(0, 5).join(', ') + (failed.length > 5 ? ` ${t('recording.andMore', { count: failed.length - 5 })}` : ''),
        message: reason?.message || t('common.unknown'),
      }), 'error', 10000);
    } else {
      showStatusMessage(t(doneMessages[action], { count: names.length }), 'success');
    }
    onDone?.(failed);
  };

  const saveRecording = (changes, confirmed) => {
    const byName = new Map(streams.map((stream) => [stream.name, stream]));
    return run(request.names, async (name) => {
      const fields = bulkRecordingFields(byName.get(name) || {}, changes);
      if (!Object.keys(fields).length) return;
      if (confirmed.has(name)) fields.confirm_retention_reduction = true;
      await update(name, fields);
    });
  };

  const close = () => setRequest(null);
  let bulkDialog = null;
  if (request?.action === 'recording') {
    const names = new Set(request.names);
    bulkDialog = (
      <BulkRecordingModal cameras={streams.filter((stream) => names.has(stream.name))} busy={isWorking}
        onSave={saveRecording} onClose={close} />
    );
  } else if (request) {
    bulkDialog = (
      <StreamBulkActionModal action={request.action} streamNames={request.names} isWorking={isWorking}
        onConfirm={() => run(request.names, actions[request.action])} onClose={close} />
    );
  }

  return {
    bulkDialog,
    isBulkWorking: isWorking,
    /** action: 'enable' | 'disable' | 'delete' | 'recording'; onDone gets the names that failed */
    openBulkAction: (action, names, onDone) => {
      if (names.length && !isWorking) setRequest({ action, names, onDone });
    },
  };
}
