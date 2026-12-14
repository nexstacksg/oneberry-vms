import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { createPortal } from 'preact/compat';
import { cx } from './cx.js';
import { Button, IconButton } from './Button.jsx';
import { Icon } from './Icon.jsx';

const SIZES = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-2xl',
  xl: 'max-w-4xl',
  '2xl': 'max-w-5xl',
  '3xl': 'max-w-7xl',
  full: 'max-w-6xl',
};

// Open dialogs. Escape closes only the innermost: the one rendered last.
// Parents render before their children, so a dialog opened from inside
// another one always comes later (effects run children-first, so the order
// is taken at first render instead).
let renderOrder = 0;
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const focusableIn = (node) => [...node.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
const openDialogs = new Set();
const innermostDialog = () => [...openDialogs].reduce((top, entry) => (!top || entry.order > top.order ? entry : top), null);

/**
 * Dialog: a modal window. Render it only while it is open.
 *
 * title              heading, also the dialog's accessible name
 * description        short text under the title
 * onClose            shows the close button and closes on Escape; leave it
 *                    out while the dialog must not be closed (e.g. saving)
 * closeOnEscape      false to close only with the buttons (default true)
 * dismissOnBackdrop  close on a click outside the window (default false:
 *                    a stray click must not throw away typed input)
 * size               sm | md | lg | xl | 2xl | full | 3xl
 * as                 element of the window, e.g. 'form' to submit with Enter
 * portal             render into <body>, for a dialog opened from inside a
 *                    transformed or clipped element
 * header             false to draw your own heading (then pass
 *                    aria-labelledby yourself)
 *
 * Focus moves into the dialog when it opens (to an autoFocus field, else the
 * first field, else the close button, else the first button, which in
 * ConfirmDialog is Cancel), stays inside it on Tab, and returns to what had it
 * when the dialog closes.
 *
 * Put the content in DialogBody and the buttons in DialogFooter, or lay out
 * your own sections when the content scrolls in parts.
 */
export function Dialog({
  title,
  description,
  onClose,
  closeOnEscape = true,
  dismissOnBackdrop = false,
  size = 'md',
  as: Tag = 'div',
  portal = false,
  header = true,
  className,
  class: klass,
  children,
  ...rest
}) {
  const titleId = useId();
  const descriptionId = useId();
  const [order] = useState(() => ++renderOrder);
  const latest = useRef({});
  latest.current = { onClose, closeOnEscape };
  const pressStartedOnBackdrop = useRef(false);
  const windowRef = useRef(null);

  useEffect(() => {
    const entry = { order };
    openDialogs.add(entry);
    const opener = document.activeElement;
    const node = windowRef.current;

    if (node && !node.contains(document.activeElement)) {
      const candidates = focusableIn(node);
      // Never an action button first: Enter must not confirm by accident
      const target = candidates.find((el) => el.hasAttribute('autofocus'))
        || candidates.find((el) => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName))
        || candidates.find((el) => el.hasAttribute('data-dialog-close'))
        || candidates[0];
      if (target) target.focus();
      else { node.setAttribute('tabindex', '-1'); node.focus(); }
    }

    const onKeyDown = (event) => {
      if (event.defaultPrevented || innermostDialog() !== entry) return;
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        event.preventDefault();
        if (latest.current.closeOnEscape) latest.current.onClose?.();
        return;
      }
      if (event.key === 'Tab' && node) {
        const focusable = focusableIn(node);
        if (focusable.length === 0) { event.preventDefault(); return; }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const inside = node.contains(document.activeElement);
        if (event.shiftKey && (document.activeElement === first || !inside)) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || !inside)) { event.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      openDialogs.delete(entry);
      if (opener?.isConnected && typeof opener.focus === 'function') opener.focus();
    };
  }, [order]);

  // Only a click that starts and ends on the backdrop closes: not a text
  // selection dragged out of the window
  const backdropHandlers = dismissOnBackdrop && onClose ? {
    onMouseDown: (event) => { pressStartedOnBackdrop.current = event.target === event.currentTarget; },
    onClick: (event) => {
      if (pressStartedOnBackdrop.current && event.target === event.currentTarget) onClose();
      pressStartedOnBackdrop.current = false;
    },
  } : {};

  const dialog = (
    <div class="ui-backdrop fixed inset-0 z-[1300] flex items-center justify-center p-4" data-keyboard-nav-preserve {...backdropHandlers}>
      <Tag
        ref={windowRef}
        class={cx('ui-dialog w-full max-h-[94vh] overflow-hidden flex flex-col', SIZES[size], klass, className)}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        aria-describedby={description ? descriptionId : undefined}
        {...rest}
      >
        {header && (title || onClose) && (
          <div class="flex items-start justify-between gap-4 px-6 py-4 border-b border-border">
            <div class="min-w-0">
              {title && <h3 id={titleId} class="text-lg font-semibold leading-tight">{title}</h3>}
              {description && <p id={descriptionId} class="mt-0.5 text-sm text-muted-foreground">{description}</p>}
            </div>
            {onClose && (
              <IconButton label="Close" size="sm" class="-mr-2" data-dialog-close onClick={onClose}>
                <Icon name="x" size={20} />
              </IconButton>
            )}
          </div>
        )}
        {children}
      </Tag>
    </div>
  );
  return portal ? createPortal(dialog, document.body) : dialog;
}

