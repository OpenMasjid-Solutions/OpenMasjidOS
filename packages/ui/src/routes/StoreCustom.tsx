// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Custom apps (advanced, opt-in: CLAUDE.md §11). Two ways in:
 *   - Community: browse CasaOS-compatible app stores you've added.
 *   - Compose file: paste your own.
 * Both validate + risk-check before anything runs.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { getMutationKey } from '@trpc/react-query';
import { useMutationState } from '@tanstack/react-query';
import { CloudOff, Info, Lock, Search, ShieldCheck, Store as StoreIcon, Trash2 } from 'lucide-react';
import { trpc } from '../lib/trpc';
import { errorText } from '../lib/errors';
import type { CommunityApp } from '../lib/types';
import { PortConflicts, initialRemap } from '../components/PortConflicts';
import { ShareOnlineChoice } from '../components/ShareOnlineChoice';
import { Button } from '../console/Button';
import { Card } from '../console/Card';
import { DetailPanel } from '../console/DetailPanel';
import { EmptyState } from '../console/EmptyState';
import { Checkbox, Input, SearchField, TextArea } from '../console/fields';
import { FormRow } from '../console/FormRow';
import { Notice, TechnicalDetails } from '../console/Notice';
import { Page } from '../console/Page';
import { Segmented } from '../console/Segmented';
import { Skeleton } from '../console/Skeleton';
import { showToast } from '../console/Toast';
import { markUnsaved } from '../console/unsaved';
import { useListUrl } from '../console/useListUrl';
import { AppHead, keepFocus, panelShows } from './Store';
import './store-files-signin.css';

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const idx = trimmed.indexOf('=');
    if (idx === -1) continue;
    out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

/** A pasted file whose install failed after this page was left. It is back in its boxes next time. */
let unfinished: { name: string; compose: string; env: string } | undefined;

