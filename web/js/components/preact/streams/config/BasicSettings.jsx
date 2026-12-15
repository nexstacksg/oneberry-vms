import { useCallback, useMemo } from 'preact/hooks';
import { obfuscateUrlCredentials } from '../../../../utils/url-utils.js';
import { getAreaName, getBuildingName, normalizeLocationCatalog, setBuildingAreaTags } from '../../../../utils/building-hierarchy.js';
import { useI18n } from '../../../../i18n.js';
import {
  VIDEO_CODEC_OPTIONS,
  VIDEO_FPS_PRESETS,
  VIDEO_RESOLUTION_PRESETS,
  formatFpsValue,
  formatResolutionLabel,
  formatResolutionValue,
  parseFpsValue,
  parseResolutionValue,
} from '../videoOptions.js';
import { AccordionSection } from './AccordionSection.jsx';
import { primaryAccentStyle } from './styles.js';

export function BasicSettings({
  isEditing,
  currentStream,
  expandedSections,
  onToggleSection,
  onInputChange,
  onTestUrl,
  urlProbe,
  cameraFolders,
  folderId,
  onFolderChange,
  displayAspectRatio,
  onDisplayAspectRatioChange,
  hideCredentials,
  streams,
  locationCatalog
}) {
  const { t } = useI18n();
  const currentResolutionValue = formatResolutionValue(currentStream.width, currentStream.height);
  const currentFpsValue = formatFpsValue(currentStream.fps);
  const currentBuildingName = getBuildingName(currentStream.tags || '');
  const currentAreaName = getAreaName(currentStream.tags || '');
  const locationSuggestions = useMemo(() => {
    const buildings = new Set();
    const areasByBuilding = new Map();
    const allAreas = new Set();

    normalizeLocationCatalog(locationCatalog).buildings.forEach((building) => {
      buildings.add(building.name);
      building.areas.forEach((area) => {
        allAreas.add(area);
        if (!areasByBuilding.has(building.name)) {
          areasByBuilding.set(building.name, new Set());
        }
        areasByBuilding.get(building.name).add(area);
      });
    });

    (Array.isArray(streams) ? streams : []).forEach((stream) => {
      const building = getBuildingName(stream?.tags || '');
      const area = getAreaName(stream?.tags || '');
      if (building) {
        buildings.add(building);
      }
      if (area) {
        allAreas.add(area);
        const key = building || '';
        if (!areasByBuilding.has(key)) {
          areasByBuilding.set(key, new Set());
        }
        areasByBuilding.get(key).add(area);
      }
    });

    const scopedAreas = currentBuildingName
      ? areasByBuilding.get(currentBuildingName) || new Set()
      : allAreas;

    return {
      buildings: Array.from(buildings).sort((a, b) => a.localeCompare(b)),
      areas: Array.from(scopedAreas).sort((a, b) => a.localeCompare(b)),
    };
  }, [currentBuildingName, locationCatalog, streams]);
  const updateLocationTags = useCallback((nextBuilding, nextArea) => {
    onInputChange({
      target: {
        name: 'tags',
        value: setBuildingAreaTags(currentStream.tags || '', nextBuilding, nextArea),
        type: 'text',
      },
    });
  }, [currentStream.tags, onInputChange]);
  const resolutionOptions = [
    { value: '', label: t('streamsConfig.autoDetected') },
    ...(currentResolutionValue && !VIDEO_RESOLUTION_PRESETS.some(option =>
      formatResolutionLabel(option.width, option.height) === currentResolutionValue
    )
      ? [{ value: currentResolutionValue, label: currentResolutionValue }]
      : []),
    ...VIDEO_RESOLUTION_PRESETS.map(option => ({
      value: formatResolutionLabel(option.width, option.height),
      label: formatResolutionLabel(option.width, option.height)
    }))
  ];
  const fpsOptions = [
    { value: '', label: t('streamsConfig.autoDetected') },
    ...(currentFpsValue && !VIDEO_FPS_PRESETS.includes(Number(currentFpsValue))
      ? [{ value: currentFpsValue, label: `${currentFpsValue} fps` }]
      : []),
    ...VIDEO_FPS_PRESETS.map(fps => ({
      value: String(fps),
      label: `${fps} fps`
    }))
  ];

  const handleResolutionChange = (e) => {
    const { width, height } = parseResolutionValue(e.target.value);
    onInputChange({ target: { name: 'width', value: width } });
    onInputChange({ target: { name: 'height', value: height } });
  };

  const handleFpsChange = (e) => {
    onInputChange({ target: { name: 'fps', value: parseFpsValue(e.target.value) } });
  };

  return (
    <AccordionSection
      title={t('streamsConfig.basicSettings')}
      isExpanded={expandedSections.basic}
      onToggle={() => onToggleSection('basic')}
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="md:col-span-2">
          <label htmlFor="stream-name" className="block text-sm font-medium mb-2">
            {t('streamsConfig.streamName')} <span className="text-destructive">*</span>
          </label>
          <input
            type="text"
            id="stream-name"
            name="name"
            className="input w-full"
            value={currentStream.name}
            onChange={onInputChange}
            maxLength={63}
            required
            placeholder={t('streamsConfig.streamNamePlaceholder')}
          />
          {isEditing && currentStream.originalName && currentStream.name.trim() !== currentStream.originalName && (
            <p className="mt-1 text-xs text-warning" data-testid="stream-rename-hint">
              Renaming from "{currentStream.originalName}". Its recordings, layouts and folders move to the new name; the camera reconnects briefly when you save.
            </p>
          )}
          {isEditing && (!currentStream.originalName || currentStream.name.trim() === currentStream.originalName) && (
            <p className="mt-1 text-xs text-muted-foreground">You can rename this camera. Its recordings, layouts and folders keep working.</p>
          )}
        </div>

        {!isEditing && cameraFolders.length > 0 && onFolderChange && (
          <div className="md:col-span-2">
            <label htmlFor="stream-folder" className="block text-sm font-medium mb-2">Folder</label>
            <select
              id="stream-folder"
              className="select w-full"
              value={cameraFolders.some(folder => folder.id === folderId) ? folderId : ''}
              onChange={(event) => onFolderChange(event.target.value)}
            >
              <option value="">No folder</option>
              {cameraFolders.map(folder => (
                <option key={folder.id} value={folder.id}>{folder.name}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-muted-foreground">The camera is shown under this folder in the sidebar Camera List.</p>
          </div>
        )}

        {onDisplayAspectRatioChange && (
          <div className="md:col-span-2">
            <label htmlFor="stream-display-aspect" className="block text-sm font-medium mb-2">Aspect ratio</label>
            <select
              id="stream-display-aspect"
              className="select w-full"
              value={displayAspectRatio}
              onChange={(event) => onDisplayAspectRatioChange(event.target.value)}
            >
              <option value="auto">Auto (use the camera picture)</option>
              <option value="16:9">16:9</option>
              <option value="4:3">4:3</option>
              <option value="1:1">1:1</option>
              <option value="3:4">3:4</option>
              <option value="9:16">9:16</option>
            </select>
            <p className="mt-1 text-xs text-muted-foreground">
              Forces the shape the picture is shown with in Live View, for cameras that report the wrong one.
            </p>
          </div>
        )}

        <div className="md:col-span-2">
          <label htmlFor="stream-url" className="block text-sm font-medium mb-2">
            {t('streamsConfig.streamUrl')} <span className="text-destructive">*</span>
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              id="stream-url"
              name="url"
              className={`w-full min-w-0 px-3 py-2 border border-input rounded-md shadow-sm focus:outline-none focus:ring-2 focus:ring-primary bg-background text-foreground ${hideCredentials ? 'cursor-not-allowed opacity-75' : ''}`}
              placeholder={t('streamsConfig.streamUrlPlaceholder')}
              value={hideCredentials ? obfuscateUrlCredentials(currentStream.url) : currentStream.url}
              onChange={onInputChange}
              required
              readOnly={hideCredentials}
              title={hideCredentials ? t('streamsConfig.urlCredentialsHiddenTitle') : ''}
            />
            {!hideCredentials && (
              <button
                id="stream-url-test-btn"
                type="button"
                onClick={onTestUrl}
                disabled={!String(currentStream.url || '').trim() || urlProbe.status === 'detecting'}
                className="btn btn-secondary shrink-0"
                title="Test the stream and fill in resolution, FPS and codec"
              >
                {urlProbe.status === 'detecting' ? 'Testing…' : 'Test'}
              </button>
            )}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {hideCredentials ? t('streamsConfig.urlCredentialsHidden') : t('streamsConfig.rtspUrlHelp')}
          </p>
          {urlProbe.status === 'detecting' && (
            <p className="mt-1 text-xs text-muted-foreground" data-testid="stream-url-probe">
              Testing stream…
            </p>
          )}
          {urlProbe.status === 'detected' && (
            <p className="mt-1 text-xs text-success" data-testid="stream-url-probe">
              Stream OK: {urlProbe.summary || 'connected'}. Resolution, FPS and codec have been set.
            </p>
          )}
          {urlProbe.status === 'failed' && (
            <p className="mt-1 text-xs text-destructive" data-testid="stream-url-probe">
              Stream test failed: {urlProbe.message}
              {urlProbe.detail && (
                <span className="block opacity-75">Camera replied: {urlProbe.detail}</span>
              )}
            </p>
          )}
        </div>

        <div className="md:col-span-2">
          <label htmlFor="stream-secondary-url" className="block text-sm font-medium mb-2">
            {t('streamsConfig.secondaryStreamUrl')}
          </label>
          <input
            type="text"
            id="stream-secondary-url"
            name="secondaryUrl"
            className={`w-full px-3 py-2 border border-input rounded-md shadow-sm focus:outline-none focus:ring-2 focus:ring-primary bg-background text-foreground ${hideCredentials ? 'cursor-not-allowed opacity-75' : ''}`}
            placeholder={t('streamsConfig.secondaryStreamUrlPlaceholder')}
            value={hideCredentials ? obfuscateUrlCredentials(currentStream.secondaryUrl || '') : (currentStream.secondaryUrl || '')}
            onChange={onInputChange}
            readOnly={hideCredentials}
            title={hideCredentials ? t('streamsConfig.urlCredentialsHiddenTitle') : ''}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {t('streamsConfig.secondaryStreamUrlHelp')}
          </p>
        </div>

        <div className="md:col-span-2">
          <label htmlFor="stream-admin-url" className="block text-sm font-medium mb-2">
            {t('streamsConfig.cameraAdminUrl')}
          </label>
          <input
            type="text"
            id="stream-admin-url"
            name="adminUrl"
            className={`w-full px-3 py-2 border border-input rounded-md shadow-sm focus:outline-none focus:ring-2 focus:ring-primary bg-background text-foreground ${hideCredentials ? 'cursor-not-allowed opacity-75' : ''}`}
            placeholder="http://192.168.1.100/"
            value={hideCredentials ? obfuscateUrlCredentials(currentStream.adminUrl || '') : (currentStream.adminUrl || '')}
            onChange={onInputChange}
            readOnly={hideCredentials}
            title={hideCredentials ? t('streamsConfig.urlCredentialsHiddenTitle') : ''}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {t('streamsConfig.cameraAdminUrlHelpBefore')} <span className="font-mono">http://</span> {t('streamsConfig.cameraAdminUrlHelpOr')} <span className="font-mono">https://</span> {t('streamsConfig.cameraAdminUrlHelpAfter')}
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium mb-1" htmlFor="stream-building">
            {t('streamsConfig.building')}
          </label>
          <input
            type="text"
            id="stream-building"
            list="stream-building-options"
            className="input w-full"
            placeholder={t('streamsConfig.buildingPlaceholder')}
            value={currentBuildingName}
            onChange={(event) => updateLocationTags(event.target.value, currentAreaName)}
            maxLength={96}
          />
          {locationSuggestions.buildings.length > 0 && (
            <datalist id="stream-building-options">
              {locationSuggestions.buildings.map((building) => (
                <option key={building} value={building} />
              ))}
            </datalist>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            {t('streamsConfig.buildingHelp')}
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium mb-1" htmlFor="stream-area">
            {t('streamsConfig.area')}
          </label>
          <input
            type="text"
            id="stream-area"
            list="stream-area-options"
            className="input w-full"
            placeholder={t('streamsConfig.areaPlaceholder')}
            value={currentAreaName}
            onChange={(event) => updateLocationTags(currentBuildingName, event.target.value)}
            maxLength={96}
          />
          {locationSuggestions.areas.length > 0 && (
            <datalist id="stream-area-options">
              {locationSuggestions.areas.map((area) => (
                <option key={area} value={area} />
              ))}
            </datalist>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            {t('streamsConfig.areaHelp')}
          </p>
        </div>

        <div>
          <label className="block text-sm font-medium mb-1" htmlFor="stream-tags">
            {t('streamsConfig.streamTags')}
          </label>
          <input
            type="text"
            id="stream-tags"
            name="tags"
            className="input w-full"
            placeholder={t('streamsConfig.streamTagsPlaceholder')}
            value={currentStream.tags || ''}
            onChange={onInputChange}
            maxLength={255}
          />
          <p className="mt-1 text-xs text-muted-foreground">
            {t('streamsConfig.streamTagsHelpBefore')} <span className="font-mono">outdoor,critical</span>. {t('streamsConfig.streamTagsHelpAfter')}
          </p>
          {(() => {
            const tagsArray = (currentStream.tags || '').split(',').map(tag => tag.trim()).filter(Boolean);
            return tagsArray.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1">
                {tagsArray.map(tag => (
                  <span key={tag} className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-primary/10 text-primary border border-primary/20">
                    #{tag}
                  </span>
                ))}
              </div>
            );
          })()}
        </div>

        <div className="flex items-center space-x-6">
          <label className="flex items-center space-x-2 cursor-pointer">
            <input
              type="checkbox"
              id="stream-enabled"
              name="enabled"
              className="checkbox checkbox-sm"
              style={primaryAccentStyle}
              checked={currentStream.enabled}
              onChange={onInputChange}
            />
            <span className="text-sm font-medium">{t('streamsConfig.streamActive')}</span>
          </label>
          <label className="flex items-center space-x-2 cursor-pointer">
            <input
              type="checkbox"
              id="stream-streaming-enabled"
              name="streamingEnabled"
              className="checkbox checkbox-sm"
              style={primaryAccentStyle}
              checked={currentStream.streamingEnabled}
              onChange={onInputChange}
            />
            <span className="text-sm font-medium">{t('streamsConfig.liveViewEnabled')}</span>
          </label>
        </div>

        <div className="flex items-center">
          <label className="flex items-center space-x-2 cursor-pointer">
            <input
              type="checkbox"
              id="stream-is-onvif"
              name="isOnvif"
              className="checkbox checkbox-sm"
              style={primaryAccentStyle}
              checked={currentStream.isOnvif}
              onChange={onInputChange}
            />
            <span className="text-sm font-medium">{t('streamsConfig.onvifCamera')}</span>
          </label>
          <span className="ml-2 text-xs text-muted-foreground">{t('streamsConfig.onvifCameraHelp')}</span>
        </div>

        {/* ONVIF Credentials - shown when ONVIF Camera is enabled */}
        {currentStream.isOnvif && (
          <div className="col-span-2 p-4 bg-muted/50 rounded-lg border border-border">
            <h4 className="text-sm font-medium mb-3">{t('streamsConfig.onvifSettings')}</h4>
            <p className="text-xs text-muted-foreground mb-3">
              {t('streamsConfig.onvifSettingsHelp')}
            </p>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              <div>
                <label htmlFor="stream-onvif-username" className="block text-sm font-medium mb-1">{t('auth.username')}</label>
                <input
                  type="text"
                  id="stream-onvif-username"
                  name="onvifUsername"
                  className="input w-full"
                  placeholder="admin"
                  value={currentStream.onvifUsername || ''}
                  onChange={onInputChange}
                />
              </div>
              <div>
                <label htmlFor="stream-onvif-password" className="block text-sm font-medium mb-1">{t('auth.password')}</label>
                <input
                  type="password"
                  id="stream-onvif-password"
                  name="onvifPassword"
                  className="input w-full"
                  placeholder="••••••••"
                  value={currentStream.onvifPassword || ''}
                  onChange={onInputChange}
                />
              </div>
              <div>
                <label htmlFor="stream-onvif-profile" className="block text-sm font-medium mb-1">{t('streamsConfig.profileOptional')}</label>
                <input
                  type="text"
                  id="stream-onvif-profile"
                  name="onvifProfile"
                  className="input w-full"
                  placeholder="Profile_1"
                  value={currentStream.onvifProfile || ''}
                  onChange={onInputChange}
                />
              </div>
              <div>
                <label htmlFor="stream-onvif-port" className="block text-sm font-medium mb-1">{t('streamsConfig.onvifPort')}</label>
                <input
                  type="number"
                  id="stream-onvif-port"
                  name="onvifPort"
                  className="input w-full"
                  placeholder="80"
                  min="0"
                  max="65535"
                  value={currentStream.onvifPort || 0}
                  onChange={onInputChange}
                />
                <p className="text-xs text-muted-foreground mt-1">{t('streamsConfig.zeroAutoDetect')}</p>
              </div>
            </div>
          </div>
        )}

        <div>
          <label htmlFor="stream-resolution" className="block text-sm font-medium mb-2">{t('streams.resolution')}</label>
          <select
            id="stream-resolution"
            name="width"
            className="select w-full"
            value={currentResolutionValue}
            onChange={handleResolutionChange}
          >
            {resolutionOptions.map(option => (
              <option key={option.value || 'auto'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <span className="text-xs text-muted-foreground mt-1 block">
            Leave Auto to keep the detected source resolution.
          </span>
        </div>

        <div>
          <label htmlFor="stream-fps" className="block text-sm font-medium mb-2">{t('streams.fps')}</label>
          <select
            id="stream-fps"
            name="fps"
            className="select w-full"
            value={currentFpsValue}
            onChange={handleFpsChange}
          >
            {fpsOptions.map(option => (
              <option key={option.value || 'auto'} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <span className="text-xs text-muted-foreground mt-1 block">
            Leave Auto to keep the detected source frame rate.
          </span>
        </div>

        <div>
          <label htmlFor="stream-codec" className="block text-sm font-medium mb-2">{t('streams.codec')}</label>
          <select
            id="stream-codec"
            name="codec"
            className="select w-full"
            value={currentStream.codec || 'h264'}
            onChange={onInputChange}
          >
            {VIDEO_CODEC_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <span className="text-xs text-muted-foreground mt-1 block">
            {t('streamsConfig.codecSelectionHelp')}
          </span>
        </div>

        <div>
          <label htmlFor="stream-protocol" className="block text-sm font-medium mb-2">{t('streamsConfig.protocol')}</label>
          <select
            id="stream-protocol"
            name="protocol"
            className="select w-full"
            value={currentStream.protocol}
            onChange={onInputChange}
          >
            <option value="0">TCP</option>
            <option value="1">UDP</option>
          </select>
        </div>
      </div>
    </AccordionSection>
  );
}