/** DialogBody: the dialog's scrolling content. */
export function DialogBody({ as: Tag = 'div', className, class: klass, children, ...rest }) {
  return (
    <Tag class={cx('flex-1 min-h-0 overflow-y-auto px-6 py-5', klass, className)} {...rest}>
      {children}
    </Tag>
  );
}

/**
 * DialogFooter: the dialog's actions under a divider.
 * align    end (buttons on the right) | between (status left, buttons right)
 * divider  false for a short dialog whose buttons follow the text directly
 */
export function DialogFooter({ align = 'end', divider = true, className, class: klass, children, ...rest }) {
  return (
    <div
      class={cx('flex flex-wrap items-center gap-3 px-6', divider ? 'py-4 border-t border-border' : 'pb-5',
        align === 'between' ? 'justify-between' : 'justify-end', klass, className)}
      {...rest}
    >
      {children}
    </div>
  );
}

const CONFIRM_TONES = {
  primary: { button: 'primary', icon: null, badge: '' },
  warning: { button: 'primary', icon: 'alert', badge: 'bg-warning/15 text-warning' },
  danger: { button: 'danger', icon: 'trash', badge: 'bg-destructive/15 text-destructive' },
  success: { button: 'success', icon: 'check', badge: 'bg-success/15 text-success' },
};

/**
 * ConfirmDialog: asks before an action, with Cancel and a confirm button.
 *
 * tone          primary | success | warning | danger (danger: red button, trash icon)
 * confirmLabel  the action, e.g. "Delete"; cancelLabel defaults to "Cancel"
 * busy          the action is running: buttons disabled, spinner shown
 * onConfirm     runs the action; the dialog stays open, so close it there
 * children      the question, and any detail
 */
export function ConfirmDialog({
  title,
  tone = 'primary',
  confirmLabel = 'Continue',
  cancelLabel = 'Cancel',
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onClose,
  icon,
  children,
  ...rest
}) {
  const titleId = useId();
  const look = CONFIRM_TONES[tone] || CONFIRM_TONES.primary;
  const iconName = icon === undefined ? look.icon : icon;
  return (
    <Dialog size="md" header={false} aria-labelledby={titleId} onClose={busy ? undefined : onClose} dismissOnBackdrop {...rest}>
      <DialogBody class="flex items-start gap-4">
        {iconName && (
          <div class={cx('flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full', look.badge)}>
            <Icon name={iconName} size={20} />
          </div>
        )}
        <div class="min-w-0 flex-1 space-y-2">
          <h3 id={titleId} class="text-lg font-semibold leading-tight">{title}</h3>
          <div class="text-sm text-muted-foreground space-y-2">{children}</div>
        </div>
      </DialogBody>
      <DialogFooter divider={false}>
        <Button onClick={onClose} disabled={busy}>{cancelLabel}</Button>
        <Button variant={look.button} loading={busy} disabled={busy || confirmDisabled} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
