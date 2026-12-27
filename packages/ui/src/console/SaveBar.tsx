// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './Button';
import { holdFocus, trailOf } from './focus';
import { markUnsaved } from './unsaved';

interface SaveBarProps {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onUndo: () => void;
}

/** Appears once something in the form has changed. LeaveGuard asks before the change is lost. */
export function SaveBar({ dirty, saving, onSave, onUndo }: SaveBarProps) {
  const { t } = useTranslation();
  /** Where the focus was before it came in here. It goes back there when the bar goes away. */
  const from = useRef<Element | null>(null);
  useEffect(() => (dirty ? markUnsaved() : undefined), [dirty]);

  if (!dirty) return null;
  return (
    <div
      className="c-savebar"
      onFocus={(e) => {
        const bar = e.currentTarget;
        if (!bar.contains(e.relatedTarget)) from.current = e.relatedTarget;
        const back = trailOf(from.current);
        // On a phone a box that takes the focus brings the keyboard up over the page.
        if (window.matchMedia('(pointer: coarse)').matches && back[0]?.matches('input, textarea')) back.shift();
        holdFocus([e.target, ...back, ...trailOf(bar.parentElement)]);
      }}
    >
      <Button kind="quiet" disabled={saving} onClick={onUndo}>
        {t('console.undoChanges')}
      </Button>
      <Button kind="solid" busy={saving} onClick={onSave}>
        {t('common.save')}
      </Button>
    </div>
  );
}
