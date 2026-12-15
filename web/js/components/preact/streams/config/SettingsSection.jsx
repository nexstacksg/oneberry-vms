import { Badge } from '../../../ui/index.js';

/** A titled group of settings inside a tab; groups are separated by a line. */
export function SettingsSection({ title, badge, children }) {
  return (
    <section className="space-y-4 border-t border-border pt-5 first:border-t-0 first:pt-0">
      <div className="flex items-center gap-2">
        <h4 className="text-sm font-semibold">{title}</h4>
        {badge && <Badge tone="muted">{badge}</Badge>}
      </div>
      {children}
    </section>
  );
}
