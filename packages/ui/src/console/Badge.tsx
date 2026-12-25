// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

interface BadgeProps {
  tone?: 'neutral' | 'accent' | 'warn' | 'bad';
  children: ReactNode;
}

/** A label, such as "Official". Not clickable. A value is a Tag. */
export function Badge({ tone = 'neutral', children }: BadgeProps) {
  return <span className={cn('c-badge', tone !== 'neutral' && `c-badge--${tone}`)}>{children}</span>;
}
