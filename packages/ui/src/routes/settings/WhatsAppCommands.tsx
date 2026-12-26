// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { formatPhone } from '../../lib/phone';
import type { RouterOutputs } from '../../lib/types';
import { PhoneField } from '../../components/PhoneField';
import { Button } from '../../console/Button';
import { Confirm } from '../../console/Dialog';
import { Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { Group, Loaded, Row } from './shared';

type Commands = RouterOutputs['commands']['get'];

/**
 * Admin commands over WhatsApp.
 *
 * The matrix is TRANSPOSED relative to the alerts one: rows are scopes, columns are
 * people. The person axis is the small stable one (a masjid trusts a handful of
 * numbers); the scope axis grows with every app installed. Rows = people × columns =
 * a dozen apps is unusable at panel width.
 *
 * Each row lists the commands it grants, because "allow Yusuf !notice-board" is not
 * legible on its own, and an app can add a command in an update, so the admin should
 * be able to see what a grant currently covers.
 */
export function WhatsAppCommands() {
  const cfg = trpc.commands.get.useQuery();
  return <Loaded query={cfg}>{(data) => <CommandSettings cfg={data} />}</Loaded>;
}

function CommandSettings({ cfg }: { cfg: Commands }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const status = trpc.commands.status.useQuery(undefined, { refetchInterval: 30_000 });

  const [askEnable, setAskEnable] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<{ phone: string; label: string } | null>(null);
  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');

  async function refresh() {
    void utils.commands.status.invalidate();
    await utils.commands.get.invalidate();
  }

  const setEnabled = trpc.commands.setEnabled.useMutation({ onSuccess: refresh });
  const addPerson = trpc.commands.addPerson.useMutation({
    onSuccess: () => {
      setNewPhone('');
      setNewName('');
      void refresh();
    },
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });
  // A whole number, not just the country code the phone field starts with (as linking asks).
  const canAdd = !addPerson.isPending && newPhone.length >= 8 && newName.trim() !== '';
  const removePerson = trpc.commands.removePerson.useMutation({ onSuccess: refresh });

  const { enabled, people, adminPhone, adminName } = cfg;
  const s = status.data;
  const alreadyListed = people.some((p) => p.phone === adminPhone);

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
          <Group title={t('settings.commandsPeople')}>
            <p className="st-note">{t('settings.commandsPeopleHint')}</p>
            {people.length > 0 && (
              <ul className="st-list">
                {people.map((p) => (
                  <li key={p.phone}>
                    <div className="st-list__text">
                      <bdi className="st-value">{p.label}</bdi>
                      <p className="st-note">
                        <bdi dir="ltr">{formatPhone(p.phone)}</bdi>
                        {p.scopes.length === 0 && ` · ${t('settings.commandsNoGrants')}`}
                      </p>
                    </div>
                    <Button
                      kind="quiet"
                      size="sm"
                      disabled={removePerson.isPending}
                      onClick={() => setConfirmRemove({ phone: p.phone, label: p.label })}
                    >
                      {t('actions.remove')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}

            <PhoneField
              label={t('settings.commandsPhone')}
              value={newPhone}
              onChange={setNewPhone}
              disabled={addPerson.isPending}
            />
            <FormRow label={t('settings.commandsName')}>
              <Input
                value={newName}
                maxLength={60}
                placeholder={t('settings.commandsNamePlaceholder')}
                disabled={addPerson.isPending}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && canAdd) addPerson.mutate({ phone: newPhone, label: newName });
                }}
              />
            </FormRow>
            <Row label="">
              <Button disabled={!canAdd} busy={addPerson.isPending} onClick={() => addPerson.mutate({ phone: newPhone, label: newName })}>
                {t('settings.commandsAdd')}
              </Button>
              {/* Offered, never automatic: the admin's number was collected as a place to
                  send alerts, not as a way to authorise changes. No scopes are ticked. */}
              {adminPhone && !alreadyListed && (
                <Button
                  kind="quiet"
                  disabled={addPerson.isPending}
                  onClick={() => addPerson.mutate({ phone: adminPhone, label: adminName || t('settings.commandsMe') })}
                >
                  {t('settings.commandsAddMe')}
                </Button>
              )}
            </Row>
          </Group>

          {people.length > 0 && <Grants cfg={cfg} onChanged={refresh} />}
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
      <Confirm
        open={confirmRemove !== null}
        onClose={() => setConfirmRemove(null)}
        title={t('settings.commandsRemoveTitle', { name: confirmRemove?.label ?? '' })}
        body={t('settings.commandsRemoveBody')}
        action={t('actions.remove')}
        danger
        onConfirm={async () => {
          if (confirmRemove) await removePerson.mutateAsync({ phone: confirmRemove.phone });
        }}
      />
    </>
  );
}

/** What each person may run, one row for each app and one column for each person. */
function Grants({ cfg, onChanged }: { cfg: Commands; onChanged: () => Promise<void> }) {
  const { t } = useTranslation();
  const setScope = trpc.commands.setScope.useMutation();
  const { people, grants } = cfg;
  const groups = new Map<string, typeof grants>();
  for (const g of grants) groups.set(g.group, [...(groups.get(g.group) ?? []), g]);

  return (
    <Group title={t('settings.commandsWhoCan')}>
      <div className="st-table">
        <table className="c-table">
          <thead>
            <tr>
              <th scope="col">{t('settings.commands')}</th>
              {people.map((p) => (
                <th key={p.phone} scope="col" className="c-table__center">
                  <bdi>{p.label}</bdi>
                </th>
              ))}
            </tr>
          </thead>
          {[...groups].map(([group, rows]) => (
            <tbody key={group}>
              <tr>
                <th className="al-group" scope="rowgroup" colSpan={people.length + 1}>
                  <bdi>{group}</bdi>
                </th>
              </tr>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>
                    <bdi>{r.label || `!${r.word}`}</bdi>
                    <p className="st-note">
                      {r.available ? r.commands.map((c) => c.label).join(' · ') : t('settings.commandsAppNone')}
                    </p>
                  </td>
                  {people.map((p) => (
                    <td key={p.phone} className="c-table__center">
                      {r.available ? (
                        <Toggle
                          checked={p.scopes.includes(r.key)}
                          onChange={async (allowed) => {
                            await setScope.mutateAsync({ phone: p.phone, scope: r.key, allowed });
                            await onChanged();
                          }}
                          label={`${p.label}: ${r.group} ${r.label}`}
                        />
                      ) : (
                        // A third state, not a dead switch: there is nothing to grant.
                        <span className="st-note">-</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </Group>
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
