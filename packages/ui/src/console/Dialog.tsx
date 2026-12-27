// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog as Radix } from 'radix-ui';
import { errorText } from '../lib/errors';
import { Button } from './Button';
import { focusIsLost, giveFocus, trailOf } from './focus';
import { showToast } from './Toast';
import { keepsOpen } from './useEscape';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** The buttons. One of them must close the dialog: there is no X. */
  actions: ReactNode;
  /** Takes the focus when it opens. Give it the safe button. */
  initialFocus?: RefObject<HTMLElement>;
  /** Refuse Escape and a click outside, while something must not be interrupted. */
  locked?: boolean;
}

/** What had the focus, or, from inside a menu that is about to go away, the menu's own button. */
function focusedNow(): HTMLElement | null {
  const el = document.activeElement as HTMLElement | null;
  const opener = el?.closest('[role="menu"]')?.getAttribute('aria-labelledby');
  return opener ? document.getElementById(opener) : el;
}

/** Where the focus lands when nothing it came from is left: an open panel, or the page. */
const landing = () =>
  [...document.querySelectorAll<HTMLElement>('main, .c-page__content, .c-panel:not([inert]) .c-panel__title')].reverse();

export function Dialog({ open, onClose, title, children, actions, initialFocus, locked }: DialogProps) {
  // Read while rendering, not in an effect: by the time an effect here runs, Radix has
  // already moved the focus into the dialog (components/Modal.tsx says the same).
  const cameFrom = useRef<HTMLElement[]>([]);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) cameFrom.current = trailOf(focusedNow());
  wasOpen.current = open;

  return (
    <Radix.Root open={open} onOpenChange={(next) => !next && !locked && onClose()}>
      <Radix.Portal>
        <Radix.Overlay className="c-scrim">
          <Radix.Content
            className="c-dialog"
            onOpenAutoFocus={(e) => {
              if (!initialFocus?.current) return;
              e.preventDefault();
              initialFocus.current.focus();
            }}
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              // Unless something else has it by now, such as the next dialog. A new page has given it to
              // all of <main>, and the link in there that led to it is a better place.
              const [opener = null] = cameFrom.current;
              if (focusIsLost() || document.activeElement?.contains(opener)) giveFocus([...cameFrom.current, ...landing()]);
            }}
            // Escape closes the topmost thing only: WindowManager listens on window too, and
            // would close the terminal behind this.
            onEscapeKeyDown={(e) => {
              e.stopPropagation();
              if (keepsOpen(e)) e.preventDefault();
            }}
          >
            <Radix.Title className="c-dialog__title">{title}</Radix.Title>
            <Radix.Description asChild>
              <div>{children}</div>
            </Radix.Description>
            <div className="c-dialog__acts">{actions}</div>
          </Radix.Content>
        </Radix.Overlay>
      </Radix.Portal>
    </Radix.Root>
  );
}

interface ConfirmProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** What will happen, and what won't. */
  body: ReactNode;
  /** The button's words: a verb and the thing, such as "Restart Display". */
  action: string;
  danger?: boolean;
  /** Closes when this is done. If it fails, the dialog stays and a toast says why. */
  onConfirm: () => void | Promise<unknown>;
}

export function Confirm({ open, onClose, title, body, action, danger, onConfirm }: ConfirmProps) {
  const { t } = useTranslation();
  const cancel = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      showToast(errorText(err, t('errors.generic')), { tone: 'bad' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      initialFocus={cancel}
      locked={busy}
      actions={
        <>
          <Button ref={cancel} kind="quiet" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button kind={danger ? 'danger' : 'solid'} busy={busy} onClick={() => void confirm()}>
            {action}
          </Button>
        </>
      }
    >
      {body}
    </Dialog>
  );
}
