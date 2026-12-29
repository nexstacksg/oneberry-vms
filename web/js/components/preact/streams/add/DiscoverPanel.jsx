import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { fetchJSON } from '../../../../query-client.js';
import {
  Badge,
  Banner,
  Button,
  Checkbox,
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
} from '../../../ui/index.js';
import {
  DEFAULT_RTSP_PORT,
  connectSelectedDevices,
  devicePortLabel,
  deviceStatusLabel,
  SCAN_GROUPS,
  describeMoves,
  restoreScanDevice,
  runLimited,
  scanGroup,
  validateIpRange,
  validatePort,
} from '../../../../utils/subnet-scan-utils.js';
import { applyCredentialsToStreamUrl } from '../../../../utils/discovered-stream-utils.js';
import {
  buildRtspUrlFromPath,
  networkOptionLabel,
  pickSuggestedNetwork,
  suggestDeviceNames,
  validateNewCameraNames,
} from '../../../../utils/add-camera-utils.js';
import { ScanGroupActions } from './ScanGroupActions.jsx';

const SCAN_API = '/api/discovery/subnet-scan';
const POLL_INTERVAL_MS = 1000;
const BULK_LIMIT = 3; // cameras checked at a time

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

export function DiscoverPanel({ existingNames, folders, initialFolderId, onCamerasAdded, onEditCamera, onManual, isOpen, refreshKey }) {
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
  const [group, setGroup] = useState(null);           // null = the first one with cameras
  const [unticked, setUnticked] = useState(() => new Set());
  const [working, setWorking] = useState(() => new Set()); // IPs a bulk action is checking
  const [rowErrors, setRowErrors] = useState({});     // ip -> why the last bulk action failed
  const [notice, setNotice] = useState('');           // what the last bulk action did
  const [connections, setConnections] = useState({}); // ip -> {state, message, name}
  const [connecting, setConnecting] = useState(false);
  const rowCredentials = useRef({});                  // ip -> {username, password} that this camera accepted
  const scanLogin = useRef(null);
  const pollTimer = useRef(null);
  const pollVersion = useRef(0);
  const [starting, setStarting] = useState(false);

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

  // A camera added by address may be one of the results
  useEffect(() => {
    if (!refreshKey) return;
    stopPolling();
    poll();
  }, [refreshKey, poll]);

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
    setGroup(null);
    setUnticked(new Set());
    setRowErrors({});
    setNotice('');
    setServerDevices([]);
    scanLogin.current = null;
    setConnections({});
    setOverrides({});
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

  const inGroup = (value) => devices.filter((device) => scanGroup(device, connections[device.ip], scanning) === value);
  const counts = Object.fromEntries(SCAN_GROUPS.map(({ value }) => [value, inGroup(value).length]));
  const activeGroup = group || SCAN_GROUPS.find(({ value }) => counts[value] > 0)?.value || 'ready';
  const rows = inGroup(activeGroup);
  const ticked = (list) => list.filter((device) => !unticked.has(device.ip));
  const tickedRows = ticked(rows);
  const readyTicked = ticked(inGroup('ready'));

  const setTicked = (ips, on) => setUnticked((current) => {
    const next = new Set(current);
    ips.forEach((ip) => (on ? next.delete(ip) : next.add(ip)));
    return next;
  });

  const setConnection = (ip, value) => setConnections((current) => ({ ...current, [ip]: value }));

  // Run one action on every ticked camera of the group. The task returns the
  // group the camera is in now; an error stays on its row.
  const runOnTicked = async (task) => {
    const targets = tickedRows;
    setGroup(activeGroup);
    setNotice('');
    setRowErrors({});
    setWorking(new Set(targets.map((device) => device.ip)));
    const groups = await runLimited(targets, BULK_LIMIT, async (device) => {
      try {
        return await task(device);
      } catch (error) {
        setRowErrors((current) => ({ ...current, [device.ip]: error.message || 'The camera could not be checked' }));
        return '';
      } finally {
        setWorking((current) => {
          const next = new Set(current);
          next.delete(device.ip);
          return next;
        });
      }
    });
    setNotice(describeMoves(groups, activeGroup));
  };

  const checkLogin = async (device, credentials) => {
    const updated = await authenticate(device.ip, credentials);
    if (updated.authStatus !== 'credentials_failed') rowCredentials.current[device.ip] = credentials;
    updateDevice(updated);
    setConnection(device.ip, null);
    return scanGroup(updated);
  };

  const tryLogin = (credentials) => runOnTicked((device) => checkLogin(device, credentials));

  const tryAgain = () => runOnTicked((device) => {
    // A path entered here is known to work: only adding the camera failed
    if (overrides[device.ip]) {
      setConnection(device.ip, null);
      return 'ready';
    }
    const credentials = rowCredentials.current[device.ip] || scanLogin.current?.credentials;
    if (credentials) return checkLogin(device, credentials);
    updateDevice({ ...device, authStatus: 'login_required', message: 'Enter the camera login to check it again.' });
    setConnection(device.ip, null);
    return 'login';
  });

  const testPath = ({ main, sub }) => runOnTicked(async (device) => {
    const port = device.rtspPort || DEFAULT_RTSP_PORT;
    const mainUrl = buildRtspUrlFromPath(device.ip, port, main);
    const credentials = rowCredentials.current[device.ip] || scanLogin.current?.credentials;
    if (!credentials) throw new Error('Scan again to enter the camera login');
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
    if (!data?.success) throw new Error(data?.message || 'The camera did not send video on this path');
    setOverrides((current) => ({
      ...current,
      [device.ip]: {
        authStatus: 'ready',
        streamUrl: mainUrl,
        typedPath: true,
        subStreamUrl: buildRtspUrlFromPath(device.ip, port, sub),
        width: data.info?.width || 0,
        height: data.info?.height || 0,
        message: 'Stream path entered here',
      },
    }));
    return 'ready';
  });

  const addReady = async () => {
    const chosen = readyTicked;
    if (chosen.length === 0) return;
    const chosenNames = {};
    chosen.forEach((device) => { chosenNames[device.ip] = String(names[device.ip] || '').trim(); });
    setGroup('ready');
    setNotice('');
    const nameError = validateNewCameraNames(Object.values(chosenNames), existingNames);
    if (nameError) { setFormError(nameError); return; }
    setFormError('');
    setConnecting(true);

    const results = await connectSelectedDevices(chosen, {
      commonCredentials: scanLogin.current?.credentials,
      existingNames,
      deviceNames: chosenNames,
      deviceCredentials: rowCredentials.current,
      createStream: (payload) => fetchJSON('/api/streams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        timeout: 45000,
        retries: 0,
      }),
      onUpdate: setConnection,
    });

    setConnecting(false);
    const added = Object.values(results).filter((result) => result.state === 'connected').map((result) => result.name);
    setNotice(describeMoves(Object.values(results).map(({ state }) => (state === 'failed' ? 'check' : 'added')), 'ready'));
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
  const attentionCount = counts.login + counts.path + counts.check;
  const pendingCount = devices.length - Object.values(counts).reduce((sum, count) => sum + count, 0);
  const rangeError = startIp && endIp && !rangeCheck.valid ? rangeCheck.error : '';
  const probingDone = scan?.phase !== 'probing';
  const busy = starting || scanning || connecting || working.size > 0;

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
          <Button variant="ghost" size="sm" id="add-camera-manual-link" onClick={() => onManual()} disabled={busy}>
            Enter address manually
          </Button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem] gap-x-6 gap-y-4">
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
            hint="Tried on every camera found. Cameras that reject it can get another login after the scan.">
            <div className="grid grid-cols-2 gap-2">
              <Input id="add-camera-username" placeholder="Username" autoComplete="off" value={username} disabled={busy}
                aria-label="Username" onInput={(event) => setUsername(event.currentTarget.value)} />
              <PasswordInput id="add-camera-password" value={password} disabled={busy}
                onInput={(event) => setPassword(event.currentTarget.value)} />
            </div>
          </Field>

          <Field label="RTSP port" htmlFor="add-camera-rtsp-port" error={portCheck.valid ? '' : 'Use 1–65535'}
            hint={`Default ${DEFAULT_RTSP_PORT}`}>
            <Input id="add-camera-rtsp-port" class="font-mono" inputMode="numeric" placeholder={String(DEFAULT_RTSP_PORT)}
              value={customPort} disabled={busy} onInput={(event) => setCustomPort(event.currentTarget.value)} />
          </Field>
        </div>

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
            <button type="button" className="underline hover:text-foreground" onClick={() => onManual()}>enter an address</button>.
          </EmptyState>
        )}

        {devices.length > 0 && (
          <section>
            <div className="flex flex-wrap items-center gap-2 mb-3">
              <h4 className="text-sm font-semibold mr-1" data-testid="add-camera-summary">
                {devices.length} camera{devices.length === 1 ? '' : 's'} found
                {scan?.startIp ? <span className="font-normal text-muted-foreground"> in {scan.startIp} – {scan.endIp}</span> : null}
              </h4>
              {pendingCount > 0 && <Badge tone="muted">{pendingCount} still being checked</Badge>}
            </div>

            <div className="mb-3 max-w-full overflow-x-auto">
              <SegmentedControl label="Camera groups" value={activeGroup} disabled={working.size > 0}
                onChange={(value) => { setGroup(value); setNotice(''); }}
                options={SCAN_GROUPS.map(({ value, label }) => ({ value, label: `${label} ${counts[value]}` }))} />
            </div>

            {rows.length > 0 && (
              <ScanGroupActions key={activeGroup} group={activeGroup} count={tickedRows.length} disabled={busy}
                working={working.size > 0} username={username} onLogin={tryLogin} onPath={testPath} onRetry={tryAgain} />
            )}
            {notice && <p className="mb-3 text-sm" data-testid="add-camera-notice">{notice}</p>}

            {rows.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground" data-testid="add-camera-group-empty">No cameras here.</p>
            ) : (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="ui-table min-w-full" data-testid="add-camera-results">
                <thead>
                  <tr>
                    <th className="w-10">
                      {activeGroup !== 'added' && (
                        <Checkbox aria-label="Select all" checked={tickedRows.length === rows.length}
                          indeterminate={tickedRows.length > 0 && tickedRows.length < rows.length} disabled={busy}
                          onChange={() => setTicked(rows.map((device) => device.ip), tickedRows.length < rows.length)} />
                      )}
                    </th>
                    <th>Name</th>
                    <th>Camera</th>
                    <th>Address</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((device) => {
                    const connection = connections[device.ip];
                    const label = working.has(device.ip) ? 'Checking…' : deviceStatusLabel(device, connection);
                    const addedName = connection?.state === 'connected' ? connection.name : (device.alreadyAdded ? device.alreadyAddedAs : '');
                    const detail = addedName ? '' : rowErrors[device.ip] || (connection?.state === 'failed' ? connection.message : device.message);
                    const brandKnown = device.brand && device.brand !== 'Unknown';
                    const modelKnown = device.model && device.model !== 'Unknown';
                    return (
                      <tr key={device.ip} data-ip={device.ip} className={addedName ? 'text-muted-foreground' : ''}>
                        <td className="align-top">
                          {activeGroup !== 'added' && (
                            <Checkbox aria-label={`Select ${device.ip}`} checked={!unticked.has(device.ip)}
                              disabled={busy} onChange={() => setTicked([device.ip], unticked.has(device.ip))} />
                          )}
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
                          {activeGroup === 'check' && (
                            <button type="button" className="mt-1 text-xs text-primary hover:underline" disabled={busy}
                              onClick={() => onManual(device.ip)}>
                              Enter address manually
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            )}
          </section>
        )}
      </DialogBody>

      <DialogFooter align="between">
        <div className="flex items-center gap-3 text-sm text-muted-foreground">
          {devices.length > 0 && <span>{connecting ? 'Adding cameras…' : attentionCount ? `${attentionCount} more need${attentionCount === 1 ? 's' : ''} attention` : ''}</span>}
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
          disabled={readyTicked.length === 0 || busy} onClick={addReady}>
          {connecting ? 'Adding…' : readyTicked.length ? `Add ${readyTicked.length} ready camera${readyTicked.length === 1 ? '' : 's'}` : 'Add cameras'}
        </Button>
      </DialogFooter>
    </>
  );
}
