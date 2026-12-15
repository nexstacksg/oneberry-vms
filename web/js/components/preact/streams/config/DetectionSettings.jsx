import { useCallback } from 'preact/hooks';
import { useI18n } from '../../../../i18n.js';

const isCustomApiUrl = (url) =>
  typeof url === 'string' && (url.startsWith('http://') || url.startsWith('https://'));

const getDetectionModelSelectValue = (modelValue) => {
  if (!modelValue) {
    return '';
  }
  return isCustomApiUrl(modelValue) ? 'api-detection' : modelValue;
};

export function DetectionSettings({
  currentStream,
  detectionModels,
  onInputChange,
  onThresholdChange,
  onRefreshModels
}) {
  const { t } = useI18n();
  const isMotionModel = currentStream.detectionModel === 'motion';
  const isPersonOnlyPreset = currentStream.detectionObjectFilter === 'include'
    && String(currentStream.detectionObjectFilterList || '').trim().toLowerCase() === 'person';

  const applyPersonOnlyPreset = useCallback(() => {
    if (isMotionModel) {
      return;
    }

    onInputChange({ target: { name: 'detectionObjectFilter', value: 'include' } });
    onInputChange({ target: { name: 'detectionObjectFilterList', value: 'person' } });
  }, [isMotionModel, onInputChange]);

  return (
    <div className="border-t border-border pt-4">
      <h5 className="text-sm font-semibold mb-3">{t('streamsConfig.aiDetectionSettings')}</h5>
      <div className="space-y-4">
        <div>
          <label htmlFor="stream-detection-model" className="block text-sm font-medium mb-2">
            {t('streamsConfig.detectionModel')}
          </label>
          <div className="flex space-x-2">
            <select
              id="stream-detection-model"
              name="detectionModel"
              className="select flex-1"
              value={getDetectionModelSelectValue(currentStream.detectionModel)}
              onChange={onInputChange}
            >
              <option value="">{t('streamsConfig.selectModel')}</option>
              <option value="api-detection">
                {t('streamsConfig.customApiModel')}
              </option>
              {detectionModels.map(model => (
                <option key={model.id} value={model.id}>{model.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={onRefreshModels}
              className="btn btn-secondary btn-square btn-sm"
              title={t('streamsConfig.refreshModels')}
            >
              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                <path fillRule="evenodd" d="M4 2a1 1 0 011 1v2.101a7.002 7.002 0 0111.601 2.566 1 1 0 11-1.885.666A5.002 5.002 0 005.999 7H9a1 1 0 010 2H4a1 1 0 01-1-1V3a1 1 0 011-1zm.008 9.057a1 1 0 011.276.61A5.002 5.002 0 0014.001 13H11a1 1 0 110-2h5a1 1 0 011 1v5a1 1 0 11-2 0v-2.101a7.002 7.002 0 01-11.601-2.566 1 1 0 01.61-1.276z" clipRule="evenodd" />
              </svg>
            </button>
          </div>

          {/* Show info box and custom endpoint option for API detection */}
          {(currentStream.detectionModel === 'api-detection' ||
            isCustomApiUrl(currentStream.detectionModel)) && (
            <div className="mt-3 space-y-3">
              {/* Show info box only when using default endpoint */}
              {currentStream.detectionModel === 'api-detection' && (
                <div className="p-3 rounded-md bg-muted border border-border">
                  <p className="text-sm mb-2 text-muted-foreground">
                    <strong className="text-foreground">ℹ️ {t('streamsConfig.usingDefaultApiEndpoint')}</strong>
                  </p>
                  <p className="text-xs font-mono px-2 py-1 rounded bg-background text-foreground">
                    http://localhost:9001/detect
                  </p>
                  <p className="text-xs mt-2 text-muted-foreground">
                    {t('streamsConfig.configuredInLightnvrIni')} <code className="px-1 rounded bg-background">[api_detection]</code>
                  </p>
                  <p className="text-xs mt-2 text-muted-foreground">
                    ⚠️ {t('streamsConfig.ensureLightObjectDetectRunning')}
                  </p>
                </div>
              )}

              {/* Show custom endpoint input when using custom URL */}
              {isCustomApiUrl(currentStream.detectionModel) && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label htmlFor="stream-custom-api-url" className="block text-sm font-medium">
                      {t('streamsConfig.customApiEndpointUrl')}
                    </label>
                    <button
                      type="button"
                      onClick={() => {
                        // Switch back to default API detection
                        const event = {
                          target: {
                            name: 'detectionModel',
                            value: 'api-detection'
                          }
                        };
                        onInputChange(event);
                      }}
                      className="text-xs text-muted-foreground hover:text-foreground transition-colors"
                    >
                      {t('streamsConfig.useDefaultEndpoint')}
                    </button>
                  </div>
                  <input
                    type="text"
                    id="stream-custom-api-url"
                    name="detectionModel"
                    className="input w-full font-mono"
                    placeholder={t('streamsConfig.customApiEndpointPlaceholder')}
                    value={currentStream.detectionModel}
                    onChange={onInputChange}
                  />
                  <p className="text-xs text-muted-foreground">
                    {t('streamsConfig.customApiEndpointHelp')}
                  </p>
                </div>
              )}

              {/* Override button - show only when using default endpoint */}
              {currentStream.detectionModel === 'api-detection' && (
                <button
                  type="button"
                  onClick={() => {
                    // Switch to custom API mode by setting a placeholder URL
                    const event = {
                      target: {
                        name: 'detectionModel',
                        value: 'http://'
                      }
                    };
                    onInputChange(event);
                  }}
                  className="btn btn-secondary w-full"
                >
                  {t('streamsConfig.overrideWithCustomEndpoint')}
                </button>
              )}
            </div>
          )}
        </div>

        <div>
          <label htmlFor="stream-detection-threshold" className="block text-sm font-medium mb-2">
            {currentStream.detectionModel === 'motion'
              ? t('streamsConfig.motionSensitivity', 'Motion sensitivity')
              : t('streamsConfig.detectionThreshold')}
            : <span className="text-primary font-semibold">{currentStream.detectionThreshold}%</span>
          </label>
          <input
            type="range"
            id="stream-detection-threshold"
            name="detectionThreshold"
            className="w-full h-2 bg-muted rounded-lg appearance-none cursor-pointer"
            min="0"
            max="100"
            step="1"
            value={currentStream.detectionThreshold}
            onInput={onThresholdChange}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {currentStream.detectionModel === 'motion'
              ? t('streamsConfig.motionSensitivityHelp', 'Lower values are more sensitive. Built-in motion tracks frame-to-frame movement directly.')
              : t('streamsConfig.detectionThresholdHelp')}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="stream-detection-interval" className="block text-sm font-medium mb-2">
              {currentStream.detectionModel === 'motion'
                ? t('streamsConfig.detectionIntervalSeconds', 'Motion check interval')
                : t('streamsConfig.detectionIntervalFrames')}
            </label>
            <input
              type="number"
              id="stream-detection-interval"
              name="detectionInterval"
              className="input w-full"
              min="1"
              max="100"
              value={currentStream.detectionInterval}
              onChange={onInputChange}
              disabled={currentStream.detectionModel === 'motion'}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              {currentStream.detectionModel === 'motion'
                ? t('streamsConfig.detectionIntervalMotionHelp', 'Built-in motion is evaluated on each keyframe, so this field is ignored in motion mode.')
                : t('streamsConfig.detectionIntervalHelp')}
            </p>
          </div>

          <div>
            <label htmlFor="stream-pre-buffer" className="block text-sm font-medium mb-2">
              {t('streamsConfig.preDetectionBufferSec')}
            </label>
            <input
              type="number"
              id="stream-pre-buffer"
              name="preBuffer"
              className="input w-full"
              min="0"
              max="60"
              value={currentStream.preBuffer}
              onChange={onInputChange}
            />
            <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.preDetectionBufferHelp')}</p>
          </div>

          <div>
            <label htmlFor="stream-post-buffer" className="block text-sm font-medium mb-2">
              {t('streamsConfig.postDetectionBufferSec')}
            </label>
            <input
              type="number"
              id="stream-post-buffer"
              name="postBuffer"
              className="input w-full"
              min="0"
              max="300"
              value={currentStream.postBuffer}
              onChange={onInputChange}
            />
            <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.postDetectionBufferHelp')}</p>
          </div>
        </div>

        {/* Detection Object Filter */}
        <div>
          {isMotionModel && (
            <div className="p-3 rounded-md bg-muted border border-border mb-3">
              <p className="text-sm text-muted-foreground">
                Built-in motion is pixel-based. For human-only alerts, choose an AI model and then use the Person only preset below.
              </p>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 mb-2">
            <label htmlFor="stream-detection-object-filter" className="block text-sm font-medium">
              {t('streamsConfig.objectFilterMode')}
            </label>
            <button
              type="button"
              onClick={applyPersonOnlyPreset}
              disabled={isMotionModel}
              className={`px-2.5 py-1 text-xs font-semibold rounded-full border transition-colors ${
                isMotionModel
                  ? 'border-border/60 bg-muted text-muted-foreground cursor-not-allowed'
                  : isPersonOnlyPreset
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-foreground hover:border-primary/40 hover:text-primary hover:bg-primary/10'
              }`}
              title={isMotionModel ? 'Select an AI detection model to use this preset' : 'Filter detections to people only'}
            >
              Person only
            </button>
          </div>
          <select
            id="stream-detection-object-filter"
            name="detectionObjectFilter"
            className="select w-full"
            value={currentStream.detectionObjectFilter || 'none'}
            onChange={onInputChange}
          >
            <option value="none">{t('streamsConfig.objectFilterNone')}</option>
            <option value="include">{t('streamsConfig.objectFilterInclude')}</option>
            <option value="exclude">{t('streamsConfig.objectFilterExclude')}</option>
          </select>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('streamsConfig.objectFilterModeHelp')}
          </p>
        </div>

        {currentStream.detectionObjectFilter && currentStream.detectionObjectFilter !== 'none' && (
          <div>
            <label htmlFor="stream-detection-object-filter-list" className="block text-sm font-medium mb-2">
              {currentStream.detectionObjectFilter === 'include' ? t('streamsConfig.includeObjects') : t('streamsConfig.excludeObjects')}
            </label>
            <input
              type="text"
              id="stream-detection-object-filter-list"
              name="detectionObjectFilterList"
              className="input w-full"
              placeholder={t('streamsConfig.objectFilterListPlaceholder')}
              value={currentStream.detectionObjectFilterList || ''}
              onChange={onInputChange}
            />
            <p className="mt-1 text-xs text-muted-foreground">
              {currentStream.detectionObjectFilter === 'include'
                ? t('streamsConfig.includeObjectsHelp')
                : t('streamsConfig.excludeObjectsHelp')}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
