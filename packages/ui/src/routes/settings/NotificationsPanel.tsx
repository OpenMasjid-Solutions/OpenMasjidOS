// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { Button } from '../../console/Button';
import { Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { SaveBar } from '../../console/SaveBar';
import { Segmented } from '../../console/Segmented';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { Loaded, Row } from './shared';

type Notifications = RouterOutputs['settings']['get']['notifications'];

/** The webhook, in the Alerts page's panel. `onDirty` says when closing it would lose something typed. */
export function NotificationsPanel({ onDirty }: { onDirty: (dirty: boolean) => void }) {
  const settings = trpc.settings.get.useQuery();
  return <Loaded query={settings}>{(s) => <Webhook n={s.notifications} onDirty={onDirty} />}</Loaded>;
}

function Webhook({ n, onDirty }: { n: Notifications; onDirty: (dirty: boolean) => void }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // What was typed, or null while its box still shows what is stored. The server takes all
  // four fields at once, and re-sending what the page opened with put back a webhook another
  // device had changed since.
  const [url, setUrl] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const shownUrl = url ?? n.url;
  const shownLabel = label ?? n.label;
  const dirty = shownUrl !== n.url || shownLabel !== n.label;

  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);

  const save = trpc.settings.update.useMutation();
  const test = trpc.notifications.test.useMutation();
  // The switch and the service are saved with the address as it is stored, not as typed.
  async function patch(next: Partial<Notifications>) {
    await save.mutateAsync({ notifications: { enabled: n.enabled, type: n.type, url: n.url, label: n.label, ...next } });
    await utils.settings.get.invalidate();
  }
  async function saveText() {
    await patch({ url: shownUrl, label: shownLabel });
    // Back to showing what is stored, but only for what was saved as it stands: a box being
    // typed in meanwhile keeps its text.
    setUrl((u) => (u === url ? null : u));
    setLabel((l) => (l === label ? null : l));
  }
  const failed = (e: unknown, fallback = t('errors.generic')) => showToast(errorText(e, fallback), { tone: 'bad' });

  async function sendTest() {
    // Save what is in the boxes first so the test uses them, and stop if that was refused:
    // the test would otherwise go to the webhook stored before, and say "sent".
    if (dirty) {
      try {
        await saveText();
      } catch (e) {
        return failed(e);
      }
    }
    try {
      await test.mutateAsync();
      showToast(t('settings.notificationsTestSent'));
    } catch (e) {
      failed(e, t('settings.notificationsTestFailed'));
    }
  }

  return (
    <>
      <p className="st-note">{t('settings.notificationsHint')}</p>
      <Row label={t('settings.notificationsEnable')}>
        <Toggle checked={n.enabled} onChange={(enabled) => patch({ enabled })} label={t('settings.notificationsEnable')} />
      </Row>
      {/* Something typed and not saved stays in sight: the bar below still offers to save it. */}
      {(n.enabled || dirty) && (
        <>
          <Row label={t('settings.notificationsService')}>
            <Segmented
              label={t('settings.notificationsService')}
              value={n.type}
              onChange={(type) => void patch({ type }).catch((e) => failed(e))}
              options={[
                { value: 'slack', label: t('settings.notificationsSlack') },
                { value: 'discord', label: t('settings.notificationsDiscord') },
                { value: 'generic', label: t('settings.notificationsGeneric') },
              ]}
            />
          </Row>
          <FormRow label={t('settings.notificationsUrl')} hint={t('settings.notificationsUrlHint')}>
            <Input
              type="url"
              dir="ltr"
              placeholder="https://hooks.slack.com/…"
              value={shownUrl}
              onChange={(e) => setUrl(e.target.value.trim())}
            />
          </FormRow>
          <FormRow label={t('settings.notificationsLabel')} hint={t('settings.notificationsLabelHint')}>
            <Input value={shownLabel} onChange={(e) => setLabel(e.target.value)} />
          </FormRow>
          <div>
            <Button busy={test.isPending} disabled={!shownUrl || save.isPending} onClick={() => void sendTest()}>
              {t('settings.notificationsTest')}
            </Button>
          </div>
        </>
      )}
      <SaveBar
        dirty={dirty}
        saving={save.isPending}
        onSave={() => void saveText().catch((e) => failed(e))}
        onUndo={() => {
          setUrl(null);
          setLabel(null);
        }}
      />
    </>
  );
}
