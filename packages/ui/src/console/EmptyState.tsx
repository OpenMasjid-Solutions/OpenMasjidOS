// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';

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
      {action && <div className="c-empty__acts">{action}</div>}
      {details}
    </div>
  );
}
