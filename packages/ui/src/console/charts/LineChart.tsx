// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { pageDir } from '../dir';
import { linePath, type Value } from './math';
import './charts.css';

export interface LineChartProps {
  /** Every series has as many points as the others: one per step, null where there is no measurement. */
  series: { id: string; name: string; color: `var(--cat-${1 | 2 | 3 | 4 | 5})`; points: Value[] }[];
  /** Spread evenly under the chart, from the first point to the last. */
  labels: string[];
  max: number;
  unit: string;
  /** What the chart is of, for a screen reader. */
  label: string;
  /** A point's time, in words. */
  at: (index: number) => string;
  /** Said about a moment that has something to say, such as "The server was off". */
  note?: (index: number) => string | null;
}

/** The room the numbers and the times take around the plot. */
const PLOT = { start: 34, end: 8, top: 8, bottom: 22 };

/** Lines over time on one axis. Hover, touch, or focus and the arrow keys read out one moment. */
export function LineChart({ series, labels, max, unit, label, at, note }: LineChartProps) {
  const { t } = useTranslation();
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [picked, setPicked] = useState<number | null>(null);

  useLayoutEffect(() => {
    const measure = () => box.current && setSize({ w: box.current.clientWidth, h: box.current.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);

  const last = (series[0]?.points.length ?? 0) - 1;
  const width = Math.max(1, size.w - PLOT.start - PLOT.end);
  const height = Math.max(1, size.h - PLOT.top - PLOT.bottom);
  const x = (i: number) => PLOT.start + (last > 0 ? (width * i) / last : width);
  const y = (v: number) => PLOT.top + height * (1 - Math.min(v, max) / max);
  const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const say = (v: Value | undefined) => (v == null ? t('console.dashboard.notReported') : number.format(v) + unit);

  // A shorter range can leave it past the end.
  const active = picked === null || last < 0 ? null : Math.min(picked, last);
  const readout = (i: number) => {
    const says = note?.(i);
    return { says, values: says && series.every((s) => s.points[i] == null) ? [] : series.map((s) => ({ ...s, value: say(s.points[i]) })) };
  };
  const inWords = (i: number) => {
    const { says, values } = readout(i);
    return [at(i), says, ...values.map((s) => `${s.name}: ${s.value}`)].filter(Boolean).join(', ');
  };
  const read = active === null ? null : readout(active);

  function onPointer(e: PointerEvent) {
    if (last < 0) return;
    const inside = e.clientX - box.current!.getBoundingClientRect().left - PLOT.start;
    setPicked(Math.max(0, Math.min(last, Math.round((inside / width) * last))));
  }
  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      if (active === null) return;
      setPicked(null);
    } else {
      // Time runs left to right in every language, so the right arrow is always later.
      const page = Math.max(1, Math.round(last / 10));
      const by = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -page, PageUp: page, Home: -last, End: last }[e.key];
      if (by === undefined) return;
      setPicked(Math.max(0, Math.min(last, (active ?? last) + by)));
    }
    e.preventDefault();
  }

  const everyOther = size.w < 560 ? 2 : 1;
  return (
    <div
      ref={box}
      className="c-chart"
      {...(last >= 0 && {
        role: 'slider',
        tabIndex: 0,
        'aria-label': label,
        'aria-valuemin': 0,
        'aria-valuemax': last,
        'aria-valuenow': active ?? last,
        'aria-valuetext': inWords(active ?? last),
        onKeyDown: onKey,
        onFocus: (e) => e.currentTarget.matches(':focus-visible') && setPicked(last),
        onBlur: () => setPicked(null),
        onPointerDown: onPointer,
        onPointerMove: onPointer,
        // A finger that lifts leaves the readout there to be read.
        onPointerLeave: (e) => e.pointerType === 'mouse' && setPicked(null),
      })}
    >
      {size.w > 0 && (
        <svg viewBox={`0 0 ${size.w} ${size.h}`} aria-hidden>
          {[0, 0.25, 0.5, 0.75, 1].map((part) => (
            <g key={part}>
              <line className="c-chart__grid" x1={PLOT.start} x2={size.w - PLOT.end} y1={y(part * max)} y2={y(part * max)} />
              <text x={PLOT.start - 6} y={y(part * max) + 3} textAnchor="end">
                {number.format(part * max) + unit}
              </text>
            </g>
          ))}
          {labels.map((words, i) => {
            const px = PLOT.start + (width * i) / Math.max(1, labels.length - 1);
            const fromEnd = labels.length - 1 - i;
            return (
              <g key={i}>
                <line className="c-chart__grid" x1={px} x2={px} y1={PLOT.top} y2={PLOT.top + height} />
                {fromEnd % everyOther === 0 && (
                  <text x={px} y={size.h - 6} textAnchor={i === 0 ? 'start' : fromEnd === 0 ? 'end' : 'middle'}>
                    {words}
                  </text>
                )}
              </g>
            );
          })}
          {series.map((s) => {
            const { d, dots } = linePath(s.points, x, y);
            return (
              <g key={s.id}>
                <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
                {dots.map((p) => (
                  <circle key={p.x} cx={p.x} cy={p.y} r={2} fill={s.color} />
                ))}
              </g>
            );
          })}
          {active !== null && (
            <>
              <line className="c-chart__cross" x1={x(active)} x2={x(active)} y1={PLOT.top} y2={PLOT.top + height} />
              {series.map((s) => {
                const v = s.points[active];
                return v != null && <circle key={s.id} className="c-chart__mark" cx={x(active)} cy={y(v)} r={4} fill={s.color} />;
              })}
            </>
          )}
        </svg>
      )}
      {active !== null && read && (
        <div
          className="c-chart__tip"
          // Beside the line, on the side with more room. The chart is left to right in every language; its words aren't.
          style={active > last / 2 ? { insetInlineEnd: size.w - x(active) + 12 } : { insetInlineStart: x(active) + 12 }}
          aria-hidden
        >
          <div dir={pageDir()}>
            <span className="c-chart__when">{at(active)}</span>
            {read.says && <span>{read.says}</span>}
            {read.values.map((s) => (
              <span key={s.id} className="c-chart__read">
                <Legend color={s.color}>{s.name}</Legend>
                <b>{s.value}</b>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A name with its line's colour before it. */
export function Legend({ color, children }: { color: string; children: string }) {
  return (
    <span className="c-legend">
      <i style={{ background: color }} aria-hidden />
      {children}
    </span>
  );
}
