// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';
import { PhoneField } from '../../components/PhoneField';
import { TwoFactorPanel } from '../../components/TwoFactorPanel';
import { Input } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { SaveBar } from '../../console/SaveBar';
import { showToast } from '../../console/Toast';
import { ChangePassword } from './ChangePassword';
import { Group, Loaded } from './shared';

/** Who you are, and how you prove it. */
export function AccountPane() {
  const me = trpc.auth.me.useQuery();
  return <Loaded query={me}>{(data) => <Account me={data} />}</Loaded>;
}

const detailsOf = (d: { name: string | null; email: string | null; phone: string | null }) => ({
  name: d.name ?? '',
  email: d.email ?? '',
  phone: d.phone ?? '',
});

function Account({ me }: { me: RouterOutputs['auth']['me'] }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // The email is where alerts and emailed codes go; the phone is the same idea for
  // WhatsApp. Each is a destination, never a sign-in.
  const [saved, setSaved] = useState(() => detailsOf(me));
  const [form, setForm] = useState(saved);
  const set = (part: Partial<typeof form>) => setForm((f) => ({ ...f, ...part }));
  const dirty = form.name !== saved.name || form.email !== saved.email || form.phone !== saved.phone;
  /** Only what was changed here is sent: the rest may have been changed on another device since. */
  const changed = (field: keyof typeof form) => (form[field] === saved[field] ? undefined : form[field].trim());

  const save = trpc.auth.updateProfile.useMutation({
    onMutate: () => form,
    onSuccess: (stored, _sent, pressed) => {
      // Show what the server STORED, its answer, rather than what was typed: a cleared
      // email keeps the old address, and the boxes must not go on looking saved blank.
      // Anything typed since Save was pressed stays.
      setSaved(detailsOf(stored));
      setForm((now) => (now === pressed ? detailsOf(stored) : now));
      void utils.auth.me.invalidate();
      // A new address pauses emailed sign-in codes (core auth/twofactor.ts), and two-step
      // sign-in is just below: without this it went on showing them as on.
      void utils.auth.twoFactor.status.invalidate();
      showToast(t('settings.profileSaved'));
    },
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });

  return (
    <>
      <Group title={t('console.settings.yourDetails')}>
        <FormRow label={t('settings.accountName')}>
          <Input autoComplete="name" value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </FormRow>
        <FormRow label={t('settings.accountEmail')} hint={t('settings.accountEmailHint')}>
          <Input type="email" dir="ltr" autoComplete="email" value={form.email} onChange={(e) => set({ email: e.target.value })} />
        </FormRow>
        <PhoneField
          value={form.phone}
          onChange={(phone) => set({ phone })}
          label={t('settings.accountPhone')}
          hint={t('settings.accountPhoneHint')}
        />
      </Group>

      <ChangePassword />

      {/* Below the password because that is the order an admin sets them up in, and because
          it is meaningless without one. */}
      <TwoFactorPanel />

      <SaveBar
        dirty={dirty}
        saving={save.isPending}
        onSave={() =>
          save.mutate({
            name: changed('name') || undefined,
            email: changed('email') || undefined,
            // Sent even when emptied, so clearing the box actually removes the number:
            // `undefined` would mean "leave it alone" and the field would look cleared
            // while alerts kept going to the old phone.
            phone: changed('phone'),
          })
        }
        onUndo={() => setForm(saved)}
      />
    </>
  );
}
