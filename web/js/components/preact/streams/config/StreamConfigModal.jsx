/**
 * Stream Configuration Modal Component
 * Expanded, responsive modal with accordion sections for stream configuration
 */

import { useState, useEffect, useRef } from 'preact/hooks';
import { ZoneEditor } from '../ZoneEditor.jsx';
import { useI18n } from '../../../../i18n.js';
import { showStatusMessage } from '../../ToastContainer.jsx';
import { BasicSettings } from './BasicSettings.jsx';
import { DetectionSettings } from './DetectionSettings.jsx';
import { RetentionSettings } from './RetentionSettings.jsx';
import { RecordingSettings } from './RecordingSettings.jsx';
import { DetectionZoneSettings } from './DetectionZoneSettings.jsx';
import { MotionRecordingSettings } from './MotionRecordingSettings.jsx';
import { PTZSettings } from './PTZSettings.jsx';
import { AdvancedSettings } from './AdvancedSettings.jsx';

/**
 * Main Stream Configuration Modal
 */
export function StreamConfigModal({
  isEditing,
  isCloning = false,
  currentStream,
  detectionModels,
  expandedSections,
  onToggleSection,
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
  onRefreshModels,
  hideCredentials = false,
  streams = [],
  locationCatalog = { buildings: [] }
}) {
  const { t } = useI18n();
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

  // Load zones from API when the modal opens for an existing stream.
  //
  // IMPORTANT: This effect intentionally only depends on isEditing and
  // currentStream.name. It does NOT depend on onInputChange by design:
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
      if (!isEditing || !currentStream.name) {
        return;
      }

      try {
        const response = await fetch(`/api/streams/${encodeURIComponent(currentStream.name)}/zones`);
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
  }, [isEditing, currentStream.name]);

  const handleZonesChange = (zones) => {
    setDetectionZones(zones);
    // Update currentStream with new zones
    onInputChange({ target: { name: 'detectionZones', value: zones } });
  };

  return (
    <>
      {showZoneEditor && (
        <ZoneEditor
          streamName={currentStream.name}
          zones={detectionZones}
          onZonesChange={handleZonesChange}
          onClose={() => setShowZoneEditor(false)}
        />
      )}
      <div id="stream-modal" className="stream-config-modal-backdrop">
        <div className="stream-config-modal-panel">
          {/* Header */}
          <div className="stream-config-modal-header">
            <div className="min-w-0">
              <h3 className="text-2xl font-bold">{isEditing ? t('streams.editStream') : isCloning ? t('streams.cloneStream') : t('streams.addStream')}</h3>
              <p className="text-sm text-muted-foreground mt-1">
                {t('streamsConfig.subtitle')}
              </p>
            </div>
            <button
              onClick={onClose}
              className="text-muted-foreground hover:text-foreground transition-colors p-2 rounded-full hover:bg-muted"
            >
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>

          {/* Scrollable Content */}
          <div className="stream-config-modal-body">
            <form id="stream-form" className="space-y-3">

              <BasicSettings
                isEditing={isEditing}
                currentStream={currentStream}
                expandedSections={expandedSections}
                onToggleSection={onToggleSection}
                onInputChange={onInputChange}
                onTestUrl={onTestUrl}
                urlProbe={urlProbe}
                cameraFolders={cameraFolders}
                folderId={folderId}
                onFolderChange={onFolderChange}
                displayAspectRatio={displayAspectRatio}
                onDisplayAspectRatioChange={onDisplayAspectRatioChange}
                hideCredentials={hideCredentials}
                streams={streams}
                locationCatalog={locationCatalog}
              />

              <RecordingSettings
                currentStream={currentStream}
                expandedSections={expandedSections}
                onToggleSection={onToggleSection}
                onInputChange={onInputChange}
              >
                {currentStream.detectionEnabled && (
                  <DetectionSettings
                    currentStream={currentStream}
                    detectionModels={detectionModels}
                    onInputChange={onInputChange}
                    onThresholdChange={onThresholdChange}
                    onRefreshModels={onRefreshModels}
                  />
                )}
                <RetentionSettings
                  currentStream={currentStream}
                  onInputChange={onInputChange}
                />
              </RecordingSettings>

              {/* Detection Zones Section — hidden when cloning (stream doesn't exist yet, so zones can't be saved) */}
              {currentStream.detectionEnabled && !isCloning && (
                <DetectionZoneSettings
                  expandedSections={expandedSections}
                  onToggleSection={onToggleSection}
                  detectionZones={detectionZones}
                  onOpenZoneEditor={() => setShowZoneEditor(true)}
                />
              )}

              {currentStream.isOnvif && (
                <>
                  <MotionRecordingSettings
                    currentStream={currentStream}
                    expandedSections={expandedSections}
                    onToggleSection={onToggleSection}
                    onInputChange={onInputChange}
                    onTestMotion={onTestMotion}
                  />
                  <PTZSettings
                    currentStream={currentStream}
                    expandedSections={expandedSections}
                    onToggleSection={onToggleSection}
                    onInputChange={onInputChange}
                  />
                </>
              )}

              <AdvancedSettings
                currentStream={currentStream}
                expandedSections={expandedSections}
                onToggleSection={onToggleSection}
                onInputChange={onInputChange}
              />

            </form>
          </div>

          {/* Footer */}
          <div className="stream-config-modal-footer">
            <div className="stream-config-modal-actions">
              <button
                id="stream-cancel-btn"
                type="button"
                onClick={onClose}
                className="px-6 py-2 border border-input rounded-md shadow-sm text-sm font-medium text-foreground bg-background hover:bg-muted transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                id="stream-save-btn"
                type="button"
                onClick={onSave}
                className="btn btn-primary"
              >
                {isEditing ? t('streamsConfig.updateStream') : t('streams.addStream')}
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
