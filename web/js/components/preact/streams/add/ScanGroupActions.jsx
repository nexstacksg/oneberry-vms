import { useState } from 'preact/hooks';
import { Button, Input, PasswordInput } from '../../../ui/index.js';
import { isRtspUrl } from '../../../../utils/add-camera-utils.js';

/** The one action that fits a group of scan results, for all its ticked cameras */
export function ScanGroupActions({ group, count, disabled, working, username, onLogin, onPath, onRetry }) {
  const [login, setLogin] = useState({ username, password: '' });
  const [path, setPath] = useState({ main: '', sub: '' });
  const [error, setError] = useState('');

  const actions = {
    login: {
      hint: 'Enter one login to try on every ticked camera.',
      button: `Try on ${count} camera${count === 1 ? '' : 's'}`,
      run: () => {
        if (!login.username.trim()) return 'Enter a username';
        onLogin({ username: login.username.trim(), password: login.password });
        return '';
      },
    },
    path: {
      hint: "The login works, but the video address is not a known one. Cameras of the same model often share it; see the camera's manual.",
      button: `Test on ${count} camera${count === 1 ? '' : 's'}`,
      run: () => {
        if (!path.main.trim()) return 'Enter the main stream path';
        if (count > 1 && (isRtspUrl(path.main) || isRtspUrl(path.sub))) {
          return 'A full address fits one camera only. Enter just the path, or tick one camera.';
        }
        onPath(path);
        return '';
      },
    },
    check: {
      hint: 'Often temporary: check that the camera is on and not in use by too many viewers, then try again.',
      button: `Try ${count} again`,
      run: () => { onRetry(); return ''; },
    },
  };
  const action = actions[group];
  if (!action) return null;

  const submit = (event) => {
    event.preventDefault();
    if (!disabled) setError(count === 0 ? 'Tick at least one camera' : action.run());
  };
  const field = (setter, key) => (event) => {
    const { value } = event.currentTarget;
    setter((current) => ({ ...current, [key]: value }));
    setError('');
  };

  return (
    <form className="pill-row mb-3 rounded-lg bg-muted/50 p-3" data-testid="add-camera-group-actions" onSubmit={submit}>
      <p className="mb-2 text-xs text-muted-foreground">{action.hint}</p>
      <div className="flex flex-wrap items-center gap-2">
        {group === 'login' && (
          <>
            <Input id="add-camera-group-username" class="!w-44" aria-label="Username for ticked cameras" placeholder="Username"
              autoComplete="off" value={login.username} disabled={disabled} onInput={field(setLogin, 'username')} />
            <div className="w-52">
              <PasswordInput id="add-camera-group-password" aria-label="Password for ticked cameras" value={login.password}
                disabled={disabled} onInput={field(setLogin, 'password')} />
            </div>
          </>
        )}
        {group === 'path' && (
          <>
            <Input id="add-camera-group-main" class="!w-56" aria-label="Main stream path" placeholder="Main stream, e.g. stream1"
              value={path.main} disabled={disabled} onInput={field(setPath, 'main')} />
            <Input id="add-camera-group-sub" class="!w-56" aria-label="Sub stream path" placeholder="Sub stream (optional)"
              value={path.sub} disabled={disabled} onInput={field(setPath, 'sub')} />
          </>
        )}
        <Button type="submit" size="sm" loading={working} disabled={disabled}>{action.button}</Button>
      </div>
      {error && <p className="mt-2 text-xs text-destructive" role="alert">{error}</p>}
    </form>
  );
}
