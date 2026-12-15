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
import { SettingsSection } from './SettingsSection.jsx';

export function VideoSettings({ currentStream, onInputChange, displayAspectRatio, onDisplayAspectRatioChange }) {
  const { t } = useI18n();
  const currentResolutionValue = formatResolutionValue(currentStream.width, currentStream.height);
  const currentFpsValue = formatFpsValue(currentStream.fps);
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
    <SettingsSection title={t('streamsConfig.videoSettings')}>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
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
      </div>
    </SettingsSection>
  );
}
