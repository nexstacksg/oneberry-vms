/**
 * BatchDownloadModal – lets the user choose sequential or ZIP batch download.
 */
import { useState, useEffect, useCallback } from 'preact/hooks';
import { showStatusMessage } from './ToastContainer.jsx';
import { Banner, Button, Dialog, DialogBody, DialogFooter, Field, Icon, Input, ProgressBar, Radio } from '../ui/index.js';

/**
 * Sequential download: trigger one download per recording with a small delay.
 * @param {Array} recordings  Full recording objects (must have .id, .stream, .start_time)
 */
async function downloadSequential(recordings) {
  showStatusMessage(`Starting ${recordings.length} download${recordings.length !== 1 ? 's' : ''}…`);
  for (let i = 0; i < recordings.length; i++) {
    const r = recordings[i];
    const url = `/api/recordings/download/${r.id}`;
    const a = document.createElement('a');
    a.href = url;
    a.download = `${r.stream || 'recording'}_${r.id}.mp4`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    if (i < recordings.length - 1) {
      await new Promise(res => setTimeout(res, 600));
    }
  }
}

/**
 * ZIP download: POST to server, poll for completion, then redirect to result URL.
 * @param {number[]} ids
 * @param {string}  filename
 * @param {Function} onProgress  (current, total) => void
 * @param {Function} onComplete  () => void
 * @param {Function} onError    (msg) => void
 */
async function downloadZip(ids, filename, onProgress, onComplete, onError) {
  try {
    const resp = await fetch('/api/recordings/batch-download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids, filename }),
    });
    if (!resp.ok) throw new Error(`Server error ${resp.status}`);
    const { token, total } = await resp.json();

    // Poll status
    while (true) {
      await new Promise(r => setTimeout(r, 800));
      const st = await fetch(`/api/recordings/batch-download/status/${token}`);
      if (!st.ok) throw new Error('Status poll failed');
      const { status, current } = await st.json();
      onProgress(current, total);
      if (status === 'complete') break;
      if (status === 'error')   throw new Error('ZIP creation failed on server');
    }

    // Trigger download
    const a = document.createElement('a');
    a.href = `/api/recordings/batch-download/result/${token}`;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    onComplete();
  } catch (err) {
    onError(err.message || 'Unknown error');
  }
}

/**
 * BatchDownloadModal component.
 *
 * Props:
 *   isOpen       {boolean}
 *   onClose      {() => void}
 *   recordings   {Array}   – all recording objects that are currently selected
 *   selectedIds  {Object}  – map of id → true for selected recordings
 */
export function BatchDownloadModal({ isOpen, onClose, recordings = [], selectedIds = {} }) {
  const [mode, setMode] = useState('zip');          // 'zip' | 'sequential'
  const [zipName, setZipName] = useState('recordings.zip');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [error, setError] = useState('');

  // Reset state when modal opens
  useEffect(() => {
    if (isOpen) {
      setBusy(false);
      setProgress({ current: 0, total: 0 });
      setError('');
    }
  }, [isOpen]);

  const selected = Object.entries(selectedIds)
    .filter(([_, isSelected]) => !!isSelected)
    .map(([id]) => recordings.find(r => String(r.id) === id) || {
      id: parseInt(id, 10),
      stream: 'recording'
    });

  const handleDownload = useCallback(async () => {
    if (selected.length === 0) return;
    setBusy(true);
    setError('');
    setProgress({ current: 0, total: selected.length });

    if (mode === 'sequential') {
      await downloadSequential(selected);
      setBusy(false);
      onClose();
    } else {
      const ids = selected.map(r => r.id);
      const name = zipName.trim() || 'recordings.zip';
      await downloadZip(
        ids,
        name.endsWith('.zip') ? name : name + '.zip',
        (cur, tot) => setProgress({ current: cur, total: tot }),
        () => { setBusy(false); onClose(); showStatusMessage('ZIP download started'); },
        (msg) => { setBusy(false); setError(msg); }
      );
    }
  }, [mode, zipName, selected, onClose]);

  if (!isOpen) return null;

  const pct = progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <Dialog size="md" title="Download Selected Recordings" onClose={busy ? undefined : onClose}
      description={`${selected.length} recording${selected.length !== 1 ? 's' : ''} selected`}>
      <DialogBody class="space-y-5">
        {/* Mode selector */}
        <div class="flex flex-col gap-3">
          <label class="flex items-start gap-3 cursor-pointer">
            <Radio name="dl-mode" value="zip" checked={mode === 'zip'} onChange={() => setMode('zip')} class="mt-0.5" disabled={busy} />
            <div>
              <div class="font-medium text-sm">ZIP archive (recommended)</div>
              <div class="text-xs text-muted-foreground">All files packaged into a single .zip</div>
            </div>
          </label>
          <label class="flex items-start gap-3 cursor-pointer">
            <Radio name="dl-mode" value="sequential" checked={mode === 'sequential'} onChange={() => setMode('sequential')} class="mt-0.5" disabled={busy} />
            <div>
              <div class="font-medium text-sm">Sequential downloads</div>
              <div class="text-xs text-muted-foreground">Each file downloaded separately (browser may block multiple tabs)</div>
            </div>
          </label>
        </div>

        {mode === 'zip' && (
          <Field label="ZIP filename" htmlFor="batch-download-zip-name">
            <Input id="batch-download-zip-name" type="text" value={zipName} onInput={e => setZipName(e.target.value)}
              placeholder="recordings.zip" disabled={busy} />
          </Field>
        )}

        {busy && (
          <div>
            <div class="flex justify-between text-xs text-muted-foreground mb-1">
              <span>{mode === 'zip' ? 'Building ZIP…' : 'Downloading…'}</span>
              <span>{progress.current} / {progress.total}</span>
            </div>
            <ProgressBar value={pct} label="Download progress" />
          </div>
        )}

        {error && <Banner tone="danger">{error}</Banner>}
      </DialogBody>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" icon={<Icon name="download" />} loading={busy} onClick={handleDownload}
          disabled={busy || selected.length === 0}>
          {busy ? 'Working…' : 'Download'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
