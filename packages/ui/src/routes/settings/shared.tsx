// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CloudOff, type LucideIcon } from 'lucide-react';
import { EmptyState } from '../../console/EmptyState';
import { Button } from '../../console/Button';
import { Skeleton } from '../../console/Skeleton';
import { TechnicalDetails } from '../../console/Notice';
import { InfoTip } from '../../console/Tip';
import { errorText } from '../../lib/errors';
import { trpc } from '../../lib/trpc';

/** The sign every command starts with, as the masjid has it. Empty until it is known. */
export const useCommandPrefix = (): string => trpc.commands.get.useQuery().data?.prefix ?? '';

/** A titled part of a settings page. */
export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="st-group">
      <h2 className="st-group__title">{title}</h2>
      {children}
    </section>
  );
}

/** A FormRow whose right side isn't one control: a fact, buttons, a switch with its state. */
export function Row({ label, info, hint, children }: { label: string; info?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="c-row">
      <div className="c-row__label">
        <span>{label}</span>
        {info && <InfoTip text={info} />}
      </div>
      <div className="c-row__control">
        {children}
        {hint && <div className="c-row__note">{hint}</div>}
      </div>
    </div>
  );
}

/** A card's heading with its icon, for <Card title>. */
export function CardTitle({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="st-card__title">
      <Icon className="c-icon" aria-hidden />
      {children}
    </span>
  );
}

interface Query<T> {
  data: T | undefined;
  error: unknown;
  isFetching: boolean;
  refetch: () => unknown;
}

/**
 * What a section shows before it knows what is saved. A form is drawn only once there is an
 * answer, so it starts from the saved values and an empty box is never mistaken for one.
 */
export function Loaded<T>({ query, rows, children }: { query: Query<T>; rows?: number; children: (data: T) => ReactNode }) {
  const { t } = useTranslation();
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error && !query.isFetching) {
    return (
      <EmptyState
        icon={CloudOff}
        title={t('console.settings.loadFailed')}
        action={<Button onClick={() => void query.refetch()}>{t('common.tryAgain')}</Button>}
        details={<TechnicalDetails>{query.error instanceof Error ? query.error.message : String(query.error)}</TechnicalDetails>}
      >
        {errorText(query.error, t('console.settings.loadFailedBody'))}
      </EmptyState>
    );
  }
  return <Skeleton rows={rows ?? 6} />;
}
