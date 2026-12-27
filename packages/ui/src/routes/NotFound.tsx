// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { FileQuestion } from 'lucide-react';
import { EmptyState } from '../console/EmptyState';
import { Page } from '../console/Page';

export function NotFound() {
  const { t } = useTranslation();
  return (
    <Page title={t('errors.notFound')}>
      <EmptyState
        icon={FileQuestion}
        title={t('errors.notFound')}
        action={
          <Link to="/" className="c-btn">
            {t('errors.goHome')}
          </Link>
        }
      >
        {t('errors.notFoundHint')}
      </EmptyState>
    </Page>
  );
}
