// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Small pieces the dashboard's blocks share. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { TriangleAlert, type LucideIcon } from 'lucide-react';
import { Button } from '../../console/Button';
import { RANGES, tickTimes, timeWords, type Range, type Value } from '../../console/charts/math';
import { EmptyState } from '../../console/EmptyState';
import { KeyValue } from '../../console/KeyValue';
import { TechnicalDetails } from '../../console/Notice';
import { Segmented } from '../../console/Segmented';
import { Skeleton } from '../../console/Skeleton';
import type { Status } from '../../console/types';
import { cn } from '../../lib/cn';
import { errorText } from '../../lib/errors';
import { usePrefs } from '../../lib/prefs';
import type { InstalledApp, RouterOutputs } from '../../lib/types';
import type { Device } from '../../topology/devices';
import { useDeviceWords } from '../../topology/words';

export function LinkButton({ to, icon: Icon, children }: { to: string; icon: LucideIcon; children: string }) {
  return (
    <Link className="c-btn" to={to}>
      <span className="c-btn__body">
        <Icon className="c-icon" aria-hidden />
        {children}
      </span>
    </Link>
  );
}

/** A fact that is on its way is a grey bar. One that nobody could tell us says so: it is never 0. */
export function Fact({ label, about, value, tone }: { label: ReactNode; about?: string; value: ReactNode; tone?: Status }) {
  const { t } = useTranslation();
  const soon = <span className="c-skel__bar dash__soon" aria-hidden />;
  const said = about ? (
    <span className="dash__with">
      {label} <bdi className="dash__about">{about}</bdi>
    </span>
  ) : (
    label
  );
  return <KeyValue label={said} tone={tone} value={value === undefined ? soon : value === null ? t('console.dashboard.notReported') : value} />;
}

/** Cut at its end when there is no room for all of it. */
export const Name = ({ children }: { children: string }) => (
  <bdi className="dash__name" title={children}>
    {children}
  </bdi>
);

export interface Asked {
  error: unknown;
  isError: boolean;
  isFetching: boolean;
  refetch: () => unknown;
}

interface FailedProps {
  title: string;
  body: string;
  query: Asked;
}

export function Failed({ title, body, query }: FailedProps) {
  const { t } = useTranslation();
  return (
    <EmptyState
      icon={TriangleAlert}
      title={title}
      action={
        <Button busy={query.isFetching} onClick={() => void query.refetch()}>
          {t('common.tryAgain')}
        </Button>
      }
      details={<TechnicalDetails>{errorText(query.error, t('errors.generic'))}</TechnicalDetails>}
    >
      {body}
    </EmptyState>
  );
}

/**
 * Room for a block whose height nobody knows until its answers are in: as much as it took on this
 * device last time, so what is under it stays put. `first` is for a device that never saw it.
 */
export function useRoom(name: string, asking: boolean, first = 0) {
  const key = `omos-height-${name}`;
  const block = useRef<HTMLElement | null>(null);
  const [height] = useState(() => {
    try {
      // From outside, an app's page can write here too: no number, or a huge one, must not hang this page.
      return Math.min(Number(localStorage.getItem(key) ?? first) || 0, 1000);
    } catch {
      return first;
    }
  });
  useEffect(() => {
    if (asking) return;
    try {
      localStorage.setItem(key, String(block.current?.offsetHeight ?? 0));
    } catch {
      /* private browsing: it moves once every time */
    }
  });
  return {
    height,
    ref: (el: HTMLElement | null) => void (block.current = el),
    style: asking ? { minBlockSize: height } : undefined,
    skeleton: <Skeleton rows={Math.max(1, Math.round(height / 52))} />,
  };
}

/** As tall as the chart that is coming. */
export function ChartSoon({ short }: { short?: boolean }) {
  return (
    <div className={cn('c-chart', short && 'c-chart--short')}>
      <Skeleton rows={short ? 5 : 8} />
    </div>
  );
}

export function ChartFailed({ query, short }: { query: Asked; short?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className={cn('c-chart dash__failed', short && 'c-chart--short')}>
      <p>{t('console.dashboard.chartFailed')}</p>
      <Button busy={query.isFetching} onClick={() => void query.refetch()}>
        {t('common.tryAgain')}
      </Button>
    </div>
  );
}

/** "24 ms", and "2.4 ms" where a whole one would say too little. */
export function useMs() {
  const { t } = useTranslation();
  return (n: number) => t('console.internet.value', { n: n < 10 ? n : Math.round(n) });
}

export const Swatch = ({ color }: { color: string }) => <i className="dash__swatch" style={{ background: color }} aria-hidden />;

/** How far back both the charts over time go. */
export function RangePicker({ value, onChange }: { value: Range; onChange: (range: Range) => void }) {
  const { t } = useTranslation();
  return (
    <Segmented
      line
      label={t('console.dashboard.range')}
      value={value}
      onChange={onChange}
      options={[
        { value: '1h', label: t('console.dashboard.range1h') },
        { value: '1D', label: t('console.dashboard.range1D') },
        { value: '1W', label: t('console.dashboard.range1W') },
        { value: '1M', label: t('console.dashboard.range1M') },
      ]}
    />
  );
}

const TICK_WORDS = { '1h': 'time', '1D': 'time', '1W': 'day', '1M': 'date' } as const;

/** The times under a chart, and of each step in it. `ticks`: for the live one, which has no range. */
export function useChartTimes(slots: readonly { t: number }[], range: Range, ticks?: number) {
  const { t } = useTranslation();
  const zone = usePrefs();
  return {
    labels: tickTimes(slots, ticks ?? RANGES[range].ticks).map((at, i, all) =>
      i === all.length - 1 ? t('console.dashboard.now') : timeWords(at, ticks ? 'time' : TICK_WORDS[range], zone),
    ),
    at: (i: number) => timeWords(slots[i]!.t, 'full', zone),
  };
}

/** "Main hall", unless two of the same kind are in it. */
export function usePlace(devices: Device[]) {
  const words = useDeviceWords();
  return (d: Device) =>
    d.room && devices.filter((o) => o.kind === d.kind && o.room === d.room).length === 1 ? d.room : words.name(d);
}

/** Null for an app that is off: it uses nothing, and nobody measured that. */
export function memoryOf(usage: RouterOutputs['apps']['usage'] | undefined) {
  const known = new Map(usage?.map((u) => [u.id, u.memBytes]));
  return (app: InstalledApp): Value => (app.running ? (known.get(app.id) ?? null) : null);
}
