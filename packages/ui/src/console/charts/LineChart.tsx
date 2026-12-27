// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { Chart, type ChartWords, type Read } from './Chart';
import { linePath, niceTicks, type Value } from './math';

export interface LineChartProps extends ChartWords {
  /** Every series has as many points as the others: one per step, null where there is no measurement. */
  series: { id: string; name: string; color: `var(--cat-${1 | 2 | 3 | 4 | 5})`; points: Value[] }[];
  /** Spread evenly under the chart, from the first point to the last. */
  labels: string[];
  /** The highest value the axis has to reach. It ends on a round number. */
  max: number;
  /** A value in words, such as "24 ms". */
  format: (value: number) => string;
  /** A dashed line all the way across. */
  average?: { name: string; value: number };
  /** A second measure, 0 to 100, as thin bars of its own under the lines: it has another unit, and a chart has one axis. */
  band?: { name: string; color: string; points: Value[]; format: (value: number) => string };
}

const BAND = { gap: 8, height: 18 };
/** The average's mark in a legend: a dashed line, as in the chart. */
export const DASHES = 'repeating-linear-gradient(90deg, var(--text-3) 0 4px, transparent 4px 6px)';

/** Lines over time on one axis. */
export function LineChart({ series, labels, max, format, average, band, ...words }: LineChartProps) {
  const { t } = useTranslation();
  const last = (series[0]?.points.length ?? 0) - 1;
  const number = new Intl.NumberFormat();

  function read(i: number): Read[] {
    const values = series.map(({ name, color, points }) => ({ name, color, value: points[i] == null ? t('console.dashboard.notReported') : format(points[i]) }));
    const lost = band?.points[i];
    return [
      // What was said about this moment explains why there is nothing.
      ...(words.note?.(i) && series.every((s) => s.points[i] == null) ? [] : values),
      ...(band && lost != null ? [{ name: band.name, color: band.color, value: band.format(lost) }] : []),
      ...(average ? [{ name: average.name, color: DASHES, value: format(average.value) }] : []),
    ];
  }

  return (
    <Chart
      {...words}
      count={last + 1}
      ticks={niceTicks(max)}
      tick={words.caption ? number.format : format}
      labels={labels.map((said, i) => ({ words: said, at: (last * i) / Math.max(1, labels.length - 1) }))}
      foot={band && BAND.gap + BAND.height}
      read={read}
    >
      {({ x, y, step, top, bottom, active }) => {
        const floor = bottom + BAND.gap + BAND.height;
        const thin = Math.max(1, step - 2);
        return (
          <>
            {average && <line className="c-chart__average" x1={x(0)} x2={x(last)} y1={y(average.value)} y2={y(average.value)} />}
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
            {average && (
              <text className="c-chart__on" x={x(last) - 4} y={y(average.value) - 5} textAnchor="end">
                {average.name} {format(average.value)}
              </text>
            )}
            {band && (
              <>
                <line className="c-chart__grid" x1={x(0)} x2={x(last)} y1={floor} y2={floor} />
                {band.points.map((v, i) => {
                  // Something lost is never too small to see.
                  const h = v ? Math.max(3, (v / 100) * BAND.height) : 0;
                  return h > 0 && <rect key={i} x={x(i) - thin / 2} y={floor - h} width={thin} height={h} fill={band.color} />;
                })}
              </>
            )}
            {active !== null && (
              <>
                <line className="c-chart__cross" x1={x(active)} x2={x(active)} y1={top} y2={band ? floor : bottom} />
                {series.map((s) => {
                  const v = s.points[active];
                  return v != null && <circle key={s.id} className="c-chart__mark" cx={x(active)} cy={y(v)} r={4} fill={s.color} />;
                })}
              </>
            )}
          </>
        );
      }}
    </Chart>
  );
}
