import { useEffect, useState, useMemo } from 'react';
import {
  DollarSign, TrendingUp, Clock, CheckCircle2, AlertCircle, Eye, Lock, Receipt,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { levelCommissions } from '../../data';
import type { Comision, EstadoComision } from '../../lib/types';
import ComisionDetalleModal from '../../components/ComisionDetalleModal';
import PeriodFilterBar, {
  createDefaultPeriodFilter,
  matchesPeriodFilter,
  getPeriodLabel,
  type PeriodFilterValue,
} from '../../components/PeriodFilterBar';
import {
  comisionBadgeClass,
  tipoComisionBadgeClass,
  tipoComisionLabel,
  comisionLabel,
} from '../../lib/badges';
import {
  extractAvailableEcMonths,
  formatEcDateTime,
  getCurrentEcMonth,
  getEcMonthBoundsIso,
  isPastEcMonth,
} from '../../lib/ecuadorTime';

interface ComisionDistRow extends Comision {
  origen_nombre?: string;
  origen_codigo?: string;
  pedido_numero?: number | null;
  pedido_total?: number | null;
}

function Spinner() {
  return (
    <div className="flex items-center justify-center py-16">
      <div className="w-8 h-8 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

export interface MisComisionesProps {
  scope?: 'no-afiliacion' | 'afiliacion';
}

export default function MisComisiones({ scope = 'no-afiliacion' }: MisComisionesProps) {
  const isAfiliacionScope = scope === 'afiliacion';
  const { user } = useAuth();
  const [comisiones, setComisiones] = useState<ComisionDistRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [compraCalificada, setCompraCalificada] = useState(false);
  const [detalleId, setDetalleId] = useState<string | null>(null);
  const [period, setPeriod] = useState<PeriodFilterValue>(() => createDefaultPeriodFilter('current'));
  const [estadoTab, setEstadoTab] = useState<EstadoComision | 'todas'>('todas');

  useEffect(() => {
    if (!user) return;

    async function load() {
      setLoading(true);
      try {
        const { startIso, endIso } = getEcMonthBoundsIso(getCurrentEcMonth());
        let q = supabase
          .from('comisiones')
          .select(`*,
            origen:profiles!origen_id(id, nombre_completo, codigo_distribuidor),
            pedido:pedidos!pedido_id(numero_pedido, total)
          `)
          .eq('beneficiario_id', user!.id)
          .order('created_at', { ascending: false });

        q = isAfiliacionScope ? q.eq('tipo', 'afiliacion') : q.neq('tipo', 'afiliacion');

        const [{ data, error: comsErr }, { data: compraData, error: compraErr }] = await Promise.all([
          q,
          supabase
            .from('pedidos')
            .select('id')
            .eq('distribuidor_id', user!.id)
            .in('estado', ['procesando', 'enviado', 'entregado'])
            .gte('total', 100)
            .gte('created_at', startIso)
            .lt('created_at', endIso)
            .limit(1),
        ]);
        if (comsErr || compraErr) throw new Error('Query error');

        const rows: ComisionDistRow[] = (data ?? []).map((r: Record<string, unknown>) => {
          const ori = r.origen as { nombre_completo?: string; codigo_distribuidor?: string } | null;
          const ped = r.pedido as { numero_pedido?: number | null; total?: number | null } | null;
          return {
            ...(r as unknown as Comision),
            origen_nombre: ori?.nombre_completo ?? '',
            origen_codigo: ori?.codigo_distribuidor ?? '',
            pedido_numero: ped?.numero_pedido ?? null,
            pedido_total: ped?.total ?? null,
          };
        });
        setComisiones(rows);
        setCompraCalificada((compraData?.length ?? 0) > 0);
      } catch {
        setComisiones([]);
        setCompraCalificada(false);
      } finally {
        setLoading(false);
      }
    }
    void load();
  }, [user, isAfiliacionScope]);

  const availableMonths = useMemo(
    () => extractAvailableEcMonths(comisiones.map((c) => c.created_at)),
    [comisiones],
  );

  const inPeriod = useMemo(
    () => comisiones.filter((c) => matchesPeriodFilter(c.created_at, period)),
    [comisiones, period],
  );

  const filtered = useMemo(
    () => (estadoTab === 'todas' ? inPeriod : inPeriod.filter((c) => c.estado === estadoTab)),
    [inPeriod, estadoTab],
  );

  // Excluir canceladas del Total Generado
  const totalNeto = inPeriod.filter((c) => c.estado !== 'cancelado').reduce((s, c) => s + Number(c.monto), 0);
  const totalPendiente = inPeriod.filter((c) => c.estado === 'pendiente').reduce((s, c) => s + Number(c.monto), 0);
  const totalRetenido = inPeriod.filter((c) => c.estado === 'retenida').reduce((s, c) => s + Number(c.monto), 0);
  const totalGanado = inPeriod.filter((c) => c.estado === 'pagado').reduce((s, c) => s + Number(c.monto), 0);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-heading font-bold text-2xl sm:text-3xl text-[#111111]">
          {isAfiliacionScope ? 'Mi Bono por Afiliación' : 'Mis Comisiones'}
        </h1>
        <p className="text-[#6B7280] text-sm mt-1">
          {isAfiliacionScope
            ? 'Bonos del 40% por cada referido directo afiliado.'
            : 'Comisiones generadas por las compras de tu red (Niveles 1–14). Haz clic en cualquier registro para ver la compra y fórmula exacta.'}
        </p>
      </div>

      {/* Banner elegibilidad */}
      {!loading && (
        <div
          className={`rounded-2xl px-5 py-4 border ${
            compraCalificada ? 'bg-[#EBF4ED] border-[#1A4E26]/20' : 'bg-amber-50 border-amber-200'
          }`}
        >
          {compraCalificada ? (
            <div className="flex items-start gap-3">
              <CheckCircle2 size={18} className="shrink-0 mt-0.5 text-[#1A4E26]" />
              <div className="text-sm text-[#1A4E26]">
                <p className="font-bold mb-0.5">Activo este mes (Hora Ecuador)</p>
                <p className="text-[#1A4E26]/80 text-xs leading-relaxed">
                  Tienes tu recompra mensual de $100+ confirmada. Todas tus comisiones del mes están habilitadas para pago.
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-3 text-sm font-medium text-amber-800 flex-wrap">
              <AlertCircle size={16} className="shrink-0" />
              <span className="flex-1 text-xs sm:text-sm">
                Realiza un pedido de <strong>$100 o más</strong> hasta las 23:59 del último día del mes (hora Ecuador) para recibir y liberar automáticamente tus comisiones retenidas de este mes.
              </span>
              <Link
                to="/dashboard/tienda"
                className="shrink-0 px-3.5 py-2 rounded-xl bg-[#1A4E26] text-white text-xs font-bold hover:bg-[#163F1E]"
              >
                Ir a tienda
              </Link>
            </div>
          )}
        </div>
      )}

      {/* Selector de Período */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl p-3.5">
        <PeriodFilterBar value={period} onChange={setPeriod} availableMonths={availableMonths} />
      </div>

      {/* 4 Summary cards */}
      <div data-tour="comisiones-summary-cards" className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 sm:p-5">
          <div className="w-9 h-9 bg-[#D4AF37]/10 rounded-xl flex items-center justify-center mb-3">
            <TrendingUp size={18} className="text-[#D4AF37]" />
          </div>
          <p className="text-[#6B7280] text-xs mb-1">Generado ({getPeriodLabel(period)})</p>
          <p className="font-heading font-extrabold text-2xl text-[#111111]">${totalNeto.toFixed(2)}</p>
        </div>
        <div className="bg-white border border-amber-200 rounded-2xl p-4 sm:p-5">
          <div className="w-9 h-9 bg-amber-50 rounded-xl flex items-center justify-center mb-3">
            <Clock size={18} className="text-amber-600" />
          </div>
          <p className="text-[#6B7280] text-xs mb-1">Pendiente de cobro</p>
          <p className="font-heading font-extrabold text-2xl text-amber-600">${totalPendiente.toFixed(2)}</p>
        </div>
        <div className="bg-white border border-slate-300 rounded-2xl p-4 sm:p-5">
          <div className="w-9 h-9 bg-slate-100 rounded-xl flex items-center justify-center mb-3">
            <Lock size={18} className="text-slate-600" />
          </div>
          <p className="text-[#6B7280] text-xs mb-1">Retenidas</p>
          <p className="font-heading font-extrabold text-2xl text-slate-700">${totalRetenido.toFixed(2)}</p>
        </div>
        <div className="bg-white border border-[#1A4E26]/30 rounded-2xl p-4 sm:p-5">
          <div className="w-9 h-9 bg-[#1A4E26]/10 rounded-xl flex items-center justify-center mb-3">
            <DollarSign size={18} className="text-[#1A4E26]" />
          </div>
          <p className="text-[#6B7280] text-xs mb-1">Total Pagado</p>
          <p className="font-heading font-extrabold text-2xl text-[#1A4E26]">${totalGanado.toFixed(2)}</p>
        </div>
      </div>

      {/* Estado Tabs */}
      <div className="flex gap-1 bg-white border border-[#C8D8CB] rounded-xl p-1 w-fit overflow-x-auto">
        {([
          { key: 'todas', label: 'Todas' },
          { key: 'pendiente', label: 'Pendientes' },
          { key: 'retenida', label: 'Retenidas' },
          { key: 'pagado', label: 'Pagadas' },
          { key: 'cancelado', label: 'Canceladas' },
        ] as const).map((t) => {
          const count = t.key === 'todas' ? inPeriod.length : inPeriod.filter((c) => c.estado === t.key).length;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setEstadoTab(t.key)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap inline-flex items-center gap-1.5 ${
                estadoTab === t.key ? 'bg-[#1A4E26] text-white' : 'text-[#6B7280] hover:text-[#111111]'
              }`}
            >
              {t.label}
              <span className={`text-[10px] px-1.5 rounded-full ${estadoTab === t.key ? 'bg-white/20' : 'bg-[#1A4E26]/10 text-[#1A4E26]'}`}>
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Tabla */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
        {loading ? (
          <Spinner />
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center text-[#6B7280]">
            <DollarSign size={38} className="mx-auto mb-3 text-[#6B7280] opacity-30" />
            <p className="text-base font-bold text-[#111111] mb-1">Sin comisiones en este período</p>
            <p className="text-xs mb-4">Puedes cambiar el selector a "Todos los meses" para ver tu historial completo.</p>
            {period.mode !== 'all' && (
              <button
                type="button"
                onClick={() => setPeriod({ ...period, mode: 'all' })}
                className="px-4 py-2 rounded-xl bg-[#EBF4ED] text-[#1A4E26] text-xs font-bold"
              >
                Ver todos los meses
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#C8D8CB] bg-[#F4F7F5]">
                  {['Origen / Compra', 'Conversión', 'Monto', 'Estado', 'Fecha (EC)', ''].map((h) => (
                    <th key={h} className="px-5 py-3 text-left text-[#6B7280] text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const porc = c.tipo === 'afiliacion'
                    ? 40
                    : c.tipo === 'nivel' && c.nivel_red !== null
                      ? levelCommissions.find((l) => l.nivel === c.nivel_red)?.porcentaje ?? null
                      : c.tipo === 'binaria'
                        ? 50
                        : null;
                  const retCerrada = c.estado === 'retenida' && isPastEcMonth(c.created_at);

                  return (
                    <tr
                      key={c.id}
                      onClick={() => setDetalleId(c.id)}
                      className="border-b border-[#E5ECE7] last:border-0 hover:bg-[#F7FAF8] transition-colors cursor-pointer"
                    >
                      <td className="px-5 py-3">
                        <p className="text-xs font-bold text-[#111111]">
                          {c.origen_nombre || 'Red SUMAK'}
                        </p>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          {c.pedido_numero && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-mono font-bold text-[#1A4E26] bg-[#EBF4ED] px-1.5 py-0.5 rounded">
                              <Receipt size={9} /> NV-{String(c.pedido_numero).padStart(6, '0')}
                            </span>
                          )}
                          {c.pedido_total != null && (
                            <span className="text-[10px] text-[#6B7280]">
                              Compra ${Number(c.pedido_total).toFixed(2)}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-5 py-3 whitespace-nowrap">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${tipoComisionBadgeClass(c.tipo)}`}>
                          {tipoComisionLabel(c.tipo)}
                        </span>
                        {porc !== null && (
                          <p className="text-[10px] text-[#92680A] font-mono font-bold mt-0.5">
                            {porc}%{c.tipo === 'nivel' && c.nivel_red !== null ? ` · Nivel ${c.nivel_red}` : ''}
                          </p>
                        )}
                      </td>
                      <td className="px-5 py-3 font-heading font-extrabold text-sm text-[#111111] whitespace-nowrap">
                        ${Number(c.monto).toFixed(2)}
                      </td>
                      <td className="px-5 py-3 whitespace-nowrap">
                        <span className={`inline-flex px-2.5 py-0.5 rounded-full text-[10px] font-bold ${comisionBadgeClass(c.estado)}`}>
                          {comisionLabel(c.estado)}
                        </span>
                        {c.estado === 'retenida' && (
                          <p className={`text-[9px] font-bold mt-0.5 ${retCerrada ? 'text-slate-500' : 'text-amber-700'}`}>
                            {retCerrada ? 'Mes cerrado' : 'Actívate con $100'}
                          </p>
                        )}
                      </td>
                      <td className="px-5 py-3 text-xs text-[#6B7280] whitespace-nowrap">
                        {formatEcDateTime(c.created_at)}
                      </td>
                      <td className="px-5 py-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setDetalleId(c.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EBF4ED] text-[#1A4E26] text-[11px] font-bold hover:bg-[#D9ECD9]"
                        >
                          <Eye size={12} /> Ver origen
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {detalleId && <ComisionDetalleModal comisionId={detalleId} onClose={() => setDetalleId(null)} />}
    </div>
  );
}
