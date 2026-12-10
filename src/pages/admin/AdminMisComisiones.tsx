import { useEffect, useState, useMemo } from 'react';
import { motion } from 'motion/react';
import {
  DollarSign, X, Eye, Layers, Sparkles, CheckCircle2, Clock,
  Search, TrendingUp, Crown, Trophy, RefreshCw, Lock, Receipt,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { useToast } from '../../lib/toast';
import { levelCommissions, tramo2Ranks, getRangoActual, getNextRango } from '../../data';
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
} from '../../lib/ecuadorTime';

const ESTADO_TABS: { key: EstadoComision | 'todas'; label: string }[] = [
  { key: 'pendiente', label: 'Pendientes' },
  { key: 'pagado', label: 'Pagadas' },
  { key: 'retenida', label: 'Retenidas' },
  { key: 'cancelado', label: 'Canceladas' },
  { key: 'todas', label: 'Todas' },
];

type SortKey = 'fecha-desc' | 'fecha-asc' | 'monto-desc' | 'monto-asc';
const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'fecha-desc', label: 'Más recientes primero' },
  { key: 'fecha-asc', label: 'Más antiguas primero' },
  { key: 'monto-desc', label: 'Monto mayor a menor' },
  { key: 'monto-asc', label: 'Monto menor a mayor' },
];

