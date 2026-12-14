import { useState } from 'preact/hooks';
import { cx } from './cx.js';
import { Icon } from './Icon.jsx';

/**
 * Field: label + control + hint or error, laid out the same everywhere.
 * Pass the control as children; give it the same `id` as `htmlFor`.
 */
export function Field({ label, htmlFor, hint, error, className, class: klass, children }) {
  return (
    <div class={cx('field', klass, className)}>
      {label && (
        <label class="field-label" for={htmlFor}>
          {label}
        </label>
      )}
      {children}
      {error ? <p class="field-error">{error}</p> : hint ? <p class="field-hint">{hint}</p> : null}
    </div>
  );
}

export function Input({ size = 'md', className, class: klass, ...rest }) {
  return <input class={cx('input w-full', size === 'sm' && 'input-sm', klass, className)} {...rest} />;
}

export function Select({ size = 'md', className, class: klass, children, ...rest }) {
  return (
    <select class={cx('select w-full', size === 'sm' && 'select-sm', klass, className)} {...rest}>
      {children}
    </select>
  );
}

export function Textarea({ className, class: klass, ...rest }) {
  return <textarea class={cx('textarea w-full', klass, className)} {...rest} />;
}

/** Checkbox with an optional inline label. */
export function Checkbox({ label, className, class: klass, ...rest }) {
  const box = <input type="checkbox" class={cx('checkbox checkbox-sm', klass, className)} {...rest} />;
  if (!label) return box;
  return (
    <label class="inline-flex items-center gap-2 text-sm cursor-pointer">
      {box}
      <span>{label}</span>
    </label>
  );
}

/** Radio with an optional inline label. */
export function Radio({ label, className, class: klass, ...rest }) {
  const dot = <input type="radio" class={cx('radio radio-sm', klass, className)} {...rest} />;
  if (!label) return dot;
  return (
    <label class="inline-flex items-center gap-2 text-sm cursor-pointer">
      {dot}
      <span>{label}</span>
    </label>
  );
}

/** Switch: an on/off setting that applies at once. */
export function Switch({ label, className, class: klass, ...rest }) {
  const toggle = <input type="checkbox" role="switch" class={cx('toggle toggle-sm', klass, className)} {...rest} />;
  if (!label) return toggle;
  return (
    <label class="inline-flex items-center gap-3 text-sm cursor-pointer">
      {toggle}
      <span>{label}</span>
    </label>
  );
}

/** PasswordInput: a password field with a show/hide button. Takes Input's props. */
export function PasswordInput({ disabled, placeholder = 'Password', autoComplete = 'new-password', className, class: klass, ...rest }) {
  const [visible, setVisible] = useState(false);
  return (
    <div class="relative">
      <Input type={visible ? 'text' : 'password'} class={cx('pr-10', klass, className)} placeholder={placeholder}
        autoComplete={autoComplete} disabled={disabled} {...rest} />
      <button type="button" class="absolute inset-y-0 right-0 px-3 text-muted-foreground hover:text-foreground disabled:opacity-50"
        onClick={() => setVisible((shown) => !shown)} disabled={disabled} aria-label={visible ? 'Hide password' : 'Show password'}>
        <Icon name={visible ? 'eyeOff' : 'eye'} />
      </button>
    </div>
  );
}
