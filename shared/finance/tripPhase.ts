export type TripStatus = 'open' | 'completed' | 'archived';
export type TripPhase = 'upcoming' | 'active' | 'finished' | 'archived';

/** Фаза зависит от локальной даты пользователя, поэтому вычисляется, а не хранится. */
export function tripPhase(
  trip: { status: TripStatus; startDate: string; endDate: string },
  today: string,
): TripPhase {
  if (trip.status === 'archived') return 'archived';
  if (trip.status === 'completed') return 'finished';
  if (today < trip.startDate) return 'upcoming';
  if (today > trip.endDate) return 'finished';
  return 'active';
}

export function localDateString(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}
