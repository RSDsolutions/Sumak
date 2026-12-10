import { useEffect, useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import {
  X, Eye, Image as ImageIcon, ExternalLink, AlertCircle, Search,
  Package, Clock, Truck, CheckCircle2, XCircle, ShoppingBag, DollarSign,
  Star, Filter, Landmark, Receipt, Upload, FileText, Download,
  AlertTriangle, ShieldAlert, Gift, RotateCcw, SlidersHorizontal,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import type { Pedido, PedidoItem, EstadoPedido } from '../../lib/types';
import Modal from '../../components/Modal';
import NotaVenta, { type NotaVentaData } from '../../components/NotaVenta';
import PeriodFilterBar, {
  createDefaultPeriodFilter,
  matchesPeriodFilter,
  getPeriodLabel,
  type PeriodFilterValue,
} from '../../components/PeriodFilterBar';
import { useToast } from '../../lib/toast';
import { logger } from '../../lib/logger';
import { ESTADO_PEDIDO_LABELS, pedidoBadgeClass } from '../../lib/badges';
import { extractAvailableEcMonths, formatEcDateTime } from '../../lib/ecuadorTime';
import { signVoucherPath, isPdfVoucherPath } from '../../lib/vouchers';

type FilterTab = 'todos' | EstadoPedido;
type SortKey = 'fecha-desc' | 'fecha-asc' | 'monto-desc' | 'monto-asc';
type PaymentFilter = 'todos' | 'con-voucher' | 'sin-voucher';
type OrderTypeFilter = 'todos' | 'inicial' | 'recompra';

interface PedidoRowExt extends Pedido {
  distribuidor_nombre?: string;
  distribuidor_codigo?: string;
}

const ESTADO_LABELS = ESTADO_PEDIDO_LABELS;

const ESTADO_TABS: { key: FilterTab; label: string }[] = [
  { key: 'todos', label: 'Todos' },
  { key: 'procesando', label: 'Procesados' },
  { key: 'enviado', label: 'Enviados' },
  { key: 'entregado', label: 'Entregados' },
  { key: 'pendiente', label: 'Pendientes' },
  { key: 'cancelado', label: 'Cancelados' },
];

const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'fecha-desc', label: 'Más recientes primero' },
  { key: 'fecha-asc', label: 'Más antiguos primero' },
  { key: 'monto-desc', label: 'Monto mayor a menor' },
  { key: 'monto-asc', label: 'Monto menor a mayor' },
];

function notaLabel(p: Pick<Pedido, 'id' | 'numero_pedido'>): string {
  return p.numero_pedido
    ? `NV-${String(p.numero_pedido).padStart(6, '0')}`
    : `NV-${p.id.slice(0, 8).toUpperCase()}`;
}

/**
 * Estados seleccionables según rol y estado actual (espejo de admin_change_pedido_estado).
 */
function getAllowedTargetEstados(origen: EstadoPedido, isAdmin: boolean): EstadoPedido[] {
  if (isAdmin) {
    return ['pendiente', 'procesando', 'enviado', 'entregado', 'cancelado'];
  }
  // Operaciones:
  if (origen === 'pendiente' || origen === 'procesando') {
    return ['pendiente', 'procesando', 'enviado'];
  }
  if (origen === 'enviado') {
    return ['enviado'];
  }
  return [origen];
}

