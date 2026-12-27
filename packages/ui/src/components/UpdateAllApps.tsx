// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Updates every app that has a newer version, one after another, in one window.
 *
 * Reuses the per-app update stream (`/api/apps/update`) rather than adding a bulk
 * endpoint — the same reasoning as `ChannelMigrate`. That path already re-checks the
 * refreshed compose against the install-time risk gate, re-pulls, recreates the
 * container, keeps the named volumes and the app's `.env`, and — the part that matters
 * here — **verifies the container was still up afterwards** rather than trusting
 * `compose up` exiting 0. A new bulk endpoint would be a second implementation of every
 * one of those, and the startup check is exactly the thing you would not notice was
 * missing until an app quietly failed to come back.
 *
 * SEQUENTIAL, deliberately. Pulling several images at once over a masjid's single uplink
 * is not faster, and it would take every app down in the same moment — the prayer
 * display, the donations page and the kiosk together — instead of one at a time for a
 * few seconds each.
 *
 * The OS is NOT touched. Updating the core restarts the dashboard, which would kill this
 * window mid-run; the core has its own update button that knows how to survive that.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '../console/Card';
import { trpc } from '../lib/trpc';
import { appUpdateEnding } from '../lib/update-endings';
import { LogStream } from './LogStream';

export interface UpdatableApp {
  id: string;
  name: string;
}

export function UpdateAllApps({ apps, onDone }: { apps: UpdatableApp[]; onDone?: () => void }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const [index, setIndex] = useState(0);

  /**
   * The list is snapshotted on first render and never re-read.
   *
   * `ChannelMigrate` learned this the hard way in the other direction: it took a prop
   * captured at open time and replayed itself for ever. The fix there was to read live
   * state once and then freeze it, and the freezing half applies here too — the list of
   * updates can be refetched while this runs (the dashboard polls it, and an app updated
   * from its own card refreshes it), so a list read live could shrink underneath `index`
   * and skip whatever moved up into the slot just vacated.
   */
  const [plan] = useState<UpdatableApp[]>(() => apps);
  // The ones that were not, by what each stream said (lib/update-endings.ts). This said
  // "All 4 apps updated." over a run in which one had been refused or put back.
  const [notUpdated, setNotUpdated] = useState<string[]>([]);
  const current = plan[index];
  const done = index >= plan.length;

  useEffect(() => {
    if (!done) return;
    utils.apps.list.invalidate();
    utils.apps.updates.invalidate();
    utils.apps.checkUpdate.invalidate();
    onDone?.();
    // `onDone` unlocks the window; running it once on completion is the whole point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done]);

  if (plan.length === 0) return <p>{t('updateAll.nothing')}</p>;

  return (
    <>
      <p role="status">
        {!done
          ? t('updateAll.progress', { current: index + 1, total: plan.length, name: current?.name ?? '' })
          : notUpdated.length === 0
            ? t('updateAll.done', { count: plan.length })
            : t('updateAll.partial', { updated: plan.length - notUpdated.length, total: plan.length })}
      </p>

      {/* One at a time. An app that was not updated keeps its messages on screen: they are the
          only place that says why, and the summary points at them. */}
      {plan.map(
        (app, i) =>
          (i === index || notUpdated.includes(app.id)) && (
            <Card key={app.id} panel title={<bdi>{app.name}</bdi>}>
              <LogStream
                wsPath={`/api/apps/update?id=${encodeURIComponent(app.id)}`}
                onClosed={(code, opened) => {
                  if (appUpdateEnding(code, opened) !== 'updated') setNotUpdated((ids) => [...ids, app.id]);
                  utils.apps.get.invalidate({ id: app.id });
                  setIndex(i + 1);
                }}
              />
            </Card>
          ),
      )}
    </>
  );
}
