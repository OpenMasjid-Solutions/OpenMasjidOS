// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { CSSProperties, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import './charts.css';

export interface DeviceTileProps {
  icon: LucideIcon;
  /** Instead of the icon, for an app that has its own. */
  picture?: ReactNode;
  name: string;
  /** How much of the ring is lit. Null, for not known, draws no ring. */
  percent: number | null;
  /** What the ring means here, in words. */
  says: string;
}

/** One app, screen or kiosk, with a ring around its picture. */
export function DeviceTile({ icon: Icon, picture, name, percent, says }: DeviceTileProps) {
  return (
    <li className="c-dtile" title={`${name}: ${says}`}>
      <span
        className={percent === null ? 'c-dtile__pic' : 'c-dtile__pic c-dtile__pic--ring'}
        style={percent === null ? undefined : ({ '--p': `${percent}%` } as CSSProperties)}
        aria-hidden
      >
        {picture ?? <Icon size={20} strokeWidth={1.5} />}
      </span>
      <bdi className="c-dtile__name">{name}</bdi>
      <span className="visually-hidden">{says}</span>
    </li>
  );
}
