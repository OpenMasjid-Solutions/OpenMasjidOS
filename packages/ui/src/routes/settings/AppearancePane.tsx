// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Upload } from 'lucide-react';
import { getCsrf } from '../../lib/session';
import { usePrefs, prefsStore, ACCENTS, WALLPAPERS } from '../../lib/prefs';
import { errorText, ShownError } from '../../lib/errors';
import { Button } from '../../console/Button';
import { Input, Select } from '../../console/fields';
import { FormRow } from '../../console/FormRow';
import { SaveBar } from '../../console/SaveBar';
import { Segmented } from '../../console/Segmented';
import { showToast } from '../../console/Toast';
import { Toggle } from '../../console/Toggle';
import { Group, Row } from './shared';

// IANA zones for the clock picker, when the browser exposes them.
const TIMEZONES: string[] = (() => {
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    return fn ? fn('timeZone') : [];
  } catch {
    return [];
  }
})();

/** Masjid logo, reused across the masjid's outbound emails (alerts, and receipts an app
 *  sends) and as the sender on webhook messages. Presentation, not masjid/prayer config. */
function BrandingPanel() {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [present, setPresent] = useState(false);
  // Asked first: the picture itself answers 404 when there is no logo, and that would sit
  // in the browser's console as an error on every visit.
  useEffect(() => {
    let gone = false;
    fetch('/api/public/appearance')
      .then((r) => r.json())
      .then((a: { logo?: string }) => !gone && setPresent(!!a.logo))
      .catch(() => {});
    return () => {
      gone = true;
    };
  }, []);
  const [ver, setVer] = useState(0); // cache-buster so a replace/remove reloads the preview

  async function upload(file: File) {
    setUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/branding/logo', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-omos-csrf': getCsrf() },
        body: fd,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new ShownError(body.error || t('errors.generic'));
      }
      setVer((v) => v + 1);
      setPresent(true);
      showToast(t('settings.logoSaved'));
    } catch (e) {
      showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
    } finally {
      setUploading(false);
    }
  }

  async function remove() {
    try {
      const res = await fetch('/api/branding/logo', {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'x-omos-csrf': getCsrf() },
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new ShownError(body.error || t('errors.generic'));
      }
      setVer((v) => v + 1);
      setPresent(false);
    } catch (e) {
      showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
    }
  }

  return (
    <Group title={t('settings.logo')}>
      <Row
        label={present ? t('settings.logoSet') : t('settings.logoNone')}
        info={t('settings.logoHint')}
        hint={t('settings.logoFormats')}
      >
        {present ? (
          <img className="st-logo" src={`/api/public/logo?v=${ver}`} alt={t('settings.logo')} onError={() => setPresent(false)} />
        ) : (
          <span className="c-tile c-tile--lg">
            <Image className="c-icon c-icon--lg" aria-hidden />
          </span>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void upload(f);
            e.target.value = '';
          }}
        />
        <Button icon={Upload} busy={uploading} onClick={() => inputRef.current?.click()}>
          {present ? t('settings.logoReplace') : t('settings.logoUpload')}
        </Button>
        {present && (
          <Button kind="quiet" disabled={uploading} onClick={() => void remove()}>
            {t('settings.logoRemove')}
          </Button>
        )}
      </Row>
    </Group>
  );
}

