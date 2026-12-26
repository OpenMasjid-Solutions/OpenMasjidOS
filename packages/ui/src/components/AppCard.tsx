// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * An installed-app tile. The whole card launches the app in a new tab (or opens
 * its panel on the Apps page when stopped). The ⋮ menu holds the controls. Cards are
 * draggable onto the dock to pin them.
 */
import { memo, type DragEvent } from 'react';
import { motion } from 'motion/react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { MoreVertical, RefreshCw, ScrollText } from 'lucide-react';
import { AppMenu, TAG, useAppActions } from '../lib/appActions';
import { launchApp } from '../lib/apps';
import { AppIcon } from './AppIcon';
import { AppLogs } from './AppLogs';
import { AppUpdate } from './AppUpdate';
import { useWindows } from './Windows';
import { staggerItem } from '../lib/motion';
import type { InstalledApp } from '../lib/types';

export const AppCard = memo(function AppCard({ app, webTerminal }: { app: InstalledApp; webTerminal: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const windows = useWindows();
  const actions = useAppActions({
    webTerminal,
    onUpdate: () => {
      // Locked until the update finishes: closing this and pressing Update again started a
      // second update over the first, and the app could stop coming back. `winId` is
      // assigned before the stream can ever finish, so the closure always sees it.
      let winId = -1;
      winId = windows.open({
        title: t('appUpdate.title', { name: app.name }),
        dedupeKey: `update:${app.id}`,
        wide: true,
        locked: true,
        icon: <RefreshCw size={15} />,
        node: <AppUpdate id={app.id} name={app.name} onDone={() => windows.setLocked(winId, false)} />,
      });
    },
    onLogs: () =>
      windows.open({
        title: `${t('appDetail.logs')} — ${app.name}`,
        dedupeKey: `logs:${app.id}`,
        wide: true,
        icon: <ScrollText size={15} />,
        node: <AppLogs id={app.id} />,
      }),
  });

  const held = app.review;
  const tag = TAG[app.kind] ?? TAG.custom;
  const doing = actions.workingOn(app.id);

  return (
    <>
      <motion.div
        className="app-card glass fx-glint"
        variants={staggerItem}
        draggable
        // Motion TYPES onDragStart as its own pan-gesture handler, but at runtime
        // filterProps forwards every `onDrag*` straight to the DOM whenever
        // `draggable` is set — so this really does receive a React drag event and
        // dock pinning works. Cast rather than restructure: dropping `draggable`
        // or the motion wrapper would break the drag-to-pin, and motion's types
        // simply don't model that escape hatch.
        onDragStart={(e) =>
          (e as unknown as DragEvent<HTMLDivElement>).dataTransfer.setData('application/omos-app', app.id)
        }
        onClick={() => launchApp(app, navigate)}
      >
        <div className="app-card__top">
          <AppIcon app={app} />
          <div className="app-card__body">
            <div className="app-name" title={app.name}>{app.name}</div>
            <div className="app-meta">
              <span className={`status-dot ${app.running ? '' : 'status-dot--idle'}`} />
              <span className={`tag ${tag.cls}`}>{t(tag.key)}</span>
              {/* A held app looks exactly like an ordinary stopped one without
                  this, which is precisely how its Start button became a way to
                  run an unvetted compose. Say so on the card face. */}
              {held && (
                <span className="tag tag--review" title={held.reasons.join('\n')}>
                  {t(held.kind === 'refusal' ? 'appReview.badgeRefused' : 'appReview.badge')}
                </span>
              )}
              {doing && <span role="status">{doing}</span>}
            </div>
          </div>

          {/* The whole card is clickable (it launches the app), so every event
              from the menu trigger has to stop short of it. Radix renders the
              CONTENT in a portal at the document root, which is why the old
              `contentVisibility: 'visible'` and `zIndex: 200` workarounds on the
              card are gone: the menu is no longer a descendant that the card's
              paint containment could clip, or that the dock could cover. */}
          <div className="app-card__menu-wrap" onClick={(e) => e.stopPropagation()}>
            <AppMenu
              app={app}
              actions={actions}
              trigger={
                <button className="icon-btn" aria-label={t('actions.options')}>
                  <MoreVertical size={18} />
                </button>
              }
            />
          </div>
        </div>
      </motion.div>

      {actions.dialogs}
    </>
  );
});
