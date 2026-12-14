/**
 * SetupWizard.jsx
 * First-run setup wizard shown as a full-screen modal overlay.
 *
 * Steps:
 *   0 – Welcome
 *   1 – Storage & Database
 *   2 – Performance (thread pool + max streams)
 *   3 – Complete / summary
 */

import { useState, useEffect, useCallback } from 'preact/hooks';
import { showStatusMessage } from './ToastContainer.jsx';

const MAX_STREAMS_DEFAULT = 128;

/* ─────────────────────────────────────────────
   Tiny shared sub-components
───────────────────────────────────────────── */

function StepDots({ current, total }) {
  return (
    <div class="flex justify-center gap-2 mt-6">
      {Array.from({ length: total }).map((_, i) => (
        <span
          key={i}
          class={`inline-block w-2.5 h-2.5 rounded-full transition-colors ${
            i === current
              ? 'bg-primary'
              : i < current
              ? 'bg-primary/40'
              : 'bg-border'
          }`}
        />
      ))}
    </div>
  );
}

function Field({ label, hint, children }) {
  return (
    <div class="mb-5">
      <label class="block text-sm font-medium mb-1">{label}</label>
      {children}
      {hint && <p class="text-xs text-muted-foreground mt-1">{hint}</p>}
    </div>
  );
}

/* ─────────────────────────────────────────────
   Step components
───────────────────────────────────────────── */

function WelcomeStep() {
  return (
    <div class="text-center">
      <div class="text-5xl mb-4">🎥</div>
      <h2 class="text-2xl font-bold mb-3">Welcome to Oneberry</h2>
      <p class="text-muted-foreground mb-6 max-w-sm mx-auto">
        Let's get your NVR configured in a few quick steps. You can always
        revisit these settings later from the <strong>Settings</strong> page.
      </p>
      <ul class="text-left inline-block space-y-2 text-sm">
        {[
          '📁  Storage path & size limits',
          '⚡  Performance limits for your camera count',
          '🔒  Admin password reminder',
        ].map(item => (
          <li key={item} class="flex items-center gap-2">{item}</li>
        ))}
      </ul>
    </div>
  );
}

function StorageStep({ form, onChange }) {
  return (
    <div>
      <h2 class="text-xl font-bold mb-1">Storage &amp; Database</h2>
      <p class="text-sm text-muted-foreground mb-5">
        Where should recordings and the database be stored?
      </p>
      <Field label="Recordings storage path" hint="Absolute path where video files are written.">
        <input
          type="text"
          class="input w-full"
          value={form.storagePath}
          onInput={e => onChange('storagePath', e.target.value)}
          placeholder="/var/lib/lightnvr/recordings"
        />
      </Field>
      <Field label="Max storage size (GB)" hint="0 = unlimited.">
        <input
          type="number"
          min="0"
          class="input w-full"
          value={form.maxStorageSize}
          onInput={e => onChange('maxStorageSize', e.target.value)}
        />
      </Field>
      <Field label="Database path" hint="SQLite database file location.">
        <input
          type="text"
          class="input w-full"
          value={form.dbPath}
          onInput={e => onChange('dbPath', e.target.value)}
          placeholder="/var/lib/lightnvr/lightnvr.db"
        />
      </Field>
    </div>
  );
}



function PerformanceStep({ form, onChange, cpuCores }) {
  const recommended = cpuCores > 0 ? cpuCores * 2 : '?';
  return (
    <div>
      <h2 class="text-xl font-bold mb-1">Performance</h2>
      <p class="text-sm text-muted-foreground mb-5">
        These settings control capacity, not video quality. Most users can keep the defaults.
      </p>
      <div class="rounded-lg border border-primary/30 bg-primary/10 text-primary p-3 text-sm mb-4 space-y-2">
        <p>
          <strong>Worker thread pool size</strong> affects background web/server work.
          The recommended default is usually best unless you are tuning performance.
        </p>
        <p>
          <strong>Maximum concurrent streams</strong> is the camera capacity limit for this
          running instance. Set it to at least the number of cameras you plan to add,
          plus a little headroom.
        </p>
      </div>
      <div class="rounded-lg border border-warning/35 bg-warning/10 text-warning p-3 text-sm mb-5">
        ⚠️ <strong>Important:</strong> if you change either setting, the new value is saved
        now but will <strong>not</strong> be used until Oneberry restarts. For example, if the
        current stream limit is 1 and you raise it to 128, you must restart before adding more
        cameras beyond the old limit.
      </div>
      <Field
        label="Worker thread pool size"
        hint={`Recommended: ${recommended} (2× your ${cpuCores > 0 ? cpuCores + '-core' : ''} CPU). This controls libuv background worker threads. Range: 2–128.`}
      >
        <input
          type="number"
          min="2"
          max="128"
          class="input w-full"
          value={form.threadPoolSize}
          onInput={e => onChange('threadPoolSize', e.target.value)}
          placeholder={recommended.toString()}
        />
      </Field>
      <Field
        label="Initial stream capacity"
        hint="Startup allocation hint for the stream engine. Oneberry can expand beyond this when cameras are added; actual capacity depends on CPU, RAM, network, and storage."
      >
        <input
          type="number"
          min="1"
          class="input w-full"
          value={form.maxStreams}
          onInput={e => onChange('maxStreams', e.target.value)}
        />
      </Field>
    </div>
  );
}

