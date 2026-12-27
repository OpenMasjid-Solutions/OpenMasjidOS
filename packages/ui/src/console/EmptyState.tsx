// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { holdFocus, trailOf } from './focus';

interface EmptyStateProps {
  icon: LucideIcon;
  title: string;
  /** One line: what belongs here, or what went wrong and what to do. */
  children: ReactNode;
  action?: ReactNode;
  /** For an error: <TechnicalDetails>. */
  details?: ReactNode;
}

/** Nothing here yet, nothing matches, or it couldn't be loaded. */
export function EmptyState({ icon: Icon, title, children, action, details }: EmptyStateProps) {
  return (
    <div className="c-empty">
      <Icon className="c-icon c-icon--lg" aria-hidden />
      <h2 className="c-empty__title">{title}</h2>
      <p className="c-empty__text">{children}</p>
      {action && (
        // Pressing it is often what fills the page, and then it is gone.
        <div className="c-empty__acts" onFocus={(e) => holdFocus([e.target, ...trailOf(e.currentTarget)])}>
          {action}
        </div>
      )}
      {details}
    </div>
  );
}
