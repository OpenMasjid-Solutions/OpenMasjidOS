// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { Chart, type ChartWords, type Read } from './Chart';
import { barPath, niceTicks } from './math';

export interface BarChartProps extends ChartWords {
  /** One for each step. Below zero hangs under the line. */
  points: number[];
  /** Under every so many bars. */
  labels: { at: number; words: string }[];
  /** How far up the axis goes at least, so that one small amount doesn't fill it. */
  atLeast: number;
  tick: (value: number) => string;
  read: (index: number) => Read[];
}

/** Amounts, each its own stretch of time. A level that is measured is a LineChart. */
export function BarChart({ points, atLeast, ...rest }: BarChartProps) {
  return (
    <Chart {...rest} bars count={points.length} ticks={niceTicks(Math.max(atLeast, ...points), Math.min(0, ...points))}>
      {({ x, y, step, top, bottom, active }) => {
        const width = Math.min(24, step - 2);
        return (
          <>
            {active !== null && <rect className="c-chart__step" x={x(active) - step / 2} y={top} width={step} height={bottom - top} />}
            {points.map((v, i) => v !== 0 && <path key={i} d={barPath(x(i) - width / 2, width, y(0), y(v))} fill="var(--series-1)" />)}
          </>
        );
      }}
    </Chart>
  );
}
