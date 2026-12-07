import type { TripMember } from '../../shared/types';

const PALETTE_SIZE = 8;

/**
 * Цвет закреплён за участником по порядку вступления, поэтому у всех участников
 * поездки он одинаков и не зависит от их личного акцента. Участники сверх
 * палитры получают нейтральный цвет: новые оттенки перестали бы быть различимы.
 */
export function memberColor(members: Pick<TripMember, 'id'>[], userId: string): string {
  const index = members.findIndex((member) => member.id === userId);
  return index >= 0 && index < PALETTE_SIZE ? `var(--series-${index + 1})` : 'var(--series-other)';
}

export function memberName(members: TripMember[], userId: string, fallback: string): string {
  return members.find((member) => member.id === userId)?.displayName ?? fallback;
}

export function activeMembers(members: TripMember[]): TripMember[] {
  return members.filter((member) => member.leftAt === null);
}
