/**
 * Add Camera: the one place cameras are added.
 *
 *   Discover (default)  Auto (a network this server is on: ONVIF multicast +
 *                       ONVIF/RTSP sweep) or an IP range. One shared login is
 *                       tried on every camera; any that reject it get their
 *                       own login on the row. Nothing runs until Scan.
 *   Enter address       Name, address and login: ONVIF first (main + sub
 *                       stream), else known RTSP paths; or full RTSP URLs.
 *
 * Cameras are created through POST /api/streams with default settings (record
 * 24/7 from the main stream, no detection); everything else is set later in
 * Edit.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { fetchJSON } from '../../query-client.js';
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  EmptyState,
  Field,
  Icon,
  Input,
  PasswordInput,
  ProgressBar,
  SegmentedControl,
  Select,
  Spinner,
} from '../ui/index.js';
import {
  DEFAULT_RTSP_PORT,
  connectSelectedDevices,
  devicePortLabel,
  deviceStatusLabel,
  isDeviceSelectable,
  makeCameraName,
  requiresLogin,
  restoreScanDevice,
  validateIpRange,
  validatePort,
} from '../../utils/subnet-scan-utils.js';
import { applyCredentialsToStreamUrl } from '../../utils/discovered-stream-utils.js';
import {
  buildProbedCameraPayload,
  buildRtspUrlFromPath,
  buildUrlCameraPayload,
  isRtspUrl,
  isValidHost,
  networkOptionLabel,
  pickSuggestedNetwork,
  suggestDeviceNames,
  validateNewCameraNames,
} from '../../utils/add-camera-utils.js';

const SCAN_API = '/api/discovery/subnet-scan';
const POLL_INTERVAL_MS = 1000;

// Badge tone by status label (see deviceStatusLabel)
const STATUS_TONE = {
  'Ready': 'success',
  'Added': 'muted',
  'Login failed': 'warning',
  'Login required': 'warning',
  'Needs RTSP path': 'warning',
  'Camera busy': 'warning',
  'Error': 'danger',
  'Could not add': 'danger',
};

function StatusBadge({ label }) {
  const busy = label === 'Adding…' || label === 'Checking…';
  return (
    <Badge tone={STATUS_TONE[label] || 'muted'} data-testid="add-camera-status">
      {busy ? <Spinner size="xs" /> : label === 'Added' ? <Icon name="check" size={12} /> : null}
      {label}
    </Badge>
  );
}

function CredentialDialog({ request, onSubmit, onCancel }) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [applyToOthers, setApplyToOthers] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setApplyToOthers(false);
    setUsername(request?.username || '');
    setPassword('');
    setBusy(false);
  }, [request]);

  if (!request) return null;
  const { device, error, showApplyToOthers } = request;
  const brandModel = [device.brand, device.model].filter((part) => part && part !== 'Unknown').join(' ');

  const submit = async (event) => {
    event.preventDefault();
    setBusy(true);
    await onSubmit({ username: username.trim(), password, applyToOthers });
    setBusy(false);
  };

  return (
    <Dialog as="form" size="md" title="Camera login" onSubmit={submit} onClose={busy ? undefined : onCancel}
      description={<><span className="font-mono">{device.ip}</span>{brandModel ? ` · ${brandModel}` : ''} needs its own username and password.</>}>
      <DialogBody className="space-y-4">
        {error && <Banner tone="danger">{error}</Banner>}
        <Field label="Username" htmlFor="add-camera-credential-username">
          <Input id="add-camera-credential-username" value={username} autoFocus autoComplete="off"
            onInput={(event) => setUsername(event.currentTarget.value)} />
        </Field>
        <Field label="Password" htmlFor="add-camera-credential-password">
          <PasswordInput id="add-camera-credential-password" value={password}
            onInput={(event) => setPassword(event.currentTarget.value)} />
        </Field>
        {showApplyToOthers && (
          <Checkbox label="Also try this login on other cameras that rejected the shared one" checked={applyToOthers}
            onChange={(event) => setApplyToOthers(event.currentTarget.checked)} />
        )}
      </DialogBody>
      <DialogFooter>
        <Button onClick={onCancel} disabled={busy}>Skip</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={busy || !username}>
          {busy ? 'Checking…' : 'Use login'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/** Inline main/sub stream fields for a camera whose stream path was not found */
