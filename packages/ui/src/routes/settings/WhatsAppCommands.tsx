// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { Button } from '../../console/Button';
import { Confirm } from '../../console/Dialog';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { Group, Loaded, Row } from './shared';

/**
 * Admin commands over WhatsApp: its own on/off switch, and what to look at when nothing
 * arrives. Who may send them, and what each person may do, is the People tab.
 */
export function WhatsAppCommands() {
  const cfg = trpc.commands.get.useQuery();
  return <Loaded query={cfg}>{(data) => <CommandSettings enabled={data.enabled} />}</Loaded>;
}

function CommandSettings({ enabled }: { enabled: boolean }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const status = trpc.commands.status.useQuery(undefined, { refetchInterval: 30_000 });

  const [askEnable, setAskEnable] = useState(false);

  async function refresh() {
    void utils.commands.status.invalidate();
    await utils.commands.get.invalidate();
  }

  const setEnabled = trpc.commands.setEnabled.useMutation({ onSuccess: refresh });
  const s = status.data;

  return (
    <>
      <Group title={t('settings.commands')}>
        <p className="st-note">{t('settings.commandsHint')}</p>
        <Row label={t('settings.commandsEnable')} hint={t('settings.commandsEnableHint')}>
          <Toggle
            checked={enabled}
            onChange={(v) => (v ? setAskEnable(true) : setEnabled.mutateAsync({ enabled: false }))}
            label={t('settings.commandsEnable')}
          />
          {s && enabled && (
            <span role="status" className={s.state === 'connected' ? 'st-ok' : 'st-warn'}>
              {s.state === 'connected'
                ? t('settings.commandsStateConnected')
                : s.state === 'silent'
                  ? `${t('settings.commandsDotSilent')}. ${s.detail}`
                  : s.state === 'no-senders'
                    ? t('settings.commandsStateNoSenders')
                    : s.state === 'not-linked'
                      ? t('settings.commandsStateNotLinked')
                      : s.state === 'off'
                        ? t('settings.commandsStateOff')
                        : t('settings.commandsStateProblem', { detail: s.detail })}
            </span>
          )}
        </Row>
      </Group>

      {/* Hidden with the switch off; turning it off never DELETES the list, which would be a
          surprising loss. */}
      {enabled && (
        <>
          <Group title={t('messaging.people.title')}>
            <p className="st-note">{t('messaging.people.elsewhere')}</p>
            <p className="st-gap">
              <Link className="c-link" to="/settings/messaging/people">
                {t('messaging.goToPeople')}
              </Link>
            </p>
          </Group>
          {s && <Diagnostics s={s} />}
        </>
      )}

      <Confirm
        open={askEnable}
        onClose={() => setAskEnable(false)}
        title={t('settings.commandsRiskTitle')}
        body={
          <div className="st-stack">
            <p>{t('settings.commandsRiskBody')}</p>
            <p>{t('settings.commandsRiskCost')}</p>
          </div>
        }
        action={t('settings.commandsRiskAccept')}
        onConfirm={() => setEnabled.mutateAsync({ enabled: true })}
      />
    </>
  );
}

/**
 * What the gateway has told us. ALWAYS shown, not just when the platform thinks something is
 * wrong: the case that matters most is the one where it thinks all is well (connected,
 * subscribed, acked) and no message ever arrives. It is the difference between "it doesn't
 * work" and a fact somebody can act on. Event names, counts and times only, never a body.
 */
