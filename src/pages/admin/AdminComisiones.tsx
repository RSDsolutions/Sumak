import { useEffect, useState, useMemo } from 'react';
import {
  DollarSign, X, Eye, Layers, CheckCircle2, Clock, AlertCircle, Search,
  Users, TrendingUp, Upload, Lock, Download, ShieldAlert, RotateCcw,
  RefreshCw, Receipt, SlidersHorizontal,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { levelCommissions } from '../../data';
import { logger } from '../../lib/logger';
import { useToast } from '../../lib/toast';
import Modal from '../../components/Modal';
import ComisionDetalleModal from '../../components/ComisionDetalleModal';
import PeriodFilterBar, {
  createDefaultPeriodFilter,
  matchesPeriodFilter,
  getPeriodLabel,
  type PeriodFilterValue,
} from '../../components/PeriodFilterBar';
import type { Comision, TipoComision, EstadoComision } from '../../lib/types';
import {
  comisionBadgeClass,
  comisionLabel,
  tipoComisionBadgeClass,
  tipoComisionLabel,
} from '../../lib/badges';
import {
  extractAvailableEcMonths,
  formatEcDateTime,
  formatEcMonthLabel,
  getEcMonthKey,
  isCurrentEcMonth,
  isPastEcMonth,
} from '../../lib/ecuadorTime';

const ESTADO_TABS: { key: EstadoComision | 'todas'; label: string }[] = [
  { key: 'pendiente', label: 'Pendientes' },
  { key: 'retenida', label: 'Retenidas' },
  { key: 'pagado', label: 'Pagadas' },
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

type RetenidaSubFilter = 'todas' | 'mes-actual' | 'mes-cerrado';

interface ComisionRow extends Comision {
  beneficiario_nombre?: string;
  beneficiario_codigo?: string;
  origen_nombre?: string;
  origen_codigo?: string;
  pedido_numero?: number | null;
  pedido_total?: number | null;
}

function getAllowedComisionTargets(current: EstadoComision, isAdmin: boolean): EstadoComision[] {
  if (isAdmin) {
    return ['pendiente', 'retenida', 'pagado', 'cancelado'];
  }
  // Operaciones:
  if (current === 'pendiente') return ['pendiente', 'pagado'];
  if (current === 'retenida') return ['retenida', 'pendiente']; // liberar si activo en el mes
  if (current === 'pagado') return ['pagado'];
  return [current];
}

function Spinner() {
  return (
    <div className="flex items-center justify-center py-16">
      <div className="w-8 h-8 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

export interface AdminComisionesProps {
  scope?: 'no-afiliacion' | 'afiliacion';
}

export default function AdminComisiones({ scope = 'no-afiliacion' }: AdminComisionesProps) {
  const isAfiliacionScope = scope === 'afiliacion';
  const { isAdmin } = useAuth();
  const toast = useToast();

  const [comisiones, setComisiones] = useState<ComisionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingRetenidas, setSyncingRetenidas] = useState(false);

  // Filtros (Mes actual Ecuador por defecto)
  const [period, setPeriod] = useState<PeriodFilterValue>(() => createDefaultPeriodFilter('current'));
  const [estadoTab, setEstadoTab] = useState<EstadoComision | 'todas'>('pendiente');
  const [retenidaSub, setRetenidaSub] = useState<RetenidaSubFilter>('todas');
  const [tipoFilter, setTipoFilter] = useState<TipoComision | 'todos'>('todos');
  const [nivelFilter, setNivelFilter] = useState<number | 'todos'>('todos');
  const [search, setSearch] = useState('');
  const [minMonto, setMinMonto] = useState('');
  const [maxMonto, setMaxMonto] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('fecha-desc');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Modal de detalle con procedencia y fórmula
  const [detalleId, setDetalleId] = useState<string | null>(null);

  // Modal de pago / edición de voucher
  const [payTarget, setPayTarget] = useState<ComisionRow | null>(null);
  const [payEditMode, setPayEditMode] = useState(false);
  const [voucherFile, setVoucherFile] = useState<File | null>(null);
  const [voucherPreview, setVoucherPreview] = useState<string | null>(null);
  const [voucherNumero, setVoucherNumero] = useState('');
  const [payMotivo, setPayMotivo] = useState('');
  const [payForceRelease, setPayForceRelease] = useState(false);
  const [payError, setPayError] = useState('');
  const [saving, setSaving] = useState(false);

  // Modal de cambio de estado (cancelar, retener, liberar, restaurar, revertir pagado)
  const [stateModal, setStateModal] = useState<{
    comision: ComisionRow;
    targetEstado: EstadoComision;
    requireMotivo: boolean;
    allowForceRelease?: boolean;
    title: string;
    warning: string;
    tone: 'danger' | 'warn' | 'primary';
  } | null>(null);
  const [stateMotivo, setStateMotivo] = useState('');
  const [stateForceRelease, setStateForceRelease] = useState(false);
  const [stateError, setStateError] = useState('');

  async function load() {
    setLoading(true);
    try {
      let adminIds: string[] = [];
      if (!isAfiliacionScope) {
        const { data: admins } = await supabase
          .from('profiles')
          .select('id')
          .eq('rol', 'admin');
        adminIds = (admins ?? []).map((a) => a.id);
      }

      let query = supabase
        .from('comisiones')
        .select(`*,
          beneficiario:profiles!beneficiario_id(nombre_completo, codigo_distribuidor),
          origen:profiles!origen_id(nombre_completo, codigo_distribuidor),
          pedido:pedidos!pedido_id(numero_pedido, total)
        `)
        .order('created_at', { ascending: false });

      if (adminIds.length > 0) {
        query = query.not('beneficiario_id', 'in', `(${adminIds.join(',')})`);
      }
      if (isAfiliacionScope) {
        query = query.eq('tipo', 'afiliacion');
      } else {
        query = query.neq('tipo', 'afiliacion');
      }

      const { data } = await query;

      const rows: ComisionRow[] = (data ?? []).map((r: Record<string, unknown>) => {
        const ben = r.beneficiario as { nombre_completo?: string; codigo_distribuidor?: string } | null;
        const ori = r.origen as { nombre_completo?: string; codigo_distribuidor?: string } | null;
        const ped = r.pedido as { numero_pedido?: number | null; total?: number | null } | null;
        return {
          ...(r as unknown as Comision),
          beneficiario_nombre: ben?.nombre_completo ?? '',
          beneficiario_codigo: ben?.codigo_distribuidor ?? '',
          origen_nombre: ori?.nombre_completo ?? '',
          origen_codigo: ori?.codigo_distribuidor ?? '',
          pedido_numero: ped?.numero_pedido ?? null,
          pedido_total: ped?.total ?? null,
        };
      });
      setComisiones(rows);
    } finally {
      setLoading(false);
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPeriod(createDefaultPeriodFilter('current'));
    setEstadoTab('pendiente');
    setRetenidaSub('todas');
    setTipoFilter('todos');
    setNivelFilter('todos');
    setSearch('');
    setMinMonto('');
    setMaxMonto('');
    setSortBy('fecha-desc');
    setDetalleId(null);
    setPayTarget(null);
    setStateModal(null);
    void load();
  }, [isAfiliacionScope]);

  const availableMonths = useMemo(
    () => extractAvailableEcMonths(comisiones.map((c) => c.created_at)),
    [comisiones],
  );

  const hasBinaria = useMemo(() => comisiones.some((c) => c.tipo === 'binaria'), [comisiones]);

  // 1) Base del período seleccionado
  const inPeriod = useMemo(
    () => comisiones.filter((c) => matchesPeriodFilter(c.created_at, period)),
    [comisiones, period],
  );

  // 2) KPIs sobre el período (excluyendo canceladas del neto)
  const kpis = useMemo(() => {
    const sum = (list: ComisionRow[]) => list.reduce((s, c) => s + Number(c.monto), 0);
    const pend = inPeriod.filter((c) => c.estado === 'pendiente');
    const ret = inPeriod.filter((c) => c.estado === 'retenida');
    const retActivables = ret.filter((c) => isCurrentEcMonth(c.created_at));
    const retCerradas = ret.filter((c) => isPastEcMonth(c.created_at));
    const pag = inPeriod.filter((c) => c.estado === 'pagado');
    const canc = inPeriod.filter((c) => c.estado === 'cancelado');

    return {
      pendiente: { monto: sum(pend), count: pend.length },
      retenida: {
        monto: sum(ret),
        count: ret.length,
        activablesCount: retActivables.length,
        activablesMonto: sum(retActivables),
        cerradasCount: retCerradas.length,
        cerradasMonto: sum(retCerradas),
      },
      pagado: { monto: sum(pag), count: pag.length },
      cancelado: { monto: sum(canc), count: canc.length },
      totalPeriodo: inPeriod.length,
    };
  }, [inPeriod]);

  // 3) Filtros laterales (sin estadoTab, para conteos precisos de pestañas)
  const sideFiltered = useMemo(() => {
    let list = inPeriod;
    if (tipoFilter !== 'todos') list = list.filter((c) => c.tipo === tipoFilter);
    if (!isAfiliacionScope && nivelFilter !== 'todos') {
      list = list.filter((c) => c.nivel_red === nivelFilter);
    }
    if (minMonto && !isNaN(Number(minMonto))) list = list.filter((c) => Number(c.monto) >= Number(minMonto));
    if (maxMonto && !isNaN(Number(maxMonto))) list = list.filter((c) => Number(c.monto) <= Number(maxMonto));
    if (search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter((c) =>
        (c.beneficiario_nombre ?? '').toLowerCase().includes(q) ||
        (c.beneficiario_codigo ?? '').toLowerCase().includes(q) ||
        (c.origen_nombre ?? '').toLowerCase().includes(q) ||
        (c.origen_codigo ?? '').toLowerCase().includes(q) ||
        (c.descripcion ?? '').toLowerCase().includes(q) ||
        (c.voucher_numero ?? '').toLowerCase().includes(q) ||
        (c.pedido_numero ? `nv-${String(c.pedido_numero).padStart(6, '0')}`.includes(q) : false),
      );
    }
    return list;
  }, [inPeriod, tipoFilter, isAfiliacionScope, nivelFilter, minMonto, maxMonto, search]);

  const estadoCounts = useMemo(() => ({
    pendiente: sideFiltered.filter((c) => c.estado === 'pendiente').length,
    retenida: sideFiltered.filter((c) => c.estado === 'retenida').length,
    pagado: sideFiltered.filter((c) => c.estado === 'pagado').length,
    cancelado: sideFiltered.filter((c) => c.estado === 'cancelado').length,
    todas: sideFiltered.length,
  }), [sideFiltered]);

  const filtered = useMemo(() => {
    let list = estadoTab === 'todas' ? sideFiltered : sideFiltered.filter((c) => c.estado === estadoTab);
    if (estadoTab === 'retenida' && retenidaSub === 'mes-actual') {
      list = list.filter((c) => isCurrentEcMonth(c.created_at));
    } else if (estadoTab === 'retenida' && retenidaSub === 'mes-cerrado') {
      list = list.filter((c) => isPastEcMonth(c.created_at));
    }

    const sorted = [...list];
    switch (sortBy) {
      case 'fecha-asc': sorted.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()); break;
      case 'monto-desc': sorted.sort((a, b) => Number(b.monto) - Number(a.monto)); break;
      case 'monto-asc': sorted.sort((a, b) => Number(a.monto) - Number(b.monto)); break;
      default: sorted.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    return sorted;
  }, [sideFiltered, estadoTab, retenidaSub, sortBy]);

  const montoVistaActual = filtered
    .filter((c) => c.estado !== 'cancelado')
    .reduce((s, c) => s + Number(c.monto), 0);

  const hasFilters =
    period.mode !== 'current' || estadoTab !== 'pendiente' || tipoFilter !== 'todos' ||
    nivelFilter !== 'todos' || search !== '' || minMonto !== '' || maxMonto !== '' || retenidaSub !== 'todas';

  function resetFilters() {
    setPeriod(createDefaultPeriodFilter('current'));
    setEstadoTab('pendiente');
    setRetenidaSub('todas');
    setTipoFilter('todos');
    setNivelFilter('todos');
    setSearch('');
    setMinMonto('');
    setMaxMonto('');
    setSortBy('fecha-desc');
  }

  async function handleSyncRetenidas() {
    setSyncingRetenidas(true);
    try {
      const { data, error } = await supabase.rpc('sincronizar_comisiones_retenidas');
      if (error) throw error;
      const res = (data ?? {}) as { ok?: boolean; liberadas?: number; monto?: number };
      const liberadas = Number(res.liberadas ?? 0);
      const monto = Number(res.monto ?? 0);
      if (liberadas > 0) {
        toast.success(
          `Se liberaron ${liberadas} comisión${liberadas !== 1 ? 'es' : ''} ($${monto.toFixed(2)}) de distribuidores activos.`,
        );
        await load();
      } else {
        toast.info('Verificado: todas las comisiones de distribuidores con recompra ($100+ en su mes EC) ya están liberadas.');
      }
    } catch (err) {
      logger.error('sincronizar_comisiones_retenidas error', err);
      toast.error(err instanceof Error ? err.message : 'No se pudo sincronizar las comisiones retenidas.');
    } finally {
      setSyncingRetenidas(false);
    }
  }

  function exportCsv() {
    const headers = ['Fecha_EC', 'Beneficiario', 'Cod_Beneficiario', 'Origen', 'Cod_Origen', 'Tipo', 'Nivel', 'Pedido', 'Compra_USD', 'Comision_USD', 'Estado', 'Ref_Pago'];
    const lines = [headers.join(',')];
    for (const c of filtered) {
      lines.push([
        `"${formatEcDateTime(c.created_at)}"`,
        `"${(c.beneficiario_nombre ?? '').replace(/"/g, '""')}"`,
        c.beneficiario_codigo ?? '',
        `"${(c.origen_nombre ?? '').replace(/"/g, '""')}"`,
        c.origen_codigo ?? '',
        tipoComisionLabel(c.tipo),
        c.nivel_red ? `N${c.nivel_red}` : '',
        c.pedido_numero ? `NV-${String(c.pedido_numero).padStart(6, '0')}` : '',
        c.pedido_total != null ? Number(c.pedido_total).toFixed(2) : '',
        Number(c.monto).toFixed(2),
        comisionLabel(c.estado),
        `"${(c.voucher_numero ?? '').replace(/"/g, '""')}"`,
      ].join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${isAfiliacionScope ? 'bonos-afiliacion' : 'comisiones'}-sumak-${period.mode === 'all' ? 'todos' : period.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ── MODALES Y CAMBIO DE ESTADO (admin_change_comision_estado) ──
  function openPayModal(c: ComisionRow, editVoucher = false) {
    setPayTarget(c);
    setPayEditMode(editVoucher);
    setVoucherFile(null);
    setVoucherPreview(null);
    setVoucherNumero(c.voucher_numero ?? '');
    setPayMotivo('');
    setPayForceRelease(c.estado === 'retenida');
    setPayError('');
  }

  function onVoucherFile(file: File) {
    if (file.size > 5 * 1024 * 1024) {
      setPayError('El archivo no debe superar los 5 MB.');
      return;
    }
    setPayError('');
    setVoucherFile(file);
    const reader = new FileReader();
    reader.onload = (e) => setVoucherPreview(e.target?.result as string);
    reader.readAsDataURL(file);
  }

  async function submitPayOrVoucher() {
    if (!payTarget) return;
    setPayError('');
    if (payTarget.estado === 'retenida' && payForceRelease && payMotivo.trim().length < 4) {
      setPayError('Ingresa el motivo (mínimo 4 caracteres) para pagar directamente una comisión retenida.');
      return;
    }

    setSaving(true);
    try {
      let voucherUrl: string | null = payTarget.voucher_url ?? null;
      if (voucherFile) {
        const ext = voucherFile.name.split('.').pop()?.toLowerCase() ?? 'jpg';
        const path = `${payTarget.id}/voucher-${Date.now()}.${ext}`;
        const { error: upErr } = await supabase.storage
          .from('comisiones-vouchers')
          .upload(path, voucherFile, { upsert: true });
        if (upErr) throw new Error(upErr.message);
        voucherUrl = path;
      }

      const { error } = await supabase.rpc('admin_change_comision_estado', {
        p_comision_id: payTarget.id,
        p_nuevo_estado: 'pagado',
        p_motivo: payMotivo.trim() || (payEditMode ? 'Actualización de comprobante de pago' : null),
        p_voucher_url: voucherUrl,
        p_voucher_numero: voucherNumero.trim() || null,
        p_forzar_liberacion: payTarget.estado === 'retenida' ? payForceRelease : false,
      });
      if (error) throw new Error(error.message);

      toast.success(payEditMode ? 'Comprobante de pago actualizado.' : 'Pago de comisión registrado correctamente.');
      setPayTarget(null);
      await load();
    } catch (err) {
      logger.error('submitPayOrVoucher error', err);
      setPayError(err instanceof Error ? err.message : 'No pudimos guardar el pago.');
    } finally {
      setSaving(false);
    }
  }

  function handleEstadoSelect(c: ComisionRow, targetEstado: EstadoComision) {
    if (targetEstado === c.estado) return;

    if (targetEstado === 'pagado') {
      openPayModal(c, false);
      return;
    }

    setStateMotivo('');
    setStateForceRelease(false);
    setStateError('');

    if (targetEstado === 'cancelado') {
      setStateModal({
        comision: c,
        targetEstado: 'cancelado',
        requireMotivo: true,
        title: `Cancelar ${isAfiliacionScope ? 'bono' : 'comisión'} ($${Number(c.monto).toFixed(2)})`,
        warning:
          c.estado === 'pagado'
            ? 'Esta comisión ya figura como PAGADA. Al cancelarla quedará anulada en reportes y el cambio se auditará.'
            : 'La comisión pasará a estado Cancelado y dejará de sumar en montos por pagar.',
        tone: 'danger',
      });
      return;
    }

    if (c.estado === 'retenida' && targetEstado === 'pendiente') {
      setStateModal({
        comision: c,
        targetEstado: 'pendiente',
        requireMotivo: false,
        allowForceRelease: isAdmin,
        title: `Liberar comisión retenida ($${Number(c.monto).toFixed(2)})`,
        warning:
          'El sistema verificará si el beneficiario cumplió con una compra de $100+ en el mes calendario Ecuador correspondiente. Si es administrador, puedes forzar la liberación manual indicando el motivo.',
        tone: 'primary',
      });
      return;
    }

    if (c.estado === 'pagado') {
      setStateModal({
        comision: c,
        targetEstado,
        requireMotivo: true,
        title: `Revertir comisión pagada → ${comisionLabel(targetEstado)}`,
        warning:
          'Esta acción revierte una comisión que ya estaba marcada como pagada. Se limpiará la fecha de pago y quedará registrada en auditoría.',
        tone: 'warn',
      });
      return;
    }

    if (c.estado === 'cancelado') {
      setStateModal({
        comision: c,
        targetEstado,
        requireMotivo: true,
        title: `Restaurar comisión cancelada → ${comisionLabel(targetEstado)}`,
        warning:
          'Solo se puede restaurar si el pedido origen NO está cancelado. El cambio quedará auditado.',
        tone: 'warn',
      });
      return;
    }

    // pendiente -> retenida (admin)
    setStateModal({
      comision: c,
      targetEstado,
      requireMotivo: true,
      title: `Cambiar estado → ${comisionLabel(targetEstado)}`,
      warning: 'La comisión quedará retenida hasta que el beneficiario se active o un administrador la libere.',
      tone: 'warn',
    });
  }

  async function submitStateModal() {
    if (!stateModal) return;
    setStateError('');
    const needMotivo = stateModal.requireMotivo || stateForceRelease;
    if (needMotivo && stateMotivo.trim().length < 4) {
      setStateError('Ingresa un motivo de al menos 4 caracteres.');
      return;
    }

    setSaving(true);
    try {
      const { error } = await supabase.rpc('admin_change_comision_estado', {
        p_comision_id: stateModal.comision.id,
        p_nuevo_estado: stateModal.targetEstado,
        p_motivo: stateMotivo.trim() || null,
        p_forzar_liberacion: stateForceRelease,
      });
      if (error) throw new Error(error.message);

      toast.success(`Estado actualizado a "${comisionLabel(stateModal.targetEstado)}".`);
      setStateModal(null);
      await load();
    } catch (err) {
      logger.error('admin_change_comision_estado error', err);
      setStateError(err instanceof Error ? err.message : 'No se pudo cambiar el estado.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* ── Header ── */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading font-extrabold text-2xl sm:text-3xl text-[#111111]">
            {isAfiliacionScope ? 'Bonos por Afiliación (Referidos Directos)' : 'Comisiones de Red'}
          </h1>
          <p className="text-[#6B7280] text-sm mt-1">
            Mostrando <strong className="text-[#111111]">{getPeriodLabel(period)}</strong> ·{' '}
            {kpis.totalPeriodo} registro{kpis.totalPeriodo !== 1 ? 's' : ''} en el período ({comisiones.length} total histórico)
            {isAfiliacionScope
              ? ' · 40% del paquete inicial del referido'
              : ' · Comisiones por compras de red (Niveles 1–14)'}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => void handleSyncRetenidas()}
            disabled={syncingRetenidas}
            title="Verifica si distribuidores con comisiones retenidas ya cumplieron $100 en su mes (hora Ecuador)"
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#EBF4ED] border border-[#1A4E26]/30 text-[#1A4E26] text-xs font-bold hover:bg-[#D9ECD9] transition-all disabled:opacity-60"
          >
            <RefreshCw size={13} className={syncingRetenidas ? 'animate-spin' : ''} />
            Re-evaluar retenidas
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-white border border-[#C8D8CB] text-[#1A4E26] text-xs font-bold hover:border-[#1A4E26] transition-all disabled:opacity-40"
          >
            <Download size={13} /> CSV ({filtered.length})
          </button>
        </div>
      </div>

      {/* ── Barra de Período (Mes actual EC por defecto) ── */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl p-3.5 sm:p-4">
        <PeriodFilterBar
          value={period}
          onChange={setPeriod}
          availableMonths={availableMonths}
          allowCustomRange
        />
      </div>

      {/* ── 4 KPI Cards alineadas al período ── */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setEstadoTab('pendiente')}
          className={`text-left bg-white border-2 rounded-2xl p-4 transition-all ${
            estadoTab === 'pendiente' ? 'border-amber-400 shadow-sm' : 'border-[#DCE7DF] hover:border-amber-300'
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <div className="w-9 h-9 bg-amber-50 text-amber-600 rounded-xl flex items-center justify-center">
              <Clock size={18} />
            </div>
            <span className="text-[11px] font-extrabold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full">
              {kpis.pendiente.count}
            </span>
          </div>
          <p className="text-xs text-[#6B7280] font-medium">Pendientes por pagar</p>
          <p className="font-heading font-extrabold text-2xl text-amber-600 mt-0.5">
            ${kpis.pendiente.monto.toFixed(2)}
          </p>
          <p className="text-[10px] text-[#9CA3AF] mt-1">Listas para liquidar</p>
        </button>

        <button
          type="button"
          onClick={() => { setEstadoTab('retenida'); setRetenidaSub('todas'); }}
          className={`text-left bg-white border-2 rounded-2xl p-4 transition-all ${
            estadoTab === 'retenida' ? 'border-slate-500 shadow-sm' : 'border-[#DCE7DF] hover:border-slate-400'
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <div className="w-9 h-9 bg-slate-100 text-slate-600 rounded-xl flex items-center justify-center">
              <Lock size={18} />
            </div>
            <span className="text-[11px] font-extrabold text-slate-700 bg-slate-100 px-2 py-0.5 rounded-full">
              {kpis.retenida.count}
            </span>
          </div>
          <p className="text-xs text-[#6B7280] font-medium">Retenidas (sin $100)</p>
          <p className="font-heading font-extrabold text-2xl text-slate-700 mt-0.5">
            ${kpis.retenida.monto.toFixed(2)}
          </p>
          <p className="text-[10px] text-[#6B7280] mt-1">
            {kpis.retenida.activablesCount > 0 && (
              <span className="text-amber-700 font-semibold">{kpis.retenida.activablesCount} mes actual</span>
            )}
            {kpis.retenida.activablesCount > 0 && kpis.retenida.cerradasCount > 0 && ' · '}
            {kpis.retenida.cerradasCount > 0 && (
              <span>{kpis.retenida.cerradasCount} mes cerrado</span>
            )}
            {kpis.retenida.count === 0 && 'Ninguna retenida'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => setEstadoTab('pagado')}
          className={`text-left bg-white border-2 rounded-2xl p-4 transition-all ${
            estadoTab === 'pagado' ? 'border-[#1A4E26] shadow-sm' : 'border-[#DCE7DF] hover:border-[#1A4E26]/40'
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <div className="w-9 h-9 bg-[#EBF4ED] text-[#1A4E26] rounded-xl flex items-center justify-center">
              <CheckCircle2 size={18} />
            </div>
            <span className="text-[11px] font-extrabold text-[#1A4E26] bg-[#EBF4ED] px-2 py-0.5 rounded-full">
              {kpis.pagado.count}
            </span>
          </div>
          <p className="text-xs text-[#6B7280] font-medium">Pagadas</p>
          <p className="font-heading font-extrabold text-2xl text-[#1A4E26] mt-0.5">
            ${kpis.pagado.monto.toFixed(2)}
          </p>
          <p className="text-[10px] text-[#9CA3AF] mt-1">Liquidadas con comprobante</p>
        </button>

        <button
          type="button"
          onClick={() => setEstadoTab('cancelado')}
          className={`text-left bg-white border-2 rounded-2xl p-4 transition-all ${
            estadoTab === 'cancelado' ? 'border-red-400 shadow-sm' : 'border-[#DCE7DF] hover:border-red-300'
          }`}
        >
          <div className="flex items-center justify-between mb-2">
            <div className="w-9 h-9 bg-red-50 text-red-600 rounded-xl flex items-center justify-center">
              <AlertCircle size={18} />
            </div>
            <span className="text-[11px] font-extrabold text-red-600 bg-red-50 px-2 py-0.5 rounded-full">
              {kpis.cancelado.count}
            </span>
          </div>
          <p className="text-xs text-[#6B7280] font-medium">Canceladas</p>
          <p className="font-heading font-extrabold text-2xl text-red-600 mt-0.5">
            ${kpis.cancelado.monto.toFixed(2)}
          </p>
          <p className="text-[10px] text-[#9CA3AF] mt-1">Excluidas del neto</p>
        </button>
      </div>

      {/* ── Banner informativo cuando están en pestaña Retenidas ── */}
      {estadoTab === 'retenida' && (
        <div className="bg-slate-50 border border-slate-300 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-slate-200 text-slate-700 flex items-center justify-center shrink-0">
              <Lock size={16} />
            </div>
            <div className="text-xs text-slate-700 space-y-0.5">
              <p className="font-bold text-slate-900">Regla de Retención y Activación Mensual (Hora Ecuador UTC-5)</p>
              <p>
                Las comisiones del <strong>mes actual</strong> se liberan automáticamente si el beneficiario realiza un pedido de <strong>$100+</strong> hasta las <strong>23:59 del último día del mes (Ecuador)</strong>. Las de <strong>meses cerrados</strong> quedan vencidas salvo liberación manual por administrador.
              </p>
            </div>
          </div>
          <div className="inline-flex bg-white border border-slate-300 rounded-xl p-1 shrink-0">
            {[
              { key: 'todas' as const, label: 'Todas' },
              { key: 'mes-actual' as const, label: 'Activables (Mes actual)' },
              { key: 'mes-cerrado' as const, label: 'Mes cerrado' },
            ].map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setRetenidaSub(opt.key)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition-all whitespace-nowrap ${
                  retenidaSub === opt.key ? 'bg-slate-800 text-white' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* ── Buscador y filtros avanzados ── */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por beneficiario, origen, código, NV-000..., referencia o descripción..."
              className="w-full pl-9 pr-3 py-2.5 bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl text-xs text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
            />
          </div>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            className="bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl px-3 py-2.5 text-xs font-semibold text-[#111111] focus:outline-none cursor-pointer"
          >
            {SORT_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-xs font-bold border transition-all ${
              showAdvanced || nivelFilter !== 'todos' || tipoFilter !== 'todos' || minMonto || maxMonto
                ? 'bg-[#EBF4ED] text-[#1A4E26] border-[#1A4E26]/40'
                : 'bg-[#FAFBFA] text-[#6B7280] border-[#C8D8CB] hover:text-[#111111]'
            }`}
          >
            <SlidersHorizontal size={13} /> Filtros avanzados
          </button>

          {hasFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="text-xs text-[#6B7280] hover:text-[#111111] underline inline-flex items-center gap-1"
            >
              <X size={12} /> Limpiar
            </button>
          )}
        </div>

        {showAdvanced && (
          <div className="pt-3 border-t border-[#E5ECE7] space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              {!isAfiliacionScope && hasBinaria && (
                <div className="flex items-center gap-1 bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl p-1">
                  <span className="text-[10px] font-bold uppercase text-[#6B7280] px-2">Tipo:</span>
                  {[
                    { key: 'todos' as const, label: 'Todos' },
                    { key: 'nivel' as const, label: 'Por nivel' },
                    { key: 'binaria' as const, label: 'Binaria' },
                  ].map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => setTipoFilter(opt.key)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                        tipoFilter === opt.key ? 'bg-[#1A4E26] text-white' : 'text-[#6B7280]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-center gap-1.5 bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl px-3 py-1.5 text-xs">
                <span className="text-[10px] font-bold uppercase text-[#6B7280]">Comisión $:</span>
                <input
                  type="number"
                  value={minMonto}
                  onChange={(e) => setMinMonto(e.target.value)}
                  placeholder="Min"
                  className="w-16 bg-transparent font-mono text-xs text-[#111111] focus:outline-none"
                />
                <span className="text-[#9CA3AF]">–</span>
                <input
                  type="number"
                  value={maxMonto}
                  onChange={(e) => setMaxMonto(e.target.value)}
                  placeholder="Max"
                  className="w-16 bg-transparent font-mono text-xs text-[#111111] focus:outline-none"
                />
              </div>
            </div>

            {!isAfiliacionScope && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[10px] uppercase tracking-widest text-[#6B7280] font-bold mr-1 inline-flex items-center gap-1">
                  <Layers size={11} /> Nivel:
                </span>
                <button
                  type="button"
                  onClick={() => setNivelFilter('todos')}
                  className={`px-2.5 py-1 rounded-full text-[10px] font-bold transition-all ${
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
                    className={`px-2.5 py-1 rounded-full text-[10px] font-bold transition-all ${
                      nivelFilter === lc.nivel ? 'bg-[#D4AF37] text-[#0B2913]' : 'bg-[#F4F7F5] border border-[#C8D8CB] text-[#6B7280]'
                    }`}
                  >
                    N{lc.nivel} ({lc.porcentaje}%)
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Tabs de Estado + Resumen vista actual ── */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 bg-white border border-[#C8D8CB] rounded-xl p-1 overflow-x-auto">
          {ESTADO_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setEstadoTab(t.key)}
              className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap inline-flex items-center gap-1.5 ${
                estadoTab === t.key ? 'bg-[#1A4E26] text-white shadow-xs' : 'text-[#6B7280] hover:text-[#111111]'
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

        <div className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#FFFDF2] border border-[#D4AF37]/40 text-xs">
          <DollarSign size={14} className="text-[#92680A]" />
          <span className="text-[#6B7280]">Total en vista ({filtered.length}):</span>
          <strong className="font-heading text-sm text-[#111111]">${montoVistaActual.toFixed(2)}</strong>
        </div>
      </div>

      {/* ── Tabla ── */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden shadow-2xs">
        {loading ? (
          <Spinner />
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center text-[#6B7280]">
            <TrendingUp size={40} className="mx-auto mb-3 text-[#9CA3AF] opacity-30" />
            <p className="text-lg font-bold mb-1 text-[#111111]">Sin registros en esta vista</p>
            <p className="text-sm mb-5">
              {period.mode === 'current'
                ? 'No hay registros en el mes actual con este filtro. Puedes ver todos los meses o cambiar de estado.'
                : 'No hay comisiones que coincidan con los filtros actuales.'}
            </p>
            <div className="flex items-center justify-center gap-2 flex-wrap">
              {period.mode !== 'all' && (
                <button
                  type="button"
                  onClick={() => setPeriod({ ...period, mode: 'all' })}
                  className="px-4 py-2 rounded-xl bg-[#EBF4ED] text-[#1A4E26] text-xs font-bold hover:bg-[#D9ECD9]"
                >
                  Ver todos los meses
                </button>
              )}
              <button
                type="button"
                onClick={resetFilters}
                className="px-4 py-2 rounded-xl bg-[#1A4E26] text-white text-xs font-bold hover:bg-[#163F1E]"
              >
                Restablecer filtros
              </button>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#C8D8CB] bg-[#F4F7F5]">
                  {['Beneficiario (quien cobra)', 'Origen (quien compró)', 'Conversión', 'Monto', 'Fecha (EC)', 'Estado', 'Cambiar estado / Acción'].map((h) => (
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
                    : c.tipo === 'nivel' && c.nivel_red !== null
                      ? levelCommissions.find((l) => l.nivel === c.nivel_red)?.porcentaje ?? null
                      : c.tipo === 'binaria'
                        ? 50
                        : null;
                  const allowed = getAllowedComisionTargets(c.estado, isAdmin);
                  const canSelect = allowed.length > 1;
                  const retCerrada = c.estado === 'retenida' && isPastEcMonth(c.created_at);

                  return (
                    <tr
                      key={c.id}
                      onClick={() => setDetalleId(c.id)}
                      className="border-b border-[#E5ECE7] last:border-0 hover:bg-[#F7FAF8] transition-colors cursor-pointer"
                    >
                      <td className="px-4 py-3 whitespace-nowrap">
                        <p className="text-[#111111] text-xs font-bold">{c.beneficiario_nombre || '—'}</p>
                        <p className="text-[#1A4E26] text-[10px] font-mono">{c.beneficiario_codigo || '—'}</p>
                      </td>

                      <td className="px-4 py-3">
                        <p className="text-[#111111] text-xs font-semibold whitespace-nowrap">
                          {c.origen_nombre || '—'}
                          {c.origen_codigo && (
                            <span className="text-[#6B7280] font-mono text-[10px] ml-1.5">({c.origen_codigo})</span>
                          )}
                        </p>
                        <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                          {c.pedido_numero && (
                            <span className="inline-flex items-center gap-0.5 font-mono text-[10px] font-bold text-[#1A4E26] bg-[#EBF4ED] px-1.5 py-0.5 rounded">
                              <Receipt size={9} /> NV-{String(c.pedido_numero).padStart(6, '0')}
                            </span>
                          )}
                          {c.pedido_total != null && (
                            <span className="text-[10px] text-[#6B7280]">
                              Compra <strong>${Number(c.pedido_total).toFixed(2)}</strong>
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold ${tipoComisionBadgeClass(c.tipo)}`}>
                          {tipoComisionLabel(c.tipo)}
                        </span>
                        {porc !== null && (
                          <p className="text-[10px] font-mono font-bold text-[#92680A] mt-0.5">
                            {porc}%{c.tipo === 'nivel' && c.nivel_red ? ` · Nivel ${c.nivel_red}` : ''}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="font-heading font-extrabold text-sm text-[#111111]">
                          ${Number(c.monto).toFixed(2)}
                        </span>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap text-xs text-[#6B7280]">
                        {formatEcDateTime(c.created_at)}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${comisionBadgeClass(c.estado)}`}>
                          {comisionLabel(c.estado)}
                        </span>
                        {c.estado === 'retenida' && (
                          <p
                            className={`text-[9px] font-bold mt-0.5 ${retCerrada ? 'text-slate-500' : 'text-amber-700'}`}
                            title={`Retenida porque ${c.beneficiario_nombre || 'el beneficiario'} no registra compra de $100+ en ${formatEcMonthLabel(getEcMonthKey(c.created_at))}`}
                          >
                            {retCerrada
                              ? `Sin compra en ${formatEcMonthLabel(getEcMonthKey(c.created_at), true)} (cerrado)`
                              : `Sin compra en ${formatEcMonthLabel(getEcMonthKey(c.created_at), true)} (activable)`}
                          </p>
                        )}
                        {c.estado === 'pagado' && c.voucher_numero && (
                          <p className="text-[10px] font-mono text-[#1A4E26] mt-0.5 truncate max-w-[110px]">
                            Ref: {c.voucher_numero}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1.5">
                          {canSelect && (
                            <select
                              value={c.estado}
                              disabled={saving}
                              onChange={(e) => handleEstadoSelect(c, e.target.value as EstadoComision)}
                              className="bg-white border border-[#C8D8CB] hover:border-[#1A4E26] rounded-xl px-2.5 py-1.5 text-xs font-semibold text-[#111111] focus:outline-none focus:border-[#1A4E26] cursor-pointer"
                            >
                              {allowed.map((est) => (
                                <option key={est} value={est}>
                                  {comisionLabel(est)}
                                </option>
                              ))}
                            </select>
                          )}

                          {c.estado === 'pendiente' && (
                            <button
                              type="button"
                              onClick={() => openPayModal(c, false)}
                              className="px-2.5 py-1.5 rounded-lg bg-[#1A4E26] text-white text-[11px] font-bold hover:bg-[#163F1E] transition-colors"
                            >
                              Pagar
                            </button>
                          )}

                          {c.estado === 'pagado' && (
                            <button
                              type="button"
                              onClick={() => openPayModal(c, true)}
                              title="Editar voucher / referencia de transferencia"
                              className="px-2 py-1.5 rounded-lg bg-[#F4F7F5] border border-[#C8D8CB] text-[#1A4E26] text-[11px] font-bold hover:bg-[#EBF4ED]"
                            >
                              Voucher
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => setDetalleId(c.id)}
                            title="Ver origen exacto y fórmula de conversión"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EBF4ED] text-[#1A4E26] text-[11px] font-bold hover:bg-[#D9ECD9]"
                          >
                            <Eye size={12} /> Origen
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Modal Detalle de Procedencia ── */}
      {detalleId && <ComisionDetalleModal comisionId={detalleId} onClose={() => setDetalleId(null)} />}

      {/* ── Modal Pagar / Editar Voucher ── */}
      <Modal
        open={!!payTarget}
        onClose={() => { if (!saving) setPayTarget(null); }}
        title={payEditMode ? 'Actualizar comprobante de pago' : 'Registrar pago de comisión'}
        subtitle="El comprobante y N° de transferencia quedan visibles para el distribuidor."
        size="md"
        labelledById="pay-comision-title"
      >
        {payTarget && (
          <div className="px-6 py-5 space-y-4">
            <div className="bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl p-3.5 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold text-[#111111] flex items-center gap-1.5">
                  <Users size={13} className="text-[#1A4E26]" /> {payTarget.beneficiario_nombre || '—'}
                </p>
                <p className="text-[11px] text-[#6B7280] font-mono">{payTarget.beneficiario_codigo}</p>
              </div>
              <span className="font-heading font-extrabold text-xl text-[#1A4E26]">
                ${Number(payTarget.monto).toFixed(2)}
              </span>
            </div>

            {payTarget.estado === 'retenida' && isAdmin && (
              <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 space-y-2 text-xs text-amber-900">
                <label className="flex items-start gap-2 cursor-pointer font-bold">
                  <input
                    type="checkbox"
                    checked={payForceRelease}
                    onChange={(e) => setPayForceRelease(e.target.checked)}
                    className="mt-0.5 rounded border-amber-400"
                  />
                  <span>Forzar liberación manual de comisión retenida y pagar directamente</span>
                </label>
                <textarea
                  rows={2}
                  value={payMotivo}
                  onChange={(e) => setPayMotivo(e.target.value)}
                  placeholder="Motivo obligatorio para pagar una comisión retenida…"
                  className="w-full bg-white border border-amber-300 rounded-lg px-3 py-2 text-xs text-[#111111] resize-none focus:outline-none"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-1.5">
                N° de transferencia / comprobante
              </label>
              <input
                type="text"
                value={voucherNumero}
                onChange={(e) => setVoucherNumero(e.target.value)}
                placeholder="Ej: TRF-00987654"
                className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm font-mono text-[#111111] focus:outline-none focus:border-[#1A4E26]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-1.5">
                Imagen o PDF del comprobante {payTarget.voucher_url ? '(opcional — reemplaza el actual)' : '(opcional)'}
              </label>
              {voucherPreview ? (
                <div className="relative rounded-xl border border-[#C8D8CB] overflow-hidden bg-[#FAFBFA]">
                  <img src={voucherPreview} alt="Comprobante" className="w-full max-h-52 object-contain" />
                  <button
                    type="button"
                    onClick={() => { setVoucherFile(null); setVoucherPreview(null); }}
                    className="absolute top-2 right-2 bg-white border border-[#C8D8CB] rounded-lg px-2.5 py-1 text-xs font-bold text-red-600"
                  >
                    Quitar
                  </button>
                </div>
              ) : (
                <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-[#C8D8CB] hover:border-[#1A4E26] rounded-xl p-6 cursor-pointer bg-[#FAFBFA]">
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="sr-only"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) onVoucherFile(f); }}
                  />
                  <Upload size={20} className="text-[#6B7280]" />
                  <span className="text-xs text-[#6B7280]">Subir voucher de transferencia (máx. 5 MB)</span>
                </label>
              )}
            </div>

            {payError && (
              <div className="bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5 text-red-600 text-xs flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5" /> {payError}
              </div>
            )}

            <div className="flex gap-3 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => setPayTarget(null)}
                className="flex-1 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:bg-[#F4F7F5]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void submitPayOrVoucher()}
                className="flex-[1.5] py-3 rounded-xl bg-[#1A4E26] text-white text-sm font-bold hover:bg-[#163F1E] disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                <CheckCircle2 size={15} /> {saving ? 'Guardando…' : payEditMode ? 'Guardar comprobante' : 'Confirmar pago'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* ── Modal Cambio de Estado Sensible ── */}
      <Modal
        open={!!stateModal}
        onClose={() => { if (!saving) setStateModal(null); }}
        title={stateModal?.title ?? ''}
        subtitle={
          stateModal
            ? `${comisionLabel(stateModal.comision.estado)} → ${comisionLabel(stateModal.targetEstado)}`
            : ''
        }
        size="md"
        labelledById="state-comision-title"
      >
        {stateModal && (
          <div className="px-6 py-5 space-y-4">
            <div
              className={`rounded-xl p-4 border flex items-start gap-3 text-xs leading-relaxed ${
                stateModal.tone === 'danger'
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : stateModal.tone === 'warn'
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-[#EBF4ED] border-[#1A4E26]/25 text-[#1A4E26]'
              }`}
            >
              {stateModal.tone === 'danger' ? (
                <ShieldAlert size={18} className="text-red-600 shrink-0 mt-0.5" />
              ) : stateModal.tone === 'warn' ? (
                <RotateCcw size={18} className="text-amber-600 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 size={18} className="text-[#1A4E26] shrink-0 mt-0.5" />
              )}
              <p>{stateModal.warning}</p>
            </div>

            {stateModal.allowForceRelease && (
              <label className="flex items-start gap-2.5 bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={stateForceRelease}
                  onChange={(e) => setStateForceRelease(e.target.checked)}
                  className="mt-0.5 rounded border-amber-400"
                />
                <span>
                  <strong>Forzar liberación manual (solo Admin):</strong> omite la validación de compra de $100 en ese mes (requiere motivo obligatorio).
                </span>
              </label>
            )}

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-1.5">
                Motivo {stateModal.requireMotivo || stateForceRelease ? '(obligatorio) *' : '(opcional)'}
              </label>
              <textarea
                rows={3}
                value={stateMotivo}
                onChange={(e) => setStateMotivo(e.target.value)}
                placeholder="Explica el motivo de este cambio de estado para el registro de auditoría…"
                className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#1A4E26] resize-none"
              />
            </div>

            {stateError && (
              <div className="bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5 text-red-600 text-xs flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5" /> {stateError}
              </div>
            )}

            <div className="flex gap-3">
              <button
                type="button"
                disabled={saving}
                onClick={() => setStateModal(null)}
                className="flex-1 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:bg-[#F4F7F5]"
              >
                Volver
              </button>
              <button
                type="button"
                disabled={
                  saving ||
                  ((stateModal.requireMotivo || stateForceRelease) && stateMotivo.trim().length < 4)
                }
                onClick={() => void submitStateModal()}
                className={`flex-[1.5] py-3 rounded-xl text-white text-sm font-bold disabled:opacity-50 ${
                  stateModal.tone === 'danger'
                    ? 'bg-red-600 hover:bg-red-700'
                    : stateModal.tone === 'warn'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-[#1A4E26] hover:bg-[#163F1E]'
                }`}
              >
                {saving ? 'Aplicando…' : `Confirmar → ${comisionLabel(stateModal.targetEstado)}`}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
