import { useEffect, useState } from 'react';
import { Link2, Search, Trash2, UserPlus, Users } from 'lucide-react';
import type { FriendRequestsResponse, FriendsResponse, InviteLink, UserPublic, UserSearchResult } from '../../shared/types';
import { Avatar, Button, Card, ConfirmDialog, EmptyState, ErrorState, SectionTitle, Spinner, TextInput, toast, toastError } from '../components/ui';
import { LinkSheet } from '../features/friends/LinkSheet';
import { t } from '../lib/i18n';
import { api, ApiError } from '../services/api';
import { invalidate, useQuery } from '../services/queryStore';

function UserRow({ user, children }: { user: UserPublic; children?: React.ReactNode }) {
  return (
    <div className="anim-rise flex items-center gap-3 py-2">
      <Avatar name={user.displayName} url={user.avatarUrl} />
      <div className="min-w-0 flex-1">
        <div className="truncate font-bold">{user.displayName}</div>
        {user.username && <div className="truncate text-sm text-ink-2">@{user.username}</div>}
      </div>
      {children}
    </div>
  );
}

function SearchSection({ onRequestSent }: { onRequestSent: () => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<UserSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [sentIds, setSentIds] = useState<string[]>([]);

  useEffect(() => {
    const value = query.trim().replace(/^@/, '');
    if (value.length < 2) {
      setResults(null);
      setError(null);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      api<{ users: UserSearchResult[] }>(`/users/search?q=${encodeURIComponent(value)}`)
        .then((response) => {
          if (cancelled) return;
          setResults(response.users);
          setError(null);
        })
        .catch((caught: unknown) => {
          if (!cancelled) setError(caught);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  const send = async (user: UserSearchResult) => {
    try {
      await api('/friends/requests', { method: 'POST', body: { userId: user.id } });
      setSentIds((ids) => [...ids, user.id]);
      toast(t('friends.requestSent'));
      onRequestSent();
    } catch (caught) {
      toastError(caught);
    }
  };

  return (
    <div>
      <div className="relative">
        <Search size={18} className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-ink-3" aria-hidden />
        <TextInput
          type="search"
          aria-label={t('friends.searchPlaceholder')}
          autoCapitalize="none"
          autoCorrect="off"
          className="pl-10"
          placeholder={t('friends.searchPlaceholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      {results !== null || error ? (
        <div className="mt-2">
          {error ? (
            <p className="px-1 text-sm text-danger">{error instanceof ApiError ? error.message : ''}</p>
          ) : results && results.length === 0 && !searching ? (
            <p className="px-1 text-sm text-ink-2">{t('friends.searchEmpty')}</p>
          ) : (
            results?.map((user) => {
              const relation = sentIds.includes(user.id) ? 'outgoing' : user.relation;
              return (
                <UserRow key={user.id} user={user}>
                  {relation === 'none' && (
                    <Button size="sm" icon={UserPlus} onClick={() => void send(user)}>
                      {t('friends.add')}
                    </Button>
                  )}
                  {relation === 'incoming' && (
                    <Button size="sm" onClick={() => void send(user)}>
                      {t('friends.acceptIncoming')}
                    </Button>
                  )}
                  {relation === 'outgoing' && <span className="text-sm text-ink-3">{t('friends.alreadyRequested')}</span>}
                  {relation === 'friend' && <span className="text-sm text-ink-3">{t('friends.alreadyFriend')}</span>}
                </UserRow>
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

export default function FriendsPage() {
  const friends = useQuery<FriendsResponse>('/friends');
  const requests = useQuery<FriendRequestsResponse>('/friends/requests');
  const [link, setLink] = useState<InviteLink | null>(null);
  const [creatingLink, setCreatingLink] = useState(false);
  const [removing, setRemoving] = useState<UserPublic | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [busyRequest, setBusyRequest] = useState<string | null>(null);

  const createLink = async () => {
    setCreatingLink(true);
    try {
      setLink(await api<InviteLink>('/friends/invites', { method: 'POST' }));
    } catch (error) {
      toastError(error);
    } finally {
      setCreatingLink(false);
    }
  };

  const act = async (id: string, path: string, method: 'POST' | 'DELETE', message?: string) => {
    setBusyRequest(id);
    try {
      await api(path, { method });
      await invalidate('/friends');
      if (message) toast(message);
    } catch (error) {
      toastError(error);
      void invalidate('/friends');
    } finally {
      setBusyRequest(null);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setRemoveBusy(true);
    try {
      await api(`/friends/${removing.id}`, { method: 'DELETE' });
      await invalidate('/friends');
      toast(t('friends.removed'));
      setRemoving(null);
    } catch (error) {
      toastError(error);
    } finally {
      setRemoveBusy(false);
    }
  };

  const incoming = requests.data?.incoming ?? [];
  const outgoing = requests.data?.outgoing ?? [];
  const list = friends.data?.friends ?? [];

  return (
    <div className="anim-fade flex flex-col gap-5">
      <header className="flex items-center justify-between gap-3">
        <h1 className="text-[22px] font-bold">{t('friends.title')}</h1>
        {list.length > 0 && (
          <Button size="sm" icon={Link2} loading={creatingLink} onClick={() => void createLink()}>
            {t('friends.inviteShort')}
          </Button>
        )}
      </header>

      <SearchSection onRequestSent={() => void invalidate('/friends/requests')} />

      {incoming.length > 0 && (
        <div>
          <SectionTitle>{t('friends.incoming')}</SectionTitle>
          <Card className="py-2">
            {incoming.map((request) => (
              <UserRow key={request.id} user={request.user}>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    disabled={busyRequest === request.id}
                    onClick={() => void act(request.id, `/friends/requests/${request.id}/accept`, 'POST', t('friends.accepted'))}
                  >
                    {t('friends.accept')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busyRequest === request.id}
                    onClick={() => void act(request.id, `/friends/requests/${request.id}/reject`, 'POST')}
                  >
                    {t('friends.reject')}
                  </Button>
                </div>
              </UserRow>
            ))}
          </Card>
        </div>
      )}

      {outgoing.length > 0 && (
        <div>
          <SectionTitle>{t('friends.outgoing')}</SectionTitle>
          <Card className="py-2">
            {outgoing.map((request) => (
              <UserRow key={request.id} user={request.user}>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busyRequest === request.id}
                  onClick={() => void act(request.id, `/friends/requests/${request.id}`, 'DELETE')}
                >
                  {t('friends.cancelRequest')}
                </Button>
              </UserRow>
            ))}
          </Card>
        </div>
      )}

      {friends.error && !friends.data ? (
        <ErrorState error={friends.error} onRetry={() => void friends.refetch()} />
      ) : !friends.data ? (
        <Spinner />
      ) : list.length === 0 ? (
        <EmptyState
          icon={Users}
          title={t('friends.emptyTitle')}
          text={t('friends.emptyText')}
          action={
            <Button className="w-full" icon={Link2} loading={creatingLink} onClick={() => void createLink()}>
              {t('friends.inviteByLink')}
            </Button>
          }
        />
      ) : (
        <div>
          <SectionTitle>{t('friends.list')}</SectionTitle>
          <Card className="py-2">
            {list.map((friend) => (
              <UserRow key={friend.id} user={friend}>
                <button
                  type="button"
                  aria-label={`${t('friends.remove')}: ${friend.displayName}`}
                  onClick={() => setRemoving(friend)}
                  className="press inline-flex h-10 w-10 items-center justify-center rounded-full text-ink-3"
                >
                  <Trash2 size={18} aria-hidden />
                </button>
              </UserRow>
            ))}
          </Card>
        </div>
      )}

      {link && (
        <LinkSheet
          title={t('friends.inviteByLink')}
          url={link.url}
          hint={t('friends.linkHint')}
          shareText={t('friends.inviteText')}
          onClose={() => setLink(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={t('friends.removeTitle')}
          text={t('friends.removeText', { name: removing.displayName })}
          confirmLabel={t('common.delete')}
          danger
          loading={removeBusy}
          onConfirm={() => void remove()}
          onCancel={() => setRemoving(null)}
        />
      )}
    </div>
  );
}