function RtspPathEditor({ device, edit, onChange, onTest, disabled }) {
  const port = device.rtspPort || DEFAULT_RTSP_PORT;
  return (
    <div className="mt-2 space-y-2 max-w-md" data-testid="add-camera-path-editor">
      <p className="text-xs text-muted-foreground">
        The login works, but the stream path is not a known one. Enter the path or full URL from the camera's manual.
      </p>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground font-mono whitespace-nowrap">rtsp://{device.ip}:{port}/</span>
        <Input size="sm" aria-label={`Main stream path for ${device.ip}`} placeholder="Main stream, e.g. stream1"
          value={edit.main || ''} disabled={disabled || edit.testing}
          onInput={(event) => onChange({ main: event.currentTarget.value })} />
      </div>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground font-mono whitespace-nowrap invisible" aria-hidden="true">rtsp://{device.ip}:{port}/</span>
        <Input size="sm" aria-label={`Sub stream path for ${device.ip}`} placeholder="Sub stream (optional)"
          value={edit.sub || ''} disabled={disabled || edit.testing}
          onInput={(event) => onChange({ sub: event.currentTarget.value })} />
      </div>
      <div className="flex items-center gap-2">
        <Button size="sm" loading={edit.testing} disabled={disabled || edit.testing || !String(edit.main || '').trim()}
          onClick={onTest}>
          {edit.testing ? 'Testing…' : 'Test'}
        </Button>
        {edit.error && <span className="text-xs text-destructive">{edit.error}</span>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------- */

function DiscoverPanel({ existingNames, folders, initialFolderId, onCamerasAdded, onEditCamera, onManual, isOpen }) {
  const [mode, setMode] = useState('auto');
  const [networks, setNetworks] = useState(null);      // null = loading
  const [networksError, setNetworksError] = useState('');
  const [networkCidr, setNetworkCidr] = useState('');
  const [startIp, setStartIp] = useState('');
  const [endIp, setEndIp] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [customPort, setCustomPort] = useState('');
  const [formError, setFormError] = useState('');
  const [folderId, setFolderId] = useState(initialFolderId || '');

  const [scan, setScan] = useState(null);             // latest GET /subnet-scan response
  const [serverDevices, setServerDevices] = useState([]);
  const [overrides, setOverrides] = useState({});     // ip -> fields typed here (RTSP paths)
  const [names, setNames] = useState({});             // ip -> camera name
  const [pathEdits, setPathEdits] = useState({});     // ip -> {main, sub, testing, error}
  const [selected, setSelected] = useState(() => new Set());
  const [connections, setConnections] = useState({}); // ip -> {state, message, name}
  const [connecting, setConnecting] = useState(false);
  const [credentialRequest, setCredentialRequest] = useState(null);
  const credentialResolver = useRef(null);
  const rowCredentials = useRef({});                  // ip -> {username, password} confirmed on the row
  const scanLogin = useRef(null);
  const pollTimer = useRef(null);
  const pollVersion = useRef(0);
  const [starting, setStarting] = useState(false);
  const [retrying, setRetrying] = useState(false);

  const scanning = scan?.running === true;
  const devices = useMemo(
    () => serverDevices.map((device) => (overrides[device.ip] ? { ...device, ...overrides[device.ip] } : device)),
    [serverDevices, overrides]
  );

  const applyScanStatus = useCallback((status) => {
    setScan(status);
    const rows = Array.isArray(status?.devices) ? status.devices : [];
    const ownScan = status?.scanId && scanLogin.current?.id === status.scanId;
    if (!ownScan) scanLogin.current = null;
    setServerDevices(ownScan ? rows : rows.map(restoreScanDevice));
  }, []);

  const stopPolling = () => {
    pollVersion.current++;
    if (pollTimer.current) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  };

  const poll = useCallback(async () => {
    const version = pollVersion.current;
    try {
      const status = await fetchJSON(SCAN_API, { timeout: 10000, retries: 1 });
      if (version !== pollVersion.current) return;
      applyScanStatus(status);
      if (status.running) {
        pollTimer.current = setTimeout(poll, POLL_INTERVAL_MS);
      }
    } catch (error) {
      if (version !== pollVersion.current) return;
      setFormError(`Could not read scan progress: ${error.message}`);
      pollTimer.current = setTimeout(poll, POLL_INTERVAL_MS * 3);
    }
  }, [applyScanStatus]);

  // On open: list the networks and pick up a scan still running (or its last
  // results). No scan is started here.
  useEffect(() => {
    if (!isOpen) return undefined;
    poll();
    setNetworks(null);
    setNetworksError('');
    fetchJSON('/api/discovery/networks', { timeout: 10000, retries: 1 })
      .then((data) => {
        const list = Array.isArray(data?.networks) ? data.networks : [];
        setNetworks(list);
        const suggested = pickSuggestedNetwork(list);
        setNetworkCidr((current) => current || suggested?.scanCidr || '');
        if (!suggested) setMode('range');
      })
      .catch((error) => {
        setNetworks([]);
        setNetworksError(error.message || 'Could not list the server networks');
        setMode('range');
      });
    return stopPolling;
  }, [isOpen, poll]);

  // Suggest a name for each new camera; names already shown (or edited) stay
  useEffect(() => {
    setNames((current) => suggestDeviceNames(serverDevices, current, existingNames));
  }, [serverDevices]); // eslint-disable-line react-hooks/exhaustive-deps

  const scannableNetworks = (networks || []).filter((network) => network?.scannable);
  const selectedNetwork = scannableNetworks.find((network) => network.scanCidr === networkCidr) || null;
  const rangeCheck = validateIpRange(startIp, endIp);
  const portCheck = customPort.trim() ? validatePort(customPort.trim()) : { valid: true, port: DEFAULT_RTSP_PORT };

  const startScan = async (event) => {
    event?.preventDefault();
    if (busy) return;
    if (mode === 'auto' && !selectedNetwork) { setFormError('Choose a network, or scan an IP range'); return; }
    if (mode === 'range' && !rangeCheck.valid) { setFormError(rangeCheck.error); return; }
    if (!portCheck.valid) { setFormError(portCheck.error); return; }
    setFormError('');
    setSelected(new Set());
    setServerDevices([]);
    scanLogin.current = null;
    setConnections({});
    setOverrides({});
    setPathEdits({});
    rowCredentials.current = {};
    stopPolling();
    const version = pollVersion.current;
    const credentials = { username: username.trim(), password };
    setStarting(true);
    const target = mode === 'auto'
      ? { cidr: selectedNetwork.scanCidr, multicast: true }
      : { startIp: startIp.trim(), endIp: endIp.trim() };
    try {
      const status = await fetchJSON(SCAN_API, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...target, ...credentials, rtspPort: portCheck.port }),
        timeout: 15000,
        retries: 0,
      });
      if (version !== pollVersion.current) return;
      scanLogin.current = { id: status.scanId, credentials };
      applyScanStatus(status);
      if (status.running) pollTimer.current = setTimeout(poll, POLL_INTERVAL_MS);
    } catch (error) {
      if (version !== pollVersion.current) return;
      setFormError(error.message || 'Could not start the scan');
      poll();
    } finally {
      setStarting(false);
    }
  };

  const cancelScan = async () => {
    try {
      applyScanStatus(await fetchJSON(SCAN_API, { method: 'DELETE', timeout: 10000, retries: 0 }));
    } catch (error) {
      setFormError(`Could not cancel the scan: ${error.message}`);
    }
  };

  const authenticate = useCallback(async (ip, credentials) => fetchJSON(`${SCAN_API}/authenticate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ip, username: credentials.username, password: credentials.password }),
    timeout: 120000,
    retries: 0,
  }), []);

  const updateDevice = (updated) => {
    setServerDevices((current) => current.map((device) => (device.ip === updated.ip ? updated : device)));
    setOverrides((current) => {
      if (!current[updated.ip]) return current;
      const next = { ...current };
      delete next[updated.ip];
      return next;
    });
  };

  // Ask for a login; resolves with {username, password, applyToOthers} or null
  const requestCredentials = (device, error, showApplyToOthers = false) => new Promise((resolve) => {
    credentialResolver.current = resolve;
    setCredentialRequest({ device, error, showApplyToOthers, username: username.trim() });
  });

  const finishCredentialRequest = (value) => {
    const resolve = credentialResolver.current;
    credentialResolver.current = null;
    setCredentialRequest(null);
    if (resolve) resolve(value);
  };

  // Row action: give one camera its own login
  const retryRowCredentials = async (device) => {
    let error = device.message;
    for (;;) {
      const entered = await requestCredentials(device, error);
      if (!entered) return;
      try {
        setRetrying(true);
        const updated = await authenticate(device.ip, entered);
        updateDevice(updated);
        if (updated.authStatus === 'ready' || updated.authStatus === 'needs_rtsp_path') {
          rowCredentials.current[device.ip] = { username: entered.username, password: entered.password };
        }
        if (updated.authStatus === 'ready') {
          setSelected((current) => new Set(current).add(device.ip));
          return;
        }
        if (updated.authStatus !== 'credentials_failed') return; // e.g. needs an RTSP path now
        error = updated.message || 'The camera rejected this login';
      } catch (retryError) {
        error = retryError.message;
      } finally {
        setRetrying(false);
      }
    }
  };

  // Row action: test typed RTSP paths; on success the row becomes Ready
  const testRtspPath = async (device) => {
    const edit = pathEdits[device.ip] || {};
    const port = device.rtspPort || DEFAULT_RTSP_PORT;
    const mainUrl = buildRtspUrlFromPath(device.ip, port, edit.main);
    const subUrl = buildRtspUrlFromPath(device.ip, port, edit.sub);
    const credentials = rowCredentials.current[device.ip] || scanLogin.current?.credentials;
    if (!credentials) return;
    const setEdit = (fields) => setPathEdits((current) => ({ ...current, [device.ip]: { ...current[device.ip], ...fields } }));
    setEdit({ testing: true, error: '' });
    try {
      const data = await fetchJSON('/api/streams/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: applyCredentialsToStreamUrl(mainUrl, credentials.username, credentials.password, true),
          protocol: 0,
        }),
        timeout: 30000,
        retries: 0,
      });
      if (!data?.success) {
        setEdit({ testing: false, error: data?.message || 'The camera did not send video on this path' });
        return;
      }
      setOverrides((current) => ({
        ...current,
        [device.ip]: {
          authStatus: 'ready',
          streamUrl: mainUrl,
          typedPath: true,
          subStreamUrl: subUrl,
          width: data.info?.width || 0,
          height: data.info?.height || 0,
          message: 'Stream path entered here',
        },
      }));
      setEdit({ testing: false, error: '' });
      setSelected((current) => new Set(current).add(device.ip));
    } catch (error) {
      setEdit({ testing: false, error: error.message || 'Could not test the stream' });
    }
  };

  const selectableDevices = useMemo(
    () => devices.filter((device) => isDeviceSelectable(device, connections[device.ip])),
    [devices, connections]
  );
  const allSelected = selectableDevices.length > 0 && selectableDevices.every((device) => selected.has(device.ip));

  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(selectableDevices.map((device) => device.ip)));
  };
  const toggleOne = (ip) => {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(ip)) next.delete(ip); else next.add(ip);
      return next;
    });
  };

  const addSelected = async () => {
    const chosen = devices.filter((device) => selected.has(device.ip) && isDeviceSelectable(device, connections[device.ip]));
    if (chosen.length === 0) return;
    const chosenNames = {};
    chosen.forEach((device) => { chosenNames[device.ip] = String(names[device.ip] || '').trim(); });
    const nameError = validateNewCameraNames(Object.values(chosenNames), existingNames);
    if (nameError) { setFormError(nameError); return; }
    setFormError('');
    setConnecting(true);
    const failedCount = chosen.filter(requiresLogin).length;

    const results = await connectSelectedDevices(chosen, {
      commonCredentials: scanLogin.current?.credentials,
      existingNames,
      deviceNames: chosenNames,
      authenticate,
      deviceCredentials: rowCredentials.current,
      createStream: (payload) => fetchJSON('/api/streams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        timeout: 45000,
        retries: 0,
      }),
      requestCredentials: (device, error) => requestCredentials(device, error, failedCount > 1),
      onUpdate: (ip, result) => {
        setConnections((current) => ({
          ...current,
          [ip]: result.state === 'needs_rtsp_path' ? null : result,
        }));
        if (result.device && !overrides[ip]) updateDevice(result.device);
      },
    });

    setConnecting(false);
    setSelected(new Set());
    const added = Object.values(results).filter((result) => result.state === 'connected').map((result) => result.name);
    if (added.length > 0) {
      await onCamerasAdded?.(added, folderId);
    }
  };

  const percent = (() => {
    if (!scan || !scan.totalHosts) return 0;
    const probing = scan.scannedHosts / scan.totalHosts;
    const checking = scan.candidates ? scan.processed / scan.candidates : (scan.phase === 'done' ? 1 : 0);
    return Math.round((scan.phase === 'probing' ? probing * 0.6 : 0.6 + checking * 0.4) * 100);
  })();
  const selectedCount = selectableDevices.filter((device) => selected.has(device.ip)).length;
  const addedCount = devices.filter((device) => device.alreadyAdded || connections[device.ip]?.state === 'connected').length;
  const attentionCount = devices.filter((device) => !device.alreadyAdded && !connections[device.ip] && device.authStatus !== 'ready').length;
  const rangeError = startIp && endIp && !rangeCheck.valid ? rangeCheck.error : '';
  const probingDone = scan?.phase !== 'probing';
  const busy = starting || scanning || connecting || retrying || Object.values(pathEdits).some((edit) => edit.testing);

  const autoHint = networks === null
    ? 'Looking up this server\'s networks…'
    : selectedNetwork
      ? `${selectedNetwork.hostCount} addresses within ${selectedNetwork.scanCidr}.${selectedNetwork.clamped ? ` This is the part of ${selectedNetwork.network} we can scan at once.` : ''}`
      : 'This server is not on a network that can be scanned (for example, it runs in a Docker bridge network). Scan an IP range instead, or set the discovery network in Settings.';

  return (
    <>
      {/* Scan settings */}
      <form className="px-6 py-5 border-b border-border space-y-4" onSubmit={startScan} data-testid="add-camera-scan-form">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <SegmentedControl label="Where to look" value={mode} onChange={(value) => { setMode(value); setFormError(''); }}
            options={[
              { value: 'auto', label: 'Auto' },
              { value: 'range', label: 'IP range' },
            ]} />
          <Button variant="ghost" size="sm" id="add-camera-manual-link" onClick={onManual} disabled={busy}>
            Enter address manually
          </Button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-x-6 gap-y-4">
          {mode === 'auto' ? (
            <Field label="Network" htmlFor="add-camera-network" hint={networksError || autoHint}>
              <Select id="add-camera-network" value={networkCidr} disabled={busy || networks === null || scannableNetworks.length === 0}
                onChange={(event) => setNetworkCidr(event.currentTarget.value)}>
                {scannableNetworks.length === 0 && <option value="">No network found</option>}
                {scannableNetworks.map((network) => (
                  <option key={`${network.source}-${network.scanCidr}`} value={network.scanCidr}>{networkOptionLabel(network)}</option>
                ))}
              </Select>
            </Field>
          ) : (
            <Field label="IP range" htmlFor="add-camera-start-ip"
              error={rangeError}
              hint={startIp && endIp && rangeCheck.valid ? `${rangeCheck.hostCount} address${rangeCheck.hostCount === 1 ? '' : 'es'}` : 'Up to 1024 private LAN addresses'}>
              <div className="flex items-center gap-2">
                <Input id="add-camera-start-ip" class="font-mono" placeholder="192.168.1.1" value={startIp} disabled={busy}
                  aria-label="Start IP" onInput={(event) => setStartIp(event.currentTarget.value)} />
                <span className="text-muted-foreground text-sm" aria-hidden="true">to</span>
                <Input id="add-camera-end-ip" class="font-mono" placeholder="192.168.1.254" value={endIp} disabled={busy}
                  aria-label="End IP" onInput={(event) => setEndIp(event.currentTarget.value)} />
              </div>
            </Field>
          )}

          <Field label="Camera login" htmlFor="add-camera-username"
            hint="Tried on every camera found. Cameras that reject it can be given their own login.">
            <div className="grid grid-cols-2 gap-2">
              <Input id="add-camera-username" placeholder="Username" autoComplete="off" value={username} disabled={busy}
                aria-label="Username" onInput={(event) => setUsername(event.currentTarget.value)} />
              <PasswordInput id="add-camera-password" value={password} disabled={busy}
                onInput={(event) => setPassword(event.currentTarget.value)} />
            </div>
          </Field>
        </div>

        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground select-none">More options</summary>
          <div className="mt-3 max-w-xs">
            <Field label="RTSP port" htmlFor="add-camera-rtsp-port" error={portCheck.valid ? '' : portCheck.error}
              hint={`Leave empty for ${DEFAULT_RTSP_PORT}`}>
              <Input id="add-camera-rtsp-port" class="font-mono" inputMode="numeric" placeholder={String(DEFAULT_RTSP_PORT)}
                value={customPort} disabled={busy} onInput={(event) => setCustomPort(event.currentTarget.value)} />
            </Field>
          </div>
        </details>

        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          {scanning ? (
            <Button icon={<Icon name="stop" />} onClick={cancelScan}>Stop scan</Button>
          ) : (
            <Button type="submit" variant="primary" id="add-camera-scan-btn" class="min-w-[8rem]" icon={<Icon name="search" />}
              disabled={busy || (mode === 'auto' && !selectedNetwork)}>
              Scan
            </Button>
          )}
          {formError ? (
            <p className="text-sm text-destructive" role="alert">{formError}</p>
          ) : (
            <p className="text-sm text-muted-foreground">Looks for ONVIF and RTSP cameras and checks the login on each.</p>
          )}
        </div>
      </form>

      {/* Progress and results */}
      <DialogBody className="space-y-4" aria-live="polite">
        {scanning && (
          <div className="rounded-lg border border-border p-4" data-testid="add-camera-scan-progress">
            <div className="flex items-center justify-between gap-3 text-sm">
              <div className="flex items-center gap-2 font-medium">
                <Spinner size="xs" />
                Scanning <span className="font-mono font-normal">{scan.startIp} – {scan.endIp}</span>
              </div>
              <span className="tabular-nums font-semibold">{percent}%</span>
            </div>
            <ProgressBar className="mt-3" value={percent} label="Scan progress" />
            <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
              <span className={`flex items-center gap-1.5 ${probingDone ? '' : 'text-foreground font-medium'}`}>
                {probingDone ? <Icon name="check" size={14} className="text-success" /> : <span className="w-1.5 h-1.5 rounded-full bg-primary" />}
                1. Find cameras · {scan.scannedHosts}/{scan.totalHosts} addresses
              </span>
              <span className={`flex items-center gap-1.5 ${probingDone ? 'text-foreground font-medium' : ''}`}>
                <span className={`w-1.5 h-1.5 rounded-full ${probingDone ? 'bg-primary' : 'bg-muted-foreground/40'}`} />
                2. Check login · {scan.processed}/{scan.candidates}
              </span>
              <span className="ml-auto tabular-nums">{scan.candidates} found</span>
            </div>
          </div>
        )}

        {scan?.error && <Banner tone="danger">Scan error: {scan.error}</Banner>}
        {scan?.cancelled && !scanning && (
          <Banner tone="warning" icon="info">Scan stopped. Cameras found before stopping are listed below.</Banner>
        )}

        {!scan?.scanId && !scanning && (
          <EmptyState icon="radar" title="Find cameras on your network" data-testid="add-camera-empty">
            Enter the cameras' login and press Scan.
          </EmptyState>
        )}
        {scan?.completed && devices.length === 0 && !scan.cancelled && !scan.error && (
          <EmptyState title="No cameras found.">
            Check that the cameras are powered on and reachable from this server, try an IP range, or{' '}
            <button type="button" className="underline hover:text-foreground" onClick={onManual}>enter an address</button>.
          </EmptyState>
        )}

        {devices.length > 0 && (
          <section>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <h4 className="text-sm font-semibold mr-1" data-testid="add-camera-summary">
                {devices.length} camera{devices.length === 1 ? '' : 's'} found
                {scan?.startIp ? <span className="font-normal text-muted-foreground"> in {scan.startIp} – {scan.endIp}</span> : null}
              </h4>
              {addedCount > 0 && <Badge tone="muted">{addedCount} added</Badge>}
              {attentionCount > 0 && <Badge tone="warning">{attentionCount} need attention</Badge>}
            </div>

            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="ui-table min-w-full" data-testid="add-camera-results">
                <thead>
                  <tr>
                    <th className="w-10">
                      <Checkbox aria-label="Select all" checked={allSelected}
                        disabled={selectableDevices.length === 0 || busy} onChange={toggleAll} />
                    </th>
                    <th>Name</th>
                    <th>Camera</th>
                    <th>Address</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {devices.map((device) => {
                    const connection = connections[device.ip];
                    const selectable = isDeviceSelectable(device, connection);
                    const isSelected = selectable && selected.has(device.ip);
                    const label = deviceStatusLabel(device, connection);
                    const addedName = connection?.state === 'connected' ? connection.name : (device.alreadyAdded ? device.alreadyAddedAs : '');
                    const detail = connection?.state === 'failed' ? connection.message : (addedName ? '' : device.message);
                    const brandKnown = device.brand && device.brand !== 'Unknown';
                    const modelKnown = device.model && device.model !== 'Unknown';
                    const canFixLogin = requiresLogin(device) && !device.alreadyAdded && !connection && !scanning;
                    const needsPath = device.authStatus === 'needs_rtsp_path' && !device.alreadyAdded && !connection && !scanning;
                    return (
                      <tr key={device.ip} data-ip={device.ip} className={addedName ? 'text-muted-foreground' : ''}>
                        <td className="align-top">
                          <Checkbox aria-label={`Select ${device.ip}`} checked={isSelected}
                            disabled={!selectable || busy} onChange={() => toggleOne(device.ip)} />
                        </td>
                        <td className="align-top min-w-[12rem]">
                          {addedName ? (
                            <div>
                              <div className="font-medium">{addedName}</div>
                              <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs text-primary hover:underline"
                                data-testid="add-camera-edit-link" onClick={() => onEditCamera?.(addedName)}>
                                <Icon name="edit" size={12} /> Edit settings
                              </button>
                            </div>
                          ) : (
                            <Input size="sm" aria-label={`Name for ${device.ip}`} value={names[device.ip] || ''}
                              disabled={busy || connection?.state === 'connecting'}
                              onInput={(event) => {
                                const value = event.currentTarget.value;
                                setNames((current) => ({ ...current, [device.ip]: value }));
                              }} />
                          )}
                        </td>
                        <td className="align-top">
                          <div className="flex items-center gap-2">
                            <span className={brandKnown ? 'text-foreground' : 'text-muted-foreground'}>{brandKnown ? device.brand : 'Unknown brand'}</span>
                            <Badge tone={device.protocol === 'onvif' ? 'info' : 'muted'}>{device.protocol === 'onvif' ? 'ONVIF' : 'RTSP'}</Badge>
                          </div>
                          <div className="text-xs text-muted-foreground">{modelKnown ? device.model : 'Model not reported'}</div>
                        </td>
                        <td className="align-top">
                          <div className="font-mono text-foreground">{device.ip}</div>
                          <div className="text-xs text-muted-foreground">Port {devicePortLabel(device)}</div>
                        </td>
                        <td className="align-top">
                          <StatusBadge label={label} />
                          {detail && <p className="mt-1 text-xs text-muted-foreground max-w-sm leading-snug">{detail}</p>}
                          {canFixLogin && (
                            <Button size="xs" class="mt-2" icon={<Icon name="key" size={14} />} disabled={busy}
                              onClick={() => retryRowCredentials(device)}>
                              Enter login
                            </Button>
                          )}
                          {needsPath && (
                            <RtspPathEditor device={device} edit={pathEdits[device.ip] || {}} disabled={busy}
                              onChange={(fields) => setPathEdits((current) => ({ ...current, [device.ip]: { ...current[device.ip], ...fields } }))}
                              onTest={() => testRtspPath(device)} />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </DialogBody>

      <DialogFooter align="between">
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          {devices.length > 0 && <span>{connecting ? 'Adding cameras…' : `${selectedCount} of ${selectableDevices.length} selected`}</span>}
          {devices.length > 0 && folders.length > 0 && (
            <label className="flex items-center gap-2">
              <span>Folder</span>
              <Select size="sm" id="add-camera-folder" value={folderId} disabled={busy} className="!w-auto"
                onChange={(event) => setFolderId(event.currentTarget.value)}>
                <option value="">None</option>
                {folders.map((folder) => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
              </Select>
            </label>
          )}
        </div>
        <Button variant="primary" id="add-camera-add-selected-btn" loading={connecting} icon={<Icon name="plus" />}
          disabled={selectedCount === 0 || busy} onClick={addSelected}>
          {connecting ? 'Adding…' : selectedCount ? `Add ${selectedCount} camera${selectedCount === 1 ? '' : 's'}` : 'Add cameras'}
        </Button>
      </DialogFooter>

      <CredentialDialog
        request={credentialRequest}
        onSubmit={(value) => finishCredentialRequest(value)}
        onCancel={() => finishCredentialRequest(null)}
      />
    </>
  );
}

/* ------------------------------------------------------------------------- */

const EMPTY_MANUAL = { name: '', host: '', username: 'admin', password: '', useUrl: false, mainUrl: '', subUrl: '' };

function ManualPanel({ existingNames, folders, initialHost, initialFolderId, onCamerasAdded, onEditCamera, onBack }) {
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
    await fetchJSON('/api/streams', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      timeout: 45000,
      retries: 0,
    });
    await onCamerasAdded?.([payload.name], folderId);
    setAdded(payload.name);
    setForm((current) => ({ ...EMPTY_MANUAL, username: current.username }));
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
    <DialogBody as="form" onSubmit={submit} data-testid="add-camera-manual-form">
      <Button variant="ghost" size="sm" class="-ml-2 mb-3" icon={<Icon name="back" />} onClick={onBack} disabled={busy}
        id="add-camera-back-link">
        Back to network scan
      </Button>

      <div className="max-w-xl space-y-4">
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

        <Checkbox label="Use RTSP URL instead" id="add-camera-use-url" checked={form.useUrl} disabled={busy}
          onChange={(event) => { set({ useUrl: event.currentTarget.checked }); setNotice(''); }} />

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

        <div className="flex items-center gap-3 pt-1">
          <Button type="submit" variant="primary" id="add-camera-submit" loading={busy} icon={<Icon name="plus" />} disabled={busy}>
            {busy ? stage || 'Working…' : allowUntested ? 'Add anyway' : 'Add camera'}
          </Button>
          <p className="text-xs text-muted-foreground flex items-center gap-1">
            <Icon name="shield" size={14} /> Records 24/7 by default; change this in Edit.
          </p>
        </div>
      </div>
    </DialogBody>
  );
}

/* ------------------------------------------------------------------------- */

/**
 * @param {Object} props
 * @param {boolean} props.isOpen
 * @param {Function} props.onClose
 * @param {string[]} props.existingNames          current camera names
 * @param {Object[]} [props.folders]              camera folders ({id, name})
 * @param {Function} props.onCamerasAdded         async (names, folderId) after cameras were created
 * @param {Function} props.onEditCamera           (name) open a camera's Edit settings
 * @param {'discover'|'manual'} [props.initialView]  view to open on (default discover)
 * @param {string} [props.initialHost]            address to fill in the manual view
 * @param {string} [props.initialFolderId]        folder preselected for new cameras
 */
export function AddCameraDialog({
  isOpen, onClose, existingNames = [], folders = [], onCamerasAdded, onEditCamera,
  initialView = 'discover', initialHost = '', initialFolderId = '',
}) {
  const [view, setView] = useState(initialView === 'manual' ? 'manual' : 'discover');

  useEffect(() => {
    if (isOpen) setView(initialView === 'manual' ? 'manual' : 'discover');
  }, [isOpen, initialView]);

  if (!isOpen) return null;

  return (
    <Dialog size="full" id="add-camera-dialog" title="Add Camera" onClose={onClose}
      description={view === 'discover'
        ? 'Find ONVIF and RTSP cameras on your network, or enter one by address.'
        : 'Add one camera by its address and login.'}>
      {/* Both stay mounted so switching views keeps scan results and typed values */}
      <div className={view === 'discover' ? 'flex flex-col flex-1 min-h-0' : 'hidden'}>
        <DiscoverPanel isOpen={isOpen} existingNames={existingNames} folders={folders} initialFolderId={initialFolderId}
          onCamerasAdded={onCamerasAdded} onEditCamera={onEditCamera} onManual={() => setView('manual')} />
      </div>
      <div className={view === 'manual' ? 'flex flex-col flex-1 min-h-0' : 'hidden'}>
        <ManualPanel existingNames={existingNames} folders={folders} initialHost={initialHost} initialFolderId={initialFolderId}
          onCamerasAdded={onCamerasAdded} onEditCamera={onEditCamera} onBack={() => setView('discover')} />
      </div>
    </Dialog>
  );
}
