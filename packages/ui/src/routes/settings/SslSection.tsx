// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { Button } from '../../console/Button';
import { Confirm, Dialog } from '../../console/Dialog';
import { TextArea } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { Notice } from '../../console/Notice';
import { showToast } from '../../console/Toast';
import { markUnsaved } from '../../console/unsaved';
import { Row } from './shared';

export function SslSection() {
  const { t, i18n } = useTranslation();
  const utils = trpc.useUtils();
  const tls = trpc.system.tlsInfo.useQuery();
  const [uploadOpen, setUploadOpen] = useState(false);
  // Asked first: a new certificate replaces an uploaded one with no copy kept, and on a
  // self-signed box it brings the browser's warning back on every device.
  const [askRegenerate, setAskRegenerate] = useState(false);
  const [cert, setCert] = useState('');
  const [key, setKey] = useState('');
  const typed = !!cert || !!key;
  useEffect(() => (typed ? markUnsaved() : undefined), [typed]);
  // A private key is not kept in the page once its box has closed.
  function closeUpload() {
    setUploadOpen(false);
    setCert('');
    setKey('');
  }

  const refresh = () => void utils.system.tlsInfo.invalidate();
  const regenerate = trpc.system.regenerateCert.useMutation();
  const setCustom = trpc.system.setCustomCert.useMutation({
    onSuccess: () => {
      refresh();
      closeUpload();
      showToast(t('settings.sslSaved'));
    },
  });

  const info = tls.data;
  const day = (at: string | number) => new Date(at).toLocaleDateString(i18n.language);
  const date = info?.validTo ? day(info.validTo) : '-';
  // Set when the platform had to replace a damaged certificate at boot to keep the
  // dashboard reachable. Without saying so, an admin whose own certificate was
  // replaced would just meet an unexplained browser warning one morning.
  const recovered = info?.recovered;

  return (
    <>
      <Row
        label={t('console.settings.certificate')}
        info={info && info.type !== 'custom' ? t('settings.sslSelfSignedNote') : undefined}
        hint={
          info && (
            <details className="c-details">
              <summary>{t('settings.sslFingerprint')}</summary>
              <bdi className="st-code">{info.fingerprint}</bdi>
            </details>
          )
        }
      >
        <span className="st-value" role="status">
          {info
            ? info.type === 'custom'
              ? t('console.settings.certCustom', { date })
              : t('console.settings.certSelf', { date })
            : tls.error
              ? t('console.settings.unknown')
              : t('settings.statusChecking')}
        </span>
        <span className="st-acts">
          <Button kind="quiet" onClick={() => setAskRegenerate(true)}>
            {t('settings.sslRegenerate')}
          </Button>
          <Button
            kind="quiet"
            onClick={() => {
              setCustom.reset();
              setUploadOpen(true);
            }}
          >
            {t('settings.sslUseOwn')}
          </Button>
        </span>
        {recovered && (
          <Notice tone="warn">
            {t(recovered.replaced === 'custom' ? 'settings.sslRecoveredCustom' : 'settings.sslRecoveredSelfSigned', {
              date: day(recovered.at),
              reason: recovered.reason,
            })}
          </Notice>
        )}
      </Row>

      <Confirm
        open={askRegenerate}
        onClose={() => setAskRegenerate(false)}
        title={t('confirm.sslRegenerateTitle')}
        body={
          <div className="st-stack">
            <p>{t('confirm.sslRegenerateBody')}</p>
            <p>{info?.type === 'custom' ? t('confirm.sslRegenerateCostCustom') : t('confirm.sslRegenerateCost')}</p>
          </div>
        }
        action={t('confirm.sslRegenerateConfirm')}
        danger
        onConfirm={async () => {
          await regenerate.mutateAsync();
          refresh();
          showToast(t('settings.sslRegenerated'));
        }}
      />

      <Dialog
        open={uploadOpen}
        onClose={closeUpload}
        title={t('settings.sslUploadTitle')}
        // A click beside it must not throw away what was pasted.
        locked={setCustom.isPending || typed}
        actions={
          <>
            <Button kind="quiet" disabled={setCustom.isPending} onClick={closeUpload}>
              {t('common.cancel')}
            </Button>
            <Button
              kind="solid"
              busy={setCustom.isPending}
              disabled={!cert.trim() || !key.trim()}
              onClick={() => setCustom.mutate({ cert: cert.trim() + '\n', key: key.trim() + '\n' })}
            >
              {t('settings.sslSave')}
            </Button>
          </>
        }
      >
        <p>{t('settings.sslUploadBody')}</p>
        <FormRow label={t('settings.sslCertLabel')}>
          <TextArea className="st-code" dir="ltr" placeholder="-----BEGIN CERTIFICATE-----" value={cert} onChange={(e) => setCert(e.target.value)} />
        </FormRow>
        <FormRow label={t('settings.sslKeyLabel')}>
          <TextArea className="st-code" dir="ltr" placeholder="-----BEGIN PRIVATE KEY-----" value={key} onChange={(e) => setKey(e.target.value)} />
        </FormRow>
        {setCustom.error && <Notice tone="bad">{errorText(setCustom.error, t('errors.generic'))}</Notice>}
      </Dialog>
    </>
  );
}
