// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, Pencil, X, ShieldCheck, Trash2, ExternalLink, Globe } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { Toggle } from '../../components/Toggle';
import { Modal } from '../../components/Modal';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { BackupCodesDialog, EnrolDialog } from '../../components/TwoFactorPanel';
import { isRemoteSession } from '../../lib/apps';
import { useToast } from '../../components/ToastProvider';
import { errorText } from '../../lib/errors';
import { StatusDot, Field } from './shared';

/**
 * Why the tunnel turned recent requests away.
 *
 * This is the panel that answers "my public page says Not found and I cannot tell why".
 * Every one of those 404s is identical from outside on purpose, so this is the only place
 * the difference is visible — and it is behind a sign-in (from outside, one that passed the
 * second factor), which is what makes being specific here safe.
 */
function TunnelRefusals({ port }: { port: number }) {
  const { t } = useTranslation();
  // Only while someone is looking at this panel; it is a diagnostic, not a monitor.
  const q = trpc.cloudflare.refusals.useQuery(undefined, { refetchInterval: 15_000 });
  const rows = q.data ?? [];
  if (rows.length === 0) return null;
  const total = rows.reduce((n, r) => n + r.count, 0);
  return (
    <details className="cf-guide" style={{ marginBlockStart: '0.9rem', borderBlockStart: '1px solid var(--color-border)', paddingBlockStart: '0.8rem' }}>
      <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{t('settings.cfRefusalsTitle', { total })}</summary>
      <div className="setting-row__hint" style={{ marginBlock: '0.4rem 0.6rem' }}>{t('settings.cfRefusalsHint')}</div>
      {rows.map((r) => (
        <div key={r.ref} style={{ paddingBlock: '0.6rem', borderBlockStart: '1px solid var(--color-border)', fontSize: '0.88rem' }}>
          <div>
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
            {r.count > 1 ? ` \u00d7${r.count}` : ''}
          </div>
          <div className="setting-row__hint" style={{ overflowWrap: 'anywhere' }}>
            {r.host}
            {r.path}
          </div>
          {/* The reference is what someone seeing the error can read back to you, so it stays in
              view; the rest is for whoever is asked to help. The Cloudflare ray ties this to
              Cloudflare's own record of the request — including which of its locations served
              it, which is the obvious suspect when the same page works for one visitor and
              not another. */}
          <div className="setting-row__hint">
            {t('settings.cfRefusalRef')} <code>{r.ref}</code>
          </div>
          <details className="setting-row__hint">
            <summary style={{ cursor: 'pointer' }}>{t('settings.cfRefusalDetails')}</summary>
            <div style={{ overflowWrap: 'anywhere', marginBlockStart: '0.2rem' }}>
              {r.method} · {r.wantsHtml ? t('settings.cfRefusalPage') : t('settings.cfRefusalData')}
              {r.cfRay ? (
                <div>
                  {t('settings.cfRefusalRay')} <code>{r.cfRay}</code>
                </div>
              ) : null}
              {r.agent ? <div>{r.agent}</div> : null}
            </div>
          </details>
        </div>
      ))}
    </details>
  );
}

/** Cloudflare Tunnel — paste a token + domain once; the OS runs cloudflared so the
 *  masjid's apps are reachable from the internet. Apps read their public URL via the
 *  Fabric (`GET /api/fabric/site`). */
