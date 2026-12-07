import { formatMoney } from '../../../shared/finance';
import type { TripCard as TripCardData } from '../../../shared/types';
import { formatDateRange } from '../../lib/format';
import { navigate } from '../../lib/router';

export function TripCard({ trip }: { trip: TripCardData }) {
  return (
    <button
      type="button"
      onClick={() => navigate(`/trips/${trip.id}`)}
      className="press anim-rise flex w-full items-center gap-3 rounded-2xl border border-line bg-surface p-4 text-left shadow-card"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] leading-snug font-bold break-words">{trip.title}</span>
        <span className="mt-0.5 block truncate text-sm text-ink-2">
          {[trip.destination, formatDateRange(trip.startDate, trip.endDate)].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span className="tabular shrink-0 text-[17px] font-bold">{formatMoney(trip.totalSpentMinor, trip.currency)}</span>
    </button>
  );
}
