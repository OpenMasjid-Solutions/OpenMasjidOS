// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What is using the memory and the storage. */
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { AppIcon } from '../../components/AppIcon';
import { Card } from '../../console/Card';
import { Donut } from '../../console/charts/Donut';
import { appColours, shares, sum } from '../../console/charts/math';
import { offWords, shortName } from '../../lib/device-rows';
import { formatBytes, percent } from '../../lib/format';
import { trpc } from '../../lib/trpc';
import type { InstalledApp, RouterOutputs, StatsSnapshot } from '../../lib/types';
import { Fact, memoryOf, Swatch } from './parts';

export const AppUse = memo(function AppUse({ apps, usage }: { apps: InstalledApp[]; usage: RouterOutputs['apps']['usage'] | undefined }) {
  const { t } = useTranslation();
  const colours = appColours(apps);
  const memory = memoryOf(usage);
  const processor = new Map(usage?.map((u) => [u.id, u.cpuPercent]));
  const parts = shares(apps, memory, colours);
  const measured = parts.length > 0;
  return (
    <Card>
      <div className="dash__use">
        {measured && (
          <Donut
            parts={parts.map((p) => ({
              name: p.apps.length > 1 ? t('console.dashboard.otherApps', { count: p.apps.length }) : shortName(p.apps[0]!),
              value: p.value,
              color: p.color,
              label: formatBytes(p.value),
            }))}
            big={formatBytes(sum(parts.map((p) => p.value)))}
            small={t('console.dashboard.appMemory')}
          />
        )}
        <div className="c-list c-list--dense dash__table">
          <table className="c-table">
            <thead>
              <tr>
                <th>{t('console.dashboard.app')}</th>
                {measured ? (
                  <>
                    <th className="c-table__end">{t('console.map.processor')}</th>
                    <th className="c-table__end">{t('console.map.memory')}</th>
                  </>
                ) : (
                  <th className="c-table__end">{t('console.map.status')}</th>
                )}
              </tr>
            </thead>
            <tbody>
              {apps.map((a) => {
                const cpu = processor.get(a.id) ?? null;
                const used = memory(a);
                return (
                  <tr key={a.id}>
                    <td>
                      <span className="c-cell">
                        {measured && <Swatch color={colours.get(a.id)!} />}
                        <AppIcon app={a} size={20} />
                        <bdi>{shortName(a)}</bdi>
                      </span>
                    </td>
                    {measured && a.running ? (
                      <>
                        <td className="c-table__end">{cpu === null ? '-' : t('console.dashboard.percent', { n: cpu / 100 })}</td>
                        <td className="c-table__end">
                          <bdi>{used === null ? '-' : formatBytes(used)}</bdi>
                        </td>
                      </>
                    ) : (
                      <td className={a.running ? 'c-table__end' : 'c-table__end c-table__dim'} colSpan={measured ? 2 : 1}>
                        {a.running ? t('console.map.running') : t(offWords(a))}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
});

export function StorageUse({ stats }: { stats: StatsSnapshot | null | undefined }) {
  const { t } = useTranslation();
  // The server starts measuring when it is first asked, so the first answers can be null.
  const asked = trpc.system.storage.useQuery(undefined, { refetchInterval: (q) => (q.state.data ? 300_000 : 15_000) });
  const use = asked.data;
  if (!use) {
    const now = asked.isPending ? undefined : stats;
    const known = now && now.diskTotal > 0;
    return (
      <Card>
        <h2>{t('console.map.storage')}</h2>
        <Fact
          label={t('console.dashboard.storageUsed')}
          value={now && (known ? t('console.map.of', { used: formatBytes(now.diskUsed), total: formatBytes(now.diskTotal) }) : null)}
        />
        {known && (
          <>
            <div className="dash__disk" aria-hidden>
              <i style={{ inlineSize: `${percent(now.diskUsed, now.diskTotal)}%` }} />
            </div>
            <p className="dash__hint">
              {t('console.dashboard.storageFree', { free: formatBytes(Math.max(0, now.diskTotal - now.diskUsed)) })}
            </p>
          </>
        )}
      </Card>
    );
  }
  const parts = [
    { name: t('console.pages.apps'), value: use.apps, color: 'var(--cat-1)', swatch: 'var(--cat-1)' },
    { name: t('console.dashboard.savedData'), value: use.data, color: 'var(--cat-2)', swatch: 'var(--cat-2)' },
    { name: t('console.dashboard.system'), value: use.system, color: 'var(--cat-3)', swatch: 'var(--cat-3)' },
    // The ring's quiet grey can't be seen on a dot.
    { name: t('console.dashboard.free'), value: use.free, color: 'var(--surface-2)', swatch: 'var(--line-strong)' },
  ].map((p) => ({ ...p, label: formatBytes(p.value) }));
  return (
    <Card>
      <div className="dash__use">
        <Donut parts={parts} big={formatBytes(use.total - use.free)} small={t('console.dashboard.ofUsed', { total: formatBytes(use.total) })} />
        <div className="c-list c-list--dense dash__table">
          <table className="c-table">
            <thead>
              <tr>
                <th>{t('console.map.storage')}</th>
                <th className="c-table__end">{t('console.dashboard.size')}</th>
              </tr>
            </thead>
            <tbody>
              {parts.map((p) => (
                <tr key={p.name}>
                  <td>
                    <span className="c-cell">
                      <Swatch color={p.swatch} />
                      {p.name}
                    </span>
                  </td>
                  <td className="c-table__end">
                    <bdi>{p.label}</bdi>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Card>
  );
}