function Diagnostics({ s }: { s: RouterOutputs['commands']['status'] }) {
  const { t, i18n } = useTranslation();
  const date = (at: string | number) => new Date(at).toLocaleString(i18n.language);
  const time = (at: string | number | null | undefined) => (at ? new Date(at).toLocaleTimeString(i18n.language) : '-');

  // The probe's verdict, in words. The raw counts are the evidence; the sentence is
  // what tells an admin whose problem it is.
  const [probeResult, setProbeResult] = useState<string | null>(null);
  const probe = trpc.commands.probe.useMutation({
    onSuccess: (r) => {
      const g = r.gateway;
      // A dead page reads as "no activity" unless it is reported separately, and that is
      // exactly the failure being looked for.
      if (g.chatsError) return setProbeResult(t('settings.commandsProbeFailed', { reason: g.chatsError }));
      if (!g.ok) return setProbeResult(t('settings.commandsProbeFailed', { reason: g.error ?? '' }));
      const heard = g.incoming;
      const when = g.newestIncomingAt ? date(g.newestIncomingAt) : '';
      const chatAt = g.newestChatActivityAt ? Date.parse(g.newestChatActivityAt) : 0;
      const msgAt = g.newestIncomingAt ? Date.parse(g.newestIncomingAt) : 0;
      // THE signature of an alive-but-deaf engine: WhatsApp shows a conversation more
      // recent than anything the gateway managed to record. It can see the chat and
      // cannot hear the message.
      const deaf = g.chatsOk && chatAt > 0 && chatAt > msgAt + 60_000;

      if (deaf) setProbeResult(t('settings.commandsProbeBridgeDead', { when: date(chatAt) }));
      else if (heard === 0) setProbeResult(t('settings.commandsProbeDeaf'));
      else if (r.inbound.counters.seen === 0 && Object.keys(r.inbound.dropped).length === 0)
        setProbeResult(t('settings.commandsProbeNotPassedOn', { count: heard, when }));
      else setProbeResult(t('settings.commandsProbeReaching', { count: heard, when }));
    },
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });

  return (
    <Group title={t('console.settings.troubleshooting')}>
      <div className="st-note">
        <p>
          {t('settings.commandsDiagHeard')}{' '}
          {s.eventNames.length === 0 ? (
            <strong>{t('settings.commandsDiagNothing')}</strong>
          ) : (
            <code className="st-code" dir="ltr">
              {s.eventNames.join(', ')}
            </code>
          )}
        </p>
        <p>
          {t('settings.commandsDiagCounts', {
            seen: s.counters.seen,
            ignored: s.counters.ignoredUnknown,
            unreadable: s.counters.unparseable,
          })}
        </p>
        {/* The reason a message that DID arrive was thrown away. Without this, "it arrived
            and we discarded it" and "nothing arrived" look identical from here, which is
            exactly the ambiguity that cost a round trip. Reason words and counts; no content. */}
        {Object.keys(s.dropped).length > 0 && (
          <p>
            {t('settings.commandsDiagDropped')}{' '}
            <code className="st-code" dir="ltr">
              {Object.entries(s.dropped)
                .sort((a, b) => b[1] - a[1])
                .map(([reason, n]) => `${reason} ×${n}`)
                .join(', ')}
            </code>
          </p>
        )}
        <p>
          {t('settings.commandsDiagAck', {
            ack: s.subscribeAck + (s.subscribeAckCode ? ` (${s.subscribeAckCode})` : ''),
          })}
        </p>
        {/* Raw transport activity vs application events. Traffic with no events means the
            gateway is not emitting to us; no traffic at all means the socket is not really
            carrying anything despite saying connected. Opposite fixes, identical symptoms
            without this. */}
        <p>{t('settings.commandsDiagWire', { packet: time(s.lastPacketAt), event: time(s.lastEventAt) })}</p>
      </div>
      {/* The one question that splits the problem in half: has the GATEWAY itself heard
          anything from WhatsApp? If not, nothing on our side matters. Read-only, and it reads
          counts and times, never a body. */}
      <Button className="st-gap" busy={probe.isPending} onClick={() => probe.mutate()}>
        {t('settings.commandsProbe')}
      </Button>
      <p role="status" className="st-value st-gap" hidden={!probeResult}>
        {probeResult}
      </p>
    </Group>
  );
}
