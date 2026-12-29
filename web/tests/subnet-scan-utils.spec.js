import {
  connectSelectedDevices,
  devicePortLabel,
  deviceStatusLabel,
  ipToNumber,
  describeMoves,
  makeCameraName,
  restoreScanDevice,
  runLimited,
  scanGroup,
  validateIpRange,
  validatePort,
} from '../js/utils/subnet-scan-utils.js';
import { applyCredentialsToStreamUrl, buildDiscoveredStreamPayload } from '../js/utils/discovered-stream-utils.js';

const onvifDevice = (ip, extra = {}) => ({
  ip, protocol: 'onvif', brand: 'Hikvision', model: 'DS-2CD', onvifPort: 80, rtspPort: 554,
  onvifLogin: true, profileToken: 'Profile_1', authStatus: 'ready', alreadyAdded: false,
  streamUrl: `rtsp://${ip}:554/Streaming/Channels/101`, subStreamUrl: `rtsp://${ip}:554/Streaming/Channels/102`,
  width: 1920, height: 1080, message: '', ...extra,
});
const rtspDevice = (ip, extra = {}) => ({
  ip, protocol: 'rtsp', brand: 'Unknown', model: 'Unknown', rtspPort: 554, authStatus: 'ready',
  alreadyAdded: false, streamUrl: `rtsp://${ip}:554/live`, subStreamUrl: '', width: 0, height: 0, message: '', ...extra,
});

describe('IP range validation', () => {
  it('accepts a full /24 range', () => {
    expect(validateIpRange('172.16.3.1', '172.16.3.255')).toEqual({ valid: true, hostCount: 255 });
  });
  it('accepts a single address', () => {
    expect(validateIpRange('172.16.3.1', '172.16.3.1')).toEqual({ valid: true, hostCount: 1 });
  });
  it('rejects invalid addresses', () => {
    expect(validateIpRange('172.16.3.300', '172.16.3.1').error).toMatch(/Start IP/);
    expect(validateIpRange('172.16.3.1', 'abc').error).toMatch(/End IP/);
    expect(validateIpRange('172.16.3', '172.16.3.9').valid).toBe(false);
    expect(validateIpRange('', '172.16.3.9').valid).toBe(false);
    expect(ipToNumber('01.2.3.4x')).toBeNull();
  });
  it('rejects start greater than end', () => {
    expect(validateIpRange('172.16.3.255', '172.16.3.1').error).toMatch(/greater/);
  });
  it('rejects too-large ranges', () => {
    expect(validateIpRange('0.0.0.0', '255.255.255.255').valid).toBe(false);
    expect(validateIpRange('10.0.0.0', '10.0.255.255').error).toMatch(/too large/);
    expect(validateIpRange('10.0.0.0', '10.0.3.255').valid).toBe(true); // exactly 1024
  });
  it('rejects public addresses', () => {
    expect(validateIpRange('8.8.8.1', '8.8.8.9').error).toMatch(/private/);
  });
  it('validates the port', () => {
    expect(validatePort('')).toEqual({ valid: true, port: 554 });
    expect(validatePort('8554')).toEqual({ valid: true, port: 8554 });
    expect(validatePort('0').valid).toBe(false);
    expect(validatePort('70000').valid).toBe(false);
    expect(validatePort('55.4').valid).toBe(false);
  });
});

