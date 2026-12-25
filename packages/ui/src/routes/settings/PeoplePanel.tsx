// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Settings → Messaging → People: who may send commands, which accounts are theirs, and
 * what each may do. One list for every chat app, so a person has one set of permissions
 * wherever they write from.
 *
 * The matrix is TRANSPOSED relative to the alerts one: rows are scopes, columns are
 * people. The person axis is the small stable one (a masjid trusts a handful of people);
 * the scope axis grows with every app installed. Each row lists the commands it grants,
 * because an app can add a command in an update and the admin should be able to see what
 * a grant covers today.
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import type { RouterOutputs } from '../../lib/types';
import { Toggle } from '../../components/Toggle';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { PhoneField } from '../../components/PhoneField';
import { formatPhone, splitPhone } from '../../lib/phone';
import { useToast } from '../../components/ToastProvider';
import { errorText } from '../../lib/errors';
import { Field } from './shared';

type Commands = RouterOutputs['commands']['get'];
type Person = Commands['people'][number];
type Channel = Commands['channels'][number]['channel'];

const identityOn = (p: Person, channel: Channel): string | null =>
  channel === 'whatsapp' ? p.phone : channel === 'discord' ? p.discordId : p.signalId;

export function PeoplePanel() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const cfg = trpc.commands.get.useQuery(undefined, {
    // While a code is out, somebody is waiting to see it work.
    refetchInterval: (q) => (q.state.data?.pairings.length ? 3_000 : false),
  });
  const [confirmRemove, setConfirmRemove] = useState<{ id: string; label: string } | null>(null);
  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');

  const refresh = () => void utils.commands.get.invalidate();
  const onError = (e: unknown) => toast(errorText(e, t('errors.generic')), 'error');

  const addPerson = trpc.commands.addPerson.useMutation({
    onSuccess: () => {
      setNewPhone('');
      setNewName('');
      refresh();
    },
    onError,
  });
  const removePerson = trpc.commands.removePerson.useMutation({
    onSuccess: () => {
      setConfirmRemove(null);
      refresh();
    },
    onError,
  });
  const setScope = trpc.commands.setScope.useMutation({ onSuccess: refresh, onError });

  if (!cfg.data) return null;
  const { channels, people, pairings, grants, adminPhone, adminName } = cfg.data;
  const isOn = (c: Channel) => channels.some((x) => x.channel === c && x.enabled);
  const anyOn = channels.some((c) => c.enabled);

  // The field starts on a country code, so "left empty" is an empty national number. A
  // number that was started but is too short is a mistake to see, not one to drop.
  const phoneGiven = isOn('whatsapp') && splitPhone(newPhone).national !== '';
  const canAdd = !addPerson.isPending && newName.trim() !== '' && (!phoneGiven || newPhone.length >= 8);
  const add = () => canAdd && addPerson.mutate({ phone: phoneGiven ? newPhone : null, label: newName });

  // Group the rows the way the alerts matrix does, so OpenMasjidOS's two halves sit
  // under one heading.
  const groups = new Map<string, typeof grants>();
  for (const g of grants) groups.set(g.group, [...(groups.get(g.group) ?? []), g]);

  return (
    <section className="glass-raised panel">
      <h2 className="panel-title">{t('messaging.people.title')}</h2>
      <p className="setting-row__hint" style={{ marginBlockEnd: '0.6rem' }}>{t('messaging.people.hint')}</p>

      {!anyOn && (
        <div className="glass-inset panel" style={{ marginBlockEnd: '0.8rem', borderInlineStart: '3px solid var(--color-accent)' }}>
          <div className="setting-row__title">{t('messaging.people.allOffTitle')}</div>
          <div className="setting-row__hint">{t('messaging.people.allOff')}</div>
        </div>
      )}

      {people.map((p) => (
        <PersonCard
          key={p.id}
          person={p}
          pairings={pairings.filter((x) => x.personId === p.id)}
          isOn={isOn}
          onRemove={() => setConfirmRemove({ id: p.id, label: p.label })}
        />
      ))}

      <div style={{ display: 'flex', gap: '0.9rem', alignItems: 'flex-start', flexWrap: 'wrap', marginBlockStart: '0.8rem' }}>
        <Field label={t('messaging.people.name')} style={{ flex: '1 1 14rem', maxInlineSize: '22rem' }}>
          {(id) => (
            <input
              id={id}
              className="input glass-inset"
              value={newName}
              maxLength={60}
              placeholder={t('messaging.people.namePlaceholder')}
              disabled={addPerson.isPending}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && add()}
            />
          )}
        </Field>
        {isOn('whatsapp') && (
          <PhoneField
            label={t('messaging.people.phone')}
            hint={t('messaging.people.phoneHint')}
            value={newPhone}
            onChange={setNewPhone}
            disabled={addPerson.isPending}
          />
        )}
      </div>
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBlockStart: '0.6rem' }}>
        <button className="btn btn--primary" disabled={!canAdd} onClick={add}>
          {t('messaging.people.add')}
        </button>
        {/* Offered, never automatic: the admin's number was collected as a place to send
            alerts, not as a way to authorise changes. Nothing is ticked for them. */}
        {isOn('whatsapp') && adminPhone && !people.some((p) => p.phone === adminPhone) && (
          <button
            className="btn"
            disabled={addPerson.isPending}
            onClick={() => addPerson.mutate({ phone: adminPhone, label: adminName || t('messaging.people.me') })}
          >
            {t('messaging.people.addMe')}
          </button>
        )}
      </div>

      {people.length > 0 && (
        <>
          <h3 className="setting-row__title" style={{ marginBlockStart: '1.4rem' }}>{t('messaging.people.whoCan')}</h3>
          <div className="matrix">
            {[...groups.entries()].map(([group, rows]) => (
              <div key={group}>
                <div className="matrix__head">
                  <div className="matrix__text">{group}</div>
                  {people.map((p) => (
                    <div key={p.id} className="matrix__cell">{p.label}</div>
                  ))}
                </div>
                {rows.map((r) => (
                  <div className="matrix__row" key={r.key}>
                    <div className="matrix__text">
                      <div className="setting-row__title">{r.label || `!${r.word}`}</div>
                      <div className="setting-row__hint">
                        {r.available ? r.commands.map((c) => c.label).join(' · ') : t('messaging.people.appNone')}
                      </div>
                    </div>
                    {/* An app with no commands has nothing to grant: no switches at all. */}
                    {r.available &&
                      people.map((p) => (
                        <div key={p.id} className="matrix__cell" data-label={p.label}>
                          <Toggle
                            checked={p.scopes.includes(r.key)}
                            onChange={(v) => setScope.mutate({ id: p.id, scope: r.key, allowed: v })}
                            label={`${p.label} — ${r.group} ${r.label}`}
                          />
                        </div>
                      ))}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      )}

      <ConfirmDialog
        open={confirmRemove !== null}
        onClose={() => setConfirmRemove(null)}
        onConfirm={() => confirmRemove && removePerson.mutate({ id: confirmRemove.id })}
        title={t('messaging.people.removeTitle', { name: confirmRemove?.label ?? '' })}
        body={t('messaging.people.removeBody')}
        confirmLabel={t('actions.remove')}
        pending={removePerson.isPending}
      />
    </section>
  );
}

function PersonCard({
  person,
  pairings,
  isOn,
  onRemove,
}: {
  person: Person;
  pairings: Commands['pairings'];
  isOn: (c: Channel) => boolean;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  // A chat app that is off is left out, unless this person already has an account on it.
  const shown = (['whatsapp', 'discord', 'signal'] as const).filter((c) => isOn(c) || identityOn(person, c));
  return (
    <div className="glass-inset panel" style={{ marginBlock: '0.6rem', padding: '0.7rem 0.9rem' }}>
      <div className="setting-row" style={{ paddingBlockStart: 0 }}>
        <div className="setting-row__text" style={{ minInlineSize: 0 }}>
          <div className="setting-row__title">{person.label}</div>
          {person.scopes.length === 0 && <div className="setting-row__hint">{t('messaging.people.noGrants')}</div>}
        </div>
        <button className="btn btn--sm" onClick={onRemove}>{t('actions.remove')}</button>
      </div>
      {shown.map((c) => (
        <IdentityRow key={c} person={person} channel={c} on={isOn(c)} code={pairings.find((x) => x.channel === c)?.code ?? null} />
      ))}
      {shown.length === 0 && <p className="setting-row__hint">{t('messaging.people.noChannels')}</p>}
    </div>
  );
}

/** One account of one person: what is linked, or the way to link it. */
function IdentityRow({ person, channel, on, code }: { person: Person; channel: Channel; on: boolean; code: string | null }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const refresh = () => void utils.commands.get.invalidate();
  const onError = (e: unknown) => toast(errorText(e, t('errors.generic')), 'error');
  const pair = trpc.commands.pair.useMutation({ onSuccess: refresh, onError });
  const cancel = trpc.commands.cancelPair.useMutation({ onSuccess: refresh, onError });
  const setIdentity = trpc.commands.setIdentity.useMutation({
    onSuccess: () => {
      setTyping(false);
      setTyped('');
      refresh();
    },
    onError,
  });
  const bot = trpc.discord.get.useQuery(undefined, { enabled: channel === 'discord' && code !== null }).data?.botName;

  const name = { whatsapp: t('messaging.tab.whatsapp'), discord: t('messaging.tab.discord'), signal: t('messaging.tab.signal') }[channel];
  const where = {
    whatsapp: t('messaging.people.codeWhatsapp', { name: person.label }),
    discord: t('messaging.people.codeDiscord', { name: person.label, bot: bot || t('messaging.people.theBot') }),
    signal: t('messaging.people.codeSignal', { name: person.label }),
  }[channel];

  const identity = identityOn(person, channel);
  // Said once, when a code this screen was showing has just been used.
  const waiting = useRef(false);
  useEffect(() => {
    if (waiting.current && identity) toast(t('messaging.people.linkedNow', { channel: name, name: person.label }), 'success');
    waiting.current = code !== null && !identity;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `toast` and `t` are stable.
  }, [code, identity]);

  const busy = pair.isPending || cancel.isPending || setIdentity.isPending;
  const save = () => typed.trim() && setIdentity.mutate({ id: person.id, channel, value: typed.trim() });

  return (
    <div className="setting-row" style={{ flexWrap: 'wrap' }}>
      <div className="setting-row__text" style={{ minInlineSize: 0, flexBasis: '10rem' }}>
        <div className="setting-row__title" style={{ fontSize: '0.92rem' }}>{name}</div>
        <div className="setting-row__hint">
          {identity
            ? channel === 'whatsapp'
              ? formatPhone(identity)
              : t('messaging.people.linked', { end: identity.slice(-4) })
            : t('messaging.people.notLinked')}
          {identity && !on && ` · ${t('messaging.people.channelOff')}`}
        </div>
      </div>
      {identity ? (
        <button className="btn btn--sm" disabled={busy} onClick={() => setIdentity.mutate({ id: person.id, channel, value: null })}>
          {t('messaging.people.unlink')}
        </button>
      ) : code ? (
        <button className="btn btn--sm" disabled={busy} onClick={() => cancel.mutate({ id: person.id, channel })}>
          {t('common.cancel')}
        </button>
      ) : (
        <button className="btn btn--sm btn--primary" disabled={busy} onClick={() => pair.mutate({ id: person.id, channel })}>
          {t('messaging.people.link')}
        </button>
      )}
      {code && !identity && (
        <div style={{ flexBasis: '100%' }}>
          <div className="setting-row__hint">{where}</div>
          <code className="pair-code">{`${code.slice(0, 4)}-${code.slice(4)}`}</code>
          <div className="setting-row__hint">{t('messaging.people.codeOnce')}</div>
          {/* Nobody knows their Signal account id, so there is nothing to type for it. */}
          {channel !== 'signal' && !typing && (
            <button className="btn btn--sm btn--ghost" style={{ marginBlockStart: '0.4rem' }} onClick={() => setTyping(true)}>
              {channel === 'whatsapp' ? t('messaging.people.typeNumber') : t('messaging.people.typeDiscordId')}
            </button>
          )}
          {typing && (
            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-end', flexWrap: 'wrap', marginBlockStart: '0.4rem' }}>
              {channel === 'whatsapp' ? (
                <PhoneField value={typed} onChange={setTyped} disabled={busy} />
              ) : (
                <Field label={t('messaging.people.discordId')} hint={t('messaging.people.discordIdHint')} style={{ flex: '1 1 14rem', maxInlineSize: '24rem' }}>
                  {(id) => (
                    <input
                      id={id}
                      className="input glass-inset"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={20}
                      value={typed}
                      onChange={(e) => setTyped(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && save()}
                    />
                  )}
                </Field>
              )}
              <button className="btn btn--sm" disabled={busy || !typed.trim()} onClick={save}>{t('common.save')}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Which person gets the platform's alerts on a chat app, and a message to prove it works.
 *  Shared by the Discord and Signal tabs; WhatsApp's goes to the number in Account. */
export function AlertPerson({
  channel,
  value,
  onChange,
  onTest,
  busy,
}: {
  channel: 'discord' | 'signal';
  value: string | null;
  onChange: (personId: string | null) => void;
  onTest: (personId: string) => void;
  busy: boolean;
}) {
  const { t } = useTranslation();
  const people = (trpc.commands.get.useQuery().data?.people ?? []).filter((p) => identityOn(p, channel));
  if (people.length === 0) {
    return (
      <div className="setting-row" style={{ flexWrap: 'wrap' }}>
        <div className="setting-row__text" style={{ flexBasis: '14rem' }}>
          <div className="setting-row__title">{t('messaging.nobodyLinked')}</div>
          <div className="setting-row__hint">{t('messaging.nobodyLinkedHint')}</div>
        </div>
        <Link className="btn btn--sm btn--primary" to="/settings/messaging/people">{t('messaging.goToPeople')}</Link>
      </div>
    );
  }
  const chosen = people.find((p) => p.id === value)?.id ?? '';
  return (
    <Field label={t('messaging.alertsTo')} hint={t('messaging.alertsToHint')} style={{ maxInlineSize: '30rem', marginBlockStart: '0.8rem' }}>
      {(id) => (
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <select
            id={id}
            className="input glass-inset"
            style={{ flex: '1 1 12rem' }}
            value={chosen}
            disabled={busy}
            onChange={(e) => onChange(e.target.value || null)}
          >
            <option value="">{t('messaging.alertsToNobody')}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
          <button className="btn" disabled={busy || !chosen} onClick={() => onTest(chosen)}>
            {t('messaging.sendTest')}
          </button>
        </div>
      )}
    </Field>
  );
}
