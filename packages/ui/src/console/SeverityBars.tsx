// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import type { Severity } from './types';

export function SeverityBars({ level }: { level: Severity }) {
  const { t } = useTranslation();
  const names: Record<Severity, string> = {
    1: t('console.severity.routine'),
    2: t('console.severity.look'),
    3: t('console.severity.attention'),
    4: t('console.severity.urgent'),
  };
  return (
    <span className={`c-sev c-sev--${level}`} role="img" aria-label={names[level]}>
      {[1, 2, 3, 4].map((n) => (
        <i key={n} className={n <= level ? 'on' : undefined} />
      ))}
    </span>
  );
}