describe('discovered device statuses', () => {
  it('shows an ONVIF device as Ready with both ports', () => {
    const device = onvifDevice('172.16.3.201');
    expect(deviceStatusLabel(device)).toBe('Ready');
    expect(devicePortLabel(device)).toBe('80/554');
  });
  it('shows an RTSP-only device with its RTSP port', () => {
    const device = rtspDevice('172.16.3.235');
    expect(devicePortLabel(device)).toBe('554');
  });
  it('groups every status by what to do next', () => {
    const group = (authStatus, extra, connection, scanning) =>
      scanGroup(rtspDevice('172.16.3.9', { authStatus, ...extra }), connection, scanning);
    expect(group('ready')).toBe('ready');
    expect(group('credentials_failed')).toBe('login');
    expect(group('login_required')).toBe('login');
    expect(group('needs_rtsp_path')).toBe('path');
    expect(group('busy')).toBe('check');
    expect(group('error')).toBe('check');
    expect(group('something_new')).toBe('check');
    // Not checked yet, or never because the scan was stopped
    expect(group('pending', {}, null, true)).toBe(null);
    expect(group('pending')).toBe('check');
    expect(group('ready', {}, { state: 'connecting' })).toBe('ready');
    expect(group('ready', {}, { state: 'failed' })).toBe('check');
    expect(group('ready', {}, { state: 'connected' })).toBe('added');
    expect(group('credentials_failed', { alreadyAdded: true }, { state: 'failed' })).toBe('added');
  });
  it('says where the cameras went', () => {
    expect(describeMoves(['ready', 'ready', 'path', 'login', ''], 'login'))
      .toBe('2 moved to Ready. 1 moved to Needs stream path. 2 still here.');
  });
  it('runs a few at a time and keeps the order', async () => {
    let running = 0;
    let most = 0;
    const results = await runLimited([1, 2, 3, 4, 5], 2, async (n) => {
      most = Math.max(most, ++running);
      await Promise.resolve();
      running--;
      return n * 2;
    });
    expect(results).toEqual([2, 4, 6, 8, 10]);
    expect(most).toBe(2);
  });
  it('needs a new login for restored rows', () => {
    const ready = onvifDevice('192.168.1.22');
    ['ready', 'needs_rtsp_path', 'busy', 'error'].forEach((authStatus) => {
      expect(restoreScanDevice({ ...ready, authStatus }).authStatus).toBe('login_required');
    });
    expect(restoreScanDevice({ ...ready, authStatus: 'pending' }).authStatus).toBe('pending');
    expect(restoreScanDevice({ ...ready, alreadyAdded: true }).authStatus).toBe('ready');
  });
  it('shows connection progress over the scan status', () => {
    const device = onvifDevice('172.16.3.201');
    expect(deviceStatusLabel(device, { state: 'connecting' })).toBe('Adding…');
    expect(deviceStatusLabel(device, { state: 'connected' })).toBe('Added');
    expect(deviceStatusLabel(device, { state: 'failed' })).toBe('Could not add');
  });
  it('makes unique camera names', () => {
    const taken = new Set(['hikvision-172-16-3-201']);
    expect(makeCameraName(onvifDevice('172.16.3.201'), taken)).toBe('hikvision-172-16-3-201-2');
    expect(makeCameraName(rtspDevice('172.16.3.235'), taken)).toBe('camera-172-16-3-235');
  });
});

