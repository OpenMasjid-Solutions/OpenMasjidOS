// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What each screen shows now, and what it changes to next. */
import { memo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Card } from '../../console/Card';
import { StatusDot } from '../../console/StatusDot';
import { launchApp } from '../../lib/apps';
import { shortName } from '../../lib/device-rows';
import type { InstalledApp } from '../../lib/types';
import { deviceTarget } from '../../topology/links';
import type { useTopology } from '../../topology/useTopology';
import { useDeviceWords } from '../../topology/words';
import { Name, usePlace } from './parts';

export const OnScreens = memo(function OnScreens({ topology, apps }: { topology: ReturnType<typeof useTopology>['data']; apps: InstalledApp[] | undefined }) {
  const { t } = useTranslation();
  const words = useDeviceWords();
  const navigate = useNavigate();
  const { devices, links } = topology ?? { devices: [], links: [] };
  const place = usePlace(devices);
  const screens = devices.filter((d) => d.kind === 'screen');
  if (screens.length === 0) return null;
  return (
    <Card
      title={t('console.dashboard.onScreens')}
      action={
        <Link className="c-link" to="/topology">
          {t('console.dashboard.seeAll')}
        </Link>
      }
    >
      <ul className="dash__screens">
        {screens.map((s) => {
          const from = links.find((l) => l.type === 'shows' && l.to === s.key)?.from;
          const lit = s.state === 'ok' || s.state === 'attention';
          const app = apps?.find((a) => a.id === s.app.id);
          const next = words.nextOrScheduled(s, devices, links);
          return (
            <li key={s.key}>
              <StatusDot status={s.state} label={words.state(s.state)} />
              {app ? (
                <button type="button" className="c-link" title={t('console.device.openIn', { app: shortName(app) })} onClick={() => launchApp(app, navigate, deviceTarget(s))}>
                  <Name>{place(s)}</Name>
                </button>
              ) : (
                <Name>{place(s)}</Name>
              )}
              <Name>{lit ? (devices.find((d) => d.key === from)?.name ?? t('console.map.nothing')) : words.status(s)}</Name>
              {next && (
                <span className="dash__hint">
                  {t('console.device.next.label')}: <bdi>{next}</bdi>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
});
