import { useMemo, useState } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import { formatMoney, type CurrencyCode, type MemberBalance } from '../../../shared/finance';
import type { TripMember } from '../../../shared/types';
import { formatPercent } from '../../lib/format';
import { t } from '../../lib/i18n';
import { memberColor, memberName } from '../../lib/members';

interface Slice {
  id: string;
  name: string;
  amountMinor: number;
  color: string;
  bp: number;
}

function SliceTooltip({ active, payload, currency }: { active?: boolean; payload?: { payload: Slice }[]; currency: CurrencyCode }) {
  const slice = active ? payload?.[0]?.payload : undefined;
  if (!slice) return null;
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-[13px] shadow-float">
      <div className="font-bold">{slice.name}</div>
      <div className="tabular text-ink-2">
        {formatMoney(slice.amountMinor, currency)} · {formatPercent(slice.bp)}
      </div>
    </div>
  );
}

/** Доли фактических оплат. Точные суммы всегда есть в легенде: цвет не единственный носитель смысла. */
export default function PayerDonut({
  balances,
  members,
  currency,
  totalMinor,
}: {
  balances: MemberBalance[];
  members: TripMember[];
  currency: CurrencyCode;
  totalMinor: number;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const slices = useMemo<Slice[]>(
    () =>
      members
        .map((member) => {
          const paid = balances.find((item) => item.userId === member.id)?.paidMinor ?? 0;
          return {
            id: member.id,
            name: memberName(members, member.id, t('common.unknownUser')),
            amountMinor: paid,
            color: memberColor(members, member.id),
            bp: totalMinor > 0 ? Math.round((paid * 10_000) / totalMinor) : 0,
          };
        })
        .filter((slice) => slice.amountMinor > 0),
    [balances, members, totalMinor],
  );

  const selected = slices.find((slice) => slice.id === selectedId) ?? null;
  const centerAmount = formatMoney(selected ? selected.amountMinor : totalMinor, currency);
  // Длинные суммы (например, в динарах) не должны наезжать на кольцо.
  const centerSize = centerAmount.length > 13 ? 'text-[15px]' : centerAmount.length > 9 ? 'text-[18px]' : 'text-[22px]';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  return (
    <div>
      <div className="relative mx-auto h-56 w-full max-w-[280px]">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie
              data={slices}
              dataKey="amountMinor"
              nameKey="name"
              innerRadius="68%"
              outerRadius="96%"
              startAngle={90}
              endAngle={-270}
              paddingAngle={slices.length > 1 ? 1.5 : 0}
              cornerRadius={4}
              stroke="var(--surface)"
              strokeWidth={2}
              isAnimationActive={!reduceMotion}
              animationDuration={250}
              onClick={(_, index) => {
                const id = slices[index]?.id ?? null;
                setSelectedId((previous) => (previous === id ? null : id));
              }}
            >
              {slices.map((slice) => (
                <Cell key={slice.id} fill={slice.color} opacity={selectedId && selectedId !== slice.id ? 0.35 : 1} />
              ))}
            </Pie>
            <Tooltip content={<SliceTooltip currency={currency} />} isAnimationActive={false} />
          </PieChart>
        </ResponsiveContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="max-w-[55%] truncate text-[13px] text-ink-2">{selected ? selected.name : t('overview.total')}</span>
          <span className={`tabular leading-tight font-bold ${centerSize}`}>{centerAmount}</span>
          {selected && <span className="tabular text-[13px] text-ink-2">{formatPercent(selected.bp)}</span>}
        </div>
      </div>

      <ul className="mt-3 flex flex-col">
        {slices.map((slice) => (
          <li key={slice.id}>
            <button
              type="button"
              aria-pressed={selectedId === slice.id}
              onClick={() => setSelectedId((previous) => (previous === slice.id ? null : slice.id))}
              className="press flex min-h-11 w-full items-center gap-2.5 rounded-lg text-left text-sm"
            >
              <span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: slice.color }} />
              <span className="min-w-0 flex-1 truncate">{slice.name}</span>
              <span className="tabular shrink-0 text-ink-2">{formatPercent(slice.bp)}</span>
              <span className="tabular shrink-0 text-right font-bold">{formatMoney(slice.amountMinor, currency)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
