/**
 * Health of a camera on its Live View tile. The picture stays free: a problem
 * glows inside the tile's border. Pointing at the tile shows its name and an
 * info button, which opens the details. The camera list shows the
 * same symbols (ProblemIcon).
 */

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { useI18n } from '../../i18n.js';
import { codecLabel } from '../../utils/stream-probe-utils.js';
import { liveHealth, nextProblemAt, tileProblems } from '../../utils/live-health.js';
import { cx } from '../ui/cx.js';
import { useCameraHealth } from './useCameraHealth.js';

const CAMERA = 'M2 6.5h9.5v11H2zM11.5 10.5 20 7v10l-8.5-3.5';
const ICONS = {
  info: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 11.2v5M12 7.8v.5',
  camera: CAMERA,
  live: 'M2 12s4-6.5 10-6.5S22 12 22 12s-4 6.5-10 6.5S2 12 2 12zM12 9.2a2.8 2.8 0 1 0 0 5.6 2.8 2.8 0 0 0 0-5.6z',
  recording: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  offline: `${CAMERA}M3 21 21 3`,
  notRecording: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17zM12 7.5v5.5M12 16v.5',
  stopped: 'M8 5v14M16 5v14',
  reduced: 'M12 4v15M6 13l6 6 6-6',
};
// The line of the details that each problem belongs to
const LINE = { offline: 'camera', stopped: 'live', reduced: 'live', notRecording: 'recording' };

function Icon({ name, tone }) {
  return (
    <svg class={cx('health-icon', tone && `is-${tone}`)} data-symbol={name} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={ICONS[name]} />
    </svg>
  );
}

/** player: of the tile, or none to judge the best view of the camera on this workstation */
function useHealth(stream, ownPlayer) {
  const { row, ageMs, live, camera, recording } = useCameraHealth(stream);
  const player = ownPlayer === undefined ? live : ownPlayer;
  const signals = { camera, live: liveHealth(player), recording };
  // A stopped picture becomes a problem by the clock alone
  const [, redraw] = useState(0);
  const dueAt = nextProblemAt(player);
  useEffect(() => {
    if (!dueAt) return undefined;
    const timer = window.setTimeout(() => redraw((n) => n + 1), Math.max(0, dueAt - Date.now()) + 20);
    return () => window.clearTimeout(timer);
  }, [dueAt]);
  return { row, ageMs, signals, problems: tileProblems(signals, player) };
}

export function age(t, seconds) {
  if (!(seconds >= 0)) return '';
  if (seconds < 90) return t('health.age.seconds', { count: Math.round(seconds) });
  if (seconds < 5400) return t('health.age.minutes', { count: Math.round(seconds / 60) });
  return t('health.age.hours', { count: Math.round(seconds / 3600) });
}

/** What is wrong with a camera, for the camera list. Nothing while all is well. */
export function ProblemIcon({ stream, fallback = null }) {
  const { t } = useI18n();
  const { problems } = useHealth(stream);
  const [problem] = problems;
  if (!problem) return fallback;
  const label = problems.map(({ kind }) => t(`health.problem.${kind}`)).join(', ');
  return (
    <span class="camera-problem" role="img" aria-label={label} title={label} data-testid="camera-problem" data-problem={problem.kind}>
      <Icon name={problem.kind} tone={problem.tone} />
    </span>
  );
}

/**
 * @param {Object} props.player            state of the tile's player (see live-player.js)
 * @param {string} [props.connectionNote]  said about a weak connection
 */
export function TileHealth({ stream, player, connectionNote }) {
  const { t } = useI18n();
  const { row, ageMs, signals, problems } = useHealth(stream, player);
  const [problem] = problems;
  const label = problems.map(({ kind }) => t(`health.problem.${kind}`)).join(', ');
  const isOld = problems.some(({ kind }) => kind === 'offline' || kind === 'stopped') && player?.state !== 'streaming';
  return (
    <>
      <div
        class="tile-health"
        data-testid="tile-health"
        data-camera={stream.name}
        data-camera-state={signals.camera.state}
        data-live-state={signals.live.state}
        data-recording-state={signals.recording.state}
        data-problem={problem?.kind || ''}
      >
        {/* A new problem starts to pulse again */}
        {problem && <div key={problem.kind} class={cx('tile-glow', `is-${problem.tone}`, isOld && 'is-old')} role="img" aria-label={`${stream.name}: ${label}`} />}
      </div>
      <TileDetails stream={stream} row={row} ageMs={ageMs} signals={signals} problems={problems} player={player} connectionNote={connectionNote} />
    </>
  );
}

