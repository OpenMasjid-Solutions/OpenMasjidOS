// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router-dom';
import { Confirm } from './Dialog';
import { askBeforeUnload } from './unload';
import { anyUnsaved, losesChanges, onUnsavedChange } from './unsaved';

/** Asks before a page with a SaveBar showing is left. App.tsx has the one there may be. */
export function LeaveGuard() {
  // Gone with the last unsaved form, so neither signing out nor an expired session is held up.
  return useSyncExternalStore(onUnsavedChange, anyUnsaved) ? <Ask /> : null;
}

function Ask() {
  const { t } = useTranslation();
  const blocker = useBlocker(({ currentLocation, nextLocation }) => losesChanges(currentLocation, nextLocation));
  const leaving = useRef(false);

  // A reload, closing the tab, or an app opened in it.
  useEffect(askBeforeUnload, []);

  return (
    <Confirm
      open={blocker.state === 'blocked'}
      onClose={() => {
        // Also called once it has been agreed to. Back takes a moment, and must not be asked about again.
        if (!leaving.current) blocker.reset?.();
        leaving.current = false;
      }}
      title={t('console.leave.title')}
      body={t('console.leave.body')}
      action={t('console.leave.action')}
      danger
      onConfirm={() => {
        leaving.current = true;
        blocker.proceed?.();
      }}
    />
  );
}
