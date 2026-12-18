/**
 * Stream Configuration Modal Component
 * Camera settings in fixed tabs. The window keeps one height and only the
 * open tab scrolls. Values live in useStreamForm, so switching tabs keeps them.
 */

import { useState, useEffect, useRef } from 'preact/hooks';
import { ZoneEditor } from '../ZoneEditor.jsx';
import { cameraPolicyError } from '../../../../utils/recording-policy.js';
import { RecordingImpactDialog } from '../../recording/RecordingImpact.jsx';
import { useI18n } from '../../../../i18n.js';
import { showStatusMessage } from '../../ToastContainer.jsx';
import { Button, Dialog, DialogBody, DialogFooter, EmptyState, Tabs } from '../../../ui/index.js';
import { GeneralSettings } from './GeneralSettings.jsx';
import { RecordingSettings } from './RecordingSettings.jsx';
import { DetectionSettings } from './DetectionSettings.jsx';
import { DetectionZoneSettings } from './DetectionZoneSettings.jsx';
import { OnvifSettings } from './OnvifSettings.jsx';
import { VideoSettings } from './VideoSettings.jsx';
import { AdvancedSettings } from './AdvancedSettings.jsx';

/**
 * Main Stream Configuration Modal
 */
export function StreamConfigModal({
  isEditing,
  isCloning = false,
  currentStream,
  detectionModels,
  onInputChange,
  onThresholdChange,
  onTestUrl,
  urlProbe = { status: 'idle' },
  cameraFolders = [],
  folderId = '',
  onFolderChange,
  displayAspectRatio = 'auto',
  onDisplayAspectRatioChange,
  onTestMotion,
  onSave,
  onClose,
  isSaving = false,
  isCheckingPolicy = false,
  policyReview = null,
  onPolicyConfirm,
  onPolicyCancel,
  onRefreshModels,
  hideCredentials = false,
  streams = [],
  locationCatalog = { buildings: [] }
}) {
  const { t } = useI18n();
  const [tab, setTab] = useState('general');
  const [showZoneEditor, setShowZoneEditor] = useState(false);
  const [detectionZones, setDetectionZones] = useState(currentStream.detectionZones || []);

  // Keep a ref to onInputChange so the zones-load effect never needs it as a
  // dependency. If we put onInputChange in the dependency array, calling it
  // would trigger a parent re-render, which would create a new onInputChange
  // function, which would cause the effect to re-run and re-fetch zones again,
  // leading to an infinite (or at least very noisy) loop of fetches.
  const onInputChangeRef = useRef(onInputChange);
  // Always point the ref to the latest onInputChange so the effect below can
  // safely use onInputChangeRef.current without depending on onInputChange
  // itself. This gives us "latest callback" semantics without re-running the
  // effect whenever the parent recreates onInputChange.
  useEffect(() => {
    onInputChangeRef.current = onInputChange;
  }, [onInputChange]);

  // Zones are stored under the camera's saved name. Use that, not the Name
  // field, so typing a new name does not refetch on every keystroke (for
  // names that do not exist yet).
  const zonesStreamName = currentStream.originalName || currentStream.name;

  // Load zones from API when the modal opens for an existing stream.
  //
  // IMPORTANT: This effect intentionally only depends on isEditing and
  // zonesStreamName. It does NOT depend on onInputChange by design:
  // - We only want to fetch zones when the target stream changes or when we
  //   switch into/out of editing mode, not whenever the parent re-renders.
  // - onInputChange is typically recreated on each parent render; including it
  //   would cause this effect to re-run and re-fetch zones far more often than
  //   needed, potentially creating an infinite loop (fetch → onInputChange →
  //   parent re-render → new onInputChange → effect re-run → fetch ...).
  //
  // Using onInputChangeRef.current inside the effect lets us always call the
  // latest onInputChange implementation without adding it to the dependency
  // array, which is why the ref pattern is used here.
  useEffect(() => {
    const loadZones = async () => {
      if (!isEditing || !zonesStreamName) {
        return;
      }

      try {
        const response = await fetch(`/api/streams/${encodeURIComponent(zonesStreamName)}/zones`);
        if (response.ok) {
          const data = await response.json();
          if (data.zones && Array.isArray(data.zones)) {
            setDetectionZones(data.zones);
            // Use ref so we always call the latest callback without making it
            // a dependency of this effect.
            onInputChangeRef.current({ target: { name: 'detectionZones', value: data.zones } });
          }
        } else {
          console.error('Failed to load zones:', response.status, response.statusText);
          const statusCode = response.status;
          const statusText = response.statusText || '';
          showStatusMessage(
            t(
              'streamConfig.zonesLoadFailed',
              'Failed to load detection zones (HTTP {statusCode}{statusText}). Please try again or contact an administrator.',
              {
                statusCode,
                statusText: statusText ? `: ${statusText}` : '',
              }
            ),
            'error'
          );
        }
      } catch (error) {
        console.error('Error loading zones:', error);
        const errorMessage = (error && error.message) ? error.message : String(error || '');
        showStatusMessage(
          t(
            'streamConfig.zonesLoadError',
            'An error occurred while loading detection zones. Details: {errorMessage}',
            { errorMessage }
          ),
          'error'
        );
      }
    };

    loadZones();
  }, [isEditing, zonesStreamName]);

  const handleZonesChange = (zones) => {
    setDetectionZones(zones);
    // Update currentStream with new zones
    onInputChange({ target: { name: 'detectionZones', value: zones } });
  };

  const handleSave = (event) => {
    if (isSaving || isCheckingPolicy) return;
    // Show the required fields when one is missing; saving reports the error
    if (!String(currentStream.name || '').trim() || !String(currentStream.url || '').trim()) setTab('general');
    else {
      const problem = cameraPolicyError(currentStream);
      if (problem) {
        setTab('recording');
        showStatusMessage(t(problem), 'error', 6000);
        return;
      }
    }
    onSave(event);
  };

  const tabs = [
    { value: 'general', label: t('settings.tab.general') },
    { value: 'recording', label: t('streams.recording') },
    // Deferred for this version: detection UI hidden, backend kept
    // { value: 'detection', label: t('streams.detection') },
    { value: 'onvif', label: 'ONVIF' },
    { value: 'advanced', label: t('streamsConfig.tabAdvanced') },
  ];

  return (
    <>
      {/* Escape must not throw away edits */}
      <Dialog size="2xl" id="stream-modal" class="h-[min(48rem,94vh)]" onClose={isSaving ? undefined : onClose} closeOnEscape={false}
        title={isEditing ? t('streams.editStream') : isCloning ? t('streams.cloneStream') : t('streams.addStream')}
        description={t('streamsConfig.subtitle')}>
        <Tabs class="!flex-nowrap flex-shrink-0 overflow-x-auto px-3 pt-2" label={t('streams.editStream')}
          items={tabs} value={tab} onChange={setTab} />

        {/* Keyed by tab, so each one opens scrolled to the top */}
        <DialogBody key={tab} as="form" id="stream-form" class="space-y-5" role="tabpanel"
          aria-label={tabs.find((item) => item.value === tab).label} onSubmit={(event) => event.preventDefault()}>
          {tab === 'general' && (
            <GeneralSettings
              isEditing={isEditing}
              currentStream={currentStream}
              onInputChange={onInputChange}
              onTestUrl={onTestUrl}
              urlProbe={urlProbe}
              cameraFolders={cameraFolders}
              folderId={folderId}
              onFolderChange={onFolderChange}
              hideCredentials={hideCredentials}
              streams={streams}
              locationCatalog={locationCatalog}
            />
          )}

          {tab === 'recording' && (
            <RecordingSettings isEditing={isEditing} currentStream={currentStream} onInputChange={onInputChange} />
          )}

          {/* Deferred for this version: detection UI hidden, backend kept */}
          {
          // {tab === 'detection' && (currentStream.detectionEnabled ? (
          //   <>
          //     <DetectionSettings
          //       currentStream={currentStream}
          //       detectionModels={detectionModels}
          //       onInputChange={onInputChange}
          //       onThresholdChange={onThresholdChange}
          //       onRefreshModels={onRefreshModels}
          //     />
          //     {/* Not when cloning: the camera doesn't exist yet, so zones can't be saved */}
          //     {!isCloning && (
          //       <DetectionZoneSettings detectionZones={detectionZones} onOpenZoneEditor={() => setShowZoneEditor(true)} />
          //     )}
          //   </>
          // ) : (
          //   <EmptyState icon="eyeOff" title={t('streamsConfig.detectionOff')}
          //     action={(
          //       <Button onClick={() => onInputChange({ target: { name: 'detectionEnabled', type: 'checkbox', checked: true } })}>
          //         {t('streamsConfig.turnOnDetection')}
          //       </Button>
          //     )}>
          //     {t('streamsConfig.detectionOffHelp')}
          //   </EmptyState>
          // ))}
          }

          {tab === 'onvif' && (
            <OnvifSettings currentStream={currentStream} onInputChange={onInputChange} onTestMotion={onTestMotion} />
          )}

          {tab === 'advanced' && (
            <>
              <VideoSettings
                currentStream={currentStream}
                onInputChange={onInputChange}
                displayAspectRatio={displayAspectRatio}
                onDisplayAspectRatioChange={onDisplayAspectRatioChange}
              />
              <AdvancedSettings currentStream={currentStream} onInputChange={onInputChange} />
            </>
          )}
        </DialogBody>

        <DialogFooter>
          <Button id="stream-cancel-btn" onClick={onClose} disabled={isSaving}>{t('common.cancel')}</Button>
          <Button id="stream-save-btn" variant="primary" onClick={handleSave} loading={isSaving || isCheckingPolicy} disabled={isSaving || isCheckingPolicy}>
            {isEditing ? t('streamsConfig.updateStream') : t('streams.addStream')}
          </Button>
        </DialogFooter>
      </Dialog>

      {policyReview && (
        <RecordingImpactDialog {...policyReview} busy={isSaving} onConfirm={onPolicyConfirm} onClose={onPolicyCancel} />
      )}

      {/* After the settings window, so it is drawn on top */}
      {showZoneEditor && (
        <ZoneEditor
          streamName={currentStream.name}
          zones={detectionZones}
          onZonesChange={handleZonesChange}
          onClose={() => setShowZoneEditor(false)}
        />
      )}
    </>
  );
}
