import { useEffect, useState } from 'react';
import { Check, Maximize } from 'lucide-react';
import type { Me, NotificationLevel, ThemePreference } from '../../shared/types';
import { Button, Card, cx, Disclosure, Field, Notice, Segmented, TextInput, toast, toastError } from '../components/ui';
import { useAuth } from '../features/auth/AuthProvider';
import { t, type TextKey } from '../lib/i18n';
import { fullscreenSupported, openTelegramLink, toggleFullscreen } from '../lib/telegram';
import { ACCENT_PRESETS, applyAppearance, readableOn } from '../lib/theme';
import { api } from '../services/api';

const NOTIFY_HINTS: Record<NotificationLevel, TextKey> = {
  all: 'settings.notifyHint.all',
  important: 'settings.notifyHint.important',
  off: 'settings.notifyHint.off',
};

export default function SettingsPage() {
  const { me, setMe } = useAuth();
  const [name, setName] = useState(me.displayName);
  const [savingName, setSavingName] = useState(false);

  useEffect(() => {
    // Состояние диалога с ботом меняется вне приложения: перечитываем профиль при каждом возвращении.
    const refresh = () => {
      if (!document.hidden) api<Me>('/me').then(setMe).catch(() => undefined);
    };
    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => document.removeEventListener('visibilitychange', refresh);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Оформление применяется сразу, а при ошибке сохранения откатывается. */
  const savePreferences = async (patch: Partial<Pick<Me, 'theme' | 'accentColor' | 'notificationLevel'>>) => {
    const previous = me;
    const next = { ...me, ...patch };
    setMe(next);
    applyAppearance(next.theme, next.accentColor);
    try {
      setMe(await api<Me>('/me/preferences', { method: 'PATCH', body: patch }));
    } catch (error) {
      setMe(previous);
      applyAppearance(previous.theme, previous.accentColor);
      toastError(error);
    }
  };

  const saveName = async () => {
    setSavingName(true);
    try {
      setMe(await api<Me>('/me', { method: 'PATCH', body: { displayName: name.trim() } }));
      toast(t('settings.nameSaved'));
    } catch (error) {
      toastError(error);
    } finally {
      setSavingName(false);
    }
  };

  const nameChanged = name.trim() !== me.displayName && name.trim().length > 0;

  return (
    <div className="anim-fade flex flex-col gap-5">
      <h1 className="text-[22px] font-bold">{t('settings.title')}</h1>

      <Card className="flex flex-col gap-3">
        <Field label={t('settings.displayName')}>
          {(id) => <TextInput id={id} value={name} maxLength={64} onChange={(event) => setName(event.target.value)} />}
        </Field>
        {nameChanged && (
          <Button loading={savingName} onClick={() => void saveName()}>
            {t('common.save')}
          </Button>
        )}
      </Card>

      <Card className="flex flex-col gap-1.5">
        <p className="text-[13px] font-bold text-ink-2">{t('settings.theme')}</p>
        <Segmented<ThemePreference>
          label={t('settings.theme')}
          value={me.theme}
          onChange={(theme) => void savePreferences({ theme })}
          options={[
            { value: 'system', label: t('settings.theme.system') },
            { value: 'light', label: t('settings.theme.light') },
            { value: 'dark', label: t('settings.theme.dark') },
          ]}
        />
      </Card>

      <Card className="flex flex-col gap-2">
        <p className="text-[13px] font-bold text-ink-2">{t('settings.notifications')}</p>
        <Segmented<NotificationLevel>
          label={t('settings.notifications')}
          value={me.notificationLevel}
          onChange={(notificationLevel) => void savePreferences({ notificationLevel })}
          options={[
            { value: 'all', label: t('settings.notify.all') },
            { value: 'important', label: t('settings.notify.important') },
            { value: 'off', label: t('settings.notify.off') },
          ]}
        />
        <p className="text-[13px] text-ink-2">{t(NOTIFY_HINTS[me.notificationLevel])}</p>
        {!me.notificationsActive && (
          <Notice
            tone="warn"
            action={
              <Button size="sm" variant="secondary" onClick={() => openTelegramLink(`https://t.me/${me.botUsername}?start=notify`)}>
                {t('settings.botOpen')}
              </Button>
            }
          >
            {t('settings.botInactive')}
          </Notice>
        )}
      </Card>

      <Card className="py-2">
        <Disclosure title={t('settings.more')}>
          <div className="flex flex-wrap gap-3 pb-1">
            {ACCENT_PRESETS.map((preset) => {
              const selected = preset.color.toLowerCase() === me.accentColor.toLowerCase();
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-label={t(`settings.accent.${preset.id}`)}
                  aria-pressed={selected}
                  onClick={() => void savePreferences({ accentColor: preset.color })}
                  className={cx(
                    'press inline-flex h-11 w-11 items-center justify-center rounded-full',
                    selected && 'ring-2 ring-accent-ink ring-offset-2 ring-offset-surface',
                  )}
                  style={{ backgroundColor: preset.color, color: readableOn(preset.color) }}
                >
                  {selected && <Check size={20} aria-hidden />}
                </button>
              );
            })}
          </div>
          {fullscreenSupported() && (
            <Button variant="secondary" icon={Maximize} onClick={toggleFullscreen}>
              {t('settings.fullscreen')}
            </Button>
          )}
        </Disclosure>
      </Card>
    </div>
  );
}