function Spinner() {
  return (
    <div className="flex items-center justify-center py-16">
      <div className="w-8 h-8 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

// ── DETALLE MODAL ──────────────────────────────────────────
interface DetalleModalProps {
  pedido: PedidoRowExt;
  basePath: string;
  onClose: () => void;
  onEditEnvio?: () => void;
}

function DetalleModal({ pedido, basePath, onClose, onEditEnvio }: DetalleModalProps) {
  const [items, setItems] = useState<PedidoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [voucherUrl, setVoucherUrl] = useState<string | null>(null);
  const [envioUrl, setEnvioUrl] = useState<string | null>(null);
  const [showNota, setShowNota] = useState(false);

  const notaDisponible = ['enviado', 'entregado'].includes(pedido.estado);
  const notaNumero = notaLabel(pedido);

  const notaData: NotaVentaData = {
    numero: notaNumero,
    fecha: pedido.created_at,
    estado: pedido.estado,
    cliente: {
      nombre: pedido.distribuidor_nombre ?? '—',
      codigo: pedido.distribuidor_codigo ?? undefined,
    },
    items: items.map((i) => ({
      producto_codigo: i.producto_codigo,
      producto_nombre: i.producto_nombre,
      cantidad: i.cantidad,
      precio_unitario: Number(i.precio_unitario),
      subtotal: Number(i.subtotal),
    })),
    subtotal: Number(pedido.total),
    total: Number(pedido.total),
    puntos: pedido.puntos_generados ?? 0,
    banco_destino: pedido.banco_destino ?? null,
    voucher_numero: pedido.voucher_numero ?? null,
    notas: pedido.notas,
  };

  useEffect(() => {
    supabase
      .from('pedido_items')
      .select('*')
      .eq('pedido_id', pedido.id)
      .then(({ data }) => {
        setItems((data ?? []) as PedidoItem[]);
        setLoading(false);
      });
  }, [pedido.id]);

  useEffect(() => {
    let cancelled = false;
    if (pedido.voucher_url) {
      signVoucherPath(pedido.voucher_url, 'pedidos-vouchers', true)
        .then((u) => { if (!cancelled) setVoucherUrl(u); })
        .catch(() => {});
    }
    if (pedido.envio_voucher_url) {
      signVoucherPath(pedido.envio_voucher_url, 'pedidos-envios', true)
        .then((u) => { if (!cancelled) setEnvioUrl(u); })
        .catch(() => {});
    }
    return () => { cancelled = true; };
  }, [pedido.voucher_url, pedido.envio_voucher_url]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-3 sm:px-4 bg-black/50 backdrop-blur-sm overflow-y-auto py-6" onClick={onClose}>
      <div
        className="bg-white border border-[#C8D8CB] rounded-3xl w-full max-w-2xl shadow-2xl my-auto max-h-[92vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between px-6 py-4 border-b border-[#C8D8CB] bg-white shrink-0">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="font-heading font-bold text-lg text-[#111111]">
                Pedido {notaNumero}
              </h3>
              <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold ${pedidoBadgeClass(pedido.estado)}`}>
                {ESTADO_LABELS[pedido.estado]}
              </span>
              {pedido.es_pedido_inicial ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#D4AF37]/15 text-[#92680A] border border-[#D4AF37]/35">
                  <Gift size={10} /> Inscripción inicial
                </span>
              ) : (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-[#1A4E26] border border-emerald-200">
                  Recompra
                </span>
              )}
              {pedido.es_pedido_inicial && !pedido.pack_armado && pedido.estado !== 'cancelado' && (
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                  Pack pendiente de armar
                </span>
              )}
            </div>
            <p className="text-[#9CA3AF] text-[11px] font-mono mt-0.5">{pedido.id}</p>
          </div>
          <button onClick={onClose} className="text-[#9CA3AF] hover:text-[#111111] transition-colors p-1">
            <X size={20} />
          </button>
        </div>

        {/* Body scrollable */}
        <div className="overflow-y-auto flex-1">
          {/* Info distribuidor */}
          <div className="px-6 py-4 bg-[#F4F7F5] border-b border-[#C8D8CB] grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="col-span-2">
              <p className="text-[#9CA3AF] text-[10px] uppercase tracking-wider font-bold mb-0.5">Distribuidor</p>
              <Link
                to={`${basePath}/distribuidores/${pedido.distribuidor_id}`}
                onClick={onClose}
                className="text-[#1A4E26] font-bold hover:underline inline-flex items-center gap-1"
              >
                {pedido.distribuidor_nombre ?? '—'}
                <ExternalLink size={11} />
              </Link>
              {pedido.distribuidor_codigo && (
                <p className="text-[#6B7280] font-mono text-[11px]">{pedido.distribuidor_codigo}</p>
              )}
            </div>
            <div>
              <p className="text-[#9CA3AF] text-[10px] uppercase tracking-wider font-bold mb-0.5">Fecha (EC)</p>
              <p className="text-[#111111] font-semibold">{formatEcDateTime(pedido.created_at)}</p>
            </div>
            <div>
              <p className="text-[#9CA3AF] text-[10px] uppercase tracking-wider font-bold mb-0.5">Puntos</p>
              <p className="text-[#D4AF37] font-extrabold text-sm">★ {pedido.puntos_generados}</p>
            </div>
          </div>

          {/* Datos de pago */}
          {(pedido.banco_destino || pedido.voucher_numero) && (
            <div className="px-6 py-4 border-b border-[#C8D8CB]">
              <p className="text-[#9CA3AF] text-[10px] font-bold uppercase tracking-wider mb-3 flex items-center gap-1.5">
                <Receipt size={12} /> Datos del pago
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {pedido.banco_destino && (
                  <div className="bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl p-3 flex items-start gap-2.5">
                    <div className="w-8 h-8 bg-[#1A4E26] rounded-lg flex items-center justify-center shrink-0">
                      <Landmark size={14} className="text-white" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] uppercase tracking-widest text-[#9CA3AF] font-bold">Banco / Método</p>
                      <p className="text-[#111111] font-semibold text-sm truncate">{pedido.banco_destino}</p>
                    </div>
                  </div>
                )}
                {pedido.voucher_numero && (
                  <div className="bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl p-3 flex items-start gap-2.5">
                    <div className="w-8 h-8 bg-[#D4AF37] rounded-lg flex items-center justify-center shrink-0">
                      <Receipt size={14} className="text-white" />
                    </div>
                    <div className="min-w-0">
                      <p className="text-[10px] uppercase tracking-widest text-[#9CA3AF] font-bold">N° comprobante</p>
                      <p className="text-[#111111] font-semibold font-mono text-sm truncate">{pedido.voucher_numero}</p>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Voucher de pago */}
          <div className="px-6 py-4 border-b border-[#C8D8CB]">
            <p className="text-[#9CA3AF] text-[10px] font-bold uppercase tracking-wider mb-3 flex items-center gap-1.5">
              <ImageIcon size={12} /> Comprobante de pago
              {pedido.voucher_url?.startsWith('documentos-afiliacion:') && (
                <span className="text-[10px] font-semibold text-[#1A4E26] bg-[#EBF4ED] px-2 py-0.5 rounded-full normal-case tracking-normal">
                  Vinculado desde afiliación
                </span>
              )}
            </p>
            {pedido.voucher_url ? (
              voucherUrl ? (
                isPdfVoucherPath(pedido.voucher_url) ? (
                  <a
                    href={voucherUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#EBF4ED] border border-[#1A4E26]/30 text-[#1A4E26] text-xs font-bold hover:bg-[#D9ECD9]"
                  >
                    <FileText size={14} /> Abrir comprobante PDF <ExternalLink size={12} />
                  </a>
                ) : (
                  <a href={voucherUrl} target="_blank" rel="noopener noreferrer" className="block group">
                    <div className="relative bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl overflow-hidden">
                      <img src={voucherUrl} alt="Voucher" loading="lazy" decoding="async" className="w-full max-h-72 object-contain" />
                      <div className="absolute bottom-2 right-2 bg-white/95 border border-[#C8D8CB] rounded-lg px-2.5 py-1 text-[10px] font-semibold text-[#1A4E26] flex items-center gap-1">
                        <ExternalLink size={11} /> Abrir imagen
                      </div>
                    </div>
                  </a>
                )
              ) : (
                <div className="bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl px-4 py-6 text-center text-[#9CA3AF] text-xs">
                  Cargando comprobante…
                </div>
              )
            ) : (
              <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3 flex items-center gap-2 text-amber-700 text-xs">
                <AlertCircle size={14} />
                Este pedido no tiene voucher adjunto (pago por pasarela o anterior al respaldo automático).
              </div>
            )}
          </div>

          {/* Información de envío */}
          {(pedido.envio_numero || pedido.envio_voucher_url || pedido.estado === 'enviado') && (
            <div className="px-6 py-4 border-b border-[#C8D8CB] bg-purple-50/40">
              <div className="flex items-center justify-between gap-2 mb-3">
                <p className="text-purple-700 text-[10px] font-bold uppercase tracking-wider flex items-center gap-1.5">
                  <Truck size={12} /> Guía y despacho
                </p>
                {onEditEnvio && pedido.estado === 'enviado' && (
                  <button
                    type="button"
                    onClick={onEditEnvio}
                    className="text-xs font-bold text-purple-700 hover:underline"
                  >
                    Editar guía / tracking
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="bg-white border border-purple-200 rounded-xl px-3.5 py-2.5">
                  <p className="text-[9px] uppercase tracking-wider text-purple-700 font-bold">N° de guía / tracking</p>
                  <p className="text-[#111111] font-mono font-bold mt-0.5">{pedido.envio_numero || 'Sin registrar'}</p>
                </div>
                <div className="bg-white border border-purple-200 rounded-xl px-3.5 py-2.5 flex items-center justify-between">
                  <div>
                    <p className="text-[9px] uppercase tracking-wider text-purple-700 font-bold">Foto / Guía</p>
                    <p className="text-[#111111] font-semibold mt-0.5">
                      {pedido.envio_voucher_url ? (envioUrl ? 'Disponible' : 'Cargando…') : 'Sin adjunto'}
                    </p>
                  </div>
                  {envioUrl && (
                    <a
                      href={envioUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-purple-700 font-bold text-xs inline-flex items-center gap-1 hover:underline"
                    >
                      Ver <ExternalLink size={12} />
                    </a>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Incidencia */}
          {pedido.incidencia && (
            <div className="px-6 py-4 border-b border-[#C8D8CB] bg-amber-50/60">
              <p className="text-amber-700 text-xs font-semibold uppercase tracking-wider mb-2 flex items-center gap-1.5">
                <AlertCircle size={12} /> Incidencia reportada
                {pedido.incidencia_at && (
                  <span className="text-amber-600/80 normal-case tracking-normal font-normal text-[10px]">
                    · {formatEcDateTime(pedido.incidencia_at)}
                  </span>
                )}
              </p>
              <p className="text-amber-900 text-sm leading-relaxed bg-white/80 rounded-xl p-3 border border-amber-200">
                {pedido.incidencia}
              </p>
            </div>
          )}

          {/* Notas */}
          {pedido.notas && (
            <div className="px-6 py-4 border-b border-[#C8D8CB]">
              <p className="text-[#9CA3AF] text-[10px] font-bold uppercase tracking-wider mb-2">Notas y trazabilidad</p>
              <p className="text-[#111111] text-sm leading-relaxed bg-[#F4F7F5] rounded-xl p-3">{pedido.notas}</p>
            </div>
          )}

          {/* Items */}
          <div className="px-6 py-4">
            <p className="text-[#9CA3AF] text-[10px] font-bold uppercase tracking-wider mb-3">Productos ({items.length})</p>
            {loading ? (
              <div className="flex justify-center py-6">
                <div className="w-6 h-6 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin" />
              </div>
            ) : items.length === 0 ? (
              <p className="text-[#9CA3AF] text-sm text-center py-4">Sin ítems registrados</p>
            ) : (
              <div className="space-y-2">
                {items.map((item) => (
                  <div key={item.id} className="flex justify-between items-center py-2.5 px-3 rounded-xl bg-[#FAFBFA] border border-[#E5ECE7]">
                    <div className="min-w-0 flex-1 pr-3">
                      <p className="text-[#111111] text-sm font-semibold">{item.producto_nombre}</p>
                      <p className="text-[#9CA3AF] text-xs font-mono">
                        #{item.producto_codigo} · {item.cantidad} × ${Number(item.precio_unitario).toFixed(2)}
                      </p>
                    </div>
                    <p className="text-[#111111] font-bold text-sm whitespace-nowrap">${Number(item.subtotal).toFixed(2)}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {notaDisponible && (
            <div className="px-6 py-3 bg-[#FFFDF0] border-t border-[#D4AF37]/30">
              <button
                onClick={() => setShowNota(true)}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-gradient-to-r from-[#D4AF37] to-[#B8941F] text-[#0B2913] text-sm font-bold hover:from-[#E8C94A] hover:to-[#D4AF37] transition-all shadow-[0_4px_16px_rgba(212,175,55,0.35)]"
              >
                <FileText size={15} /> Ver Nota de Venta {notaNumero}
              </button>
            </div>
          )}
        </div>

        {/* Footer Total */}
        <div className="flex justify-between items-center px-6 py-4 bg-gradient-to-r from-[#0F2E18] to-[#1A4E26] shrink-0">
          <span className="font-heading font-bold text-white text-sm">Total del pedido</span>
          <span className="font-heading font-bold text-2xl text-[#D4AF37]">${Number(pedido.total).toFixed(2)}</span>
        </div>
      </div>

      <NotaVenta data={notaData} open={showNota} onClose={() => setShowNota(false)} />
    </div>
  );
}

// ── MAIN PAGE ──────────────────────────────────────────────
export default function AdminPedidos() {
  const { isAdmin } = useAuth();
  const basePath = isAdmin ? '/admin' : '/operaciones';
  const toast = useToast();

  const [pedidos, setPedidos] = useState<PedidoRowExt[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [selectedPedido, setSelectedPedido] = useState<PedidoRowExt | null>(null);

  // Filtros (por defecto: mes actual en Ecuador)
  const [period, setPeriod] = useState<PeriodFilterValue>(() => createDefaultPeriodFilter('current'));
  const [tab, setTab] = useState<FilterTab>('todos');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('fecha-desc');
  const [paymentFilter, setPaymentFilter] = useState<PaymentFilter>('todos');
  const [orderTypeFilter, setOrderTypeFilter] = useState<OrderTypeFilter>('todos');
  const [bancoFilter, setBancoFilter] = useState<string>('todos');
  const [onlyIncidencias, setOnlyIncidencias] = useState(false);
  const [minTotal, setMinTotal] = useState('');
  const [maxTotal, setMaxTotal] = useState('');
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Modal de envío (estado -> enviado o editar guía)
  const [pendingEnvio, setPendingEnvio] = useState<PedidoRowExt | null>(null);
  const [envioVoucherFile, setEnvioVoucherFile] = useState<File | null>(null);
  const [envioVoucherPreview, setEnvioVoucherPreview] = useState<string | null>(null);
  const [envioNumero, setEnvioNumero] = useState('');
  const [envioMotivo, setEnvioMotivo] = useState('');
  const [envioError, setEnvioError] = useState('');

  // Modal de cambio de estado sensible (cancelar, reactivar desde cancelado, modificar entregado, marcar entregado)
  const [pendingStateChange, setPendingStateChange] = useState<{
    pedido: PedidoRowExt;
    targetEstado: EstadoPedido;
    requireMotivo: boolean;
    title: string;
    subtitle: string;
    warning: string;
    tone: 'danger' | 'warn' | 'primary';
  } | null>(null);
  const [stateMotivo, setStateMotivo] = useState('');

  async function load() {
    setLoading(true);
    try {
      const { data } = await supabase
        .from('pedidos')
        .select('*, distribuidor:profiles!distribuidor_id(nombre_completo, codigo_distribuidor)')
        .order('created_at', { ascending: false });

      const rows: PedidoRowExt[] = (data ?? []).map((r: Record<string, unknown>) => {
        const dist = r.distribuidor as { nombre_completo?: string; codigo_distribuidor?: string } | null;
        return {
          ...(r as unknown as Pedido),
          distribuidor_nombre: dist?.nombre_completo ?? '—',
          distribuidor_codigo: dist?.codigo_distribuidor ?? '',
        };
      });
      setPedidos(rows);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  const availableMonths = useMemo(
    () => extractAvailableEcMonths(pedidos.map((p) => p.created_at)),
    [pedidos],
  );

  const availableBancos = useMemo(() => {
    const set = new Set<string>();
    for (const p of pedidos) {
      if (p.banco_destino?.trim()) set.add(p.banco_destino.trim());
    }
    return Array.from(set).sort();
  }, [pedidos]);

  // 1) Base del período seleccionado (para KPIs coherentes con el período!)
  const inPeriod = useMemo(
    () => pedidos.filter((p) => matchesPeriodFilter(p.created_at, period)),
    [pedidos, period],
  );

  // 2) Resumen KPI del período
  const resumen = useMemo(() => {
    const byEstado = (estado: EstadoPedido) => {
      const list = inPeriod.filter((p) => p.estado === estado);
      return {
        total: list.reduce((s, p) => s + Number(p.total), 0),
        count: list.length,
        puntos: list.reduce((s, p) => s + (p.puntos_generados ?? 0), 0),
      };
    };
    const activos = inPeriod.filter((p) => p.estado !== 'cancelado');
    return {
      pendiente: byEstado('pendiente'),
      procesando: byEstado('procesando'),
      enviado: byEstado('enviado'),
      entregado: byEstado('entregado'),
      cancelado: byEstado('cancelado'),
      incidencias: inPeriod.filter((p) => !!p.incidencia).length,
      facturadoNeto: activos.reduce((s, p) => s + Number(p.total), 0),
      puntosNeto: activos.reduce((s, p) => s + (p.puntos_generados ?? 0), 0),
      countPeriodo: inPeriod.length,
    };
  }, [inPeriod]);

  // 3) Filtros adicionales (sin tab, para conteos exactos de cada tab)
  const sideFiltered = useMemo(() => {
    let list = inPeriod;
    if (paymentFilter === 'con-voucher') list = list.filter((p) => !!p.voucher_url);
    if (paymentFilter === 'sin-voucher') list = list.filter((p) => !p.voucher_url);
    if (orderTypeFilter === 'inicial') list = list.filter((p) => !!p.es_pedido_inicial);
    if (orderTypeFilter === 'recompra') list = list.filter((p) => !p.es_pedido_inicial);
    if (bancoFilter !== 'todos') list = list.filter((p) => (p.banco_destino ?? '') === bancoFilter);
    if (onlyIncidencias) list = list.filter((p) => !!p.incidencia);
    if (minTotal && !isNaN(Number(minTotal))) list = list.filter((p) => Number(p.total) >= Number(minTotal));
    if (maxTotal && !isNaN(Number(maxTotal))) list = list.filter((p) => Number(p.total) <= Number(maxTotal));

    if (search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter((p) =>
        (p.distribuidor_nombre ?? '').toLowerCase().includes(q) ||
        (p.distribuidor_codigo ?? '').toLowerCase().includes(q) ||
        notaLabel(p).toLowerCase().includes(q) ||
        p.id.toLowerCase().includes(q) ||
        (p.notas ?? '').toLowerCase().includes(q) ||
        (p.voucher_numero ?? '').toLowerCase().includes(q) ||
        (p.envio_numero ?? '').toLowerCase().includes(q) ||
        (p.banco_destino ?? '').toLowerCase().includes(q),
      );
    }
    return list;
  }, [inPeriod, paymentFilter, orderTypeFilter, bancoFilter, onlyIncidencias, minTotal, maxTotal, search]);

  const tabCounts = useMemo(() => ({
    todos: sideFiltered.length,
    procesando: sideFiltered.filter((p) => p.estado === 'procesando').length,
    enviado: sideFiltered.filter((p) => p.estado === 'enviado').length,
    entregado: sideFiltered.filter((p) => p.estado === 'entregado').length,
    pendiente: sideFiltered.filter((p) => p.estado === 'pendiente').length,
    cancelado: sideFiltered.filter((p) => p.estado === 'cancelado').length,
  }), [sideFiltered]);

  const filtered = useMemo(() => {
    const list = tab === 'todos' ? sideFiltered : sideFiltered.filter((p) => p.estado === tab);
    const sorted = [...list];
    switch (sortBy) {
      case 'fecha-asc': sorted.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()); break;
      case 'monto-desc': sorted.sort((a, b) => Number(b.total) - Number(a.total)); break;
      case 'monto-asc': sorted.sort((a, b) => Number(a.total) - Number(b.total)); break;
      default: sorted.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    return sorted;
  }, [sideFiltered, tab, sortBy]);

  const totalFiltrado = filtered.filter((p) => p.estado !== 'cancelado').reduce((s, p) => s + Number(p.total), 0);

  const hasActiveFilters =
    tab !== 'todos' || search !== '' || paymentFilter !== 'todos' || orderTypeFilter !== 'todos' ||
    bancoFilter !== 'todos' || onlyIncidencias || minTotal !== '' || maxTotal !== '' || period.mode !== 'current';

  function resetFilters() {
    setPeriod(createDefaultPeriodFilter('current'));
    setTab('todos');
    setSearch('');
    setPaymentFilter('todos');
    setOrderTypeFilter('todos');
    setBancoFilter('todos');
    setOnlyIncidencias(false);
    setMinTotal('');
    setMaxTotal('');
    setSortBy('fecha-desc');
  }

  function exportCsv() {
    const headers = ['Nota', 'Fecha_EC', 'Distribuidor', 'Codigo', 'Tipo', 'Total_USD', 'Puntos', 'Estado', 'Banco', 'Voucher_Ref', 'Guia_Envio'];
    const lines = [headers.join(',')];
    for (const p of filtered) {
      const cols = [
        notaLabel(p),
        `"${formatEcDateTime(p.created_at)}"`,
        `"${(p.distribuidor_nombre ?? '').replace(/"/g, '""')}"`,
        p.distribuidor_codigo ?? '',
        p.es_pedido_inicial ? 'Inscripcion_Inicial' : 'Recompra',
        Number(p.total).toFixed(2),
        String(p.puntos_generados ?? 0),
        ESTADO_LABELS[p.estado],
        `"${(p.banco_destino ?? '').replace(/"/g, '""')}"`,
        `"${(p.voucher_numero ?? '').replace(/"/g, '""')}"`,
        `"${(p.envio_numero ?? '').replace(/"/g, '""')}"`,
      ];
      lines.push(cols.join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pedidos-sumak-${period.mode === 'all' ? 'todos' : period.month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ── TRANSICIONES DE ESTADO VÍA RPC admin_change_pedido_estado ──
  function openEnvioModal(pedido: PedidoRowExt) {
    setPendingEnvio(pedido);
    setEnvioVoucherFile(null);
    setEnvioVoucherPreview(null);
    setEnvioNumero(pedido.envio_numero ?? '');
    setEnvioMotivo('');
    setEnvioError('');
  }

  function onEnvioVoucherFile(file: File) {
    if (file.size > 5 * 1024 * 1024) {
      setEnvioError('El archivo no debe superar los 5 MB.');
      return;
    }
    setEnvioError('');
    setEnvioVoucherFile(file);
    const reader = new FileReader();
    reader.onload = (e) => setEnvioVoucherPreview(e.target?.result as string);
    reader.readAsDataURL(file);
  }

  async function executeEstadoChange(
    pedidoId: string,
    targetEstado: EstadoPedido,
    motivo?: string | null,
    envioVoucherUrl?: string | null,
    envioNum?: string | null,
  ) {
    setUpdatingId(pedidoId);
    try {
      const { data, error } = await supabase.rpc('admin_change_pedido_estado', {
        p_pedido_id: pedidoId,
        p_nuevo_estado: targetEstado,
        p_motivo: motivo?.trim() || null,
        p_envio_voucher_url: envioVoucherUrl ?? null,
        p_envio_numero: envioNum ?? null,
      });
      if (error) throw error;
      const res = data as { ok?: boolean; estado?: EstadoPedido } | null;
      if (!res?.ok) throw new Error('No se pudo actualizar el estado del pedido.');

      toast.success(`Pedido actualizado a "${ESTADO_LABELS[targetEstado]}".`);
      await load();
      setPendingStateChange(null);
      setPendingEnvio(null);
      setStateMotivo('');
    } catch (err) {
      logger.error('admin_change_pedido_estado error', err);
      const msg = err instanceof Error ? err.message : 'No pudimos actualizar el pedido.';
      toast.error(msg);
      throw err;
    } finally {
      setUpdatingId(null);
    }
  }

  function handleEstadoSelect(pedido: PedidoRowExt, newEstado: EstadoPedido) {
    if (newEstado === pedido.estado) return;

    if (newEstado === 'enviado') {
      openEnvioModal(pedido);
      return;
    }

    if (newEstado === 'cancelado') {
      setStateMotivo('');
      setPendingStateChange({
        pedido,
        targetEstado: 'cancelado',
        requireMotivo: true,
        title: `Cancelar pedido ${notaLabel(pedido)}`,
        subtitle: 'Acción sensible con reversión automática de puntos y comisiones',
        warning:
          'Al cancelar este pedido se restarán los puntos acreditados al distribuidor, se cancelarán sus comisiones pendientes y retenidas asociadas, y si era su único pedido activador del mes se re-retendrán sus comisiones impagas del período.',
        tone: 'danger',
      });
      return;
    }

    if (pedido.estado === 'entregado') {
      setStateMotivo('');
      setPendingStateChange({
        pedido,
        targetEstado: newEstado,
        requireMotivo: true,
        title: `Modificar pedido entregado ${notaLabel(pedido)}`,
        subtitle: `Override administrativo: Entregado → ${ESTADO_LABELS[newEstado]}`,
        warning:
          'Este pedido ya estaba cerrado como Entregado. El cambio quedará registrado en la auditoría del sistema con el motivo que indiques.',
        tone: 'warn',
      });
      return;
    }

    if (pedido.estado === 'cancelado') {
      setStateMotivo('');
      setPendingStateChange({
        pedido,
        targetEstado: newEstado,
        requireMotivo: true,
        title: `Reactivar pedido cancelado ${notaLabel(pedido)}`,
        subtitle: `Cancelado → ${ESTADO_LABELS[newEstado]}`,
        warning:
          'Al reactivar este pedido se volverán a acreditar los puntos al distribuidor, se restaurarán las comisiones canceladas del pedido y se evaluará si activa el mes para liberar retenidas.',
        tone: 'warn',
      });
      return;
    }

    if (newEstado === 'entregado') {
      setStateMotivo('');
      setPendingStateChange({
        pedido,
        targetEstado: 'entregado',
        requireMotivo: false,
        title: `Marcar ${notaLabel(pedido)} como Entregado`,
        subtitle: 'Confirmación administrativa de entrega',
        warning:
          'El pedido se cerrará como Entregado (recibido), limpiando incidencias abiertas y habilitando la Nota de Venta oficial.',
        tone: 'primary',
      });
      return;
    }

    if (pedido.estado === 'enviado' && (newEstado === 'pendiente' || newEstado === 'procesando')) {
      setStateMotivo('');
      setPendingStateChange({
        pedido,
        targetEstado: newEstado,
        requireMotivo: true,
        title: `Retroceder pedido enviado ${notaLabel(pedido)}`,
        subtitle: `Enviado → ${ESTADO_LABELS[newEstado]}`,
        warning:
          newEstado === 'pendiente'
            ? 'Al pasar a Pendiente el pedido dejará de contar como activador mensual hasta que vuelva a confirmarse, y si era la única compra de $100+ del mes se re-retendrán comisiones impagas del comprador.'
            : 'El pedido volverá a estado Procesado (el cambio quedará registrado en auditoría).',
        tone: 'warn',
      });
      return;
    }

    // pendiente <-> procesando
    void executeEstadoChange(pedido.id, newEstado);
  }

  async function confirmEnvioSubmit() {
    if (!pendingEnvio) return;
    setEnvioError('');
    const needMotivo = pendingEnvio.estado === 'entregado' || pendingEnvio.estado === 'cancelado';
    if (needMotivo && envioMotivo.trim().length < 4) {
      setEnvioError('Ingresa un motivo (mínimo 4 caracteres) para modificar este pedido.');
      return;
    }

    setUpdatingId(pendingEnvio.id);
    try {
      let envioVoucherPath: string | null = pendingEnvio.envio_voucher_url ?? null;
      if (envioVoucherFile) {
        const ext = envioVoucherFile.name.split('.').pop()?.toLowerCase() ?? 'jpg';
        envioVoucherPath = `${pendingEnvio.id}/envio-${Date.now()}.${ext}`;
        const { error: upErr } = await supabase.storage
          .from('pedidos-envios')
          .upload(envioVoucherPath, envioVoucherFile, { upsert: true });
        if (upErr) throw new Error(upErr.message);
      }

      await executeEstadoChange(
        pendingEnvio.id,
        'enviado',
        envioMotivo || null,
        envioVoucherPath,
        envioNumero.trim() || null,
      );
    } catch (err) {
      setEnvioError(err instanceof Error ? err.message : 'No pudimos registrar el envío.');
    } finally {
      setUpdatingId(null);
    }
  }

  return (
    <div className="space-y-5">
      {/* ── Header ── */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-heading font-extrabold text-2xl sm:text-3xl text-[#111111]">
            Pedidos y Despachos
          </h1>
          <p className="text-[#6B7280] text-sm mt-1">
            Mostrando <strong className="text-[#111111]">{getPeriodLabel(period)}</strong> ·{' '}
            {resumen.countPeriodo} pedido{resumen.countPeriodo !== 1 ? 's' : ''} en el período ({pedidos.length} total histórico)
          </p>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          disabled={filtered.length === 0}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-white border border-[#C8D8CB] text-[#1A4E26] text-xs font-bold hover:border-[#1A4E26] transition-all disabled:opacity-40"
        >
          <Download size={14} /> Exportar CSV ({filtered.length})
        </button>
      </div>

      {/* ── Período rápido (Mes actual EC por defecto) ── */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl p-3.5 sm:p-4 flex flex-wrap items-center justify-between gap-3">
        <PeriodFilterBar
          value={period}
          onChange={setPeriod}
          availableMonths={availableMonths}
          allowCustomRange
        />
        {resumen.incidencias > 0 && (
          <button
            type="button"
            onClick={() => setOnlyIncidencias((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
              onlyIncidencias
                ? 'bg-amber-600 text-white border-amber-600'
                : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
            }`}
          >
            <AlertTriangle size={13} />
            {resumen.incidencias} incidencia{resumen.incidencias !== 1 ? 's' : ''}
          </button>
        )}
      </div>

      {/* ── KPI Strip del período ── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        {[
          { key: 'procesando' as const, label: 'Procesados', icon: <Package size={18} />, bg: 'bg-blue-50', text: 'text-blue-600', activeBorder: 'border-blue-400' },
          { key: 'enviado' as const, label: 'Enviados', icon: <Truck size={18} />, bg: 'bg-purple-50', text: 'text-purple-600', activeBorder: 'border-purple-400' },
          { key: 'entregado' as const, label: 'Entregados', icon: <CheckCircle2 size={18} />, bg: 'bg-[#EBF4ED]', text: 'text-[#1A4E26]', activeBorder: 'border-[#1A4E26]' },
          { key: 'pendiente' as const, label: 'Pendientes', icon: <Clock size={18} />, bg: 'bg-amber-50', text: 'text-amber-600', activeBorder: 'border-amber-400' },
          { key: 'cancelado' as const, label: 'Cancelados', icon: <XCircle size={18} />, bg: 'bg-red-50', text: 'text-red-600', activeBorder: 'border-red-400' },
        ].map((card) => {
          const d = resumen[card.key];
          const isActive = tab === card.key;
          return (
            <button
              key={card.key}
              type="button"
              onClick={() => setTab(isActive ? 'todos' : card.key)}
              className={`text-left bg-white border-2 rounded-2xl p-4 transition-all ${
                isActive ? `${card.activeBorder} shadow-sm` : 'border-[#DCE7DF] hover:border-[#A8C2AD]'
              }`}
            >
              <div className="flex items-center justify-between mb-2">
                <div className={`w-8 h-8 ${card.bg} ${card.text} rounded-xl flex items-center justify-center`}>
                  {card.icon}
                </div>
                <span className={`text-[11px] font-extrabold ${card.text} ${card.bg} px-2 py-0.5 rounded-full`}>
                  {d.count}
                </span>
              </div>
              <p className="text-[#6B7280] text-xs font-medium">{card.label}</p>
              <p className="font-heading font-extrabold text-lg text-[#111111] mt-0.5">
                ${d.total.toFixed(2)}
              </p>
            </button>
          );
        })}
      </div>

      {/* ── Banner Facturación Neta del filtro actual ── */}
      <div className="bg-gradient-to-r from-[#0F2E18] to-[#1A4E26] text-white rounded-2xl p-4 sm:p-5 flex items-center gap-4 flex-wrap">
        <div className="w-11 h-11 bg-[#D4AF37]/20 rounded-xl flex items-center justify-center shrink-0">
          <DollarSign size={22} className="text-[#D4AF37]" />
        </div>
        <div className="flex-1 min-w-[200px]">
          <p className="text-[#D4AF37] text-[10px] uppercase tracking-widest font-bold">
            Facturación neta en vista actual ({getPeriodLabel(period)})
          </p>
          <div className="flex items-baseline gap-3 flex-wrap">
            <p className="font-heading font-extrabold text-2xl text-white">${totalFiltrado.toFixed(2)}</p>
            <span className="text-xs text-emerald-200/80">
              {filtered.length} pedido{filtered.length !== 1 ? 's' : ''} · excluye cancelados
            </span>
          </div>
        </div>
        <div className="flex items-center gap-5 text-right">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-emerald-200/70 font-bold">Puntos período</p>
            <p className="font-heading font-bold text-base text-[#E8C94A]">
              ★ {resumen.puntosNeto.toLocaleString('es-EC')}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-emerald-200/70 font-bold">Cancelados</p>
            <p className="font-heading font-bold text-base text-red-300">
              -${resumen.cancelado.total.toFixed(2)}
            </p>
          </div>
        </div>
      </div>

      {/* ── Barra de búsqueda + filtros avanzados ── */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por distribuidor, código, NV-000..., voucher, guía o banco..."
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
              showAdvanced || paymentFilter !== 'todos' || orderTypeFilter !== 'todos' || bancoFilter !== 'todos' || minTotal || maxTotal
                ? 'bg-[#EBF4ED] text-[#1A4E26] border-[#1A4E26]/40'
                : 'bg-[#FAFBFA] text-[#6B7280] border-[#C8D8CB] hover:text-[#111111]'
            }`}
          >
            <SlidersHorizontal size={13} /> Filtros avanzados
          </button>

          {hasActiveFilters && (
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
          <div className="pt-3 border-t border-[#E5ECE7] flex flex-wrap items-center gap-3">
            {/* Voucher */}
            <div className="flex items-center gap-1 bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl p-1">
              <Filter size={11} className="text-[#6B7280] ml-2" />
              <span className="text-[10px] font-bold uppercase text-[#6B7280] mr-1">Voucher:</span>
              {[
                { key: 'todos' as const, label: 'Todos' },
                { key: 'con-voucher' as const, label: 'Con voucher' },
                { key: 'sin-voucher' as const, label: 'Sin voucher' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setPaymentFilter(opt.key)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                    paymentFilter === opt.key ? 'bg-[#1A4E26] text-white' : 'text-[#6B7280] hover:text-[#111111]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Tipo */}
            <div className="flex items-center gap-1 bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl p-1">
              <span className="text-[10px] font-bold uppercase text-[#6B7280] px-2">Tipo:</span>
              {[
                { key: 'todos' as const, label: 'Todos' },
                { key: 'inicial' as const, label: 'Iniciales' },
                { key: 'recompra' as const, label: 'Recompras' },
              ].map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setOrderTypeFilter(opt.key)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${
                    orderTypeFilter === opt.key ? 'bg-[#1A4E26] text-white' : 'text-[#6B7280] hover:text-[#111111]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {/* Banco */}
            <select
              value={bancoFilter}
              onChange={(e) => setBancoFilter(e.target.value)}
              className="bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl px-3 py-2 text-xs font-medium text-[#111111] focus:outline-none"
            >
              <option value="todos">Todos los bancos / métodos</option>
              {availableBancos.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>

            {/* Rango monto */}
            <div className="flex items-center gap-1.5 bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl px-3 py-1.5 text-xs">
              <span className="text-[10px] font-bold uppercase text-[#6B7280]">Monto $:</span>
              <input
                type="number"
                value={minTotal}
                onChange={(e) => setMinTotal(e.target.value)}
                placeholder="Min"
                className="w-16 bg-transparent font-mono text-xs text-[#111111] focus:outline-none"
              />
              <span className="text-[#9CA3AF]">–</span>
              <input
                type="number"
                value={maxTotal}
                onChange={(e) => setMaxTotal(e.target.value)}
                placeholder="Max"
                className="w-16 bg-transparent font-mono text-xs text-[#111111] focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      {/* ── Tabs de Estado ── */}
      <div className="flex gap-1 bg-white border border-[#C8D8CB] rounded-xl p-1 flex-wrap overflow-x-auto">
        {ESTADO_TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`px-3.5 py-2 rounded-lg text-xs sm:text-sm font-semibold transition-all whitespace-nowrap inline-flex items-center gap-1.5 ${
              tab === t.key
                ? 'bg-[#1A4E26] text-white shadow-xs'
                : 'text-[#6B7280] hover:text-[#111111]'
            }`}
          >
            {t.label}
            <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
              tab === t.key ? 'bg-white/20 text-white' : 'bg-[#1A4E26]/10 text-[#1A4E26]'
            }`}>
              {tabCounts[t.key]}
            </span>
          </button>
        ))}
      </div>

      {/* ── Tabla ── */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden shadow-2xs">
        {loading ? (
          <Spinner />
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center text-[#6B7280]">
            <ShoppingBag size={40} className="mx-auto mb-3 text-[#9CA3AF] opacity-30" />
            <p className="text-lg font-bold mb-1 text-[#111111]">Sin pedidos en esta vista</p>
            <p className="text-sm mb-5">
              {period.mode === 'current'
                ? 'No hay pedidos registrados este mes con los filtros seleccionados. Puedes cambiar a "Todos los meses".'
                : 'No hay pedidos que coincidan con los filtros actuales.'}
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
                  {['Nota / Tipo', 'Distribuidor', 'Total / Pts', 'Pago / Voucher', 'Fecha (EC)', 'Estado', 'Cambiar estado', ''].map((h) => (
                    <th key={h} className="px-4 py-3 text-left text-[#6B7280] text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((p) => {
                  const allowed = getAllowedTargetEstados(p.estado, isAdmin);
                  const canChangeSelect = allowed.length > 1;
                  const canEditEnvioOnly = !isAdmin && p.estado === 'enviado';
                  return (
                    <tr
                      key={p.id}
                      onClick={() => setSelectedPedido(p)}
                      className="border-b border-[#E5ECE7] last:border-0 hover:bg-[#F7FAF8] transition-colors cursor-pointer"
                    >
                      <td className="px-4 py-3 whitespace-nowrap">
                        <p className="font-mono font-bold text-xs text-[#111111]">{notaLabel(p)}</p>
                        <div className="flex items-center gap-1 mt-1 flex-wrap">
                          <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                            p.es_pedido_inicial
                              ? 'bg-[#D4AF37]/15 text-[#92680A]'
                              : 'bg-emerald-50 text-[#1A4E26]'
                          }`}>
                            {p.es_pedido_inicial ? 'Inicial' : 'Recompra'}
                          </span>
                          {p.es_pedido_inicial && !p.pack_armado && p.estado !== 'cancelado' && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800">
                              Sin armar
                            </span>
                          )}
                          {p.incidencia && (
                            <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-red-100 text-red-700 inline-flex items-center gap-0.5">
                              <AlertTriangle size={8} /> Incidencia
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <p className="text-[#111111] text-xs font-bold">{p.distribuidor_nombre}</p>
                        <p className="text-[#1A4E26] text-[10px] font-mono">{p.distribuidor_codigo || '—'}</p>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <p className="text-[#111111] font-extrabold text-sm">${Number(p.total).toFixed(2)}</p>
                        <p className="text-[#D4AF37] text-[10px] font-bold inline-flex items-center gap-0.5">
                          <Star size={9} fill="currentColor" /> {p.puntos_generados} pts
                        </p>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <div className="flex flex-col gap-0.5">
                          {p.voucher_url ? (
                            <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#1A4E26] bg-[#EBF4ED] px-2 py-0.5 rounded-full w-fit">
                              <ImageIcon size={10} /> Con voucher
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full w-fit">
                              Sin voucher
                            </span>
                          )}
                          {(p.banco_destino || p.voucher_numero) && (
                            <span className="text-[10px] text-[#6B7280] truncate max-w-[140px]">
                              {p.banco_destino}{p.voucher_numero ? ` · ${p.voucher_numero}` : ''}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap text-xs text-[#6B7280]">
                        {formatEcDateTime(p.created_at)}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold ${pedidoBadgeClass(p.estado)}`}>
                          {ESTADO_LABELS[p.estado]}
                        </span>
                        {p.envio_numero && (
                          <p className="text-[10px] text-purple-700 font-mono mt-0.5 truncate max-w-[110px]" title={p.envio_numero}>
                            Guía: {p.envio_numero}
                          </p>
                        )}
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-1.5">
                          {canChangeSelect ? (
                            <select
                              value={p.estado}
                              disabled={updatingId === p.id}
                              onChange={(e) => handleEstadoSelect(p, e.target.value as EstadoPedido)}
                              className="bg-white border border-[#C8D8CB] hover:border-[#1A4E26] rounded-xl px-2.5 py-1.5 text-xs font-semibold text-[#111111] focus:outline-none focus:border-[#1A4E26] disabled:opacity-50 cursor-pointer"
                            >
                              {allowed.map((est) => (
                                <option key={est} value={est}>
                                  {ESTADO_LABELS[est]}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <span className="text-[11px] text-[#9CA3AF] italic">
                              {p.estado === 'entregado' ? 'Cerrado (Admin)' : p.estado === 'cancelado' ? 'Anulado (Admin)' : 'En tránsito'}
                            </span>
                          )}

                          {(canEditEnvioOnly || (isAdmin && p.estado === 'enviado')) && (
                            <button
                              type="button"
                              onClick={() => openEnvioModal(p)}
                              title="Editar guía / foto de envío"
                              className="p-1.5 rounded-lg bg-purple-50 text-purple-700 hover:bg-purple-100 transition-colors"
                            >
                              <Truck size={13} />
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="px-4 py-3 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => setSelectedPedido(p)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EBF4ED] text-[#1A4E26] text-xs font-bold hover:bg-[#D9ECD9] transition-colors"
                        >
                          <Eye size={12} /> Ver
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

      {/* ── Detalle modal ── */}
      {selectedPedido && (
        <DetalleModal
          pedido={selectedPedido}
          basePath={basePath}
          onClose={() => setSelectedPedido(null)}
          onEditEnvio={() => {
            const ped = selectedPedido;
            setSelectedPedido(null);
            openEnvioModal(ped);
          }}
        />
      )}

      {/* ── Modal Envío (guía + foto) ── */}
      <Modal
        open={!!pendingEnvio}
        onClose={() => { if (!updatingId) setPendingEnvio(null); }}
        title={pendingEnvio?.estado === 'enviado' ? `Actualizar guía · ${pendingEnvio ? notaLabel(pendingEnvio) : ''}` : `Marcar enviado · ${pendingEnvio ? notaLabel(pendingEnvio) : ''}`}
        subtitle="El distribuidor verá la guía y el comprobante en Mis Pedidos."
        size="md"
        labelledById="envio-pedido-title"
      >
        {pendingEnvio && (
          <div className="px-6 py-5 space-y-4">
            <div className="bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl p-3 text-xs flex justify-between items-center">
              <div>
                <p className="font-bold text-[#111111]">{pendingEnvio.distribuidor_nombre}</p>
                <p className="text-[#6B7280] font-mono">{pendingEnvio.distribuidor_codigo}</p>
              </div>
              <span className="font-heading font-extrabold text-base text-[#1A4E26]">
                ${Number(pendingEnvio.total).toFixed(2)}
              </span>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-1.5">
                N° de guía / tracking
              </label>
              <input
                type="text"
                value={envioNumero}
                onChange={(e) => setEnvioNumero(e.target.value)}
                placeholder="Ej: SERV-00123456"
                className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm font-mono text-[#111111] focus:outline-none focus:border-[#1A4E26]"
              />
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-1.5">
                Foto o PDF de la guía de envío (opcional)
              </label>
              {envioVoucherPreview ? (
                <div className="relative rounded-xl border border-[#C8D8CB] overflow-hidden bg-[#FAFBFA]">
                  <img src={envioVoucherPreview} alt="Guía" className="w-full max-h-52 object-contain" />
                  <button
                    type="button"
                    onClick={() => { setEnvioVoucherFile(null); setEnvioVoucherPreview(null); }}
                    className="absolute top-2 right-2 bg-white border border-[#C8D8CB] rounded-lg px-2.5 py-1 text-xs font-bold text-red-600"
                  >
                    Quitar
                  </button>
                </div>
              ) : (
                <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-[#C8D8CB] hover:border-[#1A4E26] rounded-xl p-6 cursor-pointer bg-[#FAFBFA] transition-colors">
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="sr-only"
                    onChange={(e) => { const f = e.target.files?.[0]; if (f) onEnvioVoucherFile(f); }}
                  />
                  <Upload size={22} className="text-[#6B7280]" />
                  <span className="text-xs text-[#6B7280] font-medium">
                    Subir foto/PDF de la guía (máx. 5 MB)
                  </span>
                </label>
              )}
            </div>

            {(pendingEnvio.estado === 'entregado' || pendingEnvio.estado === 'cancelado') && (
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-amber-700 mb-1.5">
                  Motivo del cambio (obligatorio) *
                </label>
                <textarea
                  rows={2}
                  value={envioMotivo}
                  onChange={(e) => setEnvioMotivo(e.target.value)}
                  placeholder="Explica por qué modificas este pedido ya cerrado/cancelado…"
                  className="w-full bg-white border border-amber-300 rounded-xl px-3.5 py-2 text-sm text-[#111111] focus:outline-none focus:border-amber-500 resize-none"
                />
              </div>
            )}

            {envioError && (
              <div className="bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5 text-red-600 text-xs flex items-start gap-2">
                <AlertCircle size={14} className="shrink-0 mt-0.5" /> {envioError}
              </div>
            )}

            <div className="flex gap-3 pt-1">
              <button
                type="button"
                disabled={!!updatingId}
                onClick={() => setPendingEnvio(null)}
                className="flex-1 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:bg-[#F4F7F5]"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={!!updatingId}
                onClick={() => void confirmEnvioSubmit()}
                className="flex-[1.5] py-3 rounded-xl bg-purple-600 text-white text-sm font-bold hover:bg-purple-700 disabled:opacity-60 inline-flex items-center justify-center gap-2"
              >
                <Truck size={15} /> {updatingId ? 'Guardando…' : 'Confirmar envío'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* ── Modal cambio de estado sensible (Admin) ── */}
      <Modal
        open={!!pendingStateChange}
        onClose={() => { if (!updatingId) setPendingStateChange(null); }}
        title={pendingStateChange?.title ?? ''}
        subtitle={pendingStateChange?.subtitle ?? ''}
        size="md"
        labelledById="state-change-pedido-title"
      >
        {pendingStateChange && (
          <div className="px-6 py-5 space-y-4">
            <div
              className={`rounded-xl p-4 border flex items-start gap-3 text-xs leading-relaxed ${
                pendingStateChange.tone === 'danger'
                  ? 'bg-red-50 border-red-200 text-red-900'
                  : pendingStateChange.tone === 'warn'
                    ? 'bg-amber-50 border-amber-200 text-amber-900'
                    : 'bg-[#EBF4ED] border-[#1A4E26]/25 text-[#1A4E26]'
              }`}
            >
              {pendingStateChange.tone === 'danger' ? (
                <ShieldAlert size={18} className="text-red-600 shrink-0 mt-0.5" />
              ) : pendingStateChange.tone === 'warn' ? (
                <RotateCcw size={18} className="text-amber-600 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 size={18} className="text-[#1A4E26] shrink-0 mt-0.5" />
              )}
              <p>{pendingStateChange.warning}</p>
            </div>

            <div>
              <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-1.5">
                Motivo del cambio {pendingStateChange.requireMotivo ? '(obligatorio) *' : '(opcional)'}
              </label>
              <textarea
                rows={3}
                value={stateMotivo}
                onChange={(e) => setStateMotivo(e.target.value)}
                placeholder="Ej: Voucher rechazado por banco / Corrección de entrega / Reapertura solicitada…"
                className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#1A4E26] resize-none"
              />
            </div>

            <div className="flex gap-3">
              <button
                type="button"
                disabled={!!updatingId}
                onClick={() => setPendingStateChange(null)}
                className="flex-1 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:bg-[#F4F7F5]"
              >
                Volver
              </button>
              <button
                type="button"
                disabled={
                  !!updatingId ||
                  (pendingStateChange.requireMotivo && stateMotivo.trim().length < 4)
                }
                onClick={() =>
                  void executeEstadoChange(
                    pendingStateChange.pedido.id,
                    pendingStateChange.targetEstado,
                    stateMotivo,
                  )
                }
                className={`flex-[1.5] py-3 rounded-xl text-white text-sm font-bold disabled:opacity-50 ${
                  pendingStateChange.tone === 'danger'
                    ? 'bg-red-600 hover:bg-red-700'
                    : pendingStateChange.tone === 'warn'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-[#1A4E26] hover:bg-[#163F1E]'
                }`}
              >
                {updatingId ? 'Aplicando…' : `Confirmar → ${ESTADO_LABELS[pendingStateChange.targetEstado]}`}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
