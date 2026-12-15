import { useI18n } from '../../../../i18n.js';
import { AccordionSection } from './AccordionSection.jsx';

export function AdvancedSettings({ currentStream, expandedSections, onToggleSection, onInputChange }) {
  const { t } = useI18n();

  return (
    <AccordionSection
      title={t('streamsConfig.advancedSettings')}
      isExpanded={expandedSections.advanced}
      onToggle={() => onToggleSection('advanced')}
    >
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label htmlFor="stream-priority" className="block text-sm font-medium mb-2">
            {t('streamsConfig.streamPriority')}
          </label>
          <select
            id="stream-priority"
            name="priority"
            className="select w-full"
            value={currentStream.priority}
            onChange={onInputChange}
          >
            <option value="1">{t('streamsConfig.priorityLow')}</option>
            <option value="5">{t('streamsConfig.priorityMedium')}</option>
            <option value="10">{t('streamsConfig.priorityHigh')}</option>
          </select>
          <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.streamPriorityHelp')}</p>
        </div>

        <div>
          <label htmlFor="stream-segment" className="block text-sm font-medium mb-2">
            {t('streamsConfig.segmentDurationSeconds')}
          </label>
          <input
            type="number"
            id="stream-segment"
            name="segment"
            className="input w-full"
            min="60"
            max="3600"
            value={currentStream.segment}
            onChange={onInputChange}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.segmentDurationHelp')}</p>
        </div>

        <div className="md:col-span-2">
          <label htmlFor="motion-trigger-source" className="block text-sm font-medium mb-2">
            {t('streamsConfig.motionTriggerSource')}
          </label>
          <input
            type="text"
            id="motion-trigger-source"
            name="motionTriggerSource"
            className="input w-full"
            placeholder={t('streamsConfig.motionTriggerSourcePlaceholder')}
            value={currentStream.motionTriggerSource || ''}
            onChange={onInputChange}
          />
          <p className="mt-1 text-xs text-muted-foreground">{t('streamsConfig.motionTriggerSourceHelp')}</p>
        </div>
      </div>
    </AccordionSection>
  );
}
