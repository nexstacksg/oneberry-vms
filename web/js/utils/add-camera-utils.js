/**
 * Add Camera dialog helpers: which network Auto scans, the RTSP URLs typed
 * for a camera whose stream path could not be found, and the camera that
 * POST /api/streams creates from a camera found at a typed address.
 */

import { buildDiscoveredStreamPayload } from './discovered-stream-utils.js';
import { DEFAULT_RTSP_PORT, makeCameraName } from './subnet-scan-utils.js';

/**
 * The network Auto should scan by default: the one set in Settings if any,
 * otherwise the first network the server can scan.
 * @param {Object[]} networks  GET /api/discovery/networks `networks`
 * @returns {Object|null}
 */
export function pickSuggestedNetwork(networks) {
  const scannable = (Array.isArray(networks) ? networks : []).filter((network) => network?.scannable);
  return scannable.find((network) => network.source === 'settings') || scannable[0] || null;
}

/** Text for one network in the Auto picker, e.g. "192.168.1.0/24 · eth0 (this server: 192.168.1.20)" */
export function networkOptionLabel(network) {
  if (!network) return '';
  const where = network.source === 'settings' ? 'from Settings' : network.interface;
  const scope = network.clamped ? ` · scans ${network.scanCidr}` : '';
  return `${network.network} · ${where}${scope}`;
}

/**
 * A full stream URL from what was typed for a camera: either a whole
 * rtsp:// URL, or just its path ("Streaming/Channels/101", "/live").
 * @returns {string} '' when nothing was typed
 */
export function buildRtspUrlFromPath(ip, port, pathOrUrl) {
  const text = String(pathOrUrl || '').trim();
  if (!text) return '';
  if (/^rtsps?:\/\//i.test(text)) return text;
  const rtspPort = Number(port) || DEFAULT_RTSP_PORT;
  return `rtsp://${ip}:${rtspPort}/${text.replace(/^\/+/, '')}`;
}

/** Whether a typed host is plausible (IPv4 or host name, no scheme/path/port) */
export function isValidHost(host) {
  const text = String(host || '').trim();
  if (!text || text.length > 253) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(text)) {
    return text.split('.').every((octet) => Number(octet) <= 255);
  }
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/i.test(text);
}

/** Whether a string is a complete RTSP URL with a host */
export function isRtspUrl(url) {
  return /^rtsps?:\/\/[^/\s]+/i.test(String(url || '').trim());
}

/**
 * Validate the camera names chosen in the results list before adding.
 * @param {string[]} names           names about to be created
 * @param {string[]} existingNames   names already in use
 * @returns {string} error message, or '' when all are fine
 */
export function validateNewCameraNames(names, existingNames = []) {
  const taken = new Set(existingNames.map((name) => String(name).toLowerCase()));
  const seen = new Set();
  for (const raw of names) {
    const name = String(raw || '').trim();
    if (!name) return 'Every camera needs a name';
    if (name.length > 100) return `"${name}" is too long (at most 100 characters)`;
    const key = name.toLowerCase();
    if (taken.has(key)) return `A camera named "${name}" already exists`;
    if (seen.has(key)) return `Two cameras are named "${name}"`;
    seen.add(key);
  }
  return '';
}

/**
 * Suggested names for scan results, keyed by IP. Names already chosen (or
 * edited) are kept; new devices get a free name.
 * @param {Object[]} devices         scan results
 * @param {Object<string,string>} current  names already in the list
 * @param {string[]} existingNames   camera names already in use
 * @returns {Object<string,string>}
 */
export function suggestDeviceNames(devices, current = {}, existingNames = []) {
  const taken = new Set(existingNames.map((name) => String(name).toLowerCase()));
  Object.values(current).forEach((name) => taken.add(String(name).toLowerCase()));
  const next = { ...current };
  for (const device of devices) {
    if (!device || device.alreadyAdded || next[device.ip]) continue;
    next[device.ip] = makeCameraName(device, taken);
  }
  return next;
}

/**
 * POST /api/streams payload for one camera found by POST /api/discovery/probe-host.
 * @param {Object} device   probe-host result (ready)
 * @param {Object} options
 * @param {string} options.name
 * @param {string} options.username
 * @param {string} options.password
 */
export function buildProbedCameraPayload(device, { name, username, password }) {
  return buildDiscoveredStreamPayload({
    name,
    streamUrl: device.streamUrl,
    secondaryUrl: device.subStreamUrl || '',
    username,
    password,
    isOnvif: device.protocol === 'onvif' && device.onvifLogin === true,
    onvifProfile: device.profileToken || '',
    onvifPort: device.onvifPort,
    width: device.width || 0,
    height: device.height || 0,
  });
}

/**
 * POST /api/streams payload for a camera entered as RTSP URLs.
 */
export function buildUrlCameraPayload({ name, mainUrl, subUrl, username, password, overrideLogin = false }) {
  return buildDiscoveredStreamPayload({
    name,
    streamUrl: mainUrl,
    preserveLogin: !overrideLogin,
    secondaryUrl: subUrl || '',
    username,
    password,
  });
}
