import { useEffect, useState } from 'react';
import type { AuthResponse } from '../../../shared/types';
import { Avatar, Button, Card, ErrorState } from '../../components/ui';
import { t } from '../../lib/i18n';
import { api } from '../../services/api';

/** Только для `npm run dev`. Этот модуль не входит в production-сборку. */
const TEST_USERS = [
  { telegramId: 100001, firstName: 'Алексей', username: 'alexey_test' },
  { telegramId: 100002, firstName: 'Мария', username: 'maria_test' },
  { telegramId: 100003, firstName: 'Иван', username: 'ivan_test' },
  { telegramId: 100004, firstName: 'Ольга', username: 'olga_test' },
];

const STORAGE_KEY = 'imoney:dev-user';

export default function DevLogin({ onAuth }: { onAuth: (auth: AuthResponse) => void }) {
  const [error, setError] = useState<unknown>(null);

  const login = async (user: (typeof TEST_USERS)[number]) => {
    try {
      const auth = await api<AuthResponse>('/auth/dev', { method: 'POST', body: user });
      // sessionStorage: в разных вкладках можно одновременно быть разными пользователями.
      sessionStorage.setItem(STORAGE_KEY, String(user.telegramId));
      onAuth(auth);
    } catch (caught) {
      setError(caught);
    }
  };

  useEffect(() => {
    const stored = Number(sessionStorage.getItem(STORAGE_KEY));
    const user = TEST_USERS.find((item) => item.telegramId === stored);
    if (user) void login(user);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center gap-4 px-4">
      <div>
        <h1 className="text-xl font-bold">{t('auth.devTitle')}</h1>
        <p className="mt-1 text-sm text-ink-2">{t('auth.devText')}</p>
      </div>
      {error ? <ErrorState error={error} /> : null}
      <Card className="flex flex-col gap-2">
        {TEST_USERS.map((user) => (
          <Button key={user.telegramId} variant="secondary" className="justify-start" onClick={() => void login(user)}>
            <Avatar name={user.firstName} size={28} />
            {user.firstName}
          </Button>
        ))}
      </Card>
    </div>
  );
}
