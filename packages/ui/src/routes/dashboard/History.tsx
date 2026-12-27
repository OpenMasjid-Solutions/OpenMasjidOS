// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The processor, the memory and the storage over time. */
import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../console/Button';
import { Card } from '../../console/Card';
import { Legend } from '../../console/charts/Chart';
import { LineChart } from '../../console/charts/LineChart';
import { emptySlot, fillRange, LIVE, liveSlots, timeWords, uptime, type Range, type Sample, type Slot } from '../../console/charts/math';
import { UptimeStrip } from '../../console/charts/UptimeStrip';
import { Checkbox } from '../../console/fields';
import { Segmented } from '../../console/Segmented';
import { usePrefs } from '../../lib/prefs';
import { trpc } from '../../lib/trpc';
import { ChartSoon, RangePicker, useChartTimes, type Asked } from './parts';

interface HistoryProps {
  /** What this page has seen for itself, from a server that keeps no history. */
  live: { samples: Sample[]; asked: Asked } | null;
  range: Range;
  onRange: (range: Range) => void;
}

export const History = memo(function History({ live, range, onRange }: HistoryProps) {
  const { t } = useTranslation();
  const [what, setWhat] = useState<'system' | 'storage'>('system');
  const [show, setShow] = useState({ cpu: true, mem: true });
  const kept = trpc.stats.history.useQuery({ range }, { refetchInterval: 60_000, enabled: !live });
  const asked: Asked = live?.asked ?? kept;

  const slots = live ? liveSlots(live.samples) : kept.data && fillRange(kept.data, range, emptySlot);
  const times = useChartTimes(slots ?? [], range, live ? LIVE.ticks : undefined);
  const cpu = { id: 'cpu', name: t('console.map.processor'), color: 'var(--cat-1)' } as const;
  const mem = { id: 'mem', name: t('console.map.memory'), color: 'var(--cat-2)' } as const;
  const disk = { id: 'disk', name: t('console.dashboard.storageUsed'), color: 'var(--cat-1)' } as const;
  const lines = what === 'storage' ? [disk] : [cpu, mem].filter((s) => show[s.id]);

  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  function note({ up }: Slot): string | null {
    if (up === null) return live ? t('console.dashboard.notMeasured') : t('console.dashboard.notRecordedYet');
    if (up <= 0) return t('console.dashboard.serverOff');
    return up < 1 ? t('console.dashboard.serverPartly') : null;
  }

  return (
    <Card>
      <div className="dash__bar">
        <Segmented
          line
          label={t('console.dashboard.chart')}
          value={what}
          onChange={setWhat}
          options={[
            { value: 'system', label: t('console.dashboard.system') },
            { value: 'storage', label: t('console.map.storage') },
          ]}
        />
        {what === 'system' && (
          <div className="dash__keys">
            {[cpu, mem].map((s) => (
              <Checkbox
                key={s.id}
                label={<Legend color={s.color}>{s.name}</Legend>}
                checked={show[s.id]}
                onChange={(on) => setShow((was) => ({ ...was, [s.id]: on }))}
              />
            ))}
          </div>
        )}
        {live ? (
          <h2>{t('console.dashboard.live')}</h2>
        ) : (
          <RangePicker value={range} onChange={onRange} />
        )}
      </div>
      {slots?.length ? (
        <>
          <LineChart
            label={what === 'storage' ? t('console.dashboard.storageChart') : t('console.dashboard.systemChart')}
            series={lines.map((s) => ({ ...s, points: slots.map((p) => p[s.id]) }))}
            {...times}
            max={100}
            format={(v) => `${number.format(v)}%`}
            note={(i) => note(slots[i]!)}
          />
          {!live && <Uptime slots={slots} />}
        </>
      ) : asked.isError ? (
        <div className="c-chart dash__failed">
          <p>{t('console.dashboard.chartFailed')}</p>
          <Button busy={asked.isFetching} onClick={() => void asked.refetch()}>
            {t('common.tryAgain')}
          </Button>
        </div>
      ) : (
        <ChartSoon />
      )}
    </Card>
  );
});

function Uptime({ slots }: { slots: Slot[] }) {
  const { t } = useTranslation();
  const zone = usePrefs();
  const { spans, outages, lastOff, since } = uptime(slots);
  const says = [
    lastOff === null ? t('console.dashboard.upAll') : t('console.dashboard.upOff', { count: outages, when: timeWords(lastOff, 'full', zone) }),
    since !== null && t('console.dashboard.upSince', { when: timeWords(since, 'full', zone) }),
  ];
  return <UptimeStrip spans={spans} label={says.filter(Boolean).join(' ')} />;
}