export function CloudflarePanel() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const status = trpc.cloudflare.status.useQuery();
  const routes = trpc.cloudflare.routes.useQuery();
  const refresh = () => utils.cloudflare.status.invalidate();
  const cf = status.data;

  const [domain, setDomain] = useState('');
  const [token, setToken] = useState('');
  // The apps' address is sent only when edited: sending what the field held since the
  // page loaded put back an address another device had changed — every shared app's
  // public links with it.
  const [domainEdited, setDomainEdited] = useState(false);
  // From outside, the tunnel's own controls — its switch, address, token and Remove — are
  // shown but locked: each can end the connection this window is using, and only someone at
  // the masjid could undo that. Switching off managing from outside stays possible from
  // there, as the way to shut the door in a hurry, and asks first. At the masjid it is
  // reversible with the control beside it, so it does not (ConfirmDialog's own rule).
  const remote = isRemoteSession();
  const [cutOff, setCutOff] = useState(false);
  const [editing, setEditing] = useState(false);
  // Two-step sign-in can be set up from here, as the first step of managing from outside.
  const [enrolOpen, setEnrolOpen] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const seeded = useRef(false);
  useEffect(() => {
    if (cf && !seeded.current) {
      setDomain(cf.domain);
      seeded.current = true;
    }
  }, [cf]);

  const save = trpc.cloudflare.save.useMutation({
    onSuccess: (r) => {
      setToken('');
      // Show what is stored now, as the server normalised it.
      setDomain(r.domain);
      setDomainEdited(false);
      setEditing(false);
      refresh();
      // The shared-apps table and the setup guide print the apps' address too.
      utils.cloudflare.routes.invalidate();
      toast(t('settings.cfSaved'), 'success');
    },
    // Refresh the status on a refusal too, so it says what is actually stored. The fields
    // keep what was typed, so a mistyped address can be corrected rather than retyped.
    onError: (e) => { refresh(); toast(errorText(e, t('errors.generic')), 'error'); },
  });
  const setEnabled = trpc.cloudflare.setEnabled.useMutation({
    onSuccess: refresh,
    onError: (e) => toast(errorText(e, t('errors.generic')), 'error'),
  });
  const clear = trpc.cloudflare.clear.useMutation({
    onSuccess: () => { setEditing(false); setToken(''); refresh(); toast(t('settings.cfCleared'), 'success'); },
    onError: (e) => toast(errorText(e, t('errors.generic')), 'error'),
  });
  const setPath = trpc.cloudflare.setPath.useMutation({
    onSuccess: (r) => { utils.cloudflare.routes.invalidate(); toast(t('settings.cfPathSaved', { path: r.path }), 'success'); },
    onError: (e) => toast(errorText(e, t('errors.generic')), 'error'),
  });
  // Publishing the DASHBOARD, as opposed to an app. Turning it on opens a
  // confirmation first — this is the one switch on the page whose effect is
  // outside the masjid's building, so it must not happen on a single stray click.
  const [remoteAdminAsk, setRemoteAdminAsk] = useState(false);
  const setRemoteAdmin = trpc.cloudflare.setRemoteAdmin.useMutation({
    onSuccess: (r) => {
      refresh();
      setRemoteAdminAsk(false);
      setCutOff(false);
      toast(r.remoteAdminActive ? t('settings.cfRemoteAdminOn') : t('settings.cfRemoteAdminOff'), 'success');
    },
    onError: (e) => toast(errorText(e, t('errors.generic')), 'error'),
  });
  const setExposed = trpc.cloudflare.setExposed.useMutation({
    onSuccess: (r) => {
      utils.cloudflare.routes.invalidate();
      toast(r.exposed ? t('settings.cfExposedOn') : t('settings.cfExposedOff'), 'success');
    },
    onError: (e) => toast(errorText(e, t('errors.generic')), 'error'),
  });

  if (!cf) return null;
  const tokenSet = cf.hasToken;
  // Set up, and either working or deliberately off: nothing here needs doing, so the token and
  // address fold away behind "Edit tunnel". A tunnel that will not connect keeps them open —
  // the token is what to check — and so does anything typed and not saved.
  const settled = tokenSet && cf.domain !== '' && (cf.running || !cf.enabled);
  const showSetup = editing || !settled || domainEdited || token !== '';

  return (
    <section className="glass-raised panel">
      <h2 className="panel-title" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
        <Globe size={18} /> {t('settings.remoteAccess')}
      </h2>
      {!settled && (
        <p className="setting-row__hint" style={{ marginBlockEnd: '0.5rem' }}>{t('settings.remoteAccessHint')}</p>
      )}

      <div className="setting-row">
        <div className="setting-row__text">
          <div className="setting-row__title" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
            <StatusDot online={cf.enabled ? cf.running : undefined} />
            {t('settings.cfEnable')}
          </div>
          <div className="setting-row__hint">
            {cf.running
              ? cf.domain
                ? t('settings.cfRunningAt', { domain: cf.domain })
                : t('settings.cfRunning')
              : !cf.hasToken
                ? t('settings.cfNoToken')
                : cf.enabled
                  ? t('settings.cfNotConnecting')
                  : t('settings.cfStopped')}
          </div>
          {remote && <div className="setting-row__hint">{t('settings.cfAtMasjid')}</div>}
        </div>
        <Toggle
          checked={cf.enabled}
          disabled={remote || setEnabled.isPending}
          onChange={(v) => setEnabled.mutate({ enabled: v })}
          label={t('settings.cfEnable')}
        />
      </div>

      {settled && (
        <button
          className="btn btn--sm"
          style={{ marginBlockStart: '0.7rem' }}
          aria-expanded={showSetup}
          aria-controls="cf-setup"
          onClick={() => {
            setEditing(!showSetup);
            // Closing puts back what was typed and not saved.
            setToken('');
            setDomain(cf.domain);
            setDomainEdited(false);
          }}
        >
          {showSetup ? <X size={14} /> : remote ? <ChevronDown size={14} /> : <Pencil size={14} />}
          {showSetup ? t('settings.cfEditClose') : remote ? t('settings.cfDetails') : t('settings.cfEdit')}
        </button>
      )}

      {showSetup && (
      <div id="cf-setup">
      <div className="setting-row" style={{ flexWrap: 'wrap' }}>
        <div className="setting-row__text" style={{ minWidth: '14rem' }}>
          <div className="setting-row__title">{t('settings.cfDomain')}</div>
          <div className="setting-row__hint">{remote ? t('settings.cfAtMasjid') : t('settings.cfDomainHint')}</div>
        </div>
        <input
          className="input glass-inset"
          style={{ maxWidth: '16rem' }}
          placeholder="omos.example.org"
          aria-label={t('settings.cfDomain')}
          value={domain}
          onChange={(e) => {
            setDomain(e.target.value);
            setDomainEdited(true);
          }}
          disabled={remote}
        />
      </div>

      <Field label={t('settings.cfToken')}>
        {(id) => (
          <>
            <input
              id={id}
              className="input glass-inset"
              type="password"
              style={{ fontFamily: 'ui-monospace, monospace' }}
              placeholder={tokenSet ? t('settings.cfTokenSet') : 'eyJ…'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete="off"
              // From outside the server refuses a new token (a wrong one would cut this
              // window off), so the field says so instead of letting someone paste one.
              disabled={remote}
              title={remote ? t('settings.cfTokenRemote') : undefined}
            />
            <div className="setting-row__hint">{remote ? t('settings.cfTokenRemote') : t('settings.cfTokenHint')}</div>
          </>
        )}
      </Field>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBlockStart: '0.6rem' }}>
        <button
          className="btn btn--primary"
          disabled={remote || save.isPending}
          onClick={() =>
            save.mutate({
              domain: domainEdited ? domain.trim() : undefined,
              token: token.trim() || undefined,
            })
          }
        >
          <Check size={15} /> {save.isPending ? t('settings.cfSaving') : t('settings.cfSave')}
        </button>
        {cf.hasToken && (
          <button className="btn" disabled={remote || clear.isPending} onClick={() => clear.mutate()}>
            <Trash2 size={15} /> {t('settings.cfClear')}
          </button>
        )}
        {remote && <span className="setting-row__hint" style={{ alignSelf: 'center' }}>{t('settings.cfAtMasjid')}</span>}
      </div>

      {/* Guided, step-by-step setup with the exact Cloudflare fields. */}
      <details className="cf-guide" style={{ marginBlockStart: '0.9rem', borderBlockStart: '1px solid var(--color-border)', paddingBlockStart: '0.8rem' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>{t('settings.cfGuideTitle')}</summary>
        <ol style={{ margin: '0.6rem 0 0', paddingInlineStart: '1.2rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', lineHeight: 1.55, color: 'var(--color-ink)' }}>
          <li>
            {t('settings.cfStep1')}{' '}
            <a href="https://one.dash.cloudflare.com/" target="_blank" rel="noopener noreferrer" style={{ color: 'var(--color-primary)', whiteSpace: 'nowrap' }}>
              Cloudflare Zero Trust <ExternalLink size={12} style={{ verticalAlign: 'middle' }} />
            </a>{' '}
            {t('settings.cfStep1b')}
          </li>
          <li>{t('settings.cfStep2')}</li>
          <li>
            {t('settings.cfStep3')}
            <ul style={{ margin: '0.35rem 0 0', paddingInlineStart: '1.1rem', color: 'var(--color-ink-muted)' }}>
              <li>{t('settings.cfStep3Host')} <code>{routes.data?.host || domain || t('settings.cfHostnameUnset')}</code></li>
              <li>{t('settings.cfStep3Service', { port: routes.data?.ingressPort ?? 80 })}</li>
            </ul>
          </li>
          <li>{t('settings.cfStep4')}</li>
        </ol>

        <p
          className="setting-row__hint"
          style={{ marginBlockStart: '0.5rem', color: 'var(--color-gold, #F59E0B)', fontWeight: 600 }}
        >
          {t('settings.cfHttpWarn', { port: routes.data?.ingressPort ?? 80 })}
        </p>
      </details>
      </div>
      )}

      {/* Managing OpenMasjidOS itself from outside — a much bigger step than sharing
          an app, so it says what it means and refuses until two-step sign-in exists.
          `remoteAdminActive` rather than the switch: the two disagree when the second
          factor is removed, and the screen must not claim the dashboard is published
          when the platform has already closed it. */}
      <div style={{ marginBlockStart: '0.9rem', borderBlockStart: '1px solid var(--color-border)', paddingBlockStart: '0.8rem' }}>
        <div className="setting-row">
          <div className="setting-row__text">
            <div className="setting-row__title" style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
              <StatusDot online={cf.remoteAdmin ? cf.remoteAdminActive : undefined} />
              {t('settings.cfRemoteAdmin')}
            </div>
            <div className="setting-row__hint">
              {/* Switched on, then two-step sign-in turned off: say THAT, rather than
                  "set it up first" to someone who had it on a moment ago. The button to
                  set it up again is below either way. */}
              {cf.remoteAdmin && cf.remoteAdminBlocked === 'no-two-factor'
                ? t('settings.cfRemoteAdminStalled')
                : cf.remoteAdminBlocked === 'no-two-factor'
                  ? t('settings.cfRemoteAdminNeeds2fa')
                  : cf.remoteAdminBlocked === 'no-tunnel'
                    ? t('settings.cfRemoteAdminNeedsTunnel')
                    : t('settings.cfRemoteAdminHint')}
            </div>
          </div>
          <Toggle
            checked={cf.remoteAdmin}
            disabled={setRemoteAdmin.isPending || (!cf.remoteAdmin && cf.remoteAdminBlocked !== null)}
            onChange={(v) =>
              v ? setRemoteAdminAsk(true) : remote ? setCutOff(true) : setRemoteAdmin.mutate({ enabled: false })
            }
            label={t('settings.cfRemoteAdmin')}
          />
        </div>
        {cf.remoteAdminBlocked === 'no-two-factor' && (
          <button className="btn btn--primary" style={{ marginBlockStart: '0.5rem' }} onClick={() => setEnrolOpen(true)}>
            <ShieldCheck size={15} /> {t('settings.cfRemoteAdminSetUp2fa')}
          </button>
        )}
        {cf.remoteAdminActive && cf.domain && (
          <p className="setting-row__hint" style={{ marginBlockStart: '0.5rem' }}>
            {t('settings.cfRemoteAdminAt', { url: `https://${cf.domain}/` })}
          </p>
        )}
      </div>

      {/* Which apps are shared, and where. This is the per-app consent switch — it
          lives OUTSIDE the collapsed setup guide on purpose: an admin who declined
          (or never saw) the question at install has to be able to find it here, and
          a control hidden behind "How to set this up" is a control nobody finds. */}
      {(routes.data?.apps.length ?? 0) > 0 && (
        <div style={{ marginBlockStart: '0.9rem', borderBlockStart: '1px solid var(--color-border)', paddingBlockStart: '0.8rem' }}>
          <div className="setting-row__title" style={{ marginBlockEnd: '0.3rem' }}>{t('settings.cfRoutesTitle')}</div>
          <div style={{ overflowX: 'auto' }}>
            <table className="cf-routes" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <thead>
                <tr style={{ textAlign: 'start', color: 'var(--color-ink-muted)' }}>
                  <th style={{ textAlign: 'start', paddingBlock: '0.25rem', paddingInlineEnd: '0.6rem' }}>{t('settings.cfColApp')}</th>
                  <th style={{ textAlign: 'start', paddingBlock: '0.25rem', paddingInlineEnd: '0.6rem' }}>{t('settings.cfColShared')}</th>
                  <th style={{ textAlign: 'start', padding: '0.25rem 0' }}>{t('settings.cfColUrl')}</th>
                </tr>
              </thead>
              <tbody>
                {routes.data?.apps.map((r) => (
                  <tr key={r.id} style={{ borderBlockStart: '1px solid var(--color-border)' }}>
                    <td style={{ paddingBlock: '0.3rem', paddingInlineEnd: '0.6rem' }}>{r.name}</td>
                    <td style={{ paddingBlock: '0.3rem', paddingInlineEnd: '0.6rem' }}>
                      <Toggle
                        checked={r.exposed}
                        onChange={(v) => setExposed.mutate({ id: r.id, exposed: v })}
                        label={`${r.name} — ${t('settings.cfColShared')}`}
                      />
                    </td>
                    <td style={{ padding: '0.3rem 0', fontFamily: 'ui-monospace, monospace', whiteSpace: 'nowrap' }}>
                      {r.exposed ? (
                        <>
                          https://{routes.data?.host || t('settings.cfHostUnset')}/
                          <input
                            className="input glass-inset"
                            style={{ width: '7rem', padding: '0.12rem 0.4rem', fontFamily: 'ui-monospace, monospace' }}
                            defaultValue={r.path.replace(/^\//, '')}
                            aria-label={`${r.name} — ${t('settings.cfColPath')}`}
                            // The box always ends up saying what is stored: the address as
                            // the server tidied it, or the old one back after a refusal. An
                            // emptied box asks for the default (the app's own name).
                            onBlur={(e) => {
                              const box = e.currentTarget;
                              const stored = r.path.replace(/^\//, '');
                              const v = box.value.trim();
                              if (v === stored) return;
                              setPath.mutate(
                                { id: r.id, path: v },
                                {
                                  onSuccess: (res) => { box.value = res.path.replace(/^\//, ''); },
                                  onError: () => { box.value = stored; },
                                },
                              );
                            }}
                          />
                        </>
                      ) : (
                        // A sentence, not an address: it wraps, in the body face. The cell's
                        // nowrap monospace is for the address branch above, and this text
                        // under it forced the whole table to scroll sideways on a phone.
                        <span style={{ color: 'var(--color-ink-muted)', fontFamily: 'var(--font-sans)', whiteSpace: 'normal' }}>
                          {t('settings.cfNotShared')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="setting-row__hint" style={{ marginBlockStart: '0.4rem' }}>{t('settings.cfRoutesHint')}</div>
        </div>
      )}

      <TunnelRefusals port={routes.data?.ingressPort ?? 80} />

      {/* From outside, turning managing from outside off ends this window's connection, and
          only the masjid can undo it. */}
      <ConfirmDialog
        open={cutOff}
        onClose={() => setCutOff(false)}
        onConfirm={() => setRemoteAdmin.mutate({ enabled: false })}
        title={t('settings.cfCutOffAdminTitle')}
        body={t('settings.cfCutOffAdminBody')}
        cost={t('settings.cfCutOffCost')}
        confirmLabel={t('common.turnOff')}
        pending={setRemoteAdmin.isPending}
      />

      {/* Two-step sign-in, set up without leaving for Settings → Account. Once the backup codes
          are kept, it goes on to the question the admin came for — still asked, never assumed. */}
      <EnrolDialog
        open={enrolOpen}
        active={cf.twoFactor}
        onClose={() => setEnrolOpen(false)}
        onEnrolled={(c) => {
          setEnrolOpen(false);
          setCodes(c);
          refresh();
          utils.auth.twoFactor.status.invalidate();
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

      {/* Turning remote administration ON. A dialog rather than a toggle that just
          fires, because the effect is outside the building: after this, the
          masjid's sign-in page answers to anyone on the internet who knows the
          address. It says that plainly, and it says what two-step sign-in is
          actually protecting, rather than listing reassurances. */}
      <Modal
        open={remoteAdminAsk}
        onClose={() => setRemoteAdminAsk(false)}
        title={t('settings.cfRemoteAdminAskTitle')}
      >
        <p>
          {t('settings.cfRemoteAdminAskBody', {
            url: cf.domain ? `https://${cf.domain}/` : t('settings.cfRemoteAdminYourAddress'),
          })}
        </p>
        <ul style={{ margin: '0.85rem 0', paddingInlineStart: '1.1rem', display: 'grid', gap: '0.4rem' }}>
          <li>{t('settings.cfRemoteAdminAsk1')}</li>
          <li>{t('settings.cfRemoteAdminAsk2')}</li>
          <li>{t('settings.cfRemoteAdminAsk3')}</li>
        </ul>
        <p className="setting-row__hint">{t('settings.cfRemoteAdminAskLan')}</p>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBlockStart: '1rem' }}>
          <button
            className="btn btn--primary"
            disabled={setRemoteAdmin.isPending}
            onClick={() => setRemoteAdmin.mutate({ enabled: true })}
          >
            <Globe size={15} />{' '}
            {setRemoteAdmin.isPending ? t('common.working') : t('settings.cfRemoteAdminAskConfirm')}
          </button>
          <button className="btn" onClick={() => setRemoteAdminAsk(false)}>{t('common.cancel')}</button>
        </div>
      </Modal>
    </section>
  );
}