function CompleteStep({ saved, restartRequired }) {
  return (
    <div class="text-center">
      <div class="text-5xl mb-4">✅</div>
      <h2 class="text-2xl font-bold mb-3">Setup Complete!</h2>
      <p class="text-muted-foreground mb-4">
        {saved
          ? 'Your settings have been saved successfully.'
          : 'No settings were changed — defaults will be used.'}
      </p>
      {restartRequired && (
        <div class="rounded-lg border border-warning/35 bg-warning/10 text-warning p-3 text-sm mb-4">
          ⚠️ <strong>Restart required</strong> — thread pool size and/or max streams
          changes are saved, but they will not take effect until the service restarts.
          Restart before adding more cameras or expecting the new capacity limit to apply.
        </div>
      )}
      <div class="rounded-lg border border-primary/30 bg-primary/10 text-primary p-3 text-sm">
        🔒 <strong>Security reminder:</strong> Make sure to change the default admin
        password in the <strong>Users</strong> section if you haven't already.
      </div>
    </div>
  );
}

/* ─────────────────────────────────────────────
   Main SetupWizard component
───────────────────────────────────────────── */

export function SetupWizard({ onClose }) {
  const TOTAL_STEPS = 4;
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [restartRequired, setRestartRequired] = useState(false);
  const [cpuCores, setCpuCores] = useState(0);

  const [form, setForm] = useState({
    storagePath: '',
    maxStorageSize: '0',
    dbPath: '',
    threadPoolSize: '',
    maxStreams: MAX_STREAMS_DEFAULT.toString(),
  });

  useEffect(() => {
    fetch('/api/settings')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return;
        setForm(f => ({
          ...f,
          storagePath:    data.storage_path   || f.storagePath,
          maxStorageSize: data.max_storage_size != null ? String(data.max_storage_size) : f.maxStorageSize,
          dbPath:         data.db_path         || f.dbPath,
          threadPoolSize: data.web_thread_pool_size != null ? String(data.web_thread_pool_size) : f.threadPoolSize,
          maxStreams:     data.max_streams     != null ? String(data.max_streams)      : f.maxStreams,
        }));
      })
      .catch(() => {});

    fetch('/api/system/info')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        const cores = data?.system?.cpu_cores || data?.cpu_cores || 0;
        if (cores > 0) setCpuCores(cores);
      })
      .catch(() => {});
  }, []);

  const handleChange = useCallback((key, value) => {
    setForm(f => ({ ...f, [key]: value }));
  }, []);

  const saveSettings = async () => {
    setSaving(true);
    try {
      const payload = {
        storage_path:         form.storagePath    || undefined,
        max_storage_size:     parseInt(form.maxStorageSize, 10) || 0,
        db_path:              form.dbPath         || undefined,
        web_thread_pool_size: form.threadPoolSize ? parseInt(form.threadPoolSize, 10) : undefined,
        max_streams:          parseInt(form.maxStreams, 10) || MAX_STREAMS_DEFAULT,
      };
      Object.keys(payload).forEach(k => payload[k] === undefined && delete payload[k]);

      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);

      setRestartRequired(!!(payload.web_thread_pool_size || payload.max_streams));
      setSaved(true);
    } catch (err) {
      showStatusMessage('Failed to save settings: ' + err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleNext = async () => {
    if (step === TOTAL_STEPS - 2) await saveSettings();
    if (step < TOTAL_STEPS - 1) setStep(s => s + 1);
  };

  const handleComplete = async () => {
    await fetch('/api/setup/status', { method: 'POST' }).catch(() => {});
    onClose();
  };

  const isLastDataStep = step === TOTAL_STEPS - 2;
  const isConfirmStep  = step === TOTAL_STEPS - 1;

  return (
    <div data-testid="setup-wizard" class="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div class="ui-dialog w-full max-w-lg p-8">
        {step === 0 && <WelcomeStep />}
        {step === 1 && <StorageStep     form={form} onChange={handleChange} />}
        {step === 2 && <PerformanceStep form={form} onChange={handleChange} cpuCores={cpuCores} />}
        {step === 3 && <CompleteStep    saved={saved} restartRequired={restartRequired} />}

        <StepDots current={step} total={TOTAL_STEPS} />

        <div class={`mt-6 flex ${step > 0 && !isConfirmStep ? 'justify-between' : 'justify-end'}`}>
          {step > 0 && !isConfirmStep && (
            <button
              class="px-4 py-2 rounded border border-input text-foreground hover:bg-accent transition-colors"
              onClick={() => setStep(s => s - 1)}
              disabled={saving}
            >
              Back
            </button>
          )}
          {!isConfirmStep && (
            <button
              class="btn btn-primary"
              onClick={handleNext}
              disabled={saving}
            >
              {saving ? 'Saving…' : isLastDataStep ? 'Save & Continue' : 'Next →'}
            </button>
          )}
          {isConfirmStep && (
            <button
              class="btn btn-primary"
              onClick={handleComplete}
            >
              Go to Dashboard
            </button>
          )}
        </div>

        {!isConfirmStep && (
          <p class="text-center mt-4 text-xs text-muted-foreground">
            <button class="underline hover:text-foreground" onClick={async () => {
              await fetch('/api/setup/status', { method: 'POST' }).catch(() => {});
              onClose();
            }}>
              Skip setup wizard
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
