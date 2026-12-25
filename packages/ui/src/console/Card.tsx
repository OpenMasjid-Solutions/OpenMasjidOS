// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { cn } from '../lib/cn';

interface CardProps {
  title?: ReactNode;
  /** At the end of the title line: a link or a small button. */
  action?: ReactNode;
  /** The filled, borderless kind used inside the detail panel. */
  panel?: boolean;
  children: ReactNode;
}

export function Card({ title, action, panel, children }: CardProps) {
  const Heading = panel ? 'h3' : 'h2';
  return (
    <section className={cn('c-card', panel && 'c-card--panel')}>
      {(title || action) && (
        <div className="c-card__head">
          {title && <Heading className="c-card__title">{title}</Heading>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}
