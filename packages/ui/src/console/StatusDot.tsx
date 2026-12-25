// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { Status } from './types';

interface StatusDotProps {
  status: Status;
  /** Always said. Shown beside the dot with `showLabel`, otherwise for screen readers only. */
  label: string;
  showLabel?: boolean;
}

export function StatusDot({ status, label, showLabel }: StatusDotProps) {
  return (
    <span className="c-status">
      <i className={`c-dot c-dot--${status}`} aria-hidden />
      <span className={showLabel ? undefined : 'visually-hidden'}>{label}</span>
    </span>
  );
}
