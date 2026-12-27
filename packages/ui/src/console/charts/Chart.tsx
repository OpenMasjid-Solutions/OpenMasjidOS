// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { pageDir } from '../dir';
import './charts.css';

export interface ChartWords {
  /** What the chart is of, for a screen reader. */
  label: string;
  /** What the numbers at the side are in, above them. Without it each number says so itself. */
  caption?: string;
  /** A step's time, in words. */
  at: (index: number) => string;
  /** Said about a step that has something to say, such as "The server was off". */
  note?: (index: number) => string | null;
  /** For a chart with a few big steps, which needs less height to be read. */
  short?: boolean;
}

export interface Read {
  name: string;
  value: string;
  /** As its mark in the chart. */
  color?: string;
}

/** Where things go: `x` is the middle of a step, `y` the height of a value. */
export interface Plot {
  x: (index: number) => number;
  y: (value: number) => number;
  /** How wide one step is. */
  step: number;
  top: number;
  bottom: number;
  /** The step being read out. */
  active: number | null;
}

interface ChartProps extends ChartWords {
  /** How many steps. */
  count: number;
  /** The numbers at the side, lowest first. The first and the last are the ends of the axis. */
  ticks: number[];
  tick: (value: number) => string;
  /** Under the chart, each at a step or at a place between two. */
  labels: { at: number; words: string }[];
  /** Each step is a stretch with room of its own (a bar), not a point on a line. */
  bars?: boolean;
  /** Room kept between the plot and the times. */
  foot?: number;
  read: (index: number) => Read[];
  children: (plot: Plot) => ReactNode;
}

/** The room the numbers and the times take around the plot. The strip under a chart keeps to it too (charts.css). */
const PLOT = { start: 34, end: 8, top: 8, bottom: 22 };

/** One axis, the times under it, and the readout. Hover, touch, or focus and the arrow keys read out one step. */
export function Chart({ count, ticks, tick, labels, label, caption, at, note, short, bars, foot = 0, read, children }: ChartProps) {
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

  const last = count - 1;
  const top = caption ? PLOT.top + 14 : PLOT.top;
  const bottom = Math.max(top + 1, size.h - PLOT.bottom - foot);
  const width = Math.max(1, size.w - PLOT.start - PLOT.end);
  const right = PLOT.start + width;
  const step = width / Math.max(1, bars ? count : last);
  const x = (i: number) => (bars ? PLOT.start + step * (i + 0.5) : last > 0 ? PLOT.start + step * i : right);
  const [low, high] = [ticks[0]!, ticks[ticks.length - 1]!];
  const y = (v: number) => bottom - ((bottom - top) * (Math.min(v, high) - low)) / (high - low);

  // A shorter range can leave it past the end.
  const active = picked === null || last < 0 ? null : Math.min(picked, last);
  const inWords = (i: number) => [at(i), note?.(i), ...read(i).map((r) => `${r.name}: ${r.value}`)].filter(Boolean).join(', ');
  const says = active === null ? null : note?.(active);

  function onPointer(e: PointerEvent) {
    if (last < 0) return;
    const inside = (e.clientX - box.current!.getBoundingClientRect().left - PLOT.start) / step;
    setPicked(Math.max(0, Math.min(last, bars ? Math.floor(inside) : Math.round(inside))));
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

  const everyOther = size.w < 560 && labels.length > 5 ? 2 : 1;
  return (
    <div
      ref={box}
      className={cn('c-chart', short && 'c-chart--short')}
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
          {caption && (
            <text x={PLOT.start - 6} y={10} textAnchor="end">
              {caption}
            </text>
          )}
          {ticks.map((v) => (
            <g key={v}>
              <line className={v === 0 && low < 0 ? 'c-chart__zero' : 'c-chart__grid'} x1={PLOT.start} x2={right} y1={y(v)} y2={y(v)} />
              <text x={PLOT.start - 6} y={y(v) + 3} textAnchor="end">
                {tick(v)}
              </text>
            </g>
          ))}
          {labels.map(({ at: i, words }, n) => (
            <g key={n}>
              {!bars && <line className="c-chart__grid" x1={x(i)} x2={x(i)} y1={top} y2={bottom} />}
              {(labels.length - 1 - n) % everyOther === 0 && (
                <text x={x(i)} y={size.h - 6} textAnchor={x(i) < PLOT.start + 14 ? 'start' : x(i) > right - 14 ? 'end' : 'middle'}>
                  {words}
                </text>
              )}
            </g>
          ))}
          {children({ x, y, step, top, bottom, active })}
        </svg>
      )}
      {active !== null && (
        <div
          className="c-chart__tip"
          // Beside the step, on the side with more room. The chart is left to right in every language; its words aren't.
          style={active > last / 2 ? { insetInlineEnd: size.w - x(active) + 12 } : { insetInlineStart: x(active) + 12 }}
          aria-hidden
        >
          <div dir={pageDir()}>
            <span className="c-chart__when">{at(active)}</span>
            {says && <span>{says}</span>}
            {read(active).map((r) => (
              <span key={r.name} className="c-chart__read">
                {r.color ? <Legend color={r.color}>{r.name}</Legend> : r.name}
                <b>{r.value}</b>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A name with its mark's colour before it. */
export function Legend({ color, children }: { color: string; children: string }) {
  return (
    <span className="c-legend">
      <i style={{ background: color }} aria-hidden />
      {children}
    </span>
  );
}