describe('connectSelectedDevices', () => {
  const common = { username: 'admin', password: 'common-pass' };
  const setup = (overrides = {}) => {
    const created = [];
    const options = {
      commonCredentials: common,
      existingNames: [],
      createStream: jest.fn(async (payload) => { created.push(payload); }),
      onUpdate: jest.fn(),
      ...overrides,
    };
    return { options, created };
  };

  it('connects multiple cameras with the common credentials', async () => {
    const { options, created } = setup();
    const results = await connectSelectedDevices(
      [onvifDevice('172.16.3.201'), onvifDevice('172.16.3.205'), rtspDevice('172.16.3.235')], options);
    expect(Object.values(results).map(r => r.state)).toEqual(['connected', 'connected', 'connected']);
    expect(created).toHaveLength(3);
    expect(created[0].url).toBe('rtsp://admin:common-pass@172.16.3.201:554/Streaming/Channels/101');
    expect(created[0].secondary_url).toContain('admin:common-pass@');
    expect(created[0].isOnvif).toBe(true);
    expect(created[0].onvif_profile).toBe('Profile_1');
    expect(created[2].isOnvif).toBe(false);
  });

  it('keeps the logins inside typed stream addresses', async () => {
    const { options, created } = setup({ deviceCredentials: { '192.168.1.22': { username: 'viewer', password: 'fresh' } } });
    await connectSelectedDevices([rtspDevice('192.168.1.22', {
      typedPath: true, subStreamUrl: 'rtsp://tile:own@192.168.1.22/sub',
    })], options);
    expect(created[0]).toMatchObject({
      url: 'rtsp://viewer:fresh@192.168.1.22:554/live', secondary_url: 'rtsp://tile:own@192.168.1.22/sub',
    });
  });

  it('uses the names chosen in the list and makes up the rest', async () => {
    const { options, created } = setup({
      existingNames: ['hikvision-172-16-3-205'],
      deviceNames: { '172.16.3.201': '  Front gate ' },
    });
    const results = await connectSelectedDevices([onvifDevice('172.16.3.201'), onvifDevice('172.16.3.205')], options);
    expect(created.map(payload => payload.name)).toEqual(['Front gate', 'hikvision-172-16-3-205-2']);
    expect(results['172.16.3.201'].name).toBe('Front gate');
  });

  it('keeps going when one camera fails', async () => {
    const { options } = setup({
      createStream: jest.fn(async (payload) => {
        if (payload.url.includes('172.16.3.205')) throw new Error('Stream with this name already exists');
      }),
    });
    const results = await connectSelectedDevices(
      [onvifDevice('172.16.3.201'), onvifDevice('172.16.3.205'), onvifDevice('172.16.3.210')], options);
    expect(results['172.16.3.201'].state).toBe('connected');
    expect(results['172.16.3.205']).toMatchObject({ state: 'failed', message: 'Stream with this name already exists' });
    expect(results['172.16.3.210'].state).toBe('connected');
  });

  it('never registers an already-added camera or one without a stream', async () => {
    const { options, created } = setup();
    const results = await connectSelectedDevices([
      onvifDevice('172.16.3.235', { alreadyAdded: true }),
      rtspDevice('172.16.3.9', { authStatus: 'needs_rtsp_path', streamUrl: '' }),
    ], options);
    expect(results['172.16.3.235'].state).toBe('skipped');
    expect(results['172.16.3.9'].state).toBe('failed');
    expect(created).toHaveLength(0);
  });

  it('uses credentials already confirmed for a camera instead of the common ones', async () => {
    const { options, created } = setup({ deviceCredentials: { '172.16.3.215': { username: 'cam', password: 'own' } } });
    await connectSelectedDevices([onvifDevice('172.16.3.215'), onvifDevice('172.16.3.201')], options);
    expect(created[0].url).toContain('cam:own@172.16.3.215');
    expect(created[0].onvif_password).toBe('own');
    expect(created[1].url).toContain('admin:common-pass@172.16.3.201');
  });

  it('avoids duplicate names with existing cameras', async () => {
    const { options, created } = setup({ existingNames: ['Hikvision-172-16-3-201'] });
    await connectSelectedDevices([onvifDevice('172.16.3.201')], options);
    expect(created[0].name).toBe('hikvision-172-16-3-201-2');
  });
});

describe('discovered stream payload', () => {
  it('matches what the Camera Discovery flow sends', () => {
    expect(buildDiscoveredStreamPayload({
      name: ' front ', streamUrl: 'rtsp://10.0.0.5/s1', secondaryUrl: 'rtsp://10.0.0.5/s2',
      username: 'u', password: 'p@ss', isOnvif: true, onvifProfile: 'tok', width: 1280, height: 720, fps: 15,
    })).toEqual({
      name: 'front', url: 'rtsp://u:p%40ss@10.0.0.5/s1', secondary_url: 'rtsp://u:p%40ss@10.0.0.5/s2',
      enabled: true, streaming_enabled: true, width: 1280, height: 720, fps: 15,
      protocol: '0', priority: '5', record: false, record_audio: false,
      backchannel_enabled: false, retention_days: -1,
      isOnvif: true, onvif_username: 'u', onvif_password: 'p@ss', onvif_profile: 'tok', onvif_port: 0,
    });
  });
  it('does not send ONVIF credentials for RTSP-only cameras', () => {
    const payload = buildDiscoveredStreamPayload({ name: 'x', streamUrl: 'rtsp://10.0.0.5/live', username: 'u', password: 'p' });
    expect(payload.isOnvif).toBe(false);
    expect(payload.onvif_password).toBe('');
    expect(payload.secondary_url).toBe('');
  });
  it('replaces credentials already in a URL', () => {
    expect(applyCredentialsToStreamUrl('rtsp://old:old@10.0.0.5/live', 'new', 'pw')).toBe('rtsp://new:pw@10.0.0.5/live');
    expect(applyCredentialsToStreamUrl('rtsp://10.0.0.5/live', '', '')).toBe('rtsp://10.0.0.5/live');
  });
});
