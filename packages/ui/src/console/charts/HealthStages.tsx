// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from 'lucide-react';
import './charts.css';

export interface HealthStagesProps {
  title: string;
  /** Where to look closer. */
  to: string;
  /** In the order they depend on each other. `good` is null when there is no telling. */
  stages: { label: string; good: number | null; total: number }[];
}

const tone = (good: number | null, total: number) =>
  good === null ? 'unknown' : good === total ? 'ok' : good === 0 ? 'bad' : 'warn';

/** What has to work for one thing to work, side by side: the first that isn't green is where to start. */
export function HealthStages({ title, to, stages }: HealthStagesProps) {
  const { t } = useTranslation();
  return (
    <div>
      <Link className="c-kv" to={to}>
        {title}
        <ChevronRight className="c-icon flip-rtl" aria-hidden />
      </Link>
      <ul className="c-stages">
        {stages.map((s) => (
          <li key={s.label} className={`c-stages__${tone(s.good, s.total)}`}>
            <b title={s.label}>{s.label}</b>
            <bdi>{s.good === null ? t('console.device.state.unknown') : t('console.settings.xOfY', { x: s.good, y: s.total })}</bdi>
          </li>
        ))}
      </ul>
    </div>
  );
}