export function StoreCustom() {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const url = useListUrl({});
  const settings = trpc.settings.get.useQuery();
  const [tab, setTab] = useState<'community' | 'compose'>(unfinished ? 'compose' : 'community');
  const [composeForm, setComposeForm] = useState(0);
  const [confirmApp, setConfirmApp] = useState<CommunityApp | null>(null);
  const [ack, setAck] = useState(false);
  const [portRemap, setPortRemap] = useState<Record<string, number>>({});
  // Internet sharing is OFF unless the admin ticks it. A community app carries no
  // manifest `tunnel:` request to pre-tick from, and it is the least-vetted thing
  // we install, so it never starts public (§15).
  const [expose, setExpose] = useState(false);

  // Install waits for this: what the admin is asked to accept comes from its answer.
  const check = trpc.community.check.useMutation();
  const conflicts = check.data?.conflicts ?? [];
  const dangers = check.data?.dangers ?? [];
  const refusals = check.data?.refusals ?? [];

  useEffect(() => {
    if (check.data) setPortRemap(initialRemap(check.data.conflicts));
  }, [check.data]);

  // It goes on when the panel or the page is closed, and still says how it ended.
  const install = trpc.community.install.useMutation({
    onSuccess: async (_app, { name }) => {
      await utils.apps.list.invalidate();
      showToast(t('console.store.installed', { name }));
    },
    onError: (e, { name, compose }) => {
      if (confirmApp?.compose === compose && panelShows('/store/custom', confirmApp.id)) return; // it says so itself
      showToast(t('console.store.notInstalled', { name, why: errorText(e, t('custom.error')) }), { tone: 'bad' });
    },
  });
  const tries = useMutationState({
    filters: { mutationKey: getMutationKey(trpc.community.install) },
    select: (m) => ({ compose: (m.state.variables as { compose: string } | undefined)?.compose, status: m.state.status, error: m.state.error }),
  });
  const lastTry = tries.filter((x) => x.compose === confirmApp?.compose).at(-1);
  const installing = lastTry?.status === 'pending';

  // Forward opens the panel again without openConfirm, and must not find the risk accepted.
  const panelOpen = confirmApp !== null && url.panel === confirmApp.id;
  useEffect(() => {
    if (panelOpen) return;
    setAck(false);
    setExpose(false);
  }, [panelOpen]);

  function openConfirm(app: CommunityApp) {
    setConfirmApp(app);
    setAck(false);
    setPortRemap({});
    setExpose(false); // a tick for one app is not a tick for the next
    check.reset();
    check.mutate({ compose: app.compose }); // surface port conflicts before install
    url.openPanel(app.id);
  }

  function confirmInstall() {
    if (!confirmApp) return;
    // The install input requires a valid URL for icon, so drop non-http icons.
    const icon = confirmApp.icon && /^https?:\/\//i.test(confirmApp.icon) ? confirmApp.icon : undefined;
    install.mutate(
      {
        name: confirmApp.name,
        compose: confirmApp.compose,
        icon,
        acknowledgeRisk: ack,
        expose,
        portRemap: conflicts.length > 0 ? portRemap : undefined,
      },
      { onSuccess: () => panelShows('/store/custom', confirmApp.id) && url.closePanel() },
    );
  }

  if (!settings.data?.allowCustomApps) {
    return (
      <Page title={t('community.title')}>
        {settings.isLoading ? (
          <Skeleton rows={8} />
        ) : settings.data ? (
          <EmptyState
            icon={Lock}
            title={t('custom.disabledTitle')}
            action={
              <Link to="/settings/advanced" state={{ find: t('settings.customApps') }} className="c-btn">
                {t('nav.settings')}
              </Link>
            }
          >
            {t('custom.disabledBody')}
          </EmptyState>
        ) : (
          <EmptyState
            icon={CloudOff}
            title={t('console.store.loadTitle')}
            action={
              <Button busy={settings.isFetching} onClick={() => void settings.refetch()}>
                {t('common.tryAgain')}
              </Button>
            }
            details={<TechnicalDetails>{settings.error?.message ?? ''}</TechnicalDetails>}
          >
            {t('console.store.loadBody')}
          </EmptyState>
        )}
      </Page>
    );
  }

  return (
    <Page
      title={t('community.title')}
      panel={
        panelOpen && (
          <DetailPanel
            id={confirmApp.id}
            title={t('community.installTitle', { name: confirmApp.name })}
            onClose={url.closePanel}
            tabs={[
              {
                id: 'install',
                label: confirmApp.name,
                icon: Info,
                content: (
                  <div className="store-stack">
                    <Card panel>
                      <AppHead app={confirmApp} />
                    </Card>
                    <Notice tone="warn">{t('community.thirdPartyNotice')}</Notice>
                    {check.isPending && (
                      <p role="status" className="store-muted">
                        {t('custom.checking')}
                      </p>
                    )}
                    <Findings refusals={refusals} dangers={dangers} ack={ack} onAck={setAck} />
                    <PortConflicts conflicts={conflicts} remap={portRemap} onChange={setPortRemap} />
                    <ShareOnlineChoice
                      value={expose}
                      onChange={setExpose}
                      hint={t('custom.shareOnlineHint', { name: confirmApp.name })}
                    />
                    <div className="store-acts store-acts--stay" tabIndex={-1}>
                      {check.isError ? (
                        <Notice tone="bad">{errorText(check.error, t('community.checkError'))}</Notice>
                      ) : (
                        lastTry?.error && <Notice tone="bad">{errorText(lastTry.error, t('custom.error'))}</Notice>
                      )}
                      {installing && <p role="status">{t('community.installing')}</p>}
                      {check.isError ? (
                        <Button
                          onClick={(e) => {
                            keepFocus(e);
                            check.mutate({ compose: confirmApp.compose });
                          }}
                        >
                          {t('common.tryAgain')}
                        </Button>
                      ) : (
                        <Button
                          kind="solid"
                          busy={installing}
                          disabled={!check.data || refusals.length > 0 || (dangers.length > 0 && !ack)}
                          onClick={(e) => {
                            keepFocus(e);
                            confirmInstall();
                          }}
                        >
                          {t('actions.install')}
                        </Button>
                      )}
                    </div>
                  </div>
                ),
              },
            ]}
          />
        )
      }
    >
      <div className="store-bar">
        <Segmented
          label={t('console.store.way')}
          value={tab}
          onChange={(next) => {
            setTab(next);
            if (url.panel) url.closePanel();
          }}
          options={[
            { value: 'community', label: t('community.tabCommunity') },
            { value: 'compose', label: t('community.tabCompose') },
          ]}
        />
      </div>
      {tab === 'community' && <CommunityTab onInstall={openConfirm} />}
      {/* Kept while the other tab is on screen, or a pasted file was gone after a look there. */}
      <div hidden={tab !== 'compose'}>
        <ComposeTab key={composeForm} shown={tab === 'compose'} onInstalled={() => setComposeForm((n) => n + 1)} />
      </div>
    </Page>
  );
}

