// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button } from './Button';
import { Confirm } from './Dialog';

interface SaveBarProps {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onUndo: () => void;
}

/** Appears once something in the form has changed, and asks before the change is lost. */
export function SaveBar({ dirty, saving, onSave, onUndo }: SaveBarProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [leavingTo, setLeavingTo] = useState<string | null>(null);

  // shortcut: catches links, reload and closing the tab, but not the Back button or a
  // navigate() call. react-router only offers that (useBlocker) with a data router; use it
  // if App.tsx moves to one.
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest<HTMLAnchorElement>('a[href]') : null;
      if (!link || link.origin !== location.origin || link.pathname === location.pathname) return;
      if ((link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      e.preventDefault();
      e.stopPropagation();
      setLeavingTo(link.pathname + link.search + link.hash);
    };
    window.addEventListener('beforeunload', onUnload);
    // Capture, so it is asked before the router's own click handler moves the page.
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [dirty]);

  if (!dirty) return null;
  return (
    <div className="c-savebar">
      <Button kind="quiet" disabled={saving} onClick={onUndo}>
        {t('console.undoChanges')}
      </Button>
      <Button kind="solid" busy={saving} onClick={onSave}>
        {t('common.save')}
      </Button>
      <Confirm
        open={leavingTo !== null}
        onClose={() => setLeavingTo(null)}
        title={t('console.leave.title')}
        body={t('console.leave.body')}
        action={t('console.leave.action')}
        danger
        onConfirm={() => navigate(leavingTo ?? '/')}
      />
    </div>
  );
}
