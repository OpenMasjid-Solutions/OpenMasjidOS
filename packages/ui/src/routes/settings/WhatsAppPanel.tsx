// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { Download, ExternalLink, RefreshCw, ScrollText } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { isRemoteSession, openApp } from '../../lib/apps';
import { errorText } from '../../lib/errors';
import { formatPhone } from '../../lib/phone';
import type { RouterOutputs } from '../../lib/types';
import { AppLogs } from '../../components/AppLogs';
import { PhoneField } from '../../components/PhoneField';
import { useWindows } from '../../components/Windows';
import { Button } from '../../console/Button';
import { Confirm, Dialog } from '../../console/Dialog';
import { Checkbox, Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { SaveBar } from '../../console/SaveBar';
import { Segmented } from '../../console/Segmented';
import { StatusDot } from '../../console/StatusDot';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { Group, Loaded, Row } from './shared';
import { WhatsAppGroups } from './WhatsAppGroups';
import { WhatsAppCommands } from './WhatsAppCommands';

type WhatsAppConfig = RouterOutputs['whatsapp']['get'];

/** WhatsApp gateway (OpenWA). The admin installs OpenWA from the App Store, pastes the
 *  API key + session id it was configured with, links the phone with a pairing code, and
 *  every alert/app message then flows through the platform's paced queue. The API key is
 *  write-only here: the server returns an "is set" flag, never the value. */
export function WhatsAppPanel() {
  const cfg = trpc.whatsapp.get.useQuery();
  return <Loaded query={cfg}>{(data) => <WhatsApp cfg={data} />}</Loaded>;
}

/** One line per distinct state: "gateway down", "nothing created yet" and "created but not
 *  linked" have different fixes, so they must read differently. */
function stateSentence(s: RouterOutputs['whatsapp']['status'], t: TFunction): string {
  switch (s.state) {
    // How many are waiting is part of "ready" only. In every other state a backlog is
    // counted in the held-messages notice, which shows whenever anything is waiting.
    case 'ready':
      return t('settings.whatsappStateReady', { count: s.queued });
    case 'pending':
      return t('settings.whatsappStateNotLinked');
    case 'no-session':
      return t('settings.whatsappStateNoSession');
    case 'problem':
      return t('settings.whatsappStateProblem', { detail: s.detail });
    case 'bad-key':
      return t('settings.whatsappStateBadKey');
    // The reason is the whole message here: "OpenWA is not installed" and "nothing is
    // listening at the gateway address" have different fixes.
    case 'unreachable':
      return t('settings.whatsappStateUnreachable', { detail: s.detail });
    default:
      return t('settings.whatsappStateOff');
  }
}

const boxesOf = (d: { baseUrl: string; sessionName: string }) => ({ baseUrl: d.baseUrl, sessionName: d.sessionName });

function WhatsApp({ cfg }: { cfg: WhatsAppConfig }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const windows = useWindows();
  const failed = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
  const [pairing, setPairing] = useState<string | null>(null);
  // While a pairing code is on screen the admin is standing at their phone typing it
  // in, and the only thing they want to know is whether it worked. A one-minute poll
  // meant reloading the page to find out. Fast only during that window: every poll is
  // an HTTP call to the gateway.
  const status = trpc.whatsapp.status.useQuery(undefined, {
    refetchInterval: pairing ? 3_000 : 60_000,
  });

  const [provider, setProvider] = useState(cfg.provider);
  // What the boxes were filled with. Save sends only what differs from it, so a change
  // made on another device since is not put back.
  const [was, setWas] = useState(() => boxesOf(cfg));
  const [form, setForm] = useState(was);
  const [apiKey, setApiKey] = useState('');

  const [linkPhone, setLinkPhone] = useState('');
  const [askEnable, setAskEnable] = useState(false);
  // Turning it OFF asks a question rather than acting, because there are two different
  // "off"s and only the admin knows which they mean (see the dialog below).
  const [askDisable, setAskDisable] = useState(false);
  const [deleteAll, setDeleteAll] = useState(false);
  const [askUnlink, setAskUnlink] = useState(false);
  /**
   * Set whenever we did NOT get a positive confirmation that WhatsApp released the device.
   *
   * Note this is `!unlinked`, not `stillLinked`. There are two ways to fail (the gateway
   * answered 502: it tried and could not confirm; or the gateway could not be reached at
   * all) and only the first sets `stillLinked`. Branching on `stillLinked` therefore
   * treated "we never even asked" as success, which is the worst of the three outcomes:
   * the container is about to be deleted, so after that nothing in this dashboard can ever
   * revoke the device sitting in the masjid's WhatsApp → Linked devices list.
   */
  const [unlinkWarning, setUnlinkWarning] = useState(false);
  // Setup / Groups / Commands. Local state rather than the URL: these are three views of
  // one connection, not three places, and the section itself is already addressable as
  // /settings/messaging/whatsapp, which is the link anything outside this panel actually wants.
  const [waTab, setWaTab] = useState<'setup' | 'groups' | 'commands'>('setup');
  // What is waiting in the queue: during an outage, the number the admin is watching.
  // Only while WhatsApp is on: off, nothing is held and there is no box to show it in.
  const held = trpc.whatsapp.held.useQuery(undefined, { refetchInterval: 60_000, enabled: provider !== 'none' });
  const [askDiscard, setAskDiscard] = useState(false);
  /** The gateway's own last words when a start attempt did not stick. */
  const [gatewayCrash, setGatewayCrash] = useState<string | null>(null);
  // A code nobody typed in is dead within a couple of minutes, and while one is on screen
  // the gateway is asked for news every three seconds, so it does not stay up for ever.
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => setPairing(null), 3 * 60_000);
    return () => clearTimeout(timer);
  }, [pairing]);
  // The pairing code stops being useful the instant the phone is linked, and leaving
  // it on screen is what made "did that work?" a page reload.
  useEffect(() => {
    if (pairing && status.data?.state === 'ready') {
      setPairing(null);
      // A fresh link supersedes any earlier "we could not confirm the unlink" notice:
      // whatever was or was not released before, this phone is the one attached now.
      setUnlinkWarning(false);
      showToast(t('settings.whatsappLinkedNow'));
      void utils.whatsapp.get.invalidate();
    }
    // `utils`/`t` are stable for the life of the panel.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pairing, status.data?.state]);

  function refresh() {
    void utils.whatsapp.get.invalidate();
    void utils.whatsapp.status.invalidate();
  }

  const save = trpc.whatsapp.save.useMutation({
    onMutate: () => ({ form, apiKey }),
    onSuccess: (r, _sent, pressed) => {
      // What is stored now, the switch included, so it is on only once turning it on
      // has actually been accepted. Anything typed since Save was pressed stays.
      setProvider(r.provider);
      setWas(boxesOf(r));
      setForm((now) => (now === pressed.form ? boxesOf(r) : now));
      setApiKey((now) => (now === pressed.apiKey ? '' : now));
      refresh();
      // Turning the feature on or off changes whether the gateway app is listed at all,
      // so the store's cached catalog is now stale.
      void utils.store.catalog.invalidate();
      showToast(t('settings.whatsappSaved'));
    },
  });
  const link = trpc.whatsapp.link.useMutation({
    onSuccess: (r) => {
      setPairing(r.code ?? null);
      refresh();
    },
    onError: failed,
  });
  const test = trpc.whatsapp.test.useMutation({
    onSuccess: () => showToast(t('settings.whatsappTestSent')),
    onError: failed,
  });
  const disable = trpc.whatsapp.disable.useMutation({
    onSuccess: (r) => {
      setAskDisable(false);
      setDeleteAll(false);
      if (r.deleted) {
        // The boxes are filled ONCE and then owned here, so after a delete they still hold
        // the old address and connection name, and one press of Save would write them
        // straight back. Emptying them is what makes the delete actually stick.
        const empty = { baseUrl: '', sessionName: '' };
        setProvider('none');
        setWas(empty);
        setForm(empty);
        setApiKey('');
        setLinkPhone('');
        setPairing(null);
        setGatewayCrash(null);
        // Said plainly rather than as a success tick: unless WhatsApp positively confirmed
        // it released the device, the masjid has to go and remove it on the phone itself.
        //
        // Keyed on `!r.unlinked`, NOT on `r.stillLinked`. Only a 502 sets `stillLinked`;
        // an unreachable gateway, which is a common reason to be deleting in the first
        // place, sets neither, and used to fall through to the clean success message. The
        // container is gone by then, so that was the one outcome where the admin most
        // needed telling and was told the opposite.
        const confirmed = r.unlinked;
        showToast(confirmed ? t('settings.whatsappDeleted') : t('settings.whatsappDeletedStillLinked'), {
          tone: confirmed ? 'ok' : 'bad',
        });
        // The toast is transient and this instruction is the only way back to a clean
        // phone, so it also stays on the panel until they link something again.
        setUnlinkWarning(!confirmed);
      } else {
        setProvider('none');
        showToast(t('settings.whatsappTurnedOff'));
      }
      refresh();
      // The trustee list and the gateway's App Store visibility both change on a delete.
      void utils.commands.invalidate();
      void utils.store.catalog.invalidate();
      void utils.apps.invalidate();
    },
    onError: failed,
  });
  const unlink = trpc.whatsapp.unlink.useMutation({
    onSuccess: (r) => {
      // `!r.unlinked`, not `r.stillLinked`: see the state declaration. A 502 is not the
      // only way to end up still linked; not reaching the gateway at all is the other.
      const confirmed = r.unlinked;
      setUnlinkWarning(!confirmed);
      setLinkPhone('');
      // A failure gets the notice rather than a toast, because a toast is gone in seconds
      // and the instruction it carries is the only route back to a clean phone.
      if (confirmed) showToast(t('settings.whatsappUnlinked'));
      refresh();
    },
  });
  const releaseHeld = trpc.whatsapp.releaseHeld.useMutation({
    onSuccess: (r) => {
      showToast(t('settings.whatsappHeldReleased', { count: r.released }));
      void utils.whatsapp.held.invalidate();
      void utils.whatsapp.status.invalidate();
    },
    onError: failed,
  });
  const discardHeld = trpc.whatsapp.discardHeld.useMutation({
    onSuccess: (r) => {
      showToast(t('settings.whatsappHeldDiscarded', { count: r.discarded }));
      void utils.whatsapp.held.invalidate();
    },
  });
  const restartGateway = trpc.whatsapp.restartGateway.useMutation({
    onSuccess: (r) => {
      // Only clear the previous failure when this attempt actually held, otherwise
      // the panel would flash back to looking healthy while the container restarts.
      setGatewayCrash(r.ok ? null : (r.output ?? null));
      if (r.unchecked) showToast(t('settings.whatsappGatewayUnchecked'));
      else if (r.ok) showToast(t('settings.whatsappGatewayStarted'));
      refresh();
    },
    onError: failed,
  });

  const s = status.data;
  const gw = cfg.gateway;
  const on = provider !== 'none';
  const remote = isRemoteSession();

  /** Which phone the gateway is actually attached to right now, if any. Deliberately
   *  `state === 'ready'` AND a number: `pending` and `problem` can also carry a phone (a
   *  linked-then-disconnected handset), and calling that "linked and sending" would be a
   *  lie on the one panel an admin checks when messages stop. */
  const linkedPhone = s?.state === 'ready' && s.phone ? s.phone : null;

  /**
   * Groups and Commands only exist once a phone is linked, so the tabs only appear then.
   *
   * Showing three tabs where two of them error is worse than showing none: it presents
   * setup steps as though they were optional, when linking is the thing that has to
   * happen first. Before that, this panel is just its setup, with no strip at all.
   */
  const waLinked = s?.state === 'ready';
  const showSetup = !waLinked || waTab === 'setup';
  const waiting = held.data?.total ?? 0;
  const down = held.data?.health.down === true;
  const baseUrl = form.baseUrl.trim();
  const sessionName = form.sessionName.trim();

  return (
    <>
      <Group title={t('settings.whatsapp')}>
        {/* One switch owns the whole feature. Off, the gateway app is not even listed in
            the App Store: nobody can install a WhatsApp client from OpenMasjidOS without
            first reading, here, what it risks. */}
        <Row label={t('settings.whatsappEnable')} info={t('settings.whatsappHint')}>
          <Toggle
            checked={on}
            onChange={(next) => {
              if (next) return setAskEnable(true);
              setDeleteAll(false);
              setAskDisable(true);
            }}
            label={t('settings.whatsappEnable')}
          />
          {/* Live state plus how many are waiting, which is the honest answer to "why has my
              message not arrived?": they go one at a time, so it may be waiting its turn. */}
          <span
            role="status"
            className={!s || s.state === 'unconfigured' ? 'st-note' : s.state === 'ready' ? 'st-value' : 'st-warn'}
          >
            {!on ? t('messaging.offHint') : s ? stateSentence(s, t) : status.error ? t('console.settings.unknown') : t('settings.statusChecking')}
          </span>
        </Row>

        {/* The risk we warned about, actually happening. WhatsApp told the gateway it has
            limited this number, so the admin hears it here rather than wondering why
            messages stopped. */}
        {s?.restriction && <Notice tone="bad">{t('settings.whatsappStateRestricted', { detail: s.restriction })}</Notice>}

        {/* Held messages, and the honest account of what happened. Shown on every tab: an
            admin dealing with an outage should not lose the count by clicking around. And
            whenever anything is held, not only during a declared incident, so a backlog is
            never invisible. */}
        {on && waiting > 0 && (
          <Notice tone={down ? 'bad' : 'warn'}>
            <p className="st-strong">{down ? t('settings.whatsappHeldTitleDown') : t('settings.whatsappHeldTitle')}</p>
            <p>{t('settings.whatsappHeldBody', { count: waiting })}</p>
            {/* Per app, so an admin can see at a glance whose messages are waiting. Counts
                only: no recipient and no message text is sent to the browser. */}
            <ul className="st-bullets">
              {held.data?.bySource.map((b) => (
                <li key={b.source}>
                  <bdi>{b.source === 'os' ? 'OpenMasjidOS' : b.source}</bdi>: {b.count}
                </li>
              ))}
            </ul>
            {/* The uncomfortable half. These went out into a dead link and were recorded as
                sent; OpenMasjidOS does not keep their contents, so it cannot resend them and
                must not imply it can. */}
            {(held.data?.suspect.length ?? 0) > 0 && (
              <p className="st-bad">
                {t('settings.whatsappHeldSuspect', { count: held.data?.suspect.reduce((n, x) => n + x.count, 0) ?? 0 })}
              </p>
            )}
            {/* Resending into a link that is still down would just refill the queue, so the
                button waits for the connection rather than failing loudly. */}
            {down && <p>{t('settings.whatsappHeldRelinkFirst')}</p>}
            <span className="st-acts st-gap">
              <Button busy={releaseHeld.isPending} disabled={down} onClick={() => releaseHeld.mutate()}>
                {t('settings.whatsappHeldResend')}
              </Button>
              <Button kind="quiet" onClick={() => setAskDiscard(true)}>
                {t('settings.whatsappHeldDiscard')}
              </Button>
            </span>
          </Notice>
        )}
      </Group>

      {on && waLinked && (
        <div className="st-tabs">
          {/* Literal keys: one built at run time cannot be checked against en.json. */}
          <Segmented
            label={t('settings.whatsapp')}
            value={waTab}
            onChange={setWaTab}
            options={[
              { value: 'setup', label: t('settings.whatsappTab.setup') },
              { value: 'groups', label: t('settings.whatsappTab.groups') },
              { value: 'commands', label: t('settings.whatsappTab.commands') },
            ]}
          />
        </div>
      )}

      {on && showSetup && (
        <Group title={t('settings.whatsappGatewayStep')}>
          {/* Step one is the gateway app itself. It is hidden from the dashboard and the
              store on purpose, so this is the only place it can be installed or opened. */}
          {!gw.installed ? (
            <Row label={t('console.settings.status')} hint={t('settings.whatsappGatewayInstallHint')}>
              <StatusDot status="idle" showLabel label={t('console.settings.notInstalled')} />
              <Link className="c-btn c-btn--solid" to={`/store?install=${gw.id}`}>
                <span className="c-btn__body">
                  <Download className="c-icon" aria-hidden />
                  {t('settings.whatsappGatewayInstall')}
                </span>
              </Link>
            </Row>
          ) : (
            <Row
              label={t('console.settings.status')}
              hint={
                remote && gw.running
                  ? t('settings.whatsappGatewayOpenRemote')
                  : // Said plainly, because doing it the other way silently breaks the
                    // platform's ownership of the session and its pacing.
                    t('settings.whatsappGatewayOpenHint')
              }
            >
              <StatusDot
                showLabel
                status={gw.running ? 'ok' : 'offline'}
                label={gw.running ? t('console.settings.running') : t('settings.whatsappGatewayStopped')}
              />
              <span className="st-acts">
                {/* The gateway is hidden from the Apps page and the top bar, which also took
                    away the only Start button in the product, so a masjid whose gateway stopped
                    had no way to start it again short of a root terminal, exactly when they can
                    least afford one. */}
                <Button icon={RefreshCw} busy={restartGateway.isPending} onClick={() => restartGateway.mutate()}>
                  {gw.running ? t('settings.whatsappGatewayRestart') : t('settings.whatsappGatewayStart')}
                </Button>
                {/* Not from outside: the gateway is someone else's software and its own
                    screen does not work under a path, which is how the tunnel serves an
                    app, so the button would open a broken page. It says so instead. */}
                <Button
                  kind="quiet"
                  icon={ExternalLink}
                  disabled={!gw.running || gw.openPort == null || remote}
                  title={remote ? t('settings.whatsappGatewayOpenRemote') : undefined}
                  onClick={() => {
                    if (!openApp(gw)) showToast(t('errors.openApp'), { tone: 'bad' });
                  }}
                >
                  {t('settings.whatsappGatewayOpen')}
                </Button>
                {/* Hiding the app took its logs away with it, and the gateway's own log is
                    the only place some failures are visible (an engine that won't start says
                    nothing over the API). So the button comes here. */}
                <Button
                  kind="quiet"
                  icon={ScrollText}
                  onClick={() =>
                    windows.open({
                      title: t('console.settings.logsOf', { name: 'OpenWA' }),
                      dedupeKey: `logs:${gw.id}`,
                      wide: true,
                      icon: <ScrollText size={15} />,
                      node: <AppLogs id={gw.id} />,
                    })
                  }
                >
                  {t('settings.whatsappLogs')}
                </Button>
              </span>
              {/* When it starts and dies, the reason is already in hand: putting it on screen
                  beats sending the admin to the logs to find the one line that matters. */}
              {gatewayCrash && (
                <Notice tone="bad">
                  <p>{t('settings.whatsappGatewayCrashed')}</p>
                  <pre className="st-code st-codebox st-out" dir="ltr">
                    {gatewayCrash}
                  </pre>
                </Notice>
              )}
            </Row>
          )}
          <FormRow label={t('settings.whatsappSession')} hint={t('settings.whatsappSessionHint')}>
            <Input
              dir="ltr"
              value={form.sessionName}
              onChange={(e) => setForm((f) => ({ ...f, sessionName: e.target.value }))}
              placeholder="openmasjid"
            />
          </FormRow>
          <FormRow label={t('settings.whatsappKey')} hint={t('settings.whatsappKeyHint')}>
            <Input
              type="password"
              autoComplete="off"
              placeholder={cfg.hasApiKey ? t('console.settings.secretKept') : ''}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
            />
          </FormRow>
          <FormRow label={t('settings.whatsappUrl')} hint={t('settings.whatsappUrlHint')}>
            <Input
              dir="ltr"
              value={form.baseUrl}
              onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
              placeholder={t('settings.whatsappUrlAuto')}
            />
          </FormRow>
          {cfg.configured && (
            <Row label={t('console.settings.test')}>
              <Button busy={test.isPending} onClick={() => test.mutate({})}>
                {t('settings.whatsappTest')}
              </Button>
            </Row>
          )}
        </Group>
      )}

      {/* Linking by pairing code, not QR: there is no screen on a headless box to
          photograph, and the admin may be nowhere near the machine.

          Hidden once a phone IS linked. It used to show regardless, so a masjid with a
          working connection was still looking at an empty "Link your phone" box and a
          "Get a code" button, which reads as "this didn't work", and invites linking a
          second handset over a working one. Only one number can be attached, so when
          there is one the panel states it instead of asking for it. */}
      {cfg.configured && !linkedPhone && showSetup && (
        <Group title={t('settings.whatsappLink')}>
          <p className="st-note">{t('settings.whatsappLinkHint')}</p>
          <PhoneField
            value={linkPhone}
            onChange={setLinkPhone}
            label={t('settings.whatsappLinkNumberHint')}
            trailing={
              <Button busy={link.isPending} disabled={linkPhone.length < 8} onClick={() => link.mutate({ phone: linkPhone })}>
                {t('settings.whatsappGetCode')}
              </Button>
            }
          />
          {/* The code is typed into a phone held in the other hand, from a screen that may
              be across the room, so it is the biggest thing here and spaced like a code. */}
          {pairing && (
            <Row label={t('settings.whatsappCode')} hint={t('settings.whatsappCodeExpires')}>
              <code className="st-pairing" dir="ltr" role="status">
                {pairing}
              </code>
            </Row>
          )}
        </Group>
      )}

      {/* Which phone is actually linked: the answer to the question this whole panel exists
          to answer, so it is stated. On a masjid's spare handset "is that the right number?"
          is exactly the thing worth double-checking. */}
      {linkedPhone && showSetup && (
        <Group title={t('console.settings.phone')}>
          <Row label={t('settings.whatsappLinkedTo')}>
            <bdi className="st-value st-strong" dir="ltr">
              {formatPhone(linkedPhone)}
            </bdi>
            <Button kind="quiet" onClick={() => setAskUnlink(true)}>
              {t('settings.whatsappUnlink')}
            </Button>
          </Row>
        </Group>
      )}

      {/* An unconfirmed unlink, said where it can actually be read.

          This deliberately sits OUTSIDE the linked-number block above and is gated on
          nothing but `unlinkWarning`. It used to live inside that block, which is the one
          place it could not survive: unlinking clears `linkedPhone`, so the very action
          that raises this warning unmounted it a moment later. The admin got a closed
          dialog, no toast (the toast is suppressed precisely because this was meant to
          carry the message), and a paragraph that flashed for under a second, for the
          outcome where their phone may still be carrying a device they can no longer
          revoke from here.

          A 200 from the gateway is an acknowledgement, not a look at the handset, so this
          is also the honest wording for "we could not confirm", not just for a failure. */}
      {unlinkWarning && (
        <div className="st-group">
          {/* Dismissible, because it cannot clear itself: once the gateway is deleted
              there is no status to re-check, so nothing else would ever take it down. */}
          <Notice
            tone="bad"
            action={
              <Button size="sm" onClick={() => setUnlinkWarning(false)}>
                {t('settings.whatsappUnlinkUnconfirmedDone')}
              </Button>
            }
          >
            <p className="st-strong">{t('settings.whatsappUnlinkUnconfirmedTitle')}</p>
            <p>{t('settings.whatsappUnlinkUnconfirmed')}</p>
          </Notice>
        </div>
      )}

      {/* Groups. Only once a phone is actually linked: there is nothing to list before
          that, and offering the section would just produce an error. */}
      {waLinked && waTab === 'groups' && <WhatsAppGroups approved={cfg.groups} />}

      {/* Commands. Same gate as Groups: there is nothing to configure before a phone
          is linked, and offering it would only produce an error. */}
      {waLinked && waTab === 'commands' && <WhatsAppCommands />}

      <SaveBar
        dirty={on && (baseUrl !== was.baseUrl || sessionName !== was.sessionName || apiKey !== '')}
        saving={save.isPending}
        onSave={() =>
          // Only what was edited; `undefined` leaves a field as the server has it, so an
          // address changed on another device is not put back. The switch above owns
          // on/off, so that is never sent from here.
          save.mutate(
            {
              baseUrl: baseUrl === was.baseUrl ? undefined : baseUrl,
              sessionName: sessionName === was.sessionName ? undefined : sessionName || undefined,
              apiKey: apiKey.trim() || undefined,
            },
            { onError: failed },
          )
        }
        onUndo={() => {
          setForm(was);
          setApiKey('');
        }}
      />

      {/* Turning it ON asks first. What it risks is not a platform setting but the masjid's
          phone number, and a banned number does not come back. The switch follows the server,
          so a refused turn-on does not leave it showing on. */}
      <Confirm
        open={askEnable}
        onClose={() => setAskEnable(false)}
        title={t('settings.whatsappRiskTitle')}
        body={
          <div className="st-stack">
            <p>{t('settings.whatsappRiskBody')}</p>
            <p>{t('settings.whatsappRiskCost')}</p>
          </div>
        }
        action={t('settings.whatsappRiskAccept')}
        onConfirm={() => save.mutateAsync({ provider: 'openwa' })}
      />

      {/* Turning it OFF asks WHICH off. It used to switch off silently, which left the key,
          the approved groups and the list of trusted phones on disk with nothing saying so:
          an admin who believed they had removed WhatsApp had not, and one who only wanted a
          pause had no way to know their setup was safe. A box to tick, because it is a choice
          made ONCE at this moment. Closing clears the tick: leaving it on from a previous
          visit would put permanent destruction one click away in a dialog that looks freshly
          opened. */}
      <DisableDialog
        open={askDisable}
        busy={disable.isPending}
        deleteAll={deleteAll}
        onDeleteAll={setDeleteAll}
        onClose={() => {
          setAskDisable(false);
          setDeleteAll(false);
        }}
        onConfirm={() => disable.mutate({ deleteEverything: deleteAll })}
      />

      {/* Unlinking is its own action, separate from turning the feature off: changing
          handsets should not mean re-pasting a key and re-approving every group. */}
      <Confirm
        open={askUnlink}
        onClose={() => setAskUnlink(false)}
        title={t('settings.whatsappUnlinkTitle')}
        body={
          <div className="st-stack">
            <p>{t('settings.whatsappUnlinkBody')}</p>
            <p>{t('settings.whatsappUnlinkCost')}</p>
          </div>
        }
        action={t('settings.whatsappUnlinkConfirm')}
        danger
        onConfirm={() => unlink.mutateAsync()}
      />

      <Confirm
        open={askDiscard}
        onClose={() => setAskDiscard(false)}
        title={t('settings.whatsappHeldDiscardTitle')}
        body={
          <div className="st-stack">
            <p>{t('settings.whatsappHeldDiscardBody', { count: waiting })}</p>
            <p>{t('settings.whatsappHeldDiscardCost')}</p>
          </div>
        }
        action={t('settings.whatsappHeldDiscard')}
        danger
        onConfirm={() => discardHeld.mutateAsync()}
      />
    </>
  );
}

interface DisableDialogProps {
  open: boolean;
  busy: boolean;
  deleteAll: boolean;
  onDeleteAll: (value: boolean) => void;
  onClose: () => void;
  onConfirm: () => void;
}

function DisableDialog({ open, busy, deleteAll, onDeleteAll, onClose, onConfirm }: DisableDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      locked={busy}
      title={t('settings.whatsappOffTitle')}
      actions={
        <>
          <Button kind="quiet" disabled={busy} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button kind={deleteAll ? 'danger' : 'solid'} busy={busy} onClick={onConfirm}>
            {deleteAll ? t('settings.whatsappOffDeleteConfirm') : t('settings.whatsappOffConfirm')}
          </Button>
        </>
      }
    >
      <div className="st-stack">
        <p>{t('settings.whatsappOffBody')}</p>
        <Checkbox
          checked={deleteAll}
          onChange={onDeleteAll}
          disabled={busy}
          label={
            <>
              {t('settings.whatsappOffDelete')}
              <span className="st-note">{t('settings.whatsappOffDeleteHint')}</span>
            </>
          }
        />
        {/* Only when it is actually about to happen. A permanent warning next to an unticked
            box is noise; next to a ticked one it is the last thing read. */}
        {deleteAll && <Notice tone="warn">{t('settings.whatsappOffDeleteCost')}</Notice>}
      </div>
    </Dialog>
  );
}
