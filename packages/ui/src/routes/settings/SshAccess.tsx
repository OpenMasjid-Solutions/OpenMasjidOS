// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import { Button } from '../../console/Button';
import { TextArea } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { showToast } from '../../console/Toast';

export function SshAccess() {
  const { t } = useTranslation();
  const [key, setKey] = useState('');
  const addKey = trpc.system.addSshKey.useMutation({
    onSuccess: () => {
      setKey('');
      showToast(t('settings.sshKeyAdded'));
    },
  });

  return (
    <FormRow
      label={t('settings.ssh')}
      hint={t('settings.sshHint')}
      error={addKey.error ? errorText(addKey.error, t('errors.generic')) : undefined}
    >
      <TextArea
        rows={2}
        dir="ltr"
        placeholder={t('settings.sshKeyPlaceholder')}
        value={key}
        onChange={(e) => {
          setKey(e.target.value);
          addKey.reset();
        }}
      />
      <span className="st-line st-gap">
        <Button
          kind="quiet"
          busy={addKey.isPending}
          disabled={!key.trim()}
          onClick={() => addKey.mutate({ publicKey: key.trim() })}
        >
          {t('settings.sshAddKey')}
        </Button>
      </span>
      <details className="st-more st-gap">
        <summary>{t('console.settings.sshPassword')}</summary>
        <p>{t('settings.sshPasswordNote')}</p>
        <code className="st-code st-codebox" dir="ltr">
          {t('settings.sshPasswordCmd')}
        </code>
      </details>
    </FormRow>
  );
}
