import { useI18n } from '../../../../i18n.js';
import { AccordionSection } from './AccordionSection.jsx';

export function DetectionZoneSettings({
  expandedSections,
  onToggleSection,
  detectionZones,
  onOpenZoneEditor
}) {
  const { t } = useI18n();

  return (
    <AccordionSection
      title={t('streamsConfig.detectionZones')}
      isExpanded={expandedSections.zones}
      onToggle={() => onToggleSection('zones')}
      badge={t('streamsConfig.optional')}
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {t('streamsConfig.detectionZonesHelp')}
        </p>

        <div className="flex items-center justify-between p-4 bg-muted rounded-lg">
          <div>
            <p className="font-medium">
              {detectionZones.length === 0 ? t('streamsConfig.noZonesConfigured') : t('streamsConfig.zonesConfigured', { count: detectionZones.length })}
            </p>
            {detectionZones.length > 0 && (
              <p className="text-sm text-muted-foreground mt-1">
                {t('streamsConfig.enabledZonesCount', { count: detectionZones.filter(z => z.enabled).length })}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={() => onOpenZoneEditor()}
            className="btn btn-primary"
          >
            {detectionZones.length === 0 ? t('streamsConfig.configureZones') : t('streamsConfig.editZones')}
          </button>
        </div>

        {detectionZones.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium">{t('streamsConfig.configuredZones')}:</p>
            {detectionZones.map((zone) => (
              <div
                key={zone.id}
                className="flex items-center justify-between p-3 bg-background border border-border rounded"
              >
                <div className="flex items-center space-x-3">
                  <div
                    className="w-4 h-4 rounded"
                    style={{ backgroundColor: zone.color || 'hsl(var(--primary))' }}
                  />
                  <span className="font-medium">{zone.name}</span>
                  <span className="text-sm text-muted-foreground">
                    ({zone.polygon.length} points)
                  </span>
                </div>
                <span className={`text-sm px-2 py-1 rounded ${zone.enabled ? 'bg-success-muted text-success-muted-foreground' : 'bg-muted text-muted-foreground'}`}>
                  {zone.enabled ? t('common.enabled') : t('common.disabled')}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="rounded-lg p-4 bg-info-muted border border-info/30">
          <div className="flex">
            <svg className="w-5 h-5 mr-2 flex-shrink-0 text-info" fill="currentColor" viewBox="0 0 20 20">
              <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" />
            </svg>
            <div className="text-sm text-info-muted-foreground">
              <p className="font-medium mb-1">{t('streamsConfig.zoneDetectionTips')}:</p>
              <ul className="list-disc list-inside space-y-1 text-xs">
                <li>{t('streamsConfig.zoneTipConfigure')}</li>
                <li>{t('streamsConfig.zoneTipDrawPolygons')}</li>
                <li>{t('streamsConfig.zoneTipIgnoreAreas')}</li>
                <li>{t('streamsConfig.zoneTipMultipleZones')}</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </AccordionSection>
  );
}
