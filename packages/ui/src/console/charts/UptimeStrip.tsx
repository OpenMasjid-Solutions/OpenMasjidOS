// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { UpSpan } from './math';
import './charts.css';

export interface UptimeStripProps {
  spans: UpSpan[];
  /** The whole strip in a sentence. Its colours say nothing the sentence doesn't. */
  label: string;
}

/** When the server was on, along the same stretch of time as the chart above it. */
export function UptimeStrip({ spans, label }: UptimeStripProps) {
  return (
    <div className="c-strip" role="img" aria-label={label} title={label}>
      {spans.map((s, i) => (
        <i key={i} className={`c-strip__${s.state}`} style={{ flexGrow: s.weight }} />
      ))}
    </div>
  );
}
