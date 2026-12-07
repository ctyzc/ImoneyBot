import { describe, expect, it } from 'vitest';
import { createTrip, login, request, testEnv } from './helpers';

describe('друзья', () => {
  it('поиск находит только зарегистрированных и по username', async () => {
    const alice = await login('Алиса', 'alice_search');
    await login('Боб', 'bob_search');

    const found = await request('/api/users/search?q=@BOB_sea', { token: alice.token });
    expect(found.status).toBe(200);
    expect(found.body.users).toHaveLength(1);
    expect(found.body.users[0]).toMatchObject({ username: 'bob_search', relation: 'none' });
    // Поиск не раскрывает Telegram ID и настройки.
    expect(found.body.users[0].telegramId).toBeUndefined();

    const missing = await request('/api/users/search?q=never_started_app', { token: alice.token });
    expect(missing.body.users).toEqual([]);

    const self = await request('/api/users/search?q=alice_search', { token: alice.token });
    expect(self.body.users).toEqual([]);
  });

  it('заявка: отправка, входящие и исходящие, принятие', async () => {
    const alice = await login('Алиса', 'alice_req');
    const bob = await login('Боб', 'bob_req');

    const sent = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    expect(sent.status).toBe(201);

    const duplicate = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    expect(duplicate.body.status).toBe('pending');

    const bobRequests = await request('/api/friends/requests', { token: bob.token });
    expect(bobRequests.body.incoming).toHaveLength(1);
    const aliceRequests = await request('/api/friends/requests', { token: alice.token });
    expect(aliceRequests.body.outgoing).toHaveLength(1);

    // Чужую заявку принять нельзя.
    const stranger = await login('Чужой');
    const stolen = await request(`/api/friends/requests/${sent.body.id}/accept`, { method: 'POST', token: stranger.token });
    expect(stolen.status).toBe(404);

    const accepted = await request(`/api/friends/requests/${sent.body.id}/accept`, { method: 'POST', token: bob.token });
    expect(accepted.status).toBe(200);

    const aliceFriends = await request('/api/friends', { token: alice.token });
    const bobFriends = await request('/api/friends', { token: bob.token });
    expect(aliceFriends.body.friends.map((f: { id: string }) => f.id)).toEqual([bob.me.id]);
    expect(bobFriends.body.friends.map((f: { id: string }) => f.id)).toEqual([alice.me.id]);

    const again = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('ALREADY_FRIENDS');
  });

  it('встречная заявка сразу создаёт дружбу', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    const reverse = await request('/api/friends/requests', { method: 'POST', token: bob.token, body: { userId: alice.me.id } });
    expect(reverse.body.status).toBe('accepted');
    const friends = await request('/api/friends', { token: alice.token });
    expect(friends.body.friends).toHaveLength(1);
  });

  it('отклонение и отмена заявки не создают дружбу', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const sent = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    const rejected = await request(`/api/friends/requests/${sent.body.id}/reject`, { method: 'POST', token: bob.token });
    expect(rejected.status).toBe(200);
    expect((await request('/api/friends', { token: alice.token })).body.friends).toEqual([]);

    const again = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    expect(again.status).toBe(201);
    const cancelled = await request(`/api/friends/requests/${again.body.id}`, { method: 'DELETE', token: alice.token });
    expect(cancelled.status).toBe(200);
    expect((await request('/api/friends/requests', { token: bob.token })).body.incoming).toEqual([]);
  });

  it('нельзя добавить себя и несуществующего', async () => {
    const alice = await login('Алиса');
    const self = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: alice.me.id } });
    expect(self.status).toBe(400);
    const ghost = await request('/api/friends/requests', {
      method: 'POST',
      token: alice.token,
      body: { userId: '00000000-0000-0000-0000-000000000000' },
    });
    expect(ghost.status).toBe(404);
    expect(ghost.body.error.code).toBe('USER_NOT_FOUND');
  });

  it('ссылка-приглашение: предпросмотр, принятие, повторно не работает', async () => {
    const alice = await login('Алиса', 'alice_link');
    const bob = await login('Боб');
    const carol = await login('Кэрол');

    const link = await request('/api/friends/invites', { method: 'POST', token: alice.token });
    expect(link.status).toBe(201);
    expect(link.body.url).toMatch(/^https:\/\/t\.me\/imoney_test_bot\?startapp=friend_[A-Za-z0-9_-]+$/);
    const token = link.body.url.split('friend_')[1];

    // В базе хранится только хеш токена.
    const raw = await testEnv.DB.prepare('SELECT 1 AS found FROM friend_invites WHERE token_hash = ?').bind(token).first();
    expect(raw).toBeNull();

    const preview = await request(`/api/friend-invites/${token}`, { token: bob.token });
    expect(preview.status).toBe(200);
    expect(preview.body.inviter).toMatchObject({ displayName: 'Алиса', username: 'alice_link' });
    // Предпросмотр сам по себе дружбу не создаёт.
    expect((await request('/api/friends', { token: bob.token })).body.friends).toEqual([]);

    const own = await request(`/api/friend-invites/${token}/accept`, { method: 'POST', token: alice.token });
    expect(own.status).toBe(400);

    const accepted = await request(`/api/friend-invites/${token}/accept`, { method: 'POST', token: bob.token });
    expect(accepted.status).toBe(200);
    expect((await request('/api/friends', { token: bob.token })).body.friends).toHaveLength(1);

    const reused = await request(`/api/friend-invites/${token}/accept`, { method: 'POST', token: carol.token });
    expect(reused.status).toBe(410);
    expect(reused.body.error.code).toBe('INVITE_EXPIRED');
  });

  it('просроченная и случайная ссылка отклоняются', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const link = await request('/api/friends/invites', { method: 'POST', token: alice.token });
    const token = link.body.url.split('friend_')[1];
    await testEnv.DB.prepare('UPDATE friend_invites SET expires_at = 1 WHERE creator_id = ?').bind(alice.me.id).run();
    expect((await request(`/api/friend-invites/${token}`, { token: bob.token })).status).toBe(410);
    expect((await request('/api/friend-invites/randomguess12345', { token: bob.token })).status).toBe(410);
  });

  it('дружба не даёт доступа к поездкам, удаление из друзей не ломает общие поездки', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const sent = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    await request(`/api/friends/requests/${sent.body.id}/accept`, { method: 'POST', token: bob.token });

    const trip = await createTrip(alice);
    expect((await request(`/api/trips/${trip.id}`, { token: bob.token })).status).toBe(403);

    const invited = await request(`/api/trips/${trip.id}/invites`, { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    expect(invited.status).toBe(201);
    const pending = await request('/api/trip-invites/pending', { token: bob.token });
    expect(pending.body.invites).toHaveLength(1);
    const accepted = await request(`/api/trip-invites/${pending.body.invites[0].id}/accept`, { method: 'POST', token: bob.token });
    expect(accepted.body.tripId).toBe(trip.id);

    expect((await request(`/api/friends/${bob.me.id}`, { method: 'DELETE', token: alice.token })).status).toBe(200);
    expect((await request('/api/friends', { token: bob.token })).body.friends).toEqual([]);
    expect((await request(`/api/trips/${trip.id}`, { token: bob.token })).status).toBe(200);
  });

  it('пригласить напрямую можно только друга', async () => {
    const alice = await login('Алиса');
    const stranger = await login('Незнакомец');
    const trip = await createTrip(alice);
    const res = await request(`/api/trips/${trip.id}/invites`, { method: 'POST', token: alice.token, body: { userId: stranger.me.id } });
    expect(res.status).toBe(403);
  });

  it('друзья из формы создания поездки получают приглашение, а не доступ', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    const stranger = await login('Незнакомец');
    const sent = await request('/api/friends/requests', { method: 'POST', token: alice.token, body: { userId: bob.me.id } });
    await request(`/api/friends/requests/${sent.body.id}/accept`, { method: 'POST', token: bob.token });

    const trip = await createTrip(alice, { memberIds: [bob.me.id, stranger.me.id] });
    expect((await request(`/api/trips/${trip.id}`, { token: bob.token })).status).toBe(403);
    expect((await request('/api/trip-invites/pending', { token: bob.token })).body.invites).toHaveLength(1);
    expect((await request('/api/trip-invites/pending', { token: stranger.token })).body.invites).toEqual([]);
  });
});

