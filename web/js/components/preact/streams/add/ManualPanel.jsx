import { useState } from 'preact/hooks';
import { fetchJSON } from '../../../../query-client.js';
import {
  Banner,
  Button,
  Checkbox,
  DialogBody,
  DialogFooter,
  Field,
  Icon,
  Input,
  PasswordInput,
  SegmentedControl,
  Select,
} from '../../../ui/index.js';
import { DEFAULT_RTSP_PORT, makeCameraName } from '../../../../utils/subnet-scan-utils.js';
import {
  buildProbedCameraPayload,
  buildUrlCameraPayload,
  isRtspUrl,
  isValidHost,
  validateNewCameraNames,
} from '../../../../utils/add-camera-utils.js';

const EMPTY_MANUAL = { name: '', host: '', username: 'admin', password: '', useUrl: false, mainUrl: '', subUrl: '' };

export function ManualPanel({ existingNames, folders, initialHost, initialFolderId, onCamerasAdded, onEditCamera, onBack }) {
  const [form, setForm] = useState(() => ({ ...EMPTY_MANUAL, host: initialHost || '' }));
  const [folderId, setFolderId] = useState(initialFolderId || '');
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState('');            // progress text while busy
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [added, setAdded] = useState(null);          // name of the camera just added
  const [existing, setExisting] = useState('');      // name the camera is already added as
  const [allowUntested, setAllowUntested] = useState(false);

  const set = (fields) => {
    setForm((current) => ({
      ...current,
      ...fields,
      ...(('mainUrl' in fields || 'subUrl' in fields) && { overrideLogin: false }),
    }));
    setError('');
    setExisting('');
    setAllowUntested(false);
  };

  const createCamera = async (payload) => {
    const result = await fetchJSON('/api/streams', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 45000,
      retries: 0,
    });
    if (result?.success !== true || !result.camera_uuid || !result.location_uuid) {
      throw new Error('The server did not confirm camera creation. Check the camera list before retrying.');
    }
    await onCamerasAdded?.([payload.name], folderId);
    setAdded(payload.name);
    setForm((current) => ({ ...EMPTY_MANUAL, username: current.username, useUrl: current.useUrl }));
    setAllowUntested(false);
    setNotice('');
  };

  const chooseName = (device) => {
    const typed = form.name.trim();
    if (typed) return typed;
    return makeCameraName(device, new Set(existingNames.map((name) => String(name).toLowerCase())));
  };

  const submitAddress = async () => {
    const host = form.host.trim();
    if (!isValidHost(host)) { setError('Enter the camera\'s IP address or host name, for example 192.168.1.64'); return; }
    if (form.name.trim()) {
      const nameError = validateNewCameraNames([form.name], existingNames);
      if (nameError) { setError(nameError); return; }
    }
    setStage('Looking for the camera…');
    const device = await fetchJSON('/api/discovery/probe-host', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host, username: form.username.trim(), password: form.password }),
      timeout: 120000,
      retries: 0,
    });
    if (device.alreadyAdded) {
      setExisting(device.alreadyAddedAs || '');
      setError(`This camera is already added${device.alreadyAddedAs ? ` as ${device.alreadyAddedAs}` : ''}.`);
      return;
    }
    switch (device.authStatus) {
      case 'ready': {
        setStage('Adding the camera…');
        await createCamera(buildProbedCameraPayload(device, {
          name: chooseName(device),
          username: form.username.trim(),
          password: form.password,
        }));
        return;
      }
      case 'credentials_failed':
        setError(device.message || 'The camera rejected the username or password.');
        return;
      case 'needs_rtsp_path':
        setForm((current) => ({
          ...current,
          useUrl: true,
          mainUrl: `rtsp://${device.ip}:${device.rtspPort || DEFAULT_RTSP_PORT}/`,
          subUrl: '',
        }));
        setNotice('The camera accepted the login, but its stream path is not a known one. Complete the stream URL from the camera\'s manual.');
        return;
      default:
        setError(device.message || 'The camera answered, but no video stream could be opened.');
    }
  };

  const hasEmbeddedLogin = [form.mainUrl, form.subUrl].some((url) => /^rtsps?:\/\/[^/]*@/i.test(url.trim()));

  const submitUrl = async () => {
    const mainUrl = form.mainUrl.trim();
    const subUrl = form.subUrl.trim();
    if (!isRtspUrl(mainUrl) || /^rtsps?:\/\/[^/]+\/?$/i.test(mainUrl)) {
      setError('Enter the full main stream URL, for example rtsp://192.168.1.64:554/stream1');
      return;
    }
    if (subUrl && !isRtspUrl(subUrl)) { setError('The sub stream URL must start with rtsp://'); return; }
    const host = mainUrl.replace(/^rtsps?:\/\/([^@/]*@)?/i, '').split(/[:/]/)[0];
    const name = form.name.trim() || makeCameraName({ ip: host }, new Set(existingNames.map((n) => String(n).toLowerCase())));
    const nameError = validateNewCameraNames([name], existingNames);
    if (nameError) { setError(nameError); return; }

    const payload = buildUrlCameraPayload({
      name, mainUrl, subUrl, username: form.username.trim(), password: form.password,
      overrideLogin: form.overrideLogin,
    });
    if (!allowUntested) {
      setStage('Testing the stream…');
      const data = await fetchJSON('/api/streams/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: payload.url,
          protocol: 0,
        }),
        timeout: 30000,
        retries: 0,
      });
      if (!data?.success) {
        setError(`${data?.message || 'The stream could not be opened'}. Check the URL and login, or add it anyway.`);
        setAllowUntested(true);
        return;
      }
    }
    setStage('Adding the camera…');
    await createCamera(payload);
  };

  const submit = async (event) => {
    event.preventDefault();
    setError('');
    setAdded(null);
    setBusy(true);
    try {
      await (form.useUrl ? submitUrl() : submitAddress());
    } catch (submitError) {
      setError(submitError.message || 'Could not add the camera');
    } finally {
      setBusy(false);
      setStage('');
    }
  };

  return (
    <form className="flex flex-col flex-1 min-h-0" onSubmit={submit} data-testid="add-camera-manual-form">
      <DialogBody class="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="ghost" size="sm" icon={<Icon name="back" />} onClick={onBack} disabled={busy}
            id="add-camera-back-link">
            Back to network scan
          </Button>
          <SegmentedControl label="Add by" value={form.useUrl ? 'url' : 'address'} disabled={busy}
            onChange={(value) => { set({ useUrl: value === 'url' }); setNotice(''); }}
            options={[
              { value: 'address', label: 'Address' },
              { value: 'url', label: 'RTSP URL' },
            ]} />
        </div>

        {added && (
          <Banner tone="success" data-testid="add-camera-manual-added">
            <span className="font-medium">{added}</span> was added.{' '}
            <button type="button" className="underline" onClick={() => onEditCamera?.(added)}>Edit settings</button>
          </Banner>
        )}

        <Field label="Name" htmlFor="add-camera-manual-name" hint="Leave empty to name it from the camera's brand and address.">
          <Input id="add-camera-manual-name" placeholder="e.g. Front gate" value={form.name} disabled={busy}
            onInput={(event) => set({ name: event.currentTarget.value })} />
        </Field>

        {form.useUrl ? (
          <>
            <Field label="Main stream URL" htmlFor="add-camera-main-url" hint="Recorded, and used for full-screen live view.">
              <Input id="add-camera-main-url" class="font-mono" placeholder="rtsp://192.168.1.64:554/stream1" value={form.mainUrl}
                disabled={busy} onInput={(event) => set({ mainUrl: event.currentTarget.value })} />
            </Field>
            <Field label="Sub stream URL (optional)" htmlFor="add-camera-sub-url" hint="A smaller stream for live view tiles.">
              <Input id="add-camera-sub-url" class="font-mono" placeholder="rtsp://192.168.1.64:554/stream2" value={form.subUrl}
                disabled={busy} onInput={(event) => set({ subUrl: event.currentTarget.value })} />
            </Field>
          </>
        ) : (
          <Field label="Address" htmlFor="add-camera-host" hint="Private LAN address or host name. ONVIF is tried first, then common RTSP paths.">
            <Input id="add-camera-host" class="font-mono" placeholder="192.168.1.64" value={form.host} disabled={busy} autoFocus
              onInput={(event) => set({ host: event.currentTarget.value })} />
          </Field>
        )}

        <div className="grid grid-cols-2 gap-3">
          <Field label="Username" htmlFor="add-camera-manual-username">
            <Input id="add-camera-manual-username" autoComplete="off" value={form.username} disabled={busy}
              onInput={(event) => set({ username: event.currentTarget.value })} />
          </Field>
          <Field label="Password" htmlFor="add-camera-manual-password">
            <PasswordInput id="add-camera-manual-password" value={form.password} disabled={busy}
              onInput={(event) => set({ password: event.currentTarget.value })} />
          </Field>
        </div>

        {form.useUrl && hasEmbeddedLogin && (
          <Checkbox label="Replace the login in the URLs with the username and password above" checked={!!form.overrideLogin}
            disabled={busy} onChange={(event) => set({ overrideLogin: event.currentTarget.checked })} />
        )}

        {folders.length > 0 && (
          <Field label="Folder" htmlFor="add-camera-manual-folder">
            <Select id="add-camera-manual-folder" value={folderId} disabled={busy} onChange={(event) => setFolderId(event.currentTarget.value)}>
              <option value="">None</option>
              {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </Select>
          </Field>
        )}

        {notice && <Banner tone="info">{notice}</Banner>}
        {error && (
          <Banner tone="danger" data-testid="add-camera-manual-error">
            {error}
            {existing && (
              <>
                {' '}
                <button type="button" className="underline" onClick={() => onEditCamera?.(existing)}>Edit settings</button>
              </>
            )}
          </Banner>
        )}
      </DialogBody>

      <DialogFooter align="between">
        <p className="text-xs text-muted-foreground flex items-center gap-1">
          <Icon name="shield" size={14} /> Records 24/7 by default; change this in Edit.
        </p>
        <Button type="submit" variant="primary" id="add-camera-submit" loading={busy} icon={<Icon name="plus" />} disabled={busy}>
          {busy ? stage || 'Working…' : allowUntested ? 'Add anyway' : 'Add camera'}
        </Button>
      </DialogFooter>
    </form>
  );
}
