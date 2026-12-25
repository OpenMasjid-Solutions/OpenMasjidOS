// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Info, TriangleAlert } from 'lucide-react';
import { cn } from '../lib/cn';

interface NoticeProps {
  tone?: 'info' | 'warn' | 'bad';
  /** What to do about it. */
  action?: ReactNode;
  children: ReactNode;
}

/** A message that stays on the page. An error that needs doing something about goes here, not in a toast. */
export function Notice({ tone = 'info', action, children }: NoticeProps) {
  const Icon = tone === 'info' ? Info : TriangleAlert;
  return (
    <div className={cn('c-notice', tone !== 'info' && `c-notice--${tone}`)} role="status">
      <Icon className="c-icon" aria-hidden />
      <div className="c-notice__text">{children}</div>
      {action}
    </div>
  );
}

/** The raw message behind a friendly one, closed until asked for. */
export function TechnicalDetails({ children }: { children: string }) {
  const { t } = useTranslation();
  return (
    <details className="c-details">
      <summary>{t('console.technicalDetails')}</summary>
      <pre dir="ltr">{children}</pre>
    </details>
  );
}
