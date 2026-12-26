// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * The "share this over the internet" question, asked the same way on every install path
 * (the App Store, community apps, a pasted compose file). Ticking it only means something
 * once Remote access is set up, so it says so when it is not, rather than letting the
 * admin think the app is now reachable.
 */
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../lib/trpc';
import { Card } from '../console/Card';
import { Checkbox } from '../console/fields';

export function ShareOnlineChoice({
  value,
  onChange,
  hint,
}: {
  value: boolean;
  onChange: (v: boolean) => void;
  /** The line under the label: what sharing means for this app (already translated). */
  hint: string;
}) {
  const { t } = useTranslation();
  const cf = trpc.cloudflare.status.useQuery(undefined, { enabled: value });
  // Not when it couldn't be read: that is not knowing, and it may well be on.
  const noRemote = cf.data !== undefined && !(cf.data.enabled && cf.data.domain);
  return (
    <Card panel>
      <div className="store-check store-stack">
        <Checkbox
          checked={value}
          onChange={onChange}
          label={
            <>
              <span className="store-strong">{t('store.shareOnline')}</span>
              <span className="store-hint">{hint}</span>
            </>
          }
        />
        {value && noRemote && (
          <p role="status">
            {t('store.shareOnlineNoRemote')}
            <Link to="/settings/remote" className="c-link store-link">
              {t('store.shareOnlineSettingsLink')}
            </Link>
          </p>
        )}
        <p className="store-hint">{t('store.shareOnlineChangeLater')}</p>
      </div>
    </Card>
  );
}
