// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import type { Status } from './types';

interface KeyValueProps {
  label: ReactNode;
  value: ReactNode;
  /** Colours the value. The value's own words must say it too. */
  tone?: Status;
}

export function KeyValue({ label, value, tone }: KeyValueProps) {
  return (
    <div className="c-kv">
      <span>{label}</span>
      {/* <bdi>: "6 screens" and version numbers keep their order in a right-to-left page. */}
      <bdi className={cn('c-kv__value', tone && `c-kv__value--${tone}`)}>{value}</bdi>
    </div>
  );
}
