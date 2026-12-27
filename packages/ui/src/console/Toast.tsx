// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { anyUnsaved, onUnsavedChange } from './unsaved';

interface ToastOptions {
  /** `bad` for something that failed and needs nothing done about it. Otherwise use a Notice. */
  tone?: 'ok' | 'bad';
  /** Offers Undo. */
  undo?: () => void;
}
interface Toast extends ToastOptions {
  id: number;
  message: string;
}

let nextId = 1;
let toasts: Toast[] = [];
const listeners = new Set<() => void>();

function set(next: Toast[]) {
  toasts = next;
  for (const l of listeners) l();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Say that something is done. Callable from anywhere; <Toaster> in App.tsx draws it. */
export function showToast(message: string, options: ToastOptions = {}): void {
  set([...toasts, { ...options, id: nextId++, message }]);
}
const dismiss = (id: number) => set(toasts.filter((x) => x.id !== id));

export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => toasts);
  const unsaved = useSyncExternalStore(onUnsavedChange, anyUnsaved);
  const box = useRef<HTMLDivElement>(null);
  // Never over Undo and Save. Their bar can be at any height, so it is asked where it is.
  useLayoutEffect(() => {
    const { style } = box.current!;
    style.marginBlockEnd = '';
    const here = box.current!.getBoundingClientRect();
    for (const bar of document.querySelectorAll('.c-savebar')) {
      const { top, bottom } = bar.getBoundingClientRect();
      if (top < here.bottom && bottom > here.top) style.marginBlockEnd = `calc(${here.bottom - top}px + var(--gap))`;
    }
  }, [list, unsaved]);
  return (
    // Always in the page: a live region that arrives together with its text is not read out.
    <div ref={box} className="c-toasts" role="status">
      {list.map((x) => (
        <ToastItem key={x.id} toast={x} />
      ))}
    </div>
  );
}

function ToastItem({ toast }: { toast: Toast }) {
  const { t } = useTranslation();
  const [held, setHeld] = useState(false);
  // Three seconds to read "Saved"; longer when there is something to read or to press, and
  // no countdown at all while someone is on it.
  const stay = toast.undo || toast.tone === 'bad' ? 8000 : 3000;
  useEffect(() => {
    if (held) return;
    const id = setTimeout(() => dismiss(toast.id), stay);
    return () => clearTimeout(id);
  }, [held, stay, toast.id]);
  const Icon = toast.tone === 'bad' ? CircleAlert : CircleCheck;
  return (
    <div
      className={toast.tone === 'bad' ? 'c-toast c-toast--bad' : 'c-toast'}
      // Only a mouse stays on it: a tap comes and goes, and would hold it for good.
      onPointerEnter={(e) => setHeld(e.pointerType === 'mouse')}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <Icon className="c-icon" aria-hidden />
      <span>{toast.message}</span>
      {toast.undo && (
        <button
          type="button"
          className="c-link"
          onClick={() => {
            toast.undo?.();
            dismiss(toast.id);
          }}
        >
          {t('console.undo')}
        </button>
      )}
    </div>
  );
}
