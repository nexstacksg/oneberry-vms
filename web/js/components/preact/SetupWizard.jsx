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

import { formatQuotaGiB, quotaBytes } from '../../utils/recording-quota.js';
import { quotaLowered, retentionDays } from '../../utils/recording-policy.js';
import { useI18n } from '../../i18n.js';
import { QuotaField, RetentionField } from './recording/PolicyFields.jsx';
import { previewRecordingPolicy, RecordingImpactDialog } from './recording/RecordingImpact.jsx';
import { useState, useEffect, useCallback } from 'preact/hooks';
import { showStatusMessage } from './ToastContainer.jsx';
import { Banner, Button, Dialog, DialogBody } from '../ui/index.js';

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

function StorageStep({ form, onChange, problem, disabled }) {
  const { t } = useI18n();
  return (
    <div>
      <h2 class="text-xl font-bold mb-1">{t('setup.storageTitle')}</h2>
      <p class="text-sm text-muted-foreground mb-5">{t('setup.storageIntro')}</p>
      {problem && <Banner tone="danger" class="mb-5">{problem}</Banner>}
      <Field label={t('settings.recordingLocation')} hint={t('settings.recordingLocationHelp')}>
        <input
          type="text"
          class="input w-full"
          aria-label={t('settings.recordingLocation')}
          value={form.storagePath}
          disabled={disabled}
          onInput={e => onChange('storagePath', e.target.value)}
          placeholder="/var/lib/lightnvr/recordings"
        />
      </Field>
      <Field label={t('settings.defaultRetention')} hint={t('settings.defaultRetentionHelp')}>
        <RetentionField id="setup-retention" label={t('settings.defaultRetention')} value={form.retention}
          disabled={disabled} onChange={value => onChange('retention', value)} />
      </Field>
      <Field label={t('settings.serverLimit')} hint={t('settings.serverLimitHelp')}>
        <QuotaField id="setup-max-storage" label={t('settings.serverLimit')} value={form.maxStorageSize}
          disabled={disabled} onChange={value => onChange('maxStorageSize', value)} />
      </Field>
      <Field label={t('settings.databasePath')} hint={t('setup.databaseHint')}>
        <input
          type="text"
          class="input w-full"
          aria-label={t('settings.databasePath')}
          value={form.dbPath}
          disabled={disabled}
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
  const { t } = useI18n();
  const TOTAL_STEPS = 4;
  const [current, setCurrent] = useState(null);
  const [problem, setProblem] = useState('');
  // A policy change waiting on the user's answer: {impact, lowered, draft}
  const [review, setReview] = useState(null);
  const [reviewed, setReviewed] = useState(null);
  const [step, setStep] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [restartRequired, setRestartRequired] = useState(false);
  const [cpuCores, setCpuCores] = useState(0);

  const [form, setForm] = useState({
    storagePath: '',
    maxStorageSize: '0',
    retention: '30',
    dbPath: '',
    threadPoolSize: '',
    maxStreams: MAX_STREAMS_DEFAULT.toString(),
  });

  useEffect(() => {
    fetch('/api/settings')
      .then(r => r.ok ? r.json() : null)
      .then(data => {
        if (!data) return;
        setCurrent(data);
        setForm(f => ({
          ...f,
          storagePath:    data.storage_path   || f.storagePath,
          maxStorageSize: formatQuotaGiB(data.max_storage_bytes),
          retention:      String(data.retention_days ?? f.retention),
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

  const recordingDraft = () => ({
    storage_path: form.storagePath,
    retention_days: retentionDays(form.retention),
    max_storage_bytes: quotaBytes(form.maxStorageSize),
  });

  // Leaving the storage step checks it, so a problem is shown next to the fields
  const checkStorage = async () => {
    setReviewed(null);
    const draft = recordingDraft();
    if (draft.retention_days === null || draft.max_storage_bytes === null) {
      setProblem(t(draft.retention_days === null ? 'recording.error.retention' : 'recording.error.quota'));
      return;
    }
    setSaving(true);
    try {
      const impact = await previewRecordingPolicy({
        retention_days: draft.retention_days,
        max_storage_bytes: draft.max_storage_bytes,
        ...(form.storagePath !== current?.storage_path && { storage_path: form.storagePath }),
      });
      if (impact.storage_path_problem) {
        setProblem(t(`recording.path.${impact.storage_path_problem}`));
        return;
      }
      setProblem('');
      const lowered = quotaLowered(current?.max_storage_bytes, draft.max_storage_bytes);
      if (impact.retention_reduced || lowered) {
        setReview({ impact, lowered, draft });
      } else {
        setReviewed({ draft, confirmed: false });
        setStep(s => s + 1);
      }
    } catch (err) {
      setProblem(t('recording.previewFailed', { message: err.message }));
    } finally {
      setSaving(false);
    }
  };

  const saveSettings = async () => {
    // A late settings load or a changed draft requires a fresh review.
    if (!reviewed || JSON.stringify(reviewed.draft) !== JSON.stringify(recordingDraft())) {
      setReviewed(null);
      setStep(1);
      return false;
    }
    setSaving(true);
    try {
      const payload = {
        ...reviewed.draft,
        ...(reviewed.confirmed && { confirm_retention_reduction: true }),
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
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        if (res.status === 409) {
          setReviewed(null);
          setStep(1);
        }
        throw new Error(body?.error || `HTTP ${res.status}`);
      }

      setRestartRequired(!!(payload.web_thread_pool_size || payload.max_streams));
      setSaved(true);
      return true;
    } catch (err) {
      showStatusMessage('Failed to save settings: ' + err.message, 'error');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleNext = async () => {
    if (step === 1) return checkStorage();
    if (step === TOTAL_STEPS - 2 && !await saveSettings()) return;
    if (step < TOTAL_STEPS - 1) setStep(s => s + 1);
  };

  const handleComplete = async () => {
    await fetch('/api/setup/status', { method: 'POST' }).catch(() => {});
    onClose();
  };

  const isLastDataStep = step === TOTAL_STEPS - 2;
  const isConfirmStep  = step === TOTAL_STEPS - 1;

  return (
    <Dialog data-testid="setup-wizard" size="md" header={false} aria-label="Setup wizard">
      <DialogBody class="p-8">
        {step === 0 && <WelcomeStep />}
        {step === 1 && <StorageStep     form={form} onChange={handleChange} problem={problem} disabled={saving || !!review} />}
        {step === 2 && <PerformanceStep form={form} onChange={handleChange} cpuCores={cpuCores} />}
        {step === 3 && <CompleteStep    saved={saved} restartRequired={restartRequired} />}

        <StepDots current={step} total={TOTAL_STEPS} />

        <div class={`mt-6 flex ${step > 0 && !isConfirmStep ? 'justify-between' : 'justify-end'}`}>
          {step > 0 && !isConfirmStep && (
            <Button onClick={() => setStep(s => s - 1)} disabled={saving || !!review}>Back</Button>
          )}
          {!isConfirmStep && (
            <Button variant="primary" onClick={handleNext} loading={saving} disabled={saving || !!review}>
              {saving ? 'Saving…' : isLastDataStep ? 'Save & Continue' : 'Next →'}
            </Button>
          )}
          {isConfirmStep && (
            <Button variant="primary" onClick={handleComplete}>Go to Dashboard</Button>
          )}
        </div>

        {!isConfirmStep && (
          <p class="text-center mt-4 text-xs text-muted-foreground">
            <button type="button" class="underline hover:text-foreground" onClick={async () => {
              await fetch('/api/setup/status', { method: 'POST' }).catch(() => {});
              onClose();
            }}>
              Skip setup wizard
            </button>
          </p>
        )}
      </DialogBody>
      {review && (
        <RecordingImpactDialog {...review} onClose={() => setReview(null)}
          onConfirm={() => {
            setReviewed({ draft: review.draft, confirmed: review.impact.retention_reduced });
            setReview(null);
            setStep(s => s + 1);
          }} />
      )}
    </Dialog>
  );
}
