// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { Heart } from 'lucide-react';

/** Easter egg, shown when "Check for updates" is pressed again and again. */
export function EagerNote({ sourceUrl }: { sourceUrl?: string }) {
  const { t } = useTranslation();
  return (
    <div className="c-empty">
      <Heart className="c-icon c-icon--lg" aria-hidden />
      <h3 className="c-empty__title">{t('settings.eagerTitle')}</h3>
      <p className="c-empty__text">{t('settings.eagerBody')}</p>
      <a
        className="c-btn c-btn--solid"
        href={sourceUrl ?? 'https://github.com/OpenMasjid-Solutions/OpenMasjidOS'}
        target="_blank"
        rel="noopener noreferrer"
      >
        {t('settings.eagerDonate')}
      </a>
    </div>
  );
}
