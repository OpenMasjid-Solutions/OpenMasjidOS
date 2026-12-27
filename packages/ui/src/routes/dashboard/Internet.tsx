// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** How quickly the internet answered over time, what got lost, and when it didn't work. */
import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '../../console/Card';
import { Legend } from '../../console/charts/Chart';
import { LineChart } from '../../console/charts/LineChart';
import { emptyNetSlot, fillRange, mean, timeWords, uptime, type NetSlot, type Range } from '../../console/charts/math';
import { UptimeStrip } from '../../console/charts/UptimeStrip';
import { usePrefs } from '../../lib/prefs';
import { trpc } from '../../lib/trpc';
import { ChartFailed, ChartSoon, RangePicker, useChartTimes, useMs } from './parts';

export const Internet = memo(function Internet({ range, onRange }: { range: Range; onRange: (range: Range) => void }) {
  const { t } = useTranslation();
  const zone = usePrefs();
  const ms = useMs();
  const asked = trpc.stats.internet.useQuery({ range }, { refetchInterval: 60_000 });
  // The chart under this one asks for the same: it knows when the server itself was off.
  const machine = trpc.stats.history.useQuery({ range }).data;
  const slots = asked.data && fillRange(asked.data, range, emptyNetSlot);
  const times = useChartTimes(slots ?? [], range);
  // An older server doesn't know the question.
  if (asked.error?.data?.code === 'NOT_FOUND') return null;

  const serverUp = new Map(machine?.points.map((p) => [p.t, p.up]));
  function note({ t: at, up }: NetSlot): string | null {
    if (up === null) return serverUp.get(at) === 0 ? t('console.dashboard.serverOff') : t('console.dashboard.notMeasured');
    if (up <= 0) return t('console.internet.down');
    return up < 1 ? t('console.internet.partly') : null;
  }

  const latency = slots?.map((s) => s.latency) ?? [];
  const average = mean(latency);
  const speed = { id: 'latency', name: t('console.internet.speed'), color: 'var(--cat-1)' } as const;
  const lost = { name: t('console.internet.lost'), color: 'var(--bad-fill)' };
  const { spans, outages, lastOff, offUntil, since } = uptime(slots ?? []);
  const says = [
    lastOff === null
      ? t('console.internet.upAll')
      : offUntil === null
        ? t('console.internet.upOff', { count: outages, when: timeWords(lastOff, 'full', zone) })
        : t('console.internet.upOffLeast', { count: outages, when: timeWords(lastOff, 'date', zone, Math.min(offUntil, Date.now())) }),
    since !== null && t('console.internet.upSince', { when: timeWords(since, 'full', zone) }),
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <Card>
      <div className="dash__bar">
        <h2>{t('console.internet.title')}</h2>
        {!!slots?.length && (
          <div className="dash__keys">
            <Legend color={speed.color}>{speed.name}</Legend>
            <Legend color={lost.color}>{lost.name}</Legend>
          </div>
        )}
        <RangePicker value={range} onChange={onRange} />
      </div>
      {slots?.length ? (
        <>
          <LineChart
            label={t('console.internet.chart')}
            caption={t('console.internet.ms')}
            series={[{ ...speed, points: latency }]}
            {...times}
            // A quick connection's small ups and downs are not a chart full of peaks.
            max={Math.max(20, ...latency.map((v) => v ?? 0))}
            format={ms}
            average={average === null ? undefined : { name: t('console.internet.average'), value: average }}
            band={{ ...lost, points: slots.map((s) => s.loss), format: (v) => t('console.dashboard.percent', { n: v / 100 }) }}
            note={(i) => note(slots[i]!)}
          />
          <UptimeStrip spans={spans} label={says} />
          <p className="dash__strip">
            {asked.data!.isp && <bdi>{asked.data!.isp}</bdi>}
            <span>{says}</span>
          </p>
        </>
      ) : slots ? (
        <div className="c-chart dash__failed">
          <p>{t('console.internet.none')}</p>
        </div>
      ) : asked.isError ? (
        <ChartFailed query={asked} />
      ) : (
        <ChartSoon />
      )}
    </Card>
  );
});