interface ComisionRow extends Comision {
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

export interface AdminMisComisionesProps {
  scope?: 'no-afiliacion' | 'afiliacion';
}

export default function AdminMisComisiones({ scope = 'no-afiliacion' }: AdminMisComisionesProps) {
  const isAfiliacionScope = scope === 'afiliacion';
  const { user } = useAuth();
  const toast = useToast();

  const [comisiones, setComisiones] = useState<ComisionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [directos, setDirectos] = useState(0);
  const [redTotal, setRedTotal] = useState(0);

  // Filtros (Mes actual Ecuador por defecto)
  const [period, setPeriod] = useState<PeriodFilterValue>(() => createDefaultPeriodFilter('current'));
  const [estadoTab, setEstadoTab] = useState<EstadoComision | 'todas'>('pendiente');
  const [nivelFilter, setNivelFilter] = useState<number | 'todos'>('todos');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('fecha-desc');

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [markingBatch, setMarkingBatch] = useState(false);
  const [detalleId, setDetalleId] = useState<string | null>(null);

  async function load() {
    if (!user) return;
    setLoading(true);
    try {
      let comQuery = supabase
        .from('comisiones')
        .select(`*,
          origen:profiles!origen_id(nombre_completo, codigo_distribuidor),
          pedido:pedidos!pedido_id(numero_pedido, total)
        `)
        .eq('beneficiario_id', user.id)
        .order('created_at', { ascending: false });

      comQuery = isAfiliacionScope
        ? comQuery.eq('tipo', 'afiliacion')
        : comQuery.neq('tipo', 'afiliacion');

      const [{ data: comsData }, { data: hijosData }, { data: distribData }] = await Promise.all([
        comQuery,
        supabase.from('profiles').select('id, fecha_aprobacion, fecha_registro').eq('patrocinador_id', user.id),
        supabase.from('profiles').select('id, fecha_aprobacion, fecha_registro').eq('rol', 'distribuidor'),
      ]);

      const rows: ComisionRow[] = (comsData ?? []).map((r: Record<string, unknown>) => {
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

      const { startIso, endIso } = getEcMonthBoundsIso(getCurrentEcMonth());
      const startMs = new Date(startIso).getTime();
      const endMs = new Date(endIso).getTime();
      const isInMonth = (p: { fecha_aprobacion: string | null; fecha_registro: string | null }) => {
        const dateStr = p.fecha_aprobacion ?? p.fecha_registro;
        if (!dateStr) return false;
        const t = new Date(dateStr).getTime();
        return t >= startMs && t < endMs;
      };

      setDirectos(((hijosData ?? []) as { fecha_aprobacion: string | null; fecha_registro: string | null }[]).filter(isInMonth).length);
      setRedTotal(((distribData ?? []) as { fecha_aprobacion: string | null; fecha_registro: string | null }[]).filter(isInMonth).length);
      setComisiones(rows);
      setSelected(new Set());
    } finally {
      setLoading(false);
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPeriod(createDefaultPeriodFilter('current'));
    setEstadoTab('pendiente');
    setNivelFilter('todos');
    setSearch('');
    setSortBy('fecha-desc');
    setDetalleId(null);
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

  const totales = useMemo(() => {
    const activas = inPeriod.filter((c) => c.estado !== 'cancelado');
    return {
      neto: activas.reduce((s, c) => s + Number(c.monto), 0),
      pendiente: inPeriod.filter((c) => c.estado === 'pendiente').reduce((s, c) => s + Number(c.monto), 0),
      pagado: inPeriod.filter((c) => c.estado === 'pagado').reduce((s, c) => s + Number(c.monto), 0),
      retenida: inPeriod.filter((c) => c.estado === 'retenida').reduce((s, c) => s + Number(c.monto), 0),
    };
  }, [inPeriod]);

  const sideFiltered = useMemo(() => {
    let list = inPeriod;
    if (!isAfiliacionScope && nivelFilter !== 'todos') {
      list = list.filter((c) => c.nivel_red === nivelFilter);
    }
    if (search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter((c) =>
        (c.origen_nombre ?? '').toLowerCase().includes(q) ||
        (c.origen_codigo ?? '').toLowerCase().includes(q) ||
        (c.descripcion ?? '').toLowerCase().includes(q) ||
        (c.pedido_numero ? `nv-${String(c.pedido_numero).padStart(6, '0')}`.includes(q) : false),
      );
    }
    return list;
  }, [inPeriod, isAfiliacionScope, nivelFilter, search]);

  const estadoCounts = useMemo(() => ({
    pendiente: sideFiltered.filter((c) => c.estado === 'pendiente').length,
    retenida: sideFiltered.filter((c) => c.estado === 'retenida').length,
    pagado: sideFiltered.filter((c) => c.estado === 'pagado').length,
    cancelado: sideFiltered.filter((c) => c.estado === 'cancelado').length,
    todas: sideFiltered.length,
  }), [sideFiltered]);

  const filtered = useMemo(() => {
    const list = estadoTab === 'todas' ? sideFiltered : sideFiltered.filter((c) => c.estado === estadoTab);
    const sorted = [...list];
    switch (sortBy) {
      case 'fecha-asc': sorted.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()); break;
      case 'monto-desc': sorted.sort((a, b) => Number(b.monto) - Number(a.monto)); break;
      case 'monto-asc': sorted.sort((a, b) => Number(a.monto) - Number(b.monto)); break;
      default: sorted.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    return sorted;
  }, [sideFiltered, estadoTab, sortBy]);

  const rangoActual = getRangoActual(directos);
  const nextRango = getNextRango(directos);
  const progresoRango = nextRango ? Math.min(100, Math.round((directos / nextRango.personasDirectas) * 100)) : 100;

  const tramo2Actual = useMemo(() => {
    let current = null;
    for (const r of tramo2Ranks) {
      if (redTotal >= r.personasEnRed) current = r;
      else break;
    }
    return current;
  }, [redTotal]);
  const tramo2Next = useMemo(() => tramo2Ranks.find((r) => r.personasEnRed > redTotal) ?? null, [redTotal]);
  const progresoT2 = tramo2Next ? Math.min(100, Math.round((redTotal / tramo2Next.personasEnRed) * 100)) : 100;

  const pendientesEnVista = filtered.filter((c) => c.estado === 'pendiente');

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    const ids = pendientesEnVista.map((c) => c.id);
    if (ids.length > 0 && ids.every((id) => selected.has(id))) {
      setSelected((prev) => { const next = new Set(prev); ids.forEach((id) => next.delete(id)); return next; });
    } else {
      setSelected((prev) => { const next = new Set(prev); ids.forEach((id) => next.add(id)); return next; });
    }
  }

  async function changeSingleEstado(comisionId: string, nuevoEstado: EstadoComision) {
    setBusyId(comisionId);
    try {
      const { error } = await supabase.rpc('admin_change_comision_estado', {
        p_comision_id: comisionId,
        p_nuevo_estado: nuevoEstado,
        p_motivo: `Cambio desde Mis Comisiones (Admin) → ${comisionLabel(nuevoEstado)}`,
        p_forzar_liberacion: true,
      });
      if (error) throw error;
      toast.success(`Comisión actualizada a "${comisionLabel(nuevoEstado)}".`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error cambiando estado.');
    } finally {
      setBusyId(null);
    }
  }

  async function markSelectedAsPaid() {
    if (selected.size === 0) return;
    setMarkingBatch(true);
    try {
      for (const id of Array.from(selected)) {
        const { error } = await supabase.rpc('admin_change_comision_estado', {
          p_comision_id: id,
          p_nuevo_estado: 'pagado',
          p_motivo: 'Cobro marcado como pagado por administrador',
        });
        if (error) throw error;
      }
      toast.success(`${selected.size} comisión(es) marcada(s) como pagada(s).`);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error marcando como pagadas.');
    } finally {
      setMarkingBatch(false);
    }
  }

  function resetFilters() {
    setPeriod(createDefaultPeriodFilter('current'));
    setEstadoTab('pendiente');
    setNivelFilter('todos');
    setSearch('');
    setSortBy('fecha-desc');
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div>
        <div className="flex items-center gap-3 flex-wrap">
          <h1 className="font-heading font-extrabold text-2xl sm:text-3xl text-[#111111] flex items-center gap-2">
            <Crown size={26} className="text-[#D4AF37]" />
            {isAfiliacionScope ? 'Mi Bono por Afiliación' : 'Mis Comisiones de Red'}
          </h1>
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-[#D4AF37]/10 text-[#92680A] border border-[#D4AF37]/30 uppercase tracking-widest">
            <Sparkles size={11} /> Admin · Siempre Activo
          </span>
        </div>
        <p className="text-[#6B7280] text-sm mt-1">
          Mostrando <strong className="text-[#111111]">{getPeriodLabel(period)}</strong> ·{' '}
          {inPeriod.length} registro{inPeriod.length !== 1 ? 's' : ''} en el período ({comisiones.length} total histórico)
        </p>
      </div>

      {/* Period Bar */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl p-3.5 sm:p-4">
        <PeriodFilterBar value={period} onChange={setPeriod} availableMonths={availableMonths} allowCustomRange />
      </div>

      {/* KPIs del período (excluye canceladas) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-gradient-to-br from-[#0F2E18] to-[#1A4E26] text-white rounded-2xl p-5 relative overflow-hidden">
          <div className="absolute top-3 right-3 opacity-20">
            <DollarSign size={32} className="text-[#D4AF37]" />
          </div>
          <p className="text-[10px] uppercase tracking-widest text-[#D4AF37] mb-1 font-bold">Total neto del período</p>
          <p className="font-heading font-extrabold text-3xl text-white">${totales.neto.toFixed(2)}</p>
          <p className="text-[10px] text-white/65 mt-1">Excluye comisiones canceladas</p>
        </div>
        <div className="bg-white border border-amber-200 rounded-2xl p-5">
          <div className="w-9 h-9 bg-amber-50 rounded-xl flex items-center justify-center mb-2.5">
            <Clock size={18} className="text-amber-600" />
          </div>
          <p className="text-[#6B7280] text-xs mb-1">Pendientes por cobrar</p>
          <p className="font-heading font-extrabold text-2xl text-amber-600">${totales.pendiente.toFixed(2)}</p>
        </div>
        <div className="bg-white border border-[#1A4E26]/30 rounded-2xl p-5">
          <div className="w-9 h-9 bg-[#1A4E26]/10 rounded-xl flex items-center justify-center mb-2.5">
            <CheckCircle2 size={18} className="text-[#1A4E26]" />
          </div>
          <p className="text-[#6B7280] text-xs mb-1">Pagadas</p>
          <p className="font-heading font-extrabold text-2xl text-[#1A4E26]">${totales.pagado.toFixed(2)}</p>
          {totales.retenida > 0 && (
            <p className="text-[10px] text-slate-600 mt-1 flex items-center gap-1">
              <Lock size={10} /> Retenidas: ${totales.retenida.toFixed(2)}
            </p>
          )}
        </div>
      </div>

      {/* Mi Escalera del mes */}
      <div className="bg-gradient-to-r from-[#FFF8DC]/60 to-transparent border border-[#D4AF37]/30 rounded-xl p-3 flex items-center gap-2 text-xs text-[#92680A]">
        <RefreshCw size={13} className="shrink-0" />
        <span>Rangos del mes calendario actual (Hora Ecuador). Como administrador estás exento de mínimo mensual.</span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="bg-white border border-[#D4AF37]/30 rounded-2xl p-4">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Trophy size={16} className="text-[#D4AF37]" />
              <p className="text-[10px] uppercase tracking-widest text-[#92680A] font-bold">Tramo 1 · Rango del mes</p>
            </div>
            <span className="text-[10px] font-bold bg-[#D4AF37]/10 text-[#92680A] px-2 py-0.5 rounded">
              {directos} directo{directos !== 1 ? 's' : ''}
            </span>
          </div>
          <div className="flex items-baseline justify-between mb-2">
            <p className="font-heading font-bold text-lg text-[#92680A]">{rangoActual.rango}</p>
            <p className="text-[#1A4E26] font-bold text-sm">{rangoActual.bono}</p>
          </div>
          {nextRango ? (
            <>
              <div className="w-full bg-[#F4F7F5] rounded-full h-2 mb-1.5 overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${progresoRango}%` }}
                  className="bg-gradient-to-r from-[#D4AF37] to-[#E8C94A] h-2 rounded-full"
                />
              </div>
              <p className="text-[#6B7280] text-xs">
                {directos} / {nextRango.personasDirectas} para <strong className="text-[#1A4E26]">{nextRango.rango}</strong>
              </p>
            </>
          ) : (
            <p className="text-[#1A4E26] text-xs font-bold">Rango máximo alcanzado</p>
          )}
        </div>

        <div className="bg-white border border-[#D4AF37]/30 rounded-2xl p-4">
          <div className="flex items-center justify-between mb-2">
            <div className="flex items-center gap-2">
              <Crown size={16} className="text-[#D4AF37]" />
              <p className="text-[10px] uppercase tracking-widest text-[#92680A] font-bold">Tramo 2 · Red del mes</p>
            </div>
            <span className="text-[10px] font-bold bg-[#D4AF37]/10 text-[#92680A] px-2 py-0.5 rounded">
              {redTotal.toLocaleString('es-EC')} socios
            </span>
          </div>
          <div className="flex items-baseline justify-between mb-2">
            <p className="font-heading font-bold text-lg text-[#92680A]">{tramo2Actual?.rango ?? 'Sin rango aún'}</p>
            {tramo2Actual && <p className="text-[#1A4E26] font-bold text-sm">{tramo2Actual.recompensa}</p>}
          </div>
          {tramo2Next ? (
            <>
              <div className="w-full bg-[#F4F7F5] rounded-full h-2 mb-1.5 overflow-hidden">
                <motion.div
                  initial={{ width: 0 }}
                  animate={{ width: `${progresoT2}%` }}
                  className="bg-gradient-to-r from-[#D4AF37] to-[#E8C94A] h-2 rounded-full"
                />
              </div>
              <p className="text-[#6B7280] text-xs">
                {redTotal.toLocaleString('es-EC')} / {tramo2Next.personasEnRed.toLocaleString('es-EC')} para{' '}
                <strong className="text-[#1A4E26]">{tramo2Next.rango}</strong>
              </p>
            </>
          ) : (
            <p className="text-[#1A4E26] text-xs font-bold">Rango máximo alcanzado</p>
          )}
        </div>
      </div>

      {/* Filtros (sin mostrar tipos que no corresponden al scope!) */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 space-y-3">
        {!isAfiliacionScope && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[10px] uppercase tracking-widest text-[#6B7280] font-bold mr-1 inline-flex items-center gap-1">
              <Layers size={11} /> Nivel:
            </span>
            <button
              type="button"
              onClick={() => setNivelFilter('todos')}
              className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${
                nivelFilter === 'todos' ? 'bg-[#D4AF37] text-[#0B2913]' : 'bg-[#F4F7F5] border border-[#C8D8CB] text-[#6B7280]'
              }`}
            >
              Todos
            </button>
            {levelCommissions.map((lc) => (
              <button
                key={lc.nivel}
                type="button"
                onClick={() => setNivelFilter(lc.nivel)}
                className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${
                  nivelFilter === lc.nivel ? 'bg-[#D4AF37] text-[#0B2913]' : 'bg-[#F4F7F5] border border-[#C8D8CB] text-[#6B7280]'
                }`}
              >
                N{lc.nivel} ({lc.porcentaje}%)
              </button>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por origen, código, NV-000... o descripción..."
              className="w-full pl-9 pr-3 py-2 bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl text-xs text-[#111111] focus:outline-none focus:border-[#1A4E26]"
            />
          </div>
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl px-3 py-2 text-xs font-semibold text-[#111111]"
          >
            {SORT_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
          {(period.mode !== 'current' || estadoTab !== 'pendiente' || nivelFilter !== 'todos' || search) && (
            <button type="button" onClick={resetFilters} className="text-xs text-[#6B7280] hover:text-[#111111] underline inline-flex items-center gap-1">
              <X size={11} /> Limpiar
            </button>
          )}
        </div>
      </div>

      {/* Batch action bar */}
      {selected.size > 0 && (
        <div className="bg-[#FFFDF2] border border-[#D4AF37]/40 rounded-2xl p-4 flex items-center justify-between gap-4 flex-wrap">
          <div>
            <p className="text-[#6B7280] text-xs">Seleccionadas para cobro</p>
            <p className="font-heading font-bold text-xl text-[#92680A]">
              {selected.size} · ${pendientesEnVista.filter((c) => selected.has(c.id)).reduce((s, c) => s + Number(c.monto), 0).toFixed(2)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void markSelectedAsPaid()}
            disabled={markingBatch}
            className="px-5 py-2.5 rounded-xl bg-[#1A4E26] text-white font-bold text-sm hover:bg-[#163F1E] disabled:opacity-60 inline-flex items-center gap-2"
          >
            <CheckCircle2 size={15} /> {markingBatch ? 'Procesando…' : 'Marcar como Pagadas'}
          </button>
        </div>
      )}

      {/* Estado Tabs */}
      <div className="flex gap-1 bg-white border border-[#C8D8CB] rounded-xl p-1 w-fit overflow-x-auto">
        {ESTADO_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setEstadoTab(t.key)}
            className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold whitespace-nowrap inline-flex items-center gap-1.5 ${
              estadoTab === t.key ? 'bg-[#1A4E26] text-white' : 'text-[#6B7280] hover:text-[#111111]'
            }`}
          >
            {t.label}
            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
              estadoTab === t.key ? 'bg-white/20 text-white' : 'bg-[#1A4E26]/10 text-[#1A4E26]'
            }`}>
              {estadoCounts[t.key]}
            </span>
          </button>
        ))}
      </div>

      {/* Tabla */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
        {loading ? (
          <Spinner />
        ) : filtered.length === 0 ? (
          <div className="px-6 py-14 text-center text-[#6B7280]">
            <TrendingUp size={36} className="mx-auto mb-3 text-[#9CA3AF] opacity-30" />
            <p className="text-base font-bold text-[#111111] mb-1">Sin comisiones en esta vista</p>
            <p className="text-xs mb-4">Cambia el período o los filtros para ver otros registros.</p>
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
                  {pendientesEnVista.length > 0 && (
                    <th className="px-4 py-3 w-10">
                      <input
                        type="checkbox"
                        checked={pendientesEnVista.every((c) => selected.has(c.id))}
                        onChange={toggleAll}
                        className="rounded border-[#C8D8CB]"
                      />
                    </th>
                  )}
                  {['Origen / Pedido', 'Conversión', 'Monto', 'Fecha (EC)', 'Estado', 'Cambiar estado', ''].map((h) => (
                    <th key={h} className="px-4 py-3 text-left text-[#6B7280] text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((c) => {
                  const porc = c.tipo === 'afiliacion'
                    ? 40
                    : c.tipo === 'nivel' && c.nivel_red
                      ? levelCommissions.find((l) => l.nivel === c.nivel_red)?.porcentaje ?? null
                      : null;
                  return (
                    <tr
                      key={c.id}
                      onClick={() => setDetalleId(c.id)}
                      className="border-b border-[#E5ECE7] last:border-0 hover:bg-[#F7FAF8] cursor-pointer"
                    >
                      {pendientesEnVista.length > 0 && (
                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          {c.estado === 'pendiente' && (
                            <input
                              type="checkbox"
                              checked={selected.has(c.id)}
                              onChange={() => toggleSelect(c.id)}
                              className="rounded border-[#C8D8CB]"
                            />
                          )}
                        </td>
                      )}
                      <td className="px-4 py-3">
                        <p className="text-xs font-bold text-[#111111]">{c.origen_nombre || '—'}</p>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          {c.origen_codigo && <span className="text-[10px] font-mono text-[#6B7280]">{c.origen_codigo}</span>}
                          {c.pedido_numero && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] font-mono font-bold text-[#1A4E26] bg-[#EBF4ED] px-1.5 py-0.5 rounded">
                              <Receipt size={9} /> NV-{String(c.pedido_numero).padStart(6, '0')}
                            </span>
                          )}
                          {c.pedido_total != null && (
                            <span className="text-[10px] text-[#6B7280]">Compra ${Number(c.pedido_total).toFixed(2)}</span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${tipoComisionBadgeClass(c.tipo)}`}>
                          {tipoComisionLabel(c.tipo)}
                        </span>
                        {porc !== null && (
                          <p className="text-[10px] font-mono font-bold text-[#92680A] mt-0.5">
                            {porc}%{c.nivel_red ? ` · N${c.nivel_red}` : ''}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 font-heading font-extrabold text-sm text-[#111111] whitespace-nowrap">
                        ${Number(c.monto).toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-xs text-[#6B7280] whitespace-nowrap">
                        {formatEcDateTime(c.created_at)}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex px-2.5 py-0.5 rounded-full text-[11px] font-bold ${comisionBadgeClass(c.estado)}`}>
                          {comisionLabel(c.estado)}
                        </span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <select
                          value={c.estado}
                          disabled={busyId === c.id}
                          onChange={(e) => void changeSingleEstado(c.id, e.target.value as EstadoComision)}
                          className="bg-white border border-[#C8D8CB] rounded-xl px-2.5 py-1.5 text-xs font-semibold text-[#111111] cursor-pointer"
                        >
                          {(['pendiente', 'pagado', 'retenida', 'cancelado'] as EstadoComision[]).map((est) => (
                            <option key={est} value={est}>{comisionLabel(est)}</option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setDetalleId(c.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EBF4ED] text-[#1A4E26] text-[11px] font-bold hover:bg-[#D9ECD9]"
                        >
                          <Eye size={12} /> Origen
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
