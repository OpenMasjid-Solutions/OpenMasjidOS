// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { arcs } from './math';
import './charts.css';

export interface DonutProps {
  /** `label` is the value in words. The same numbers belong in a table beside it. */
  parts: { name: string; value: number; color: string; label: string }[];
  big: string;
  small: string;
}

const RADIUS = 68;
const ROUND = 2 * Math.PI * RADIUS;

/** Parts of a whole, with the whole in the middle. */
export function Donut({ parts, big, small }: DonutProps) {
  const ring = arcs(parts.map((p) => p.value), ROUND);
  return (
    <div className="c-donut">
      <svg viewBox="0 0 150 150" role="img" aria-label={parts.map((p) => `${p.name}: ${p.label}`).join(', ')}>
        <g transform="rotate(-90 75 75)">
          {parts.map((p, i) => (
            <circle
              key={i}
              cx={75}
              cy={75}
              r={RADIUS}
              fill="none"
              stroke={p.color}
              strokeWidth={10}
              strokeDasharray={`${ring[i]!.length} ${ROUND}`}
              strokeDashoffset={-ring[i]!.offset}
            >
              <title>{`${p.name}: ${p.label}`}</title>
            </circle>
          ))}
        </g>
      </svg>
      <div className="c-donut__whole">
        <bdi>{big}</bdi>
        <span>{small}</span>
      </div>
    </div>
  );
}
