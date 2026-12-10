import { Calendar } from 'lucide-react';
import {
  ecDateInputToEndIso,
  ecDateInputToStartIso,
  formatEcMonthLabel,
  getCurrentEcMonth,
  getEcMonthKey,
  getPreviousEcMonth,
} from '../lib/ecuadorTime';

export type PeriodMode = 'current' | 'previous' | 'month' | 'all' | 'custom';

export interface PeriodFilterValue {
  mode: PeriodMode;
  month: string; // YYYY-MM (Ecuador)
  fromDate: string; // YYYY-MM-DD
  toDate: string; // YYYY-MM-DD
}

export function createDefaultPeriodFilter(initialMode: PeriodMode = 'current'): PeriodFilterValue {
  return {
    mode: initialMode,
    month: getCurrentEcMonth(),
    fromDate: '',
    toDate: '',
  };
}

export function matchesPeriodFilter(iso: string | null | undefined, period: PeriodFilterValue): boolean {
  if (!iso) return period.mode === 'all';
  if (period.mode === 'all') return true;
  if (period.mode === 'current' || period.mode === 'previous' || period.mode === 'month') {
    return getEcMonthKey(iso) === period.month;
  }
  if (period.mode === 'custom') {
    const t = new Date(iso).getTime();
    if (period.fromDate && t < new Date(ecDateInputToStartIso(period.fromDate)).getTime()) return false;
    if (period.toDate && t >= new Date(ecDateInputToEndIso(period.toDate)).getTime()) return false;
    return true;
  }
  return true;
}

export function getPeriodLabel(period: PeriodFilterValue): string {
  if (period.mode === 'all') return 'Histórico completo';
  if (period.mode === 'custom') {
    if (period.fromDate && period.toDate) return `${period.fromDate} a ${period.toDate}`;
    if (period.fromDate) return `Desde ${period.fromDate}`;
    if (period.toDate) return `Hasta ${period.toDate}`;
    return 'Rango personalizado';
  }
  return formatEcMonthLabel(period.month);
}

interface PeriodFilterBarProps {
  value: PeriodFilterValue;
  onChange: (next: PeriodFilterValue) => void;
  availableMonths: string[];
  allowCustomRange?: boolean;
}

export default function PeriodFilterBar({
  value,
  onChange,
  availableMonths,
  allowCustomRange = false,
}: PeriodFilterBarProps) {
  const currentYm = getCurrentEcMonth();
  const prevYm = getPreviousEcMonth(currentYm);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex items-center gap-1 bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl p-1 flex-wrap">
        <span className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-[#6B7280] px-2">
          <Calendar size={11} /> Período:
        </span>
        <button
          type="button"
          onClick={() => onChange({ ...value, mode: 'current', month: currentYm })}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
            value.mode === 'current'
              ? 'bg-[#1A4E26] text-white shadow-xs'
              : 'text-[#6B7280] hover:text-[#111111]'
          }`}
        >
          Mes actual ({formatEcMonthLabel(currentYm, true)})
        </button>
        <button
          type="button"
          onClick={() => onChange({ ...value, mode: 'previous', month: prevYm })}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
            value.mode === 'previous'
              ? 'bg-[#1A4E26] text-white shadow-xs'
              : 'text-[#6B7280] hover:text-[#111111]'
          }`}
        >
          Mes anterior
        </button>
        <button
          type="button"
          onClick={() => onChange({ ...value, mode: 'all' })}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
            value.mode === 'all'
              ? 'bg-[#1A4E26] text-white shadow-xs'
              : 'text-[#6B7280] hover:text-[#111111]'
          }`}
        >
          Todos los meses
        </button>
        {allowCustomRange && (
          <button
            type="button"
            onClick={() => onChange({ ...value, mode: 'custom' })}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
              value.mode === 'custom'
                ? 'bg-[#1A4E26] text-white shadow-xs'
                : 'text-[#6B7280] hover:text-[#111111]'
            }`}
          >
            Rango
          </button>
        )}
      </div>

      {/* Selector directo de mes YYYY-MM */}
      <select
        value={value.mode === 'month' || value.mode === 'current' || value.mode === 'previous' ? value.month : ''}
        onChange={(e) => {
          const ym = e.target.value;
          if (!ym) {
            onChange({ ...value, mode: 'all' });
          } else if (ym === currentYm) {
            onChange({ ...value, mode: 'current', month: ym });
          } else if (ym === prevYm) {
            onChange({ ...value, mode: 'previous', month: ym });
          } else {
            onChange({ ...value, mode: 'month', month: ym });
          }
        }}
        className="bg-white border border-[#C8D8CB] rounded-xl px-3 py-2 text-xs font-semibold text-[#111111] focus:outline-none focus:border-[#1A4E26] cursor-pointer"
        aria-label="Seleccionar mes"
      >
        <option value="">Elegir mes específico…</option>
        {availableMonths.map((ym) => (
          <option key={ym} value={ym}>
            {formatEcMonthLabel(ym)}
          </option>
        ))}
      </select>

      {allowCustomRange && value.mode === 'custom' && (
        <div className="flex items-center gap-1.5 bg-white border border-[#C8D8CB] rounded-xl px-2.5 py-1.5 text-xs">
          <input
            type="date"
            value={value.fromDate}
            onChange={(e) => onChange({ ...value, fromDate: e.target.value })}
            className="text-xs text-[#111111] focus:outline-none"
          />
          <span className="text-[#9CA3AF]">→</span>
          <input
            type="date"
            value={value.toDate}
            onChange={(e) => onChange({ ...value, toDate: e.target.value })}
            className="text-xs text-[#111111] focus:outline-none"
          />
        </div>
      )}
    </div>
  );
}
