// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ExternalLink } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { Button } from '../../console/Button';
import { Confirm } from '../../console/Dialog';
import { Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { SaveBar } from '../../console/SaveBar';
import { StatusDot } from '../../console/StatusDot';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { chatTone } from './channels';
import { AlertPerson } from './PeoplePanel';
import { Group, Loaded, Row, useCommandPrefix } from './shared';

type DiscordConfig = RouterOutputs['discord']['get'];

/** Settings → Messaging → Discord: the masjid's own bot. The bot token is write-only here:
 *  the server says whether one is set, never what it is. */
export function DiscordPanel() {
  const cfg = trpc.discord.get.useQuery(undefined, { refetchInterval: 10_000 });
  return <Loaded query={cfg}>{(data) => <Discord cfg={data} />}</Loaded>;
}

const formOf = (d: DiscordConfig) => ({ token: '', channels: d.allowedChannels.join(', '), alertPersonId: d.alertPersonId });

function Discord({ cfg }: { cfg: DiscordConfig }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // What the boxes were filled with, once: asking again never overwrites what is being typed,
  // and only what differs from it is sent.
  const [was, setWas] = useState(() => formOf(cfg));
  const [form, setForm] = useState(was);
  const set = (part: Partial<typeof form>) => setForm((f) => ({ ...f, ...part }));
  const [askEnable, setAskEnable] = useState(false);
  const [askRemove, setAskRemove] = useState(false);

  const refresh = () => {
    void utils.commands.get.invalidate();
    return utils.discord.get.invalidate();
  };
  const onError = (e: unknown) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
  const save = trpc.discord.save.useMutation({
    onMutate: () => form,
    onSuccess: (r, _sent, pressed) => {
      // Discord is asked about the token first, so anything typed since Save was pressed stays.
      const stored = formOf(r);
      setWas(stored);
      setForm((now) => (now === pressed ? stored : now));
      void refresh();
      showToast(t('messaging.saved'));
    },
    onError,
  });
  const setEnabled = trpc.discord.setEnabled.useMutation({ onSuccess: refresh });
  const test = trpc.discord.test.useMutation({ onSuccess: () => showToast(t('messaging.testSent')), onError });
  const remove = trpc.discord.remove.useMutation({
    onSuccess: (r) => {
      setWas(formOf(r));
      setForm(formOf(r));
      void utils.alerts.list.invalidate();
      return refresh();
    },
  });

  const prefix = useCommandPrefix();
  const { enabled, tokenSet, botName, status, inviteUrl } = cfg;
  const token = form.token.trim();
  const channelsChanged = form.channels !== was.channels;
  const personChanged = form.alertPersonId !== was.alertPersonId;

  return (
    <>
      <Group title={t('messaging.tab.discord')}>
        <p className="st-note">{t('messaging.discord.hint')}</p>
        {tokenSet && (
          <Row label={t('messaging.discord.enable')}>
            <Toggle
              checked={enabled}
              onChange={(v) => (v ? setAskEnable(true) : setEnabled.mutateAsync({ enabled: false }))}
              label={t('messaging.discord.enable')}
            />
            <span role="status">
              {enabled ? (
                <StatusDot
                  showLabel
                  status={chatTone(status.state)}
                  label={status.state === 'connected' && botName ? t('messaging.discord.connectedAs', { bot: botName }) : status.detail}
                />
              ) : (
                <span className="st-note">{t('messaging.offHint')}</span>
              )}
            </span>
          </Row>
        )}
        {tokenSet && status.problems.length > 0 && (
          <Notice tone="warn">
            <p className="st-strong">{t('messaging.discord.problemsTitle')}</p>
            {status.problems.map((p) => (
              <p key={p}>{p}</p>
            ))}
          </Notice>
        )}
      </Group>

      <Group title={tokenSet ? t('messaging.discord.bot') : t('messaging.discord.setupTitle')}>
        {!tokenSet && (
          <>
            <ol className="st-steps">
              <li>{t('messaging.discord.step1')}</li>
              <li>{t('messaging.discord.step2')}</li>
              <li>{t('messaging.discord.step3')}</li>
            </ol>
            <p className="st-gap">
              <a className="c-link" href="https://discord.com/developers/applications" target="_blank" rel="noopener noreferrer">
                {t('messaging.discord.openPortal')}
              </a>
            </p>
          </>
        )}
        <FormRow label={t('messaging.discord.token')} hint={t('messaging.discord.tokenHint')}>
          <Input
            type="password"
            autoComplete="off"
            placeholder={tokenSet ? t('console.settings.secretKept') : ''}
            value={form.token}
            onChange={(e) => set({ token: e.target.value })}
          />
        </FormRow>
        {tokenSet && (
          <FormRow label={t('messaging.discord.channels')} hint={t('messaging.discord.channelsHint')}>
            <Input dir="ltr" autoComplete="off" value={form.channels} onChange={(e) => set({ channels: e.target.value })} />
          </FormRow>
        )}
        {inviteUrl && (
          <Row label={t('messaging.discord.server')} hint={t('messaging.discord.inviteHint')}>
            <a className="c-btn" href={inviteUrl} target="_blank" rel="noopener noreferrer">
              <span className="c-btn__body">
                <ExternalLink className="c-icon" aria-hidden />
                {t('messaging.discord.invite')}
              </span>
            </a>
          </Row>
        )}
        <p className="st-note" role="status">
          {save.isPending && t('messaging.discord.checking')}
        </p>
      </Group>

      <Group title={t('messaging.discord.callTitle')}>
        <ul className="st-bullets">
          <li>{t('messaging.discord.callSlash')}</li>
          <li>{t('messaging.discord.callMention', { bot: botName || t('messaging.people.botExample') })}</li>
          <li>{t('messaging.discord.callPrefix', { prefix })}</li>
        </ul>
        <p className="st-note">{t('messaging.discord.callPrivate')}</p>
        <Row label={t('messaging.discord.intent')}>
          <div className="st-stack">
            <p>{t('messaging.discord.intentWhy', { prefix })}</p>
            <ol className="st-steps">
              <li>{t('messaging.discord.intentStep1')}</li>
              <li>{t('messaging.discord.intentStep2')}</li>
              <li>{t('messaging.discord.intentStep3')}</li>
              <li>{t('messaging.discord.intentStep4')}</li>
            </ol>
            <a className="c-link" href="https://discord.com/developers/applications" target="_blank" rel="noopener noreferrer">
              {t('messaging.discord.openPortal')}
            </a>
          </div>
        </Row>
      </Group>

      {tokenSet && (
        <Group title={t('console.pages.alerts')}>
          <AlertPerson
            channel="discord"
            value={form.alertPersonId}
            onChange={(alertPersonId) => set({ alertPersonId })}
            onTest={(personId) => test.mutate({ personId })}
            testing={test.isPending}
          />
        </Group>
      )}

      {tokenSet && (
        <div className="st-group">
          <Row label="">
            <Button kind="danger" onClick={() => setAskRemove(true)}>
              {t('messaging.discord.remove')}
            </Button>
          </Row>
        </div>
      )}

      <SaveBar
        dirty={token !== '' || channelsChanged || personChanged}
        saving={save.isPending}
        onSave={() =>
          save.mutate({
            token: token || undefined,
            allowedChannels: channelsChanged ? form.channels.split(/[\s,]+/).filter(Boolean) : undefined,
            alertPersonId: personChanged ? form.alertPersonId : undefined,
          })
        }
        onUndo={() => setForm(was)}
      />

      <Confirm
        open={askEnable}
        onClose={() => setAskEnable(false)}
        title={t('messaging.discord.riskTitle')}
        body={
          <div className="st-stack">
            <p>{t('messaging.riskBody')}</p>
            <p>{t('messaging.riskCost')}</p>
          </div>
        }
        action={t('settings.commandsRiskAccept')}
        onConfirm={() => setEnabled.mutateAsync({ enabled: true })}
      />
      <Confirm
        open={askRemove}
        onClose={() => setAskRemove(false)}
        title={t('messaging.discord.removeTitle')}
        body={t('messaging.discord.removeBody')}
        action={t('actions.remove')}
        danger
        onConfirm={() => remove.mutateAsync()}
      />
    </>
  );
}
