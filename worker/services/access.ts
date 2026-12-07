import { errors } from '../errors';
import { toUserPublic, toTrip, type TripRow, type UserRow } from '../db/mappers';
import type { TripMember, Trip } from '../../shared/types';

/** Возвращает поездку, только если пользователь — её действующий участник. */
export async function requireTripMember(db: D1Database, tripId: string, userId: string): Promise<Trip> {
  const row = await db
    .prepare(
      `SELECT t.* FROM trips t
       JOIN trip_members m ON m.trip_id = t.id
       WHERE t.id = ? AND t.deleted_at IS NULL AND m.user_id = ? AND m.left_at IS NULL`,
    )
    .bind(tripId, userId)
    .first<TripRow>();
  if (!row) throw errors.tripAccess();
  return toTrip(row);
}

export async function loadTripMembers(db: D1Database, tripId: string): Promise<TripMember[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar_url, m.joined_at, m.left_at
       FROM trip_members m JOIN users u ON u.id = m.user_id
       WHERE m.trip_id = ?
       ORDER BY m.joined_at, u.id`,
    )
    .bind(tripId)
    .all<Pick<UserRow, 'id' | 'username' | 'display_name' | 'avatar_url'> & { joined_at: number; left_at: number | null }>();
  return results.map((row) => ({ ...toUserPublic(row), joinedAt: row.joined_at, leftAt: row.left_at }));
}

export function assertNotArchived(trip: Trip): void {
  if (trip.status === 'archived') {
    throw errors.forbidden('Поездка в архиве. Верните её из архива, чтобы изменить расходы.');
  }
}