/** Appearance: how the dashboard looks, and the masjid logo. */
export function AppearancePane() {
  const { t } = useTranslation();
  const prefs = usePrefs();
  // What was typed, or null while the box shows what is saved.
  const [name, setName] = useState<string | null>(null);
  const [image, setImage] = useState<string | null>(null);
  const shownName = name ?? prefs.dashboardName;
  const shownImage = image ?? prefs.wallpaperImage;
  function undo() {
    setName(null);
    setImage(null);
  }

  return (
    <>
      <Group title={t('console.settings.look')}>
        <Row label={t('settings.theme')}>
          <Segmented
            label={t('settings.theme')}
            line
            value={prefs.theme}
            onChange={(theme) => prefsStore.patch({ theme })}
            options={[
              { value: 'dark', label: t('settings.themeDark') },
              { value: 'light', label: t('settings.themeLight') },
              { value: 'system', label: t('settings.themeSystem') },
            ]}
          />
        </Row>
        <Row label={t('settings.accent')}>
          <div className="st-swatches" role="group" aria-label={t('settings.accent')}>
            {Object.entries(ACCENTS).map(([id, a]) => (
              <button
                key={id}
                type="button"
                className="st-swatch"
                style={{ background: a.primary }}
                aria-label={t(a.label)}
                title={t(a.label)}
                aria-pressed={prefs.accent === id}
                onClick={() => prefsStore.patch({ accent: id })}
              />
            ))}
          </div>
        </Row>
        <Row label={t('settings.wallpaper')} info={t('console.settings.wallpaperInfo')}>
          <div className="st-swatches" role="group" aria-label={t('settings.wallpaper')}>
            {Object.entries(WALLPAPERS).map(([id, w]) => (
              <button
                key={id}
                type="button"
                className="st-swatch"
                style={{ background: w.preview }}
                aria-label={t(w.label)}
                title={t(w.label)}
                aria-pressed={!prefs.wallpaperImage && prefs.wallpaper === id}
                onClick={() => prefsStore.patch({ wallpaper: id, wallpaperImage: '' })}
              />
            ))}
          </div>
        </Row>
        <FormRow label={t('settings.wallpaperImage')} info={t('settings.wallpaperImageHint')}>
          <Input
            type="url"
            dir="ltr"
            placeholder="https://…/wallpaper.jpg"
            value={shownImage}
            onChange={(e) => setImage(e.target.value.trim())}
          />
          {prefs.wallpaperImage && (
            <Button
              kind="quiet"
              onClick={() => {
                setImage(null);
                prefsStore.patch({ wallpaperImage: '' });
              }}
            >
              {t('settings.logoRemove')}
            </Button>
          )}
        </FormRow>
      </Group>

      <Group title={t('console.settings.dashboard')}>
        <FormRow label={t('settings.dashboardName')} info={t('settings.dashboardNameHint')}>
          <Input placeholder={t('settings.dashboardNamePlaceholder')} value={shownName} onChange={(e) => setName(e.target.value)} />
        </FormRow>
        <Row label={t('settings.showSplash')}>
          <Toggle checked={prefs.showSplash} onChange={(showSplash) => prefsStore.patch({ showSplash })} label={t('settings.showSplash')} />
        </Row>
        <Row label={t('settings.showClock')}>
          <Toggle checked={prefs.showClock} onChange={(showClock) => prefsStore.patch({ showClock })} label={t('settings.showClock')} />
        </Row>
        {prefs.showClock && (
          <>
            <Row label={t('settings.clockFormat')}>
              <Segmented
                label={t('settings.clockFormat')}
                line
                value={prefs.clock24h ? '24' : '12'}
                onChange={(v) => prefsStore.patch({ clock24h: v === '24' })}
                options={[
                  { value: '12', label: t('settings.clock12h') },
                  { value: '24', label: t('settings.clock24h') },
                ]}
              />
            </Row>
            <FormRow label={t('settings.timezone')}>
              <Select value={prefs.timezone} onChange={(e) => prefsStore.patch({ timezone: e.target.value })}>
                <option value="">{t('settings.timezoneAuto')}</option>
                {TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz.replace(/_/g, ' ')}
                  </option>
                ))}
              </Select>
            </FormRow>
          </>
        )}
      </Group>

      {/* With Appearance because that is what an admin is thinking about when they look for it. */}
      <BrandingPanel />

      <SaveBar
        dirty={shownName !== prefs.dashboardName || shownImage !== prefs.wallpaperImage}
        saving={false}
        onSave={() => {
          prefsStore.patch({
            ...(shownName !== prefs.dashboardName && { dashboardName: shownName }),
            ...(shownImage !== prefs.wallpaperImage && { wallpaperImage: shownImage }),
          });
          undo();
          showToast(t('common.saved'));
        }}
        onUndo={undo}
      />
    </>
  );
}
