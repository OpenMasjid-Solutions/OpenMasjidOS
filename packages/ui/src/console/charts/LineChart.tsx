// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { Chart, type ChartWords, type Read } from './Chart';
import { linePath, niceTicks, type Value } from './math';

export interface LineChartProps extends ChartWords {
  /** Every series has as many points as the others: one per step, null where there is no measurement. */
  series: { id: string; name: string; color: `var(--${"cat-1" | "cat-2" | "cat-3" | "cat-4" | "cat-5" | "series-1" | "series-2"})`; points: Value[] }[];
  /** Spread evenly under the chart, from the first point to the last. */
  labels: string[];
  /** The highest value the axis has to reach. It ends on a round number. */
  max: number;
  /** A value in words, such as "24 ms". */
  format: (value: number) => string;
}

/** Lines over time on one axis. */
export function LineChart({ series, labels, max, format, ...words }: LineChartProps) {
  const { t } = useTranslation();
  const last = (series[0]?.points.length ?? 0) - 1;

  function read(i: number): Read[] {
    const values = series.map(({ name, color, points }) => ({ name, color, value: points[i] == null ? t('console.dashboard.notReported') : format(points[i]) }));
    // What was said about this moment explains why there is nothing.
    return words.note?.(i) && series.every((s) => s.points[i] == null) ? [] : values;
  }

  return (
    <Chart
      {...words}
      count={last + 1}
      ticks={niceTicks(max)}
      tick={format}
      labels={labels.map((said, i) => ({ words: said, at: (last * i) / Math.max(1, labels.length - 1) }))}
      read={read}
    >
      {({ x, y, top, bottom, active }) => (
        <>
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
              <line className="c-chart__cross" x1={x(active)} x2={x(active)} y1={top} y2={bottom} />
              {series.map((s) => {
                const v = s.points[active];
                return v != null && <circle key={s.id} className="c-chart__mark" cx={x(active)} cy={y(v)} r={4} fill={s.color} />;
              })}
            </>
          )}
        </>
      )}
    </Chart>
  );
}
