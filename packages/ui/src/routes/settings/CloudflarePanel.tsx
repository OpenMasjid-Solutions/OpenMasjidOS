// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Globe, LayoutGrid } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { isRemoteSession } from '../../lib/apps';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { Button } from '../../console/Button';
import { Card } from '../../console/Card';
import { Confirm } from '../../console/Dialog';
import { Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { SaveBar } from '../../console/SaveBar';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { AppIcon } from '../../components/AppIcon';
import { BackupCodesDialog, EnrolDialog } from '../../components/TwoFactorPanel';
import { CardTitle, Group, Loaded, Row } from './shared';

/**
 * Why the tunnel turned recent requests away.
 *
 * This is the panel that answers "my public page says Not found and I cannot tell why".
 * Every one of those 404s is identical from outside on purpose, so this is the only place
 * the difference is visible, and it is behind a sign-in (from outside, one that passed the
 * second factor), which is what makes being specific here safe.
 */
function TunnelRefusals({ port }: { port: number }) {
  const { t } = useTranslation();
  // Only while someone is looking at this section; it is a diagnostic, not a monitor.
  const q = trpc.cloudflare.refusals.useQuery(undefined, { refetchInterval: 15_000 });
  const rows = q.data ?? [];
  if (rows.length === 0) return null;
  const total = rows.reduce((n, r) => n + r.count, 0);
  return (
    <Card title={<CardTitle icon={Globe}>{t('console.settings.blocked')}</CardTitle>}>
      <details className="st-more">
        <summary>{t('settings.cfRefusalsTitle', { count: total })}</summary>
        <p className="st-note">{t('settings.cfRefusalsHint')}</p>
        <ul className="st-refusals">
          {rows.map((r) => (
            <li key={r.ref}>
              <p>
                {r.reason === 'plain-http-no-host'
                  ? t('settings.cfRefusalPlainHttp')
                  : r.reason === 'app-not-shared'
                    ? t('settings.cfRefusalAppNotShared')
                    : r.reason === 'wrong-port'
                      ? t('settings.cfRefusalWrongPort', { port })
                      : r.reason === 'worker-at-bare-address'
                        ? t('settings.cfRefusalWorker')
                        : r.reason === 'no-app-at-path'
                          ? t('settings.cfRefusalNoApp')
                          : r.reason === 'app-fabric-lan-only'
                            ? t('settings.cfRefusalAppFabric')
                            : t('settings.cfRefusalLanOnly')}
                {r.count > 1 && <bdi> ×{r.count}</bdi>}
              </p>
              <p className="st-note">
                <bdi>
                  {r.host}
                  {r.path}
                </bdi>
              </p>
              {/* The reference is what someone seeing the error can read back to you, so it
                  stays in view. The rest is for whoever is asked to help: the Cloudflare ray
                  ties this to Cloudflare's own record of the request, including which of its
                  locations served it. */}
              <p className="st-note">
                {t('settings.cfRefusalRef')} <bdi className="st-code">{r.ref}</bdi>
              </p>
              <details className="c-details">
                <summary>{t('settings.cfRefusalDetails')}</summary>
                <p>
                  <bdi>{r.method}</bdi> · {r.wantsHtml ? t('settings.cfRefusalPage') : t('settings.cfRefusalData')}
                </p>
                {r.cfRay && (
                  <p>
                    {t('settings.cfRefusalRay')} <bdi className="st-code">{r.cfRay}</bdi>
                  </p>
                )}
                {r.agent && (
                  <p>
                    <bdi>{r.agent}</bdi>
                  </p>
                )}
              </details>
            </li>
          ))}
        </ul>
      </details>
    </Card>
  );
}

/** Cloudflare Tunnel: paste a token and an address once, and the masjid's apps are
 *  reachable from the internet. Apps read their public address over the Fabric
 *  (`GET /api/fabric/site`). */
export function CloudflarePanel() {
  const status = trpc.cloudflare.status.useQuery();
  return <Loaded query={status}>{(cf) => <Tunnel cf={cf} />}</Loaded>;
}

const bare = (path: string) => path.replace(/^\//, '');

function Tunnel({ cf }: { cf: RouterOutputs['cloudflare']['status'] }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const routes = trpc.cloudflare.routes.useQuery();
  const apps = routes.data?.apps ?? [];
  const installed = trpc.apps.list.useQuery();
  const port = routes.data?.ingressPort ?? 80;
  const refresh = () => utils.cloudflare.status.invalidate();

  const [domain, setDomain] = useState(cf.domain);
  const [token, setToken] = useState('');
  // The apps' address is sent only when edited: sending what the field held since the
  // page loaded put back an address another device had changed, and every shared app's
  // public links with it.
  const [domainEdited, setDomainEdited] = useState(false);
  /** What was typed for an app's own address, by app id, until it is saved. */
  const [paths, setPaths] = useState<Record<string, string>>({});
  const editedPaths = apps.filter((r) => r.exposed && paths[r.id] !== undefined && paths[r.id]!.trim() !== bare(r.path));
  const dirty = domainEdited || token !== '' || editedPaths.length > 0;

  // From outside, the tunnel's own controls (its switch, address, token and Remove) are
  // shown but locked: each can end the connection this window is using, and only someone at
  // the masjid could undo that. Switching off managing from outside stays possible from
  // there, as the way to shut the door in a hurry, and asks first. At the masjid it is
  // reversible with the control beside it, so it does not.
  const remote = isRemoteSession();
  const [cutOff, setCutOff] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [editing, setEditing] = useState(false);
  // Two-step sign-in can be set up from here, as the first step of managing from outside.
  const [enrolOpen, setEnrolOpen] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  // Publishing the DASHBOARD, as opposed to an app, asks first: it is the one switch here
  // whose effect is outside the masjid's building.
  const [remoteAdminAsk, setRemoteAdminAsk] = useState(false);

  const save = trpc.cloudflare.save.useMutation();
  const setPath = trpc.cloudflare.setPath.useMutation();
  const setEnabled = trpc.cloudflare.setEnabled.useMutation();
  const clear = trpc.cloudflare.clear.useMutation();
  const setRemoteAdmin = trpc.cloudflare.setRemoteAdmin.useMutation();
  const setExposed = trpc.cloudflare.setExposed.useMutation();
  // Saving restarts the tunnel, which takes a while: nothing can be typed that it would then clear.
  const saving = save.isPending || setPath.isPending;

  function undo() {
    setToken('');
    setDomain(cf.domain);
    setDomainEdited(false);
    setPaths({});
  }

  async function saveAll() {
    try {
      if (!remote && (domainEdited || token !== '')) {
        const r = await save.mutateAsync({
          domain: domainEdited ? domain.trim() : undefined,
          token: token.trim() || undefined,
        });
        setToken('');
        // Show what is stored now, as the server normalised it.
        setDomain(r.domain);
        setDomainEdited(false);
        setEditing(false);
        showToast(t('settings.cfSaved'));
      }
      for (const r of editedPaths) {
        // An emptied box asks for the default, the app's own name.
        const res = await setPath.mutateAsync({ id: r.id, path: paths[r.id]!.trim() });
        await utils.cloudflare.routes.invalidate();
        setPaths(({ [r.id]: _saved, ...rest }) => rest);
        showToast(t('settings.cfPathSaved', { path: res.path }));
      }
    } catch (e) {
      // What was typed stays, so a mistyped address can be corrected rather than retyped.
      showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
    }
    // On a refusal too, so the page says what is really stored.
    void refresh();
    void utils.cloudflare.routes.invalidate();
  }

  async function changeRemoteAdmin(enabled: boolean) {
    const r = await setRemoteAdmin.mutateAsync({ enabled });
    void refresh();
    showToast(r.remoteAdminActive ? t('settings.cfRemoteAdminOn') : t('settings.cfRemoteAdminOff'));
  }

  // Set up, and either working or deliberately off: nothing here needs doing, so the token and
  // address fold away behind "Edit tunnel". A tunnel that will not connect keeps them open
  // (the token is what to check), and so does anything typed and not saved.
  const settled = cf.hasToken && cf.domain !== '' && (cf.running || !cf.enabled);
  const showSetup = editing || !settled || domainEdited || token !== '';

  return (
    <>
      <Group title={t('settings.nav.remote')}>
        {!settled && <p className="st-note">{t('settings.remoteAccessHint')}</p>}
        <Row label={t('console.settings.tunnel')} hint={remote ? t('settings.cfAtMasjid') : undefined}>
          <Toggle
            checked={cf.enabled}
            disabled={remote || (!cf.hasToken && !cf.enabled)}
            onChange={async (enabled) => {
              await setEnabled.mutateAsync({ enabled });
              await refresh();
            }}
            label={t('console.settings.tunnel')}
          />
          <span role="status" className={cf.running ? 'st-ok' : cf.enabled ? 'st-warn' : 'st-note'}>
            {cf.running
              ? t('console.settings.connected')
              : !cf.hasToken
                ? t('settings.cfNoToken')
                : cf.enabled
                  ? t('settings.cfNotConnecting')
                  : t('settings.cfStopped')}
          </span>
          {settled && (
            <button
              type="button"
              className="c-link"
              aria-expanded={showSetup}
              onClick={() => {
                setEditing(!showSetup);
                // Closing puts back what was typed and not saved.
                setToken('');
                setDomain(cf.domain);
                setDomainEdited(false);
              }}
            >
              {showSetup ? t('settings.cfEditClose') : remote ? t('settings.cfDetails') : t('settings.cfEdit')}
            </button>
          )}
        </Row>
        {!showSetup && (
          <Row label={t('settings.address')}>
            <bdi className="st-value st-strong">{cf.domain}</bdi>
          </Row>
        )}
        {showSetup && (
          <>
            <FormRow label={t('settings.cfDomain')} hint={remote ? t('settings.cfAtMasjid') : t('settings.cfDomainHint')}>
              <Input
                placeholder="omos.example.org"
                dir="ltr"
                value={domain}
                onChange={(e) => {
                  setDomain(e.target.value);
                  setDomainEdited(true);
                }}
                disabled={remote}
                readOnly={saving}
              />
            </FormRow>
            <FormRow label={t('settings.cfToken')} hint={remote ? t('settings.cfTokenRemote') : t('settings.cfTokenHint')}>
              <Input
                type="password"
                placeholder={cf.hasToken ? t('console.settings.secretKept') : 'eyJ…'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                autoComplete="off"
                readOnly={saving}
                // From outside the server refuses a new token (a wrong one would cut this
                // window off), so the field says so instead of letting someone paste one.
                disabled={remote}
                title={remote ? t('settings.cfTokenRemote') : undefined}
              />
            </FormRow>
            {cf.hasToken && (
              <Row label={t('console.settings.removeTunnelLabel')} hint={remote ? t('settings.cfAtMasjid') : undefined}>
                <Button kind="danger" disabled={remote || clear.isPending} onClick={() => setRemoving(true)}>
                  {t('settings.cfClear')}
                </Button>
              </Row>
            )}
            {/* The exact fields to fill in at Cloudflare, step by step. */}
            <details className="st-more">
              <summary>{t('settings.cfGuideTitle')}</summary>
              <ol className="st-steps">
                <li>
                  {t('settings.cfStep1')}{' '}
                  <a className="c-link" href="https://one.dash.cloudflare.com/" target="_blank" rel="noopener noreferrer">
                    <bdi>Cloudflare Zero Trust</bdi>
                  </a>{' '}
                  {t('settings.cfStep1b')}
                </li>
                <li>{t('settings.cfStep2')}</li>
                <li>
                  {t('settings.cfStep3')}
                  <ul className="st-bullets">
                    <li>
                      {t('settings.cfStep3Host')}{' '}
                      <bdi className="st-code">{routes.data?.host || domain || t('settings.cfHostnameUnset')}</bdi>
                    </li>
                    <li>{t('settings.cfStep3Service', { port })}</li>
                  </ul>
                </li>
                <li>{t('settings.cfStep4')}</li>
              </ol>
              <p className="st-warn">{t('settings.cfHttpWarn', { port })}</p>
            </details>
          </>
        )}

        {/* Managing OpenMasjidOS itself from outside: a much bigger step than sharing an app,
            so it says what it means and refuses until two-step sign-in exists. The words come
            from `remoteAdminActive`, not the switch: the two disagree when the second factor is
            removed, and the page must not claim the dashboard is open when the platform has
            already closed it. */}
        <Row
          label={t('settings.cfRemoteAdmin')}
          hint={
            <>
              {cf.remoteAdmin && cf.remoteAdminBlocked === 'no-two-factor'
                ? t('settings.cfRemoteAdminStalled')
                : cf.remoteAdminBlocked === 'no-two-factor'
                  ? t('settings.cfRemoteAdminNeeds2fa')
                  : cf.remoteAdminBlocked === 'no-tunnel'
                    ? t('settings.cfRemoteAdminNeedsTunnel')
                    : t('settings.cfRemoteAdminHint')}
              {cf.remoteAdminActive && cf.domain && (
                <p>
                  <bdi>{t('settings.cfRemoteAdminAt', { url: `https://${cf.domain}/` })}</bdi>
                </p>
              )}
            </>
          }
        >
          <Toggle
            checked={cf.remoteAdmin}
            disabled={setRemoteAdmin.isPending || (!cf.remoteAdmin && cf.remoteAdminBlocked !== null)}
            onChange={(v) => (v ? setRemoteAdminAsk(true) : remote ? setCutOff(true) : changeRemoteAdmin(false))}
            label={t('settings.cfRemoteAdmin')}
          />
          {cf.remoteAdmin && (
            <span role="status" className={cf.remoteAdminActive ? 'st-ok' : 'st-bad'}>
              {cf.remoteAdminActive ? t('settings.statusOnline') : t('settings.statusOffline')}
            </span>
          )}
          {cf.remoteAdminBlocked === 'no-two-factor' && (
            <Button onClick={() => setEnrolOpen(true)}>{t('settings.cfRemoteAdminSetUp2fa')}</Button>
          )}
        </Row>
      </Group>

      {/* Which apps are shared, and where: the per-app consent switch. An admin who declined
          (or never saw) the question at install has to be able to find it here, so it is never
          folded away with the setup steps. */}
      <Card title={<CardTitle icon={LayoutGrid}>{t('console.settings.shared')}</CardTitle>}>
        <Loaded query={routes} rows={3}>
          {() =>
            apps.length === 0 ? (
              <p className="st-note">{t('console.settings.sharedNone')}</p>
            ) : (
              <>
                <div className="st-table st-table--stack">
                  <table className="c-table">
                    <thead>
                      <tr>
                        <th>{t('settings.cfColApp')}</th>
                        <th>{t('settings.cfColShared')}</th>
                        <th>{t('settings.cfColUrl')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {apps.map((r) => {
                        const app = installed.data?.find((a) => a.id === r.id);
                        return (
                          <tr key={r.id}>
                            <td>
                              <span className="c-cell">
                                {app && <AppIcon app={app} size={20} />}
                                <bdi>{r.name}</bdi>
                              </span>
                            </td>
                            <td>
                              <Toggle
                                checked={r.exposed}
                                onChange={async (exposed) => {
                                  const res = await setExposed.mutateAsync({ id: r.id, exposed });
                                  await utils.cloudflare.routes.invalidate();
                                  showToast(res.exposed ? t('settings.cfExposedOn') : t('settings.cfExposedOff'));
                                }}
                                label={t('console.settings.sharedNamed', { name: r.name })}
                              />
                            </td>
                            <td>
                              {r.exposed ? (
                                <span className="st-path" dir="ltr">
                                  <span>{routes.data?.host || t('settings.cfHostUnset')}/</span>
                                  <Input
                                    value={paths[r.id] ?? bare(r.path)}
                                    onChange={(e) => setPaths((p) => ({ ...p, [r.id]: e.target.value }))}
                                    aria-label={t('console.settings.pathNamed', { name: r.name })}
                                    readOnly={saving}
                                  />
                                </span>
                              ) : (
                                <span className="st-note">{t('settings.cfNotShared')}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="st-note st-card__foot">{t('settings.cfRoutesHint')}</p>
              </>
            )
          }
        </Loaded>
      </Card>

      <TunnelRefusals port={port} />

      <SaveBar dirty={dirty} saving={saving} onSave={() => void saveAll()} onUndo={undo} />

      <Confirm
        open={removing}
        onClose={() => setRemoving(false)}
        title={t('console.settings.removeTunnelTitle')}
        body={t('console.settings.removeTunnelBody')}
        action={t('settings.cfClear')}
        danger
        onConfirm={async () => {
          await clear.mutateAsync();
          setEditing(false);
          setToken('');
          void refresh();
          showToast(t('settings.cfCleared'));
        }}
      />

      {/* From outside, turning managing from outside off ends this window's connection, and
          only the masjid can undo it. */}
      <Confirm
        open={cutOff}
        onClose={() => setCutOff(false)}
        title={t('settings.cfCutOffAdminTitle')}
        body={
          <div className="st-stack">
            <p>{t('settings.cfCutOffAdminBody')}</p>
            <p>{t('settings.cfCutOffCost')}</p>
          </div>
        }
        action={t('common.turnOff')}
        danger
        onConfirm={() => changeRemoteAdmin(false)}
      />

      {/* Two-step sign-in, set up without leaving for Account. Once the backup codes are kept,
          it goes on to the question the admin came for: still asked, never assumed. */}
      <EnrolDialog
        open={enrolOpen}
        active={cf.twoFactor}
        onClose={() => setEnrolOpen(false)}
        onEnrolled={(c) => {
          setEnrolOpen(false);
          setCodes(c);
          void refresh();
          void utils.auth.twoFactor.status.invalidate();
        }}
      />
      <BackupCodesDialog
        codes={codes}
        replacing={false}
        onDone={() => {
          setCodes(null);
          if (cf.enabled && !cf.remoteAdmin) setRemoteAdminAsk(true);
        }}
      />

      {/* Turning it ON: after this the sign-in page answers to anyone on the internet who knows
          the address. It says that plainly, and says what two-step sign-in is really
          protecting, rather than listing reassurances. */}
      <Confirm
        open={remoteAdminAsk}
        onClose={() => setRemoteAdminAsk(false)}
        title={t('settings.cfRemoteAdminAskTitle')}
        body={
          <div className="st-stack">
            <p>
              {t('settings.cfRemoteAdminAskBody', {
                url: cf.domain ? `https://${cf.domain}/` : t('settings.cfRemoteAdminYourAddress'),
              })}
            </p>
            <ul className="st-bullets">
              <li>{t('settings.cfRemoteAdminAsk1')}</li>
              <li>{t('settings.cfRemoteAdminAsk2')}</li>
              <li>{t('settings.cfRemoteAdminAsk3')}</li>
            </ul>
            <p>{t('settings.cfRemoteAdminAskLan')}</p>
          </div>
        }
        action={t('settings.cfRemoteAdminAskConfirm')}
        onConfirm={() => changeRemoteAdmin(true)}
      />
    </>
  );
}
