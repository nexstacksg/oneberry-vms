import { useI18n } from '../../../i18n.js';
import { LimitField } from './LimitField.jsx';

/** Text for a number of retention days, where 0 keeps footage. */
export function retentionText(days, t) {
  if (days === 0) return t('recording.noExpiry');
  return days === 1 ? t('recording.day') : t('recording.days', { count: days });
}

/** Retention in days. Pass `inherited` (the server's days) to offer it as a choice. */
export function RetentionField({ id, label, value, onChange, inherited, disabled, describedBy }) {
  const { t } = useI18n();
  const choices = [{ value: '0', label: t('recording.noExpiry') }];
  if (inherited !== undefined) {
    choices.unshift({
      value: '-1',
      label: inherited === null ? t('recording.inherit') : t('recording.inheritValue', { value: retentionText(inherited, t) }),
    });
  }
  return (
    <LimitField id={id} label={label} value={value} onChange={onChange} disabled={disabled} describedBy={describedBy}
      choices={choices} customLabel={t('recording.deleteAfter')} unit={t('recording.daysUnit')} defaultNumber="30"
      min="1" max="365" step="1" />
  );
}

/** A byte quota typed in GiB. */
export function QuotaField({ id, label, value, onChange, disabled, describedBy }) {
  const { t } = useI18n();
  return (
    <LimitField id={id} label={label} value={value} onChange={onChange} disabled={disabled} describedBy={describedBy}
      choices={[{ value: '0', label: t('recording.noLimit') }]} customLabel={t('recording.limitTo')} unit="GiB"
      min="0" step="any" />
  );
}
