import { useEffect, useState } from 'preact/hooks';
import { useI18n } from '../../i18n.js';
import { THEME_CHANGE_EVENT, getTheme, setTheme } from '../../utils/theme-init.js';
import { SegmentedControl } from './SegmentedControl.jsx';

/** Track the current theme and re-render when it changes anywhere. */
export function useTheme() {
  const [theme, setThemeState] = useState(getTheme());
  useEffect(() => {
    const onChange = (event) => setThemeState(event.detail?.theme ?? getTheme());
    window.addEventListener(THEME_CHANGE_EVENT, onChange);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, onChange);
  }, []);
  return [theme, setTheme];
}

/** ThemeToggle: Dark / Light switch. Dark is the default. */
export function ThemeToggle({ className, class: klass }) {
  const { t } = useI18n();
  const [theme, applyTheme] = useTheme();
  return (
    <SegmentedControl
      label={t('appearance.theme')}
      value={theme}
      onChange={applyTheme}
      class={klass}
      className={className}
      options={[
        { value: 'dark', label: t('appearance.dark') },
        { value: 'light', label: t('appearance.light') },
      ]}
    />
  );
}
