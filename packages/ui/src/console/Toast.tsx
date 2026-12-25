// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert, CircleCheck } from 'lucide-react';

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
  return (
    // Always in the page: a live region that arrives together with its text is not read out.
    <div className="c-toasts" role="status">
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
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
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
