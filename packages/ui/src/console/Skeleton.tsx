// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Grey rows the height of the table rows that are coming. After ten seconds it says so. */
export function Skeleton({ rows = 4 }: { rows?: number }) {
  const { t } = useTranslation();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), 10_000);
    return () => clearTimeout(id);
  }, []);
  return (
    <div className="c-skel" role="status">
      {!slow && <span className="visually-hidden">{t('common.loading')}</span>}
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="c-skel__row" aria-hidden>
          <div className="c-skel__bar" />
        </div>
      ))}
      {slow && <p className="c-skel__slow">{t('console.slow')}</p>}
    </div>
  );
}