/**
 * What an app would be allowed to do that an ordinary one is not, said BEFORE the admin is
 * asked to accept it. A refusal has no box to tick: one app reaching into another's data is
 * blocked by the server whatever is agreed to here.
 */
function Findings({
  refusals,
  dangers,
  ack,
  onAck,
}: {
  refusals: string[];
  dangers: string[];
  ack: boolean;
  onAck: (v: boolean) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {refusals.length > 0 && (
        <Notice tone="bad">
          <p className="store-strong">{t('custom.refusalsTitle')}</p>
          <ul className="store-list">
            {refusals.map((r, i) => <li key={i}>{r}</li>)}
          </ul>
          <p>{t('custom.refusalsBody')}</p>
        </Notice>
      )}
      {dangers.length > 0 && (
        <Notice tone="warn">
          <p className="store-strong">{t('custom.dangersTitle')}</p>
          <ul className="store-list">
            {dangers.map((d, i) => <li key={i}>{d}</li>)}
          </ul>
          {refusals.length === 0 && (
            <div className="store-check">
              <Checkbox label={<span className="store-strong">{t('custom.riskAck')}</span>} checked={ack} onChange={onAck} />
            </div>
          )}
        </Notice>
      )}
    </>
  );
}

function CommunityTab({ onInstall }: { onInstall: (app: CommunityApp) => void }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();

  const repos = trpc.community.repos.useQuery();
  const apps = trpc.community.apps.useQuery();
  const [repoUrl, setRepoUrl] = useState('');
  const [repoError, setRepoError] = useState('');
  const [query, setQuery] = useState('');

  const refresh = () => {
    void utils.community.repos.invalidate();
    void utils.community.apps.invalidate();
  };
  const addRepo = trpc.community.addRepo.useMutation({
    onSuccess: () => {
      setRepoUrl('');
      refresh();
    },
    onError: (e) => setRepoError(errorText(e, t('community.addRepoError'))),
  });
  const removeRepo = trpc.community.removeRepo.useMutation({
    onSuccess: refresh,
    onError: (e) => showToast(errorText(e, t('custom.error')), { tone: 'bad' }),
  });

  function add(e: FormEvent) {
    e.preventDefault();
    if (!repoUrl.trim() || addRepo.isPending) return;
    setRepoError('');
    addRepo.mutate({ url: repoUrl.trim() });
  }

  const all = apps.data ?? [];
  const q = query.trim().toLowerCase();
  const visibleApps = all.filter((a) => !q || a.name.toLowerCase().includes(q) || (a.tagline ?? '').toLowerCase().includes(q));

  return (
    <div className="store-sections">
      <Card title={t('community.repos')}>
        <p className="store-muted">{t('community.casaNote')}</p>
        {repos.isLoading ? (
          <Skeleton rows={1} />
        ) : repos.isError ? (
          <Notice
            tone="bad"
            action={
              <button type="button" className="c-link" onClick={() => void repos.refetch()}>
                {t('common.tryAgain')}
              </button>
            }
          >
            {t('console.store.sourcesUnread')}
          </Notice>
        ) : repos.data?.length === 0 ? (
          <p className="store-source">{t('community.noRepos')}</p>
        ) : (
          repos.data?.map((source) => (
            <div className="store-source" key={source}>
              <span>
                <bdi dir="ltr">{source}</bdi>
              </span>
              <Button
                kind="quiet"
                size="sm"
                icon={Trash2}
                aria-label={t('console.store.removeSource', { url: source })}
                busy={removeRepo.isPending && removeRepo.variables.url === source}
                onClick={() => removeRepo.mutate({ url: source })}
              >
                {t('community.removeRepo')}
              </Button>
            </div>
          ))
        )}
        <form onSubmit={add}>
          <FormRow label={t('console.store.addSource')} error={repoError}>
            <div className="store-add">
              <Input
                dir="ltr"
                placeholder={t('community.addRepoPlaceholder')}
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
              />
              <Button type="submit" busy={addRepo.isPending} disabled={!repoUrl.trim()}>
                {t('community.addRepoCta')}
              </Button>
            </div>
          </FormRow>
        </form>
      </Card>

      {all.length > 0 && (
        <div className="store-bar">
          <SearchField value={query} onChange={setQuery} label={t('community.search')} />
          {apps.isFetching && (
            <p role="status" className="store-muted">
              {t('community.loadingApps')}
            </p>
          )}
        </div>
      )}

      {apps.isLoading || (apps.isFetching && all.length === 0) ? (
        <Skeleton rows={6} />
      ) : apps.isError && all.length === 0 ? (
        <EmptyState
          icon={CloudOff}
          title={t('console.store.loadTitle')}
          action={<Button onClick={() => void apps.refetch()}>{t('common.tryAgain')}</Button>}
          details={<TechnicalDetails>{apps.error.message}</TechnicalDetails>}
        >
          {t('console.store.communityUnread')}
        </EmptyState>
      ) : all.length === 0 ? (
        <EmptyState
          icon={StoreIcon}
          title={t('console.store.noCommunity')}
          action={repos.data?.length === 0 ? undefined : <Button onClick={() => void apps.refetch()}>{t('common.tryAgain')}</Button>}
        >
          {repos.data?.length === 0 ? t('community.noRepos') : t('community.noApps')}
        </EmptyState>
      ) : visibleApps.length === 0 ? (
        <EmptyState
          icon={Search}
          title={t('console.store.noMatch')}
          action={<Button onClick={() => setQuery('')}>{t('console.store.clearSearch')}</Button>}
        >
          {t('console.store.noMatchBody')}
        </EmptyState>
      ) : (
        <div className="store-grid">
          {visibleApps.map((app) => (
            <article key={app.id} className="c-card store-card">
              <AppHead app={app} as="h2" />
              <div className="store-card__foot">
                <Button
                  size="sm"
                  data-opens={app.id}
                  aria-label={t('community.installTitle', { name: app.name })}
                  onClick={() => onInstall(app)}
                >
                  {t('actions.install')}
                </Button>
              </div>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

function ComposeTab({ shown, onInstalled }: { shown: boolean; onInstalled: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const utils = trpc.useUtils();

  const [name, setName] = useState(unfinished?.name ?? '');
  const [compose, setCompose] = useState(unfinished?.compose ?? '');
  const [env, setEnv] = useState(unfinished?.env ?? '');
  useEffect(() => void (unfinished = undefined), []);
  const form = useRef<HTMLDivElement>(null);
  const [ack, setAck] = useState(false);
  const [error, setError] = useState<{ at: 'name' | 'compose' | 'install'; text: string } | null>(null);
  const [portRemap, setPortRemap] = useState<Record<string, number>>({});
  // Internet sharing starts OFF on both third-party paths: there is no manifest `tunnel:`
  // request to pre-tick from, and these are the least-vetted things the platform installs,
  // so nothing goes public unless the admin says so (here, or later in Settings → Remote
  // access).
  const [expose, setExpose] = useState(false);
  const here = useRef(true);
  useEffect(() => {
    here.current = shown;
    return () => {
      here.current = false;
    };
  }, [shown]);

  const check = trpc.custom.check.useMutation({
    onError: (e) => setError({ at: 'compose', text: errorText(e, t('custom.error')) }),
  });
  const install = trpc.custom.install.useMutation({
    onSuccess: async (_app, vars) => {
      await utils.apps.list.invalidate();
      showToast(t('console.store.installed', { name: vars.name }));
      if (here.current) navigate('/');
      else onInstalled(); // an empty form for the next one
    },
    onError: (e, vars) => {
      const text = errorText(e, t('custom.error'));
      if (here.current) setError({ at: 'install', text });
      else showToast(t('console.store.notInstalled', { name: vars.name, why: text }), { tone: 'bad' });
      if (!form.current) unfinished = { name: vars.name, compose: vars.compose, env };
    },
  });
  const typed = (compose + env).trim() !== '' && !install.isPending && !install.isSuccess;
  useEffect(() => (typed ? markUnsaved() : undefined), [typed]);

  const dangers = check.data?.dangers ?? [];
  const refusals = check.data?.refusals ?? [];
  const conflicts = check.data?.conflicts ?? [];

  // Pre-fill the remap with suggested free ports whenever a check finds conflicts.
  useEffect(() => {
    if (check.data) setPortRemap(initialRemap(check.data.conflicts));
  }, [check.data]);

  return (
    <div ref={form} className="store-sections">
      <Notice tone="warn">{t('custom.warning')}</Notice>
      <Card>
        <FormRow label={t('custom.name')} error={error?.at === 'name' ? error.text : undefined}>
          <Input
            placeholder={t('custom.namePlaceholder')}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
        </FormRow>
        <FormRow label={t('custom.compose')} error={error?.at === 'compose' ? error.text : undefined}>
          {/* An edit throws the last check away, and the risk tick with it: kept, it had
              a more dangerous file arrive with its list already ticked. */}
          <TextArea
            className="store-code"
            dir="ltr"
            rows={14}
            spellCheck={false}
            placeholder={t('custom.composePlaceholder')}
            value={compose}
            onChange={(e) => {
              setCompose(e.target.value);
              setError(null);
              check.reset();
              setAck(false);
            }}
          />
        </FormRow>
        <FormRow label={t('custom.env')}>
          <TextArea
            className="store-code"
            dir="ltr"
            spellCheck={false}
            placeholder={t('custom.envPlaceholder')}
            value={env}
            onChange={(e) => setEnv(e.target.value)}
          />
        </FormRow>
      </Card>

      {check.data && (
        <p role="status" className="store-found">
          {dangers.length === 0 && refusals.length === 0 && <ShieldCheck className="c-icon" aria-hidden />}
          <span>
            {t('console.store.services', { count: check.data.services.length })} <bdi>{check.data.services.join(', ')}</bdi>
          </span>
        </p>
      )}
      <Findings refusals={refusals} dangers={dangers} ack={ack} onAck={setAck} />
      <PortConflicts conflicts={conflicts} remap={portRemap} onChange={setPortRemap} />
      <ShareOnlineChoice
        value={expose}
        onChange={setExpose}
        hint={t('custom.shareOnlineHint', { name: name.trim() || t('custom.thisApp') })}
      />

      {error?.at === 'install' && <Notice tone="bad">{error.text}</Notice>}
      <div className="store-bar" tabIndex={-1}>
        <Button
          busy={check.isPending}
          disabled={!compose.trim()}
          onClick={(e) => {
            keepFocus(e);
            setError(null);
            check.mutate({ compose });
          }}
        >
          {t('custom.check')}
        </Button>
        <Button
          kind="solid"
          busy={install.isPending}
          // A compose that was never checked must not install: `dangers` is [] while
          // `check.data` is undefined, so without this the server would reject it with
          // "please confirm the risk" while the confirm box was never on screen.
          disabled={!check.data || refusals.length > 0 || (dangers.length > 0 && !ack)}
          onClick={(e) => {
            setError(null);
            if (!name.trim()) return setError({ at: 'name', text: t('custom.nameRequired') });
            if (!compose.trim()) return setError({ at: 'compose', text: t('custom.composeRequired') });
            keepFocus(e);
            install.mutate({
              name,
              compose,
              env: parseEnv(env),
              acknowledgeRisk: ack,
              expose,
              portRemap: conflicts.length > 0 ? portRemap : undefined,
            });
          }}
        >
          {t('custom.install')}
        </Button>
        {install.isPending && (
          <p role="status" className="store-muted">
            {t('community.installing')}
          </p>
        )}
      </div>
    </div>
  );
}
