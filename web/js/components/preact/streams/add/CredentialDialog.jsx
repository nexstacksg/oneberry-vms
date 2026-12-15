import { useEffect, useState } from 'preact/hooks';
import {
  Banner,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  Input,
  PasswordInput,
} from '../../../ui/index.js';

export function CredentialDialog({ request, onSubmit, onCancel }) {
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
