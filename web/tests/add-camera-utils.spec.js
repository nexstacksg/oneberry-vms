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
} from '../js/utils/add-camera-utils.js';

const network = (extra = {}) => ({
  source: 'interface', interface: 'eth0', address: '192.168.1.20', network: '192.168.1.0/24',
  scanCidr: '192.168.1.0/24', clamped: false, scannable: true, hostCount: 254, ...extra,
});

describe('pickSuggestedNetwork', () => {
  it('prefers the network set in Settings', () => {
    const settings = network({ source: 'settings', interface: '', network: '10.0.5.0/24', scanCidr: '10.0.5.0/24' });
    expect(pickSuggestedNetwork([network(), settings])).toBe(settings);
  });
  it('skips networks that cannot be scanned', () => {
    const publicNet = network({ scannable: false, network: '203.0.113.0/24', scanCidr: '203.0.113.0/24' });
    const lan = network({ interface: 'eth1' });
    expect(pickSuggestedNetwork([publicNet, lan])).toBe(lan);
  });
  it('returns null when nothing can be scanned', () => {
    expect(pickSuggestedNetwork([network({ scannable: false })])).toBeNull();
    expect(pickSuggestedNetwork(undefined)).toBeNull();
  });
});

describe('networkOptionLabel', () => {
  it('names the interface, and the /24 scanned on a large network', () => {
    expect(networkOptionLabel(network())).toBe('192.168.1.0/24 · eth0');
    expect(networkOptionLabel(network({ network: '10.0.0.0/16', scanCidr: '10.0.4.0/24', clamped: true })))
      .toBe('10.0.0.0/16 · eth0 · scans 10.0.4.0/24');
    expect(networkOptionLabel(network({ source: 'settings' }))).toContain('from Settings');
  });
});

describe('buildRtspUrlFromPath', () => {
  it('builds a URL from a path', () => {
    expect(buildRtspUrlFromPath('192.168.1.64', 554, 'stream1')).toBe('rtsp://192.168.1.64:554/stream1');
    expect(buildRtspUrlFromPath('192.168.1.64', 8554, '/live/main')).toBe('rtsp://192.168.1.64:8554/live/main');
  });
  it('keeps a full URL as typed', () => {
    expect(buildRtspUrlFromPath('192.168.1.64', 554, ' rtsp://10.0.0.2:554/x ')).toBe('rtsp://10.0.0.2:554/x');
  });
  it('returns empty for nothing typed', () => {
    expect(buildRtspUrlFromPath('192.168.1.64', 554, '  ')).toBe('');
  });
});

describe('isValidHost / isRtspUrl', () => {
  it('accepts IPv4 addresses and host names', () => {
    expect(isValidHost('192.168.1.64')).toBe(true);
    expect(isValidHost('cam-gate.local')).toBe(true);
  });
  it('rejects URLs, ports and bad addresses', () => {
    expect(isValidHost('rtsp://192.168.1.64')).toBe(false);
    expect(isValidHost('192.168.1.64:554')).toBe(false);
    expect(isValidHost('192.168.1.300')).toBe(false);
    expect(isValidHost('')).toBe(false);
  });
  it('recognises RTSP URLs', () => {
    expect(isRtspUrl('rtsp://192.168.1.64/stream1')).toBe(true);
    expect(isRtspUrl('http://192.168.1.64/')).toBe(false);
  });
});

describe('validateNewCameraNames', () => {
  it('accepts unique names', () => {
    expect(validateNewCameraNames(['Gate', 'Lobby'], ['Car park'])).toBe('');
  });
  it('rejects empty, existing and duplicate names', () => {
    expect(validateNewCameraNames(['Gate', ' '], [])).toMatch(/needs a name/);
    expect(validateNewCameraNames(['car park'], ['Car park'])).toMatch(/already exists/);
    expect(validateNewCameraNames(['Gate', 'gate'], [])).toMatch(/Two cameras/);
  });
});

describe('suggestDeviceNames', () => {
  const devices = [
    { ip: '192.168.1.10', brand: 'Hikvision' },
    { ip: '192.168.1.11', brand: 'Unknown' },
    { ip: '192.168.1.12', brand: 'Axis', alreadyAdded: true },
  ];
  it('names new cameras and skips added ones', () => {
    expect(suggestDeviceNames(devices, {}, ['hikvision-192-168-1-10'])).toEqual({
      '192.168.1.10': 'hikvision-192-168-1-10-2',
      '192.168.1.11': 'camera-192-168-1-11',
    });
  });
  it('keeps names that were already shown or edited', () => {
    expect(suggestDeviceNames(devices, { '192.168.1.10': 'Gate' })['192.168.1.10']).toBe('Gate');
  });
});

describe('payloads', () => {
  it('adds an ONVIF camera found at an address with main and sub streams and the ONVIF login', () => {
    const payload = buildProbedCameraPayload({
      protocol: 'onvif', onvifLogin: true, onvifPort: 8080, profileToken: 'Profile_1',
      streamUrl: 'rtsp://192.168.1.64:554/main', subStreamUrl: 'rtsp://192.168.1.64:554/sub', width: 1920, height: 1080,
    }, { name: 'Gate', username: 'admin', password: 'pw' });
    expect(payload).toMatchObject({
      name: 'Gate',
      url: 'rtsp://admin:pw@192.168.1.64:554/main',
      secondary_url: 'rtsp://admin:pw@192.168.1.64:554/sub',
      record: false,
      isOnvif: true,
      onvif_username: 'admin',
      onvif_profile: 'Profile_1',
      onvif_port: 8080,
      width: 1920,
    });
    expect(payload.detection_based_recording).toBeUndefined();
  });
  it('preserves independent URL logins unless the user overrides them', () => {
    const input = {
      name: 'Gate', mainUrl: 'rtsp://viewer:p%40ss@10.0.0.5/main', subUrl: 'rtsp://tile:low@10.0.0.5/sub',
      username: 'admin', password: '',
    };
    expect(buildUrlCameraPayload(input)).toMatchObject({ url: input.mainUrl, secondary_url: input.subUrl });
    expect(buildUrlCameraPayload({ ...input, overrideLogin: true })).toMatchObject({
      url: 'rtsp://admin@10.0.0.5/main', secondary_url: 'rtsp://admin@10.0.0.5/sub',
    });
  });

  it('adds a camera from typed URLs without ONVIF', () => {
    const payload = buildUrlCameraPayload({
      name: 'Lobby', mainUrl: 'rtsp://10.0.0.5/live', subUrl: '', username: 'u', password: 'p',
    });
    expect(payload).toMatchObject({ url: 'rtsp://u:p@10.0.0.5/live', secondary_url: '', isOnvif: false, record: false });
  });
});
