import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import {
  X, Sparkles, Layers, CheckCircle2, Clock, AlertCircle, Lock,
  ArrowUp, ArrowDown, Calendar, Hash, ShoppingBag, Calculator,
  GitBranch, ExternalLink, ShieldCheck, History, Receipt, Landmark,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useAuth } from '../lib/auth';
import type { ComisionDetalleResponse } from '../lib/types';
import {
  comisionBadgeClass, comisionLabel,
  tipoComisionBadgeClass, tipoComisionLabel,
  pedidoBadgeClass, pedidoLabel,
} from '../lib/badges';
import { formatEcDateTime, formatEcMonthLabel } from '../lib/ecuadorTime';
import { signVoucherPath, isPdfVoucherPath } from '../lib/vouchers';

interface ComisionDetalleModalProps {
  comisionId: string;
  onClose: () => void;
}

export default function ComisionDetalleModal({ comisionId, onClose }: ComisionDetalleModalProps) {
  const { isAdmin, isOperaciones } = useAuth();
  const isStaff = isAdmin || isOperaciones;

  const [data, setData] = useState<ComisionDetalleResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [comVoucherSigned, setComVoucherSigned] = useState<string | null>(null);
  const [pedVoucherSigned, setPedVoucherSigned] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    setComVoucherSigned(null);
    setPedVoucherSigned(null);

    async function load() {
      try {
        const { data: rpcData, error: rpcErr } = await supabase.rpc('get_comision_detalle', {
          p_comision_id: comisionId,
        });
        if (rpcErr) throw rpcErr;
        if (!rpcData) throw new Error('No se encontró el detalle de la comisión.');
        const parsed = rpcData as ComisionDetalleResponse;
        if (cancelled) return;
        setData(parsed);

        if (parsed.comision.voucher_url) {
          signVoucherPath(parsed.comision.voucher_url, 'comisiones-vouchers', isStaff)
            .then((u) => { if (!cancelled) setComVoucherSigned(u); })
            .catch(() => {});
        }
        if (isStaff && parsed.pedido?.voucher_url) {
          signVoucherPath(parsed.pedido.voucher_url, 'pedidos-vouchers', true)
            .then((u) => { if (!cancelled) setPedVoucherSigned(u); })
            .catch(() => {});
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'No pudimos cargar el detalle de la comisión.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => { cancelled = true; };
  }, [comisionId, isStaff]);

  const com = data?.comision;
  const ped = data?.pedido;
  const calc = data?.calculo;
  const act = data?.activacion;

  const pedidoNotaNum = ped
    ? ped.numero_pedido
      ? `NV-${String(ped.numero_pedido).padStart(6, '0')}`
      : `#${ped.id.slice(0, 8).toUpperCase()}`
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-3 sm:px-4 bg-black/55 backdrop-blur-sm overflow-y-auto py-6"
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.96, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.22 }}
        onClick={(e) => e.stopPropagation()}
        className="bg-white border border-[#C8D8CB] rounded-3xl w-full max-w-3xl shadow-2xl my-auto max-h-[92vh] flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-5 border-b border-[#C8D8CB] bg-white flex items-start justify-between gap-4 shrink-0">
          <div>
            <p className="text-[10px] uppercase tracking-widest text-[#1A4E26] font-bold mb-1 flex items-center gap-1.5">
              <Sparkles size={11} /> Trazabilidad y Procedencia de Comisión
            </p>
            {com ? (
              <>
                <div className="flex items-baseline gap-3 flex-wrap">
                  <h3 className="font-heading font-extrabold text-3xl text-[#111111]">
                    ${Number(com.monto).toFixed(2)}
                  </h3>
                  {calc?.porcentaje !== null && calc?.porcentaje !== undefined && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-[#D4AF37]/15 text-[#92680A] border border-[#D4AF37]/40">
                      <Layers size={11} /> {calc.porcentaje}%
                      {com.tipo === 'nivel' && com.nivel_red !== null && ` · Nivel ${com.nivel_red}`}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 mt-2 flex-wrap">
                  <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold ${tipoComisionBadgeClass(com.tipo)}`}>
                    {tipoComisionLabel(com.tipo)}
                  </span>
                  <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${comisionBadgeClass(com.estado)}`}>
                    {com.estado === 'pagado' && <CheckCircle2 size={11} />}
                    {com.estado === 'pendiente' && <Clock size={11} />}
                    {com.estado === 'cancelado' && <AlertCircle size={11} />}
                    {com.estado === 'retenida' && <Lock size={11} />}
                    {comisionLabel(com.estado)}
                  </span>
                  {pedidoNotaNum && (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-bold bg-[#F4F7F5] text-[#111111] border border-[#C8D8CB]">
                      <Receipt size={10} /> {pedidoNotaNum}
                    </span>
                  )}
                </div>
              </>
            ) : (
              <h3 className="font-heading font-bold text-xl text-[#111111]">Cargando detalle…</h3>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-[#9CA3AF] hover:text-[#111111] transition-colors p-1.5 rounded-xl hover:bg-[#F4F7F5]"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {loading ? (
            <div className="flex flex-col items-center justify-center py-14 gap-3">
              <div className="w-8 h-8 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin" />
              <p className="text-xs text-[#6B7280]">Consultando compra origen, conversión y estado mensual…</p>
            </div>
          ) : error || !data || !com ? (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-5 flex items-start gap-3 text-red-700 text-sm">
              <AlertCircle size={18} className="shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">No se pudo cargar el detalle</p>
                <p className="text-xs mt-1">{error || 'Intenta nuevamente.'}</p>
              </div>
            </div>
          ) : (
            <>
              {/* 1) CÁLCULO Y FÓRMULA DE CONVERSIÓN */}
              <div className="rounded-2xl border-2 border-[#D4AF37]/40 bg-gradient-to-br from-[#FFFDF2] via-white to-[#F4FAF5] p-4 sm:p-5">
                <p className="text-[10px] uppercase tracking-widest text-[#92680A] font-extrabold mb-3 flex items-center gap-1.5">
                  <Calculator size={12} /> Conversión y Cálculo Exacto
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-3">
                  <div className="bg-white border border-[#C8D8CB]/80 rounded-xl p-2.5">
                    <p className="text-[9px] uppercase tracking-wider text-[#9CA3AF] font-bold">Tipo de operación</p>
                    <p className="text-xs font-bold text-[#111111] mt-0.5">{calc?.tipo_compra ?? '—'}</p>
                  </div>
                  <div className="bg-white border border-[#C8D8CB]/80 rounded-xl p-2.5">
                    <p className="text-[9px] uppercase tracking-wider text-[#9CA3AF] font-bold">Monto comprado</p>
                    <p className="text-sm font-extrabold text-[#111111] mt-0.5">
                      {calc?.base_total !== null && calc?.base_total !== undefined
                        ? `$${Number(calc.base_total).toFixed(2)}`
                        : '—'}
                    </p>
                  </div>
                  <div className="bg-white border border-[#C8D8CB]/80 rounded-xl p-2.5">
                    <p className="text-[9px] uppercase tracking-wider text-[#9CA3AF] font-bold">Puntos base</p>
                    <p className="text-sm font-extrabold text-[#D4AF37] mt-0.5">
                      {calc?.base_puntos !== null && calc?.base_puntos !== undefined
                        ? `${calc.base_puntos} pts`
                        : '—'}
                    </p>
                  </div>
                  <div className="bg-[#EBF4ED] border border-[#1A4E26]/30 rounded-xl p-2.5">
                    <p className="text-[9px] uppercase tracking-wider text-[#1A4E26] font-bold">Comisión resultante</p>
                    <p className="text-sm font-extrabold text-[#1A4E26] mt-0.5">
                      ${Number(com.monto).toFixed(2)}
                      {calc?.porcentaje !== null && calc?.porcentaje !== undefined && (
                        <span className="text-[10px] font-semibold ml-1">({calc.porcentaje}%)</span>
                      )}
                    </p>
                  </div>
                </div>

                <div className="bg-[#0F2E18] text-white rounded-xl px-4 py-3 font-mono text-xs sm:text-sm flex items-center justify-between gap-3 flex-wrap">
                  <span className="text-[#E8C94A] font-bold">{calc?.formula}</span>
                  <span className="text-[10px] text-white/60 uppercase tracking-wider">Regla oficial SUMAK</span>
                </div>
              </div>

              {/* 2) ORIGEN Y BENEFICIARIO */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-blue-50/70 border border-blue-200 rounded-2xl p-4">
                  <p className="text-[10px] uppercase tracking-widest text-blue-700 font-bold mb-2 flex items-center gap-1.5">
                    <ArrowUp size={11} /> Origen (quien realizó la compra / afiliación)
                  </p>
                  {data.origen ? (
                    <>
                      <p className="text-[#111111] text-sm font-bold leading-tight">
                        {data.origen.nombre_completo || data.origen.username || '—'}
                      </p>
                      <div className="flex items-center gap-2 mt-1 flex-wrap">
                        <span className="text-blue-700 text-xs font-mono font-semibold">
                          {data.origen.codigo_distribuidor ?? 'Sin código'}
                        </span>
                        {data.origen.paquete && (
                          <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-white text-blue-700 border border-blue-200">
                            Pack {data.origen.paquete}
                          </span>
                        )}
                      </div>
                      {isStaff && (
                        <p className="text-[#6B7280] text-[11px] mt-1.5 truncate">
                          {data.origen.email}
                          {data.origen.cedula ? ` · CI ${data.origen.cedula}` : ''}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-[#6B7280] italic">Sin registro de origen</p>
                  )}
                </div>

                <div className="bg-[#EBF4ED]/75 border border-[#1A4E26]/25 rounded-2xl p-4">
                  <p className="text-[10px] uppercase tracking-widest text-[#1A4E26] font-bold mb-2 flex items-center gap-1.5">
                    <ArrowDown size={11} /> Beneficiario (quien recibe la comisión)
                  </p>
                  {data.beneficiario ? (
                    <>
                      <p className="text-[#111111] text-sm font-bold leading-tight">
                        {data.beneficiario.nombre_completo || data.beneficiario.username || '—'}
                      </p>
                      <div className="flex items-center gap-2 mt-1 flex-wrap">
                        <span className="text-[#1A4E26] text-xs font-mono font-semibold">
                          {data.beneficiario.codigo_distribuidor ?? 'Sin código'}
                        </span>
                        {data.beneficiario.rol === 'admin' && (
                          <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-[#D4AF37]/20 text-[#92680A]">
                            Admin
                          </span>
                        )}
                      </div>
                      {isStaff && (
                        <p className="text-[#6B7280] text-[11px] mt-1.5 truncate">
                          {data.beneficiario.email}
                          {data.beneficiario.cedula ? ` · CI ${data.beneficiario.cedula}` : ''}
                        </p>
                      )}
                    </>
                  ) : (
                    <p className="text-xs text-[#6B7280] italic">—</p>
                  )}
                </div>
              </div>

              {/* 3) PEDIDO ORIGEN CON ÍTEMS */}
              {ped && (
                <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
                  <div className="px-4 py-3 bg-[#F4F7F5] border-b border-[#C8D8CB] flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 flex-wrap">
                      <ShoppingBag size={14} className="text-[#1A4E26]" />
                      <p className="text-xs font-bold text-[#111111]">
                        Pedido Origen {pedidoNotaNum}
                        {data.origen && (
                          <span className="font-normal text-[#6B7280]">
                            {' '}· Comprado por <strong className="text-[#111111]">{data.origen.nombre_completo || data.origen.username}</strong>
                          </span>
                        )}
                      </p>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${pedidoBadgeClass(ped.estado)}`}>
                        {pedidoLabel(ped.estado)}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                        ped.es_pedido_inicial
                          ? 'bg-[#D4AF37]/15 text-[#92680A]'
                          : 'bg-emerald-50 text-[#1A4E26]'
                      }`}>
                        {ped.es_pedido_inicial ? 'Inscripción inicial' : 'Recompra en tienda'}
                      </span>
                    </div>
                    <span className="text-[11px] text-[#6B7280] flex items-center gap-1">
                      <Calendar size={11} /> {formatEcDateTime(ped.created_at)} (EC)
                    </span>
                  </div>

                  <div className="p-4 space-y-3">
                    {ped.items && ped.items.length > 0 ? (
                      <div className="divide-y divide-[#F0F4F1] border border-[#E5ECE7] rounded-xl overflow-hidden">
                        {ped.items.map((item) => (
                          <div key={item.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs bg-white">
                            <div className="min-w-0 flex-1">
                              <p className="font-semibold text-[#111111] leading-snug">{item.producto_nombre}</p>
                              <p className="text-[#9CA3AF] text-[10px] font-mono mt-0.5">
                                #{item.producto_codigo} · {item.cantidad} × ${Number(item.precio_unitario).toFixed(2)}
                              </p>
                            </div>
                            <p className="font-bold text-[#111111] whitespace-nowrap">
                              ${Number(item.subtotal).toFixed(2)}
                            </p>
                          </div>
                        ))}
                        <div className="px-3.5 py-2.5 bg-[#FAFBFA] flex items-center justify-between text-xs font-bold">
                          <span className="text-[#6B7280]">Total del pedido ({ped.puntos_generados} pts)</span>
                          <span className="text-[#1A4E26] text-sm">${Number(ped.total).toFixed(2)}</span>
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-[#6B7280] italic">Este pedido no tiene ítems detallados.</p>
                    )}

                    {/* Datos de pago del pedido origen (solo staff) */}
                    {isStaff && (ped.banco_destino || ped.voucher_numero || ped.voucher_url) && (
                      <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                        {ped.banco_destino && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F4F7F5] border border-[#C8D8CB] text-[#111111]">
                            <Landmark size={11} className="text-[#1A4E26]" /> {ped.banco_destino}
                          </span>
                        )}
                        {ped.voucher_numero && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#F4F7F5] border border-[#C8D8CB] font-mono text-[#111111]">
                            Ref: {ped.voucher_numero}
                          </span>
                        )}
                        {pedVoucherSigned && (
                          <a
                            href={pedVoucherSigned}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EBF4ED] border border-[#1A4E26]/30 text-[#1A4E26] font-bold hover:bg-[#D9ECD9]"
                          >
                            Ver voucher del pedido <ExternalLink size={11} />
                          </a>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* 4) RUTA EN LA RED BINARIA */}
              {data.ruta_red && data.ruta_red.length > 0 && (
                <div className="bg-[#FAFBFA] border border-[#C8D8CB] rounded-2xl p-4">
                  <p className="text-[10px] uppercase tracking-widest text-[#6B7280] font-bold mb-3 flex items-center gap-1.5">
                    <GitBranch size={12} className="text-[#1A4E26]" /> Ruta de Ascenso en la Red Binaria
                  </p>
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    {data.ruta_red.map((step, idx) => {
                      const isOrigin = step.paso === 0;
                      const isTarget = step.profile_id === data.beneficiario?.id;
                      return (
                        <div key={`${step.profile_id}-${step.paso}`} className="flex items-center gap-2">
                          <div
                            className={`px-3 py-1.5 rounded-xl border ${
                              isTarget
                                ? 'bg-[#1A4E26] text-white border-[#1A4E26] font-bold'
                                : isOrigin
                                  ? 'bg-blue-50 text-blue-800 border-blue-200 font-semibold'
                                  : 'bg-white text-[#374151] border-[#C8D8CB]'
                            }`}
                          >
                            <span className="text-[9px] uppercase tracking-wider opacity-75 block">
                              {isOrigin ? 'Comprador' : `Nivel ${step.paso}${isTarget ? ' · Beneficiario' : ''}`}
                            </span>
                            <span>{step.nombre}</span>
                            {step.codigo && <span className="ml-1 font-mono text-[10px] opacity-80">({step.codigo})</span>}
                          </div>
                          {idx < data.ruta_red.length - 1 && (
                            <span className="text-[#9CA3AF] font-bold">→</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 5) ESTADO DE ACTIVACIÓN EN EL MES DE LA COMISIÓN (ECUADOR UTC-5) */}
              {act && (
                <div
                  className={`rounded-2xl p-4 border ${
                    act.activo_en_mes || act.es_admin
                      ? 'bg-[#EBF4ED]/70 border-[#1A4E26]/30'
                      : act.es_mes_cerrado
                        ? 'bg-slate-50 border-slate-300'
                        : 'bg-amber-50 border-amber-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="flex items-start gap-2.5">
                      <ShieldCheck
                        size={16}
                        className={`shrink-0 mt-0.5 ${
                          act.activo_en_mes || act.es_admin
                            ? 'text-[#1A4E26]'
                            : act.es_mes_cerrado
                              ? 'text-slate-600'
                              : 'text-amber-600'
                        }`}
                      />
                      <div>
                        <p className="text-xs font-bold text-[#111111]">
                          Activación del beneficiario ({data.beneficiario?.nombre_completo || data.beneficiario?.username || '—'}) · {formatEcMonthLabel(act.mes_ec)} (Hora Ecuador)
                        </p>
                        {act.es_admin ? (
                          <p className="text-xs text-[#1A4E26] mt-0.5">
                            Cuenta de Administrador: siempre habilitada (no requiere recompra mínima mensual).
                          </p>
                        ) : act.activo_en_mes ? (
                          <p className="text-xs text-[#1A4E26] mt-0.5">
                            Beneficiario <strong>activo en {formatEcMonthLabel(act.mes_ec)}</strong>
                            {act.pedido_activador && (
                              <>
                                {' '}mediante pedido{' '}
                                <span className="font-mono font-bold">
                                  {act.pedido_activador.numero_pedido
                                    ? `NV-${String(act.pedido_activador.numero_pedido).padStart(6, '0')}`
                                    : `#${act.pedido_activador.id.slice(0, 8).toUpperCase()}`}
                                </span>{' '}
                                de <strong>${Number(act.pedido_activador.total).toFixed(2)}</strong> el{' '}
                                {formatEcDateTime(act.pedido_activador.created_at)} (EC).
                              </>
                            )}
                          </p>
                        ) : act.es_mes_cerrado ? (
                          <p className="text-xs text-slate-700 mt-0.5">
                            <strong>Mes cerrado sin activación:</strong> el beneficiario no registró un pedido calificado de al menos $100.00 durante {formatEcMonthLabel(act.mes_ec)} (hasta las 23:59 hora Ecuador del último día). Compra máxima ese mes: ${Number(act.max_pedido_mes ?? 0).toFixed(2)}.
                          </p>
                        ) : (
                          <p className="text-xs text-amber-800 mt-0.5">
                            <strong>Pendiente de activación en el mes actual:</strong> pedido máximo este mes ${Number(act.max_pedido_mes ?? 0).toFixed(2)} (le faltan <strong>${Number(act.faltante_para_100 ?? 100).toFixed(2)}</strong> en un solo pedido de $100+ antes del cierre del mes Ecuador para liberar automáticamente esta comisión).
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* 6) COMPROBANTE DE PAGO DE LA COMISIÓN */}
              {com.estado === 'pagado' && (
                <div className="bg-[#EBF4ED] border border-[#1A4E26]/25 rounded-2xl p-4">
                  <p className="text-[10px] uppercase tracking-widest text-[#1A4E26] font-bold mb-3 flex items-center gap-1.5">
                    <CheckCircle2 size={12} /> Pago de Comisión Registrado
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
                    <div className="bg-white rounded-xl border border-[#1A4E26]/20 px-3 py-2">
                      <p className="text-[9px] uppercase tracking-widest text-[#1A4E26] font-bold">Fecha pago (EC)</p>
                      <p className="text-[#111111] font-semibold mt-0.5">{formatEcDateTime(com.pagado_at)}</p>
                    </div>
                    <div className="bg-white rounded-xl border border-[#1A4E26]/20 px-3 py-2">
                      <p className="text-[9px] uppercase tracking-widest text-[#1A4E26] font-bold">N° transferencia</p>
                      <p className="text-[#111111] font-mono font-semibold mt-0.5">{com.voucher_numero || '—'}</p>
                    </div>
                    <div className="bg-white rounded-xl border border-[#1A4E26]/20 px-3 py-2">
                      <p className="text-[9px] uppercase tracking-widest text-[#1A4E26] font-bold">Registrado por</p>
                      <p className="text-[#111111] font-semibold mt-0.5 truncate">{com.pagado_por_nombre || 'Staff SUMAK'}</p>
                    </div>
                  </div>
                  {com.voucher_url && (
                    <div className="mt-3">
                      {comVoucherSigned ? (
                        isPdfVoucherPath(com.voucher_url) ? (
                          <a
                            href={comVoucherSigned}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-white border border-[#1A4E26]/30 text-[#1A4E26] text-xs font-bold hover:bg-[#FAFBFA]"
                          >
                            Ver comprobante PDF <ExternalLink size={12} />
                          </a>
                        ) : (
                          <a href={comVoucherSigned} target="_blank" rel="noopener noreferrer" className="block group">
                            <div className="relative bg-white border border-[#1A4E26]/20 rounded-xl overflow-hidden">
                              <img src={comVoucherSigned} alt="Voucher de pago" className="w-full max-h-56 object-contain" />
                              <span className="absolute bottom-2 right-2 bg-white/95 border border-[#C8D8CB] rounded-lg px-2.5 py-1 text-[10px] font-bold text-[#1A4E26] inline-flex items-center gap-1">
                                Abrir <ExternalLink size={10} />
                              </span>
                            </div>
                          </a>
                        )
                      ) : (
                        <p className="text-xs text-[#6B7280] italic">Cargando comprobante de pago…</p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* 7) DESCRIPCIÓN Y FECHAS */}
              {com.descripcion && (
                <div className="bg-[#F4F7F5] rounded-2xl p-4">
                  <p className="text-[10px] uppercase tracking-widest text-[#6B7280] font-bold mb-1">Descripción en sistema</p>
                  <p className="text-[#111111] text-xs sm:text-sm leading-relaxed">{com.descripcion}</p>
                </div>
              )}

              {/* 8) HISTORIAL DE CAMBIOS (SOLO STAFF) */}
              {isStaff && data.historial_cambios && data.historial_cambios.length > 0 && (
                <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4">
                  <p className="text-[10px] uppercase tracking-widest text-[#6B7280] font-bold mb-3 flex items-center gap-1.5">
                    <History size={12} /> Historial de Cambios de Estado (Auditoría)
                  </p>
                  <div className="space-y-2">
                    {data.historial_cambios.map((h) => (
                      <div key={h.id} className="bg-[#FAFBFA] border border-[#E5ECE7] rounded-xl px-3.5 py-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-bold text-[#111111]">
                            {h.actor_nombre || 'Sistema'}{' '}
                            {h.actor_rol && (
                              <span className="text-[10px] font-semibold uppercase text-[#1A4E26] bg-[#EBF4ED] px-1.5 py-0.5 rounded ml-1">
                                {h.actor_rol}
                              </span>
                            )}
                          </span>
                          <span className="text-[10px] text-[#9CA3AF]">{formatEcDateTime(h.created_at)}</span>
                        </div>
                        {h.antes && h.despues && (
                          <p className="text-[11px] text-[#6B7280] mt-1 font-mono">
                            {String((h.antes as Record<string, unknown>).estado ?? '—')} →{' '}
                            <strong className="text-[#111111]">{String((h.despues as Record<string, unknown>).estado ?? '—')}</strong>
                          </p>
                        )}
                        {h.motivo && <p className="text-[11px] text-[#374151] mt-1">Motivo: {h.motivo}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* IDs técnicos */}
              <div className="bg-[#FAFBFA] border border-[#E5ECE7] rounded-xl px-3.5 py-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-[#9CA3AF] font-mono">
                <span className="inline-flex items-center gap-1"><Hash size={10} /> Comisión: {com.id}</span>
                <span>Generada: {formatEcDateTime(com.created_at)} (EC)</span>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-between items-center px-6 py-4 bg-gradient-to-r from-[#0F2E18] to-[#1A4E26] shrink-0">
          <div>
            <p className="text-[#D4AF37] text-[9px] uppercase tracking-widest font-bold">Total Comisión</p>
            <p className="text-white/75 text-xs">{calc?.tipo_compra ?? '—'}</p>
          </div>
          <span className="font-heading font-extrabold text-2xl text-[#D4AF37]">
            ${com ? Number(com.monto).toFixed(2) : '0.00'}
          </span>
        </div>
      </motion.div>
    </div>
  );
}