/** A click opens the details; another one, one elsewhere or Escape closes them */
function TileDetails(props) {
  const { t } = useI18n();
  const { stream, problems } = props;
  const [problem] = problems;
  const buttonRef = useRef(null);
  const [isOpen, setIsOpen] = useState(false);
  // At once: Escape may follow the click before the next frame is painted
  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const close = () => setIsOpen(false);
    const onPress = (event) => { if (!buttonRef.current?.contains(event.target)) close(); };
    const onKey = (event) => { if (event.key === 'Escape') close(); };
    // The card does not follow a tile that moves
    const events = [['pointerdown', onPress], ['keydown', onKey], ['wheel', close]];
    events.forEach(([name, handler]) => document.addEventListener(name, handler, { capture: true, passive: true }));
    return () => events.forEach(([name, handler]) => document.removeEventListener(name, handler, { capture: true }));
  }, [isOpen]);
  const label = [t('health.info', { camera: stream.name }), ...problems.map(({ kind }) => t(`health.problem.${kind}`))].join(', ');
  return (
    <>
      <span class="tile-name" data-testid="tile-name">{stream.name}</span>
      <button
        ref={buttonRef}
        type="button"
        class={cx('tile-info', isOpen && 'is-open')}
        data-testid="tile-info"
        aria-label={label}
        aria-expanded={isOpen}
        onClick={() => setIsOpen((open) => !open)}
      >
        <Icon name={problem?.kind || 'info'} tone={problem?.tone} />
      </button>
      {isOpen && <DetailsCard {...props} buttonRef={buttonRef} />}
    </>
  );
}

const PROTOCOLS = { webrtc: 'WebRTC', mse: 'MSE', hls: 'HLS', h264: 'WebRTC (H.264)' };

function DetailsCard({ row, ageMs, signals, problems, player, connectionNote, buttonRef }) {
  const { t } = useI18n();
  const cardRef = useRef(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
  useLayoutEffect(() => {
    const card = cardRef.current;
    // The top layer: neither the tile nor the wall cuts it off
    card.showPopover?.();
    const button = buttonRef.current.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = card;
    // Above the button; from a small tile below it, so its own picture stays free
    const tile = buttonRef.current.closest('.video-cell, .live-recording').getBoundingClientRect();
    const above = button.top - height - 4;
    const below = tile.bottom + 4;
    const isBelow = above < tile.top && below + height < window.innerHeight;
    card.style.left = `${Math.max(8, Math.min(button.left, window.innerWidth - width - 8))}px`;
    card.style.top = `${isBelow ? below : Math.max(8, above)}px`;
  }, []);

  const isLow = player?.profile === 'low';
  const profile = row?.profiles?.[isLow ? 'secondary' : 'main'];
  const fps = profile?.current_fps;
  const codec = codecLabel(profile?.codec);
  // A converted copy: what the camera sends, and what this browser gets
  const isConverted = player?.transport === 'h264' && codec && codec !== 'H.264';
  const isPlaying = player?.state === 'streaming';
  const wait = Math.ceil(((player?.retryAt || 0) - Date.now()) / 1000);
  const ago = (key, seconds) => t(key, { age: age(t, Math.max(0, seconds)) });
  // The answer itself may be old
  const serverTime = (row?.server_time || 0) + ageMs / 1000;
  const facts = {
    camera: [signals.camera.since > 0 && row && ago('health.lastPicture', serverTime - signals.camera.since)],
    live: [
      isPlaying && [
        t(isLow ? 'health.profile.low' : 'health.profile.main'),
        isConverted ? PROTOCOLS.webrtc : PROTOCOLS[player.transport],
        isConverted ? `${codec} → H.264` : codec,
        player.width > 0 && `${player.width}×${player.height}`,
        fps > 0 && `${fps.toFixed(fps < 10 ? 1 : 0)} fps`,
      ].filter(Boolean).join(' · '),
      isPlaying && connectionNote,
      !isPlaying && player?.state !== 'inactive' && player?.lastFrameAt > 0 && ago('health.lastPicture', (Date.now() - player.lastFrameAt) / 1000),
      !isPlaying && wait > 0 && t('health.nextTry', { seconds: wait }),
    ],
    recording: [signals.recording.state !== 'writing' && row?.last_write_at > 0 && ago('health.lastSaved', serverTime - row.last_write_at)],
  };
  return (
    <div ref={cardRef} popover="manual" class="tile-details" data-testid="tile-details">
      {Object.entries(signals).map(([line, signal]) => {
        const problem = problems.find(({ kind }) => LINE[kind] === line);
        const reason = signal.reason && t(signal.reason, { address: player?.address || '', ...signal.params });
        return (
          <div key={line} class="tile-details-line" data-line={line}>
            <Icon name={problem?.kind || line} tone={problem?.tone} />
            <div>
              {problem ? t(`health.problem.${problem.kind}`) : `${t(`health.${line}`)}: ${t(`health.${line}.${signal.state}`)}`}
              {[reason, ...facts[line]].filter(Boolean).map((fact) => <p key={fact}>{fact}</p>)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
