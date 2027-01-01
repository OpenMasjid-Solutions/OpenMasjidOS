// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * `/open/<app>?to=<place>`: a link from one app to a place in another, so no app has to know
 * another's address. It goes there in this tab, from outside once somebody presses the button
 * (openStep says why), and otherwise says why not and what to do.
 *
 * `/app/<app>?to=<place>` is the same for an app that is stopped, with a button that starts it.
 * Each sends to the other when the app turns out to be on or off. Only the button starts
 * anything: anybody can put a link in front of an admin.
 */
import { useEffect, useRef, useState } from 'react';
import { Navigate, useMatch, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AppWindow, CircleAlert, LayoutGrid, Link2Off } from 'lucide-react';
import { AppIcon } from '../components/AppIcon';
import { Button } from '../console/Button';
import { EmptyState } from '../console/EmptyState';
import { TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { Skeleton } from '../console/Skeleton';
import { showToast } from '../console/Toast';
import { openingPage, openStep } from '../lib/app-url';
import { appAddress, isFramed, isRemoteSession } from '../lib/apps';
import { returnTo } from '../lib/embed';
import { shortName } from '../lib/device-rows';
import { errorText } from '../lib/errors';
import { trpc } from '../lib/trpc';
import { ToApp } from '../topology/panels';

/** How long a started app gets to answer before it is opened all the same. */
const ANSWER_TRIES = 20;

/** `framedAt`: this is `/apps/<app>/…`, the app is stopped, and it goes there once it is on. */
export function OpenApp({ framedAt, onStarting }: { framedAt?: string; onStarting?: (now: boolean) => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { id = '' } = useParams();
  const asksFor = useSearchParams()[0].get('to') || undefined;
  const to = framedAt ?? asksFor ?? '/';

  const installed = trpc.apps.list.useQuery();
  const app = installed.data?.find((a) => a.id === id);
  const startPage = !!useMatch('/app/:id') || framedAt !== undefined;
  const step = installed.data && !app?.unread && openStep(app, to, isRemoteSession());

  const [refused, setRefused] = useState<{ error: unknown }>();
  const [going, setGoing] = useState(false);
  const here = useRef(false);
  // What was asked for already: strict mode runs the effect twice.
  const asked = useRef('');

  const utils = trpc.useUtils();
  const start = trpc.apps.start.useMutation();
  const [starting, setStarting] = useState(false);

  /** Docker says "running" before the app's page is there: gone to at once, it is a browser error. */
  async function turnOn() {
    setStarting(true);
    onStarting?.(true);
    try {
      await start.mutateAsync({ id });
      for (let i = 0; i < ANSWER_TRIES && here.current; i++) {
        if (await utils.apps.answers.fetch({ id }, { staleTime: 0 }).catch(() => false)) break;
        await new Promise((r) => setTimeout(r, 1000));
      }
      const now = (await installed.refetch()).data?.find((a) => a.id === id);
      if (here.current && now && !now.running && !now.unread) showToast(t('console.open.stoppedAgain', name), { tone: 'bad' });
    } catch (e) {
      showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
    } finally {
      setStarting(false);
      onStarting?.(false);
    }
  }

  async function go() {
    setRefused(undefined);
    setGoing(true);
    try {
      const url = await appAddress(app!, to);
      if (!url) throw new Error('no address');
      // Replaced, so Back goes to where the link was and not to this page again.
      if (here.current) window.location.replace(url);
    } catch (error) {
      setRefused({ error });
      setGoing(false);
    }
  }
  useEffect(() => {
    here.current = true;
    if (step === 'go' && !startPage && !isFramed(app!) && asked.current !== `${id} ${to}`) {
      asked.current = `${id} ${to}`;
      void go();
    }
    return () => {
      here.current = false;
    };
  }, [step, id, to, startPage]);

  const name = { app: app && shortName(app) };
  const toApp = (
    <Button kind="solid" onClick={() => navigate(`/apps?panel=${encodeURIComponent(id)}`)}>
      {t('console.open.goTo', name)}
    </Button>
  );
  const seeApps = <Button onClick={() => navigate('/apps')}>{t('console.open.seeApps')}</Button>;

  function what() {
    if (starting)
      return (
        <p className="c-empty" role="status">
          {t('console.open.starting', name)}
        </p>
      );
    if (step && step !== 'missing' && startPage !== (step === 'off'))
      return <Navigate to={openingPage(startPage ? 'open' : 'app', id, to)} replace />;
    if (!step)
      return installed.isError || app?.unread ? (
        <EmptyState
          icon={CircleAlert}
          title={t('console.open.listFailedTitle')}
          action={
            <Button kind="solid" busy={installed.isFetching} onClick={() => void installed.refetch()}>
              {t('common.tryAgain')}
            </Button>
          }
          details={installed.error && <TechnicalDetails>{installed.error.message}</TechnicalDetails>}
        >
          {t('console.open.listFailedBody')}
        </EmptyState>
      ) : (
        <Skeleton rows={3} />
      );
    switch (step) {
      case 'missing':
        return (
          <EmptyState
            icon={LayoutGrid}
            title={t('console.open.missingTitle')}
            action={
              <>
                <Button kind="solid" onClick={() => navigate('/store')}>
                  {t('console.map.openStore')}
                </Button>
                {seeApps}
              </>
            }
          >
            {t('console.open.missingBody')}
          </EmptyState>
        );
      case 'off':
        return (
          <EmptyState
            icon={<AppIcon app={app!} size={48} plain />}
            title={t('console.open.offTitle', name)}
            action={
              <>
                {/* Held after a restore: what it asks for is read, and agreed to, on Apps. */}
                {!app!.review && (
                  <Button kind="solid" onClick={() => void turnOn()}>
                    {t('console.open.start', name)}
                  </Button>
                )}
                <ToApp id={id}>{t(app!.review ? 'console.map.seeWhy' : 'console.open.manage')}</ToApp>
              </>
            }
          >
            {t(app!.review ? 'console.open.heldBody' : 'console.open.offBody')}
          </EmptyState>
        );
      case 'no-page':
        return (
          <EmptyState icon={AppWindow} title={t('console.open.noPageTitle', name)} action={toApp}>
            {t('console.open.noPageBody')}
          </EmptyState>
        );
      case 'bad-place':
        return (
          <EmptyState
            icon={Link2Off}
            title={t('console.open.badPlaceTitle')}
            action={
              <Button kind="solid" onClick={() => navigate(`/open/${encodeURIComponent(id)}`, { replace: true })}>
                {t('console.map.openApp', name)}
              </Button>
            }
          >
            {t('console.open.badPlaceBody', name)}
          </EmptyState>
        );
      case 'ask':
      case 'go':
        if (step === 'ask' && !refused)
          return (
            <EmptyState
              icon={AppWindow}
              title={t('console.open.askTitle', name)}
              action={
                <>
                  <Button kind="solid" busy={going} onClick={() => void go()}>
                    {t('console.map.openApp', name)}
                  </Button>
                  {seeApps}
                </>
              }
            >
              {t('console.open.askBody', name)}
            </EmptyState>
          );
        return refused ? (
          <EmptyState
            icon={CircleAlert}
            title={t('console.open.refusedTitle', name)}
            action={
              <>
                <Button kind="solid" onClick={() => void go()}>
                  {t('common.tryAgain')}
                </Button>
                {seeApps}
              </>
            }
          >
            {errorText(refused.error, t('errors.openApp'))}
          </EmptyState>
        ) : (
          <p className="c-empty" role="status">
            {t('console.open.opening', name)}
          </p>
        );
    }
  }
  // Shown inside the dashboard: straight there, whether it is on or not, and nothing said on the way.
  if (!framedAt && app && isFramed(app) && (step === 'go' || step === 'off')) return <Navigate to={returnTo(id, asksFor)} replace />;
  if (installed.isPending && !isRemoteSession()) return <Skeleton rows={3} />;
  return <Page title={startPage && app ? shortName(app) : t('console.open.title')}>{what()}</Page>;
}