describe('персональные настройки', () => {
  it('сохраняются в базе и видны при новом входе', async () => {
    const alice = await login('Алиса');
    const updated = await request('/api/me/preferences', {
      method: 'PATCH',
      token: alice.token,
      body: { theme: 'dark', accentColor: '#FF00AA', notificationLevel: 'important' },
    });
    expect(updated.status).toBe(200);
    const me = await request('/api/me', { token: alice.token });
    expect(me.body).toMatchObject({ theme: 'dark', accentColor: '#FF00AA', notificationLevel: 'important' });

    const partial = await request('/api/me/preferences', { method: 'PATCH', token: alice.token, body: { theme: 'light' } });
    expect(partial.body).toMatchObject({ theme: 'light', accentColor: '#FF00AA' });
  });

  it.each([{ accentColor: 'red' }, { accentColor: '#12345' }, { theme: 'neon' }, { notificationLevel: 'loud' }, {}])(
    'отклоняет некорректные значения: %j',
    async (body) => {
      const alice = await login('Алиса');
      expect((await request('/api/me/preferences', { method: 'PATCH', token: alice.token, body })).status).toBe(400);
    },
  );

  it('настройки одного пользователя не влияют на другого', async () => {
    const alice = await login('Алиса');
    const bob = await login('Боб');
    await request('/api/me/preferences', { method: 'PATCH', token: alice.token, body: { theme: 'dark' } });
    expect((await request('/api/me', { token: bob.token })).body.theme).toBe('system');
  });

  it('отклоняет пустое имя', async () => {
    const alice = await login('Алиса');
    expect((await request('/api/me', { method: 'PATCH', token: alice.token, body: { displayName: '   ' } })).status).toBe(400);
  });
});
