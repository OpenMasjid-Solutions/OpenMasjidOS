// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What was given through the masjid's own apps, over time. Totals only. */
import { memo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Card } from '../../console/Card';
import { BarChart } from '../../console/charts/BarChart';
import { timeWords } from '../../console/charts/math';
import { Segmented } from '../../console/Segmented';
import { Tag } from '../../console/Tag';
import { shortName } from '../../lib/device-rows';
import { usePrefs } from '../../lib/prefs';
import { trpc } from '../../lib/trpc';
import type { RouterOutputs } from '../../lib/types';
import { money } from './money';
import { ChartFailed, ChartSoon } from './parts';

type Total = RouterOutputs['giving']['stats']['totals'][number];
type GivingRange = '24h' | '7d' | '30d';
/** A name under every so many bars. */
const EVERY = { '24h': 4, '7d': 1, '30d': 5 } as const;
const HALF_DAY_MS = 12 * 60 * 60_000;

/** Not there at all until an app that takes donations is known, and then it stays. `ready`: asking takes up to 3 seconds, so the page's own questions go first. */
export const Giving = memo(function Giving({ ready }: { ready: boolean }) {
  const { t, i18n } = useTranslation();
  const [range, setRange] = useState<GivingRange>('7d');
  const asked = trpc.giving.stats.useQuery({ range }, { enabled: ready, refetchInterval: 120_000, placeholderData: (was) => was });
  const known = useRef(false);
  if (asked.data) known.current = asked.data.installed > 0;
  if (!known.current) return null;

  const { totals, missing } = asked.data ?? { totals: [], missing: [] };
  const names = (apps: string[]) => new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(apps.map((name) => shortName({ name })));
  // One app can take two currencies.
  const testing = [...new Set(totals.flatMap((total) => total.testApps))];
  const why = {
    stopped: (app: string) => t('console.giving.stopped', { app }),
    unreachable: (app: string) => t('console.giving.unreachable', { app }),
    'too-old': (app: string) => t('console.giving.tooOld', { app }),
  };

  return (
    <Card>
      <div className="dash__bar">
        <h2 className="dash__with">
          {t('console.giving.title')}
          {testing.length > 0 && <Tag>{t('console.giving.testMode')}</Tag>}
        </h2>
        <Segmented
          line
          label={t('console.dashboard.range')}
          value={range}
          onChange={setRange}
          options={[
            { value: '24h', label: t('console.giving.range24h') },
            { value: '7d', label: t('console.giving.range7d') },
            { value: '30d', label: t('console.giving.range30d') },
          ]}
        />
      </div>
      {testing.length > 0 && <p className="dash__hint">{t('console.giving.testBody', { count: testing.length, apps: names(testing) })}</p>}
      {asked.isError && !asked.data ? (
        <ChartFailed query={asked} short />
      ) : (
        <div className="dash__pair">
          {totals.map((total) => (
            <Currency key={total.currency} total={total} range={range} alone={totals.length === 1} from={names(total.apps)} soon={asked.isPlaceholderData} />
          ))}
        </div>
      )}
      {missing.map((app) => (
        <p key={app.id} className="dash__hint">
          {why[app.why](shortName(app))}{' '}
          <Link className="c-link" to={`/apps?panel=${encodeURIComponent(app.id)}`}>
            {t('console.giving.openApp', { app: shortName(app) })}
          </Link>
        </p>
      ))}
    </Card>
  );
});

interface CurrencyProps {
  total: Total;
  range: GivingRange;
  /** The only currency there is, so nobody has to be told which. */
  alone: boolean;
  /** The apps in it, in words. */
  from: string;
  /** These figures are of the range before this one. */
  soon: boolean;
}

function Currency({ total: { currency, decimals, today, month, series }, range, alone, from, soon }: CurrencyProps) {
  const { t } = useTranslation();
  const zone = usePrefs();
  const { say, sign, short } = money(currency, decimals);
  // A day begins at the app's own midnight. Its middle is that same day in this browser's time zone too.
  const when = (i: number) => Date.parse(series[i]!.at) + (range === '24h' ? 0 : HALF_DAY_MS);
  const under = ({ '24h': 'time', '7d': 'day', '30d': 'date' } as const)[range];
  const last = series.length - 1;
  return (
    <div>
      {!alone && <h3 className="dash__currency">{currency.toUpperCase()}</h3>}
      <dl className="dash__figures">
        <div>
          <dt>{t('console.giving.today')}</dt>
          <dd>
            <bdi>{say(today)}</bdi>
          </dd>
        </div>
        <div>
          <dt>{t('console.giving.month')}</dt>
          <dd>
            <bdi>{say(month)}</bdi>
          </dd>
        </div>
      </dl>
      {soon ? (
        <ChartSoon short />
      ) : (
        <BarChart
          short
          label={t('console.giving.chart', { apps: from })}
          caption={sign}
          points={series.map((s) => s.total / 10 ** decimals)}
          // Twenty of anything, so that one small gift is a small bar.
          atLeast={20}
          tick={short}
          labels={series.flatMap((_, i) => ((last - i) % EVERY[range] === 0 ? [{ at: i, words: i === last && range !== '24h' ? t('console.giving.today') : timeWords(when(i), under, zone) }] : []))}
          at={(i) => (range === '24h' ? timeWords(when(i), 'full', zone) : `${timeWords(when(i), 'day', zone)}, ${timeWords(when(i), 'date', zone)}`)}
          note={(i) => (i === last ? t('console.giving.soFar') : null)}
          read={(i) => [
            { name: t('console.giving.given'), value: say(series[i]!.total) },
            { name: t('console.giving.gifts'), value: new Intl.NumberFormat().format(series[i]!.count) },
          ]}
        />
      )}
      <p className="dash__hint">{t('console.giving.from', { apps: from })}</p>
    </div>
  );
}
