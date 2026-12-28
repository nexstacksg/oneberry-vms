/**
 * What a live tile shows while its picture is not live: a small spinner over the
 * last picture, or without one, what it waits for or why it failed.
 */

import { useEffect, useState } from 'preact/hooks';
import { useI18n } from '../../i18n.js';
import { describeLiveError } from '../../utils/live-error.js';
import { PICTURE_LATE_MS } from '../../utils/live-health.js';
import { LoadingIndicator } from './LoadingIndicator.jsx';

const EXPLAIN_AFTER_SECONDS = 6;
const SPINNER_AFTER_MS = 3000;

function useSeconds(isRunning) {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!isRunning) return undefined;
    const started = Date.now();
    const timer = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [isRunning]);
  return seconds;
}

/** live: the state of the tile's player (see live-player.js) */
export function LiveProgress({ live, onRetry }) {
  const isWaiting = ['connecting', 'stalled', 'reconnecting'].includes(live.state);
  // The last picture stays free of text; TileHealth tells when that takes too long
  if (live.hasPicture) return isWaiting ? <QuietSpinner since={live.waitingSince} /> : null;
  if (live.state === 'unavailable') return <LiveFailure live={live} onRetry={onRetry} />;
  return isWaiting ? <LiveLoading live={live} /> : null;
}

/** Not for the short moment that most reconnects take, nor once it is a problem */
function QuietSpinner({ since }) {
  const [isShown, setIsShown] = useState(false);
  useEffect(() => {
    const age = Date.now() - since;
    const show = window.setTimeout(() => setIsShown(true), Math.max(0, SPINNER_AFTER_MS - age));
    const hide = window.setTimeout(() => setIsShown(false), Math.max(0, PICTURE_LATE_MS - age) + 1);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [since]);
  return isShown ? <div class="live-spinner" data-testid="live-spinner" aria-hidden="true" /> : null;
}

function LiveLoading({ live }) {
  const { t } = useI18n();
  const seconds = useSeconds(true);
  let message = t('live.streamStarting');
  if (live.state === 'reconnecting') message = t('live.error.retryingNow');
  else if (seconds >= EXPLAIN_AFTER_SECONDS) {
    message = t(live.phase === 'media' ? 'live.error.waitingForVideo' : 'live.error.waitingForCamera', { seconds: seconds - (seconds % 5) });
  }
  return (
    <div
      data-testid="stream-starting-placeholder"
      style={{ position: 'absolute', inset: 0, zIndex: 5, pointerEvents: 'none' }}
    >
      <LoadingIndicator message={message} />
    </div>
  );
}

function LiveFailure({ live, onRetry }) {
  const { t } = useI18n();
  useSeconds(live.retryAt > 0);
  const failure = live.failure && describeLiveError(t, live.failure);
  const isCameraGone = live.reason === 'health.reason.cameraGone';
  const message = isCameraGone || !failure ? t(live.reason || 'live.error.unknown') : failure.message;
  const detail = !isCameraGone && failure?.detail;
  const wait = Math.ceil((live.retryAt - Date.now()) / 1000);
  const isStopped = failure && !failure.retryable && !isCameraGone;
  return (
    <div className="error-indicator live-failure" role="alert">
      <div className="error-content" title={detail ? `${message}\n${t('live.error.serverSaid', { detail })}` : message}>
        <div className="error-icon" aria-hidden="true">!</div>
        <p>{message}</p>
        {detail && <p className="error-detail">{t('live.error.serverSaid', { detail })}</p>}
        <p className="error-retrying" data-testid={isStopped ? 'live-retry-stopped' : 'live-retry-later'}>
          {isStopped ? t('health.retryStopped')
            : wait > 0 ? t('health.nextTry', { seconds: wait })
              : t(live.isLive ? 'health.waitingForCamera' : 'live.error.retryingNow')}
        </p>
        <button
          type="button"
          className="retry-button"
          onClick={(event) => {
            event.stopPropagation();
            event.preventDefault();
            onRetry();
          }}
        >
          {t('common.retry')}
        </button>
      </div>
    </div>
  );
}
