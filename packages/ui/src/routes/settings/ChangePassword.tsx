// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { setCsrf } from '../../lib/session';
import { errorText } from '../../lib/errors';
import { MIN_PW } from '../../components/AuthScreen';
import { Button } from '../../console/Button';
import { Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { showToast } from '../../console/Toast';
import { Group, Row } from './shared';

export function ChangePassword() {
  const { t } = useTranslation();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const change = trpc.auth.changePassword.useMutation({
    onSuccess: (res) => {
      // Changing the password rotates the session (and its dashboard key).
      setCsrf(res.csrf);
      setCurrent('');
      setNext('');
      showToast(t('settings.passwordChanged'));
    },
  });
  const error = change.error ? errorText(change.error, t('errors.generic')) : undefined;

  return (
    <Group title={t('console.settings.password')}>
      <FormRow label={t('settings.currentPassword')} error={error}>
        <Input
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(e) => {
            setCurrent(e.target.value);
            change.reset();
          }}
        />
      </FormRow>
      {/* The rule is said up front: the button below stays greyed until it is met, and a
          button that will not press without saying why reads as broken. */}
      <FormRow label={t('settings.newPassword')} hint={t('console.settings.passwordHint')}>
        <Input type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
      </FormRow>
      <Row label="">
        <Button
          kind="outline"
          busy={change.isPending}
          disabled={!current || next.length < MIN_PW}
          onClick={() => change.mutate({ currentPassword: current, newPassword: next })}
        >
          {t('settings.changePassword')}
        </Button>
      </Row>
    </Group>
  );
}
