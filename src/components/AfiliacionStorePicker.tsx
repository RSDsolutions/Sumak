import { useMemo, useState } from 'react';
import {
  Search, X, SlidersHorizontal, Plus, Minus, Star, Award, Crown,
  Package, CheckCircle2, Sparkles, Leaf, ShoppingBag, ArrowLeft,
  Trash2, Gift, AlertCircle, Check, Layers,
} from 'lucide-react';
import {
  affiliatePackages,
  categoryFilters,
  getPrecioDistribuidor,
  planConfig,
  type AffiliatePackage,
} from '../data';
import { useProducts, type ProductoExtended } from '../lib/productos';
import type { PackSelection } from '../lib/cart';
import type { PaqueteKey } from '../lib/types';
import PackBuilder from './PackBuilder';
import StockBadge from './StockBadge';

export interface ArmedPackState {
  paquete: PaqueteKey;
  selections: PackSelection[];
  totalCupoUsado: number;
}

export interface StoreCartItem {
  codigo: string;
  nombre: string;
  precio: number;
  pvp: number;
  cantidad: number;
  imagen?: string;
}

export interface StorePurchaseValue {
  armedPack: ArmedPackState | null;
  individualItems: StoreCartItem[];
}

export interface ComputedStoreTotals {
  isValid: boolean;
  validationMessage: string | null;
  effectivePaquete: PaqueteKey | null;
  initialTotal: number;
  initialPuntos: number;
  extraTotal: number;
  extraPuntos: number;
  grandTotal: number;
  grandPuntos: number;
  bonoAfiliacion40: number;
}

const MIN_AFILIACION_USD = planConfig.paquetes.basico.precio; // $125

export function computeStorePurchaseTotals(value: StorePurchaseValue): ComputedStoreTotals {
  const individualSubtotal = Math.round(
    value.individualItems.reduce((sum, i) => sum + i.precio * i.cantidad, 0) * 100,
  ) / 100;

  if (value.armedPack) {
    const pkg = affiliatePackages.find((p) => p.paqueteKey === value.armedPack!.paquete);
    const initialTotal = pkg ? pkg.precio : 125;
    const initialPuntos = Math.round(initialTotal);
    const extraTotal = individualSubtotal;
    const extraPuntos = Math.round(extraTotal);
    const grandTotal = Math.round((initialTotal + extraTotal) * 100) / 100;
    const grandPuntos = initialPuntos + extraPuntos;
    return {
      isValid: value.armedPack.selections.length > 0,
      validationMessage:
        value.armedPack.selections.length > 0
          ? null
          : 'Elige los productos incluidos en tu paquete antes de continuar.',
      effectivePaquete: value.armedPack.paquete,
      initialTotal,
      initialPuntos,
      extraTotal,
      extraPuntos,
      grandTotal,
      grandPuntos,
      bonoAfiliacion40: Math.round(initialTotal * planConfig.porcentajeReferido * 100) / 100,
    };
  }

  if (individualSubtotal < MIN_AFILIACION_USD) {
    const missing = Math.round((MIN_AFILIACION_USD - individualSubtotal) * 100) / 100;
    return {
      isValid: false,
      validationMessage:
        individualSubtotal === 0
          ? 'Elige y arma un Paquete de Afiliación arriba, o agrega productos individuales desde $125.00.'
          : `Te faltan $${missing.toFixed(2)} para alcanzar el mínimo de afiliación ($${MIN_AFILIACION_USD.toFixed(2)}).`,
      effectivePaquete: null,
      initialTotal: individualSubtotal,
      initialPuntos: Math.round(individualSubtotal),
      extraTotal: 0,
      extraPuntos: 0,
      grandTotal: individualSubtotal,
      grandPuntos: Math.round(individualSubtotal),
      bonoAfiliacion40: 0,
    };
  }

  const effectivePaquete: PaqueteKey =
    individualSubtotal >= planConfig.paquetes.lider.precio
      ? 'lider'
      : individualSubtotal >= planConfig.paquetes.emprendedor.precio
      ? 'emprendedor'
      : 'basico';

  return {
    isValid: true,
    validationMessage: null,
    effectivePaquete,
    initialTotal: individualSubtotal,
    initialPuntos: Math.round(individualSubtotal),
    extraTotal: 0,
    extraPuntos: 0,
    grandTotal: individualSubtotal,
    grandPuntos: Math.round(individualSubtotal),
    bonoAfiliacion40: Math.round(individualSubtotal * planConfig.porcentajeReferido * 100) / 100,
  };
}

type SortKey = 'destacado' | 'precio-asc' | 'precio-desc' | 'nombre';

interface AfiliacionStorePickerProps {
  value: StorePurchaseValue;
  onChange: (next: StorePurchaseValue) => void;
}

export default function AfiliacionStorePicker({ value, onChange }: AfiliacionStorePickerProps) {
  const { products } = useProducts();

  // Si el usuario está armando un pack ahora mismo
  const [buildingPack, setBuildingPack] = useState<AffiliatePackage | null>(null);
  const [draftSelections, setDraftSelections] = useState<PackSelection[]>([]);
  const [draftTotal, setDraftTotal] = useState(0);
  const [draftComplete, setDraftComplete] = useState(false);

  // Filtros del catálogo individual
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState('todos');
  const [sortBy, setSortBy] = useState<SortKey>('destacado');
  const [showCatalogWhenArmed, setShowCatalogWhenArmed] = useState(false);

  const totals = useMemo(() => computeStorePurchaseTotals(value), [value]);

  const filteredProducts = useMemo(() => {
    let list = products.filter((p) => !p.proximamente);
    if (activeCategory !== 'todos') {
      list = list.filter((p) => p.categoriaKey === activeCategory);
    }
    if (search.trim()) {
      const q = search.toLowerCase().trim();
      list = list.filter(
        (p) =>
          p.nombre.toLowerCase().includes(q) ||
          p.descripcion.toLowerCase().includes(q) ||
          p.categoria.toLowerCase().includes(q) ||
          p.codigo.toLowerCase().includes(q),
      );
    }
    const sorted = [...list];
    switch (sortBy) {
      case 'precio-asc':
        sorted.sort((a, b) => getPrecioDistribuidor(a) - getPrecioDistribuidor(b));
        break;
      case 'precio-desc':
        sorted.sort((a, b) => getPrecioDistribuidor(b) - getPrecioDistribuidor(a));
        break;
      case 'nombre':
        sorted.sort((a, b) => a.nombre.localeCompare(b.nombre));
        break;
      default:
        sorted.sort((a, b) => {
          const ra = (a.bestseller ? 3 : 0) + (a.destacado ? 2 : 0) + (a.nuevo ? 1 : 0);
          const rb = (b.bestseller ? 3 : 0) + (b.destacado ? 2 : 0) + (b.nuevo ? 1 : 0);
          return rb - ra;
        });
    }
    return sorted;
  }, [products, activeCategory, search, sortBy]);

  function openPackBuilder(pack: AffiliatePackage) {
    const existing =
      value.armedPack?.paquete === pack.paqueteKey ? value.armedPack.selections : [];
    const existingTotal =
      value.armedPack?.paquete === pack.paqueteKey ? value.armedPack.totalCupoUsado : 0;
    setBuildingPack(pack);
    setDraftSelections(existing);
    setDraftTotal(existingTotal);
    setDraftComplete(existing.length > 0 && existingTotal >= pack.precio - 3.01);
  }

  function confirmArmedPack() {
    if (!buildingPack || !draftComplete || draftSelections.length === 0) return;
    onChange({
      ...value,
      armedPack: {
        paquete: buildingPack.paqueteKey,
        selections: draftSelections,
        totalCupoUsado: draftTotal,
      },
    });
    setBuildingPack(null);
  }

  function removeArmedPack() {
    onChange({
      ...value,
      armedPack: null,
    });
  }

  function qtyOf(codigo: string): number {
    return value.individualItems.find((i) => i.codigo === codigo)?.cantidad ?? 0;
  }

  function setItemQty(p: ProductoExtended, newQty: number) {
    const precio = getPrecioDistribuidor(p);
    if (newQty <= 0) {
      onChange({
        ...value,
        individualItems: value.individualItems.filter((i) => i.codigo !== p.codigo),
      });
      return;
    }
    const exists = value.individualItems.some((i) => i.codigo === p.codigo);
    const nextItems = exists
      ? value.individualItems.map((i) =>
          i.codigo === p.codigo ? { ...i, cantidad: newQty, precio } : i,
        )
      : [
          ...value.individualItems,
          {
            codigo: p.codigo,
            nombre: p.nombre,
            precio,
            pvp: p.pvp,
            cantidad: newQty,
            imagen: p.imagen,
          },
        ];
    onChange({ ...value, individualItems: nextItems });
  }

  function clearIndividualItems() {
    onChange({ ...value, individualItems: [] });
  }

  // ── Vista enfocada de Armador de Pack ──────────────────────
  if (buildingPack) {
    const remaining = Math.max(0, Math.round((buildingPack.precio - draftTotal) * 100) / 100);
    const draftUnits = draftSelections.reduce((s, x) => s + x.cantidad, 0);

    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-3 bg-[#EBF4ED] border border-[#1A4E26]/25 rounded-2xl px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setBuildingPack(null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#C8D8CB] text-[#111111] text-xs font-bold hover:border-[#1A4E26] transition-colors"
            >
              <ArrowLeft size={13} /> Volver a tienda
            </button>
            <div>
              <p className="text-xs font-extrabold uppercase tracking-wider text-[#1A4E26]">
                Armando {buildingPack.nombre} · ${buildingPack.precio} ({buildingPack.puntos} pts)
              </p>
              <p className="text-[11px] text-[#374151]">
                Selecciona con el cliente los productos incluidos hasta completar el cupo de ${buildingPack.precio}.
              </p>
            </div>
          </div>
          <span className="text-xs font-bold text-[#1A4E26] bg-white border border-[#1A4E26]/25 px-3 py-1 rounded-full">
            Bono patrocinador (40%): ${(buildingPack.precio * 0.4).toFixed(2)}
          </span>
        </div>

        <PackBuilder
          key={buildingPack.slug}
          pack={buildingPack}
          initialSelections={
            value.armedPack?.paquete === buildingPack.paqueteKey
              ? value.armedPack.selections
              : []
          }
          onSelectionsChange={(sels, total, complete) => {
            setDraftSelections(sels);
            setDraftTotal(total);
            setDraftComplete(complete);
          }}
        />

        <div className="sticky bottom-3 z-20 bg-white border-2 border-[#1A4E26]/30 rounded-2xl p-4 shadow-[0_12px_36px_rgba(26,78,38,0.16)] flex items-center justify-between flex-wrap gap-3">
          <div>
            <p className="font-heading font-bold text-sm text-[#111111]">
              {buildingPack.nombre} · ${draftTotal.toFixed(2)} / ${buildingPack.precio.toFixed(2)} ({draftUnits} unid.)
            </p>
            <p className="text-xs text-[#6B7280]">
              {draftComplete
                ? '¡Cupo completo! Confirma para agregar este paquete a la afiliación.'
                : `Faltan $${remaining.toFixed(2)} de cupo para completar el paquete.`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setBuildingPack(null)}
              className="px-4 py-2.5 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-xs font-bold hover:text-[#111111]"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={confirmArmedPack}
              disabled={!draftComplete}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#1A4E26] text-white text-xs font-bold hover:bg-[#163F1E] disabled:opacity-45 disabled:cursor-not-allowed transition-all shadow-sm"
            >
              <CheckCircle2 size={15} />
              Confirmar productos del {buildingPack.nombre}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const armedPkgInfo = value.armedPack
    ? affiliatePackages.find((p) => p.paqueteKey === value.armedPack!.paquete) ?? null
    : null;

  const catalogOpen = !value.armedPack || showCatalogWhenArmed || value.individualItems.length > 0;
  const pctTo125 = Math.min(100, (totals.initialTotal / MIN_AFILIACION_USD) * 100);

  return (
    <div className="space-y-6">
      {/* ── Resumen vivo del carrito de afiliación ─────────── */}
      <div
        className={`rounded-2xl border-2 p-4 transition-all ${
          totals.isValid
            ? 'bg-gradient-to-r from-[#EBF4ED] via-[#F4FAF5] to-[#FFFDF4] border-[#1A4E26]/35'
            : 'bg-amber-50/70 border-amber-300'
        }`}
      >
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                totals.isValid ? 'bg-[#1A4E26] text-white' : 'bg-amber-500 text-white'
              }`}
            >
              <ShoppingBag size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <p className="font-heading font-bold text-sm text-[#111111]">
                  Carrito de Compra Inicial
                </p>
                {totals.effectivePaquete && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-extrabold uppercase tracking-wider bg-[#1A4E26] text-white">
                    <Sparkles size={10} /> Nivel {planConfig.paquetes[totals.effectivePaquete].etiqueta}
                  </span>
                )}
              </div>
              {totals.isValid ? (
                <p className="text-xs text-[#1A4E26] mt-0.5">
                  Compra inicial calificada: <strong>${totals.initialTotal.toFixed(2)}</strong> ({totals.initialPuntos} pts) ·
                  Bono afiliación 40%: <strong>${totals.bonoAfiliacion40.toFixed(2)}</strong>
                  {totals.extraTotal > 0 && (
                    <>
                      {' '}· Extras (recompra): <strong>+${totals.extraTotal.toFixed(2)}</strong> ({totals.extraPuntos} pts con comisiones de red)
                    </>
                  )}
                </p>
              ) : (
                <p className="text-xs text-amber-800 font-medium mt-0.5 flex items-center gap-1.5">
                  <AlertCircle size={13} className="shrink-0" />
                  {totals.validationMessage}
                </p>
              )}
            </div>
          </div>

          <div className="text-right shrink-0">
            <p className="text-[10px] uppercase tracking-wider font-bold text-[#6B7280]">Total a pagar</p>
            <p className="font-heading font-black text-2xl text-[#1A4E26]">
              ${totals.grandTotal.toFixed(2)}
            </p>
            <p className="text-[10px] text-[#92680A] font-bold">★ {totals.grandPuntos} puntos</p>
          </div>
        </div>

        {/* Barra de progreso cuando compra productos sueltos sin pack */}
        {!value.armedPack && (
          <div className="mt-3 pt-3 border-t border-black/5">
            <div className="flex items-center justify-between text-[11px] mb-1.5">
              <span className="font-semibold text-[#374151]">
                Progreso compra inicial con productos individuales
              </span>
              <span className="font-mono font-bold text-[#1A4E26]">
                ${totals.initialTotal.toFixed(2)} / ${MIN_AFILIACION_USD.toFixed(2)} mín.
              </span>
            </div>
            <div className="h-2 bg-white rounded-full overflow-hidden border border-[#C8D8CB]">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  totals.isValid ? 'bg-[#1A4E26]' : 'bg-amber-500'
                }`}
                style={{ width: `${pctTo125}%` }}
              />
            </div>
            <div className="flex items-center gap-2 mt-2 flex-wrap text-[10px]">
              <span className={`px-2 py-0.5 rounded-full font-bold ${totals.initialTotal >= 125 ? 'bg-[#1A4E26] text-white' : 'bg-white border border-[#C8D8CB] text-[#6B7280]'}`}>
                $125+ Básico
              </span>
              <span className={`px-2 py-0.5 rounded-full font-bold ${totals.initialTotal >= 225 ? 'bg-[#1A4E26] text-white' : 'bg-white border border-[#C8D8CB] text-[#6B7280]'}`}>
                $225+ Emprendedor
              </span>
              <span className={`px-2 py-0.5 rounded-full font-bold ${totals.initialTotal >= 525 ? 'bg-[#D4AF37] text-[#0B2913]' : 'bg-white border border-[#C8D8CB] text-[#6B7280]'}`}>
                $525+ Líder
              </span>
            </div>
          </div>
        )}

        {/* Desglose compacto si ya hay ítems */}
        {(armedPkgInfo || value.individualItems.length > 0) && (
          <div className="mt-3 pt-3 border-t border-black/10 space-y-2">
            {armedPkgInfo && value.armedPack && (
              <div className="bg-white/90 border border-[#1A4E26]/20 rounded-xl px-3.5 py-2.5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-[#1A4E26] bg-[#EBF4ED] px-2 py-0.5 rounded-full">
                      <Gift size={10} /> Pedido Inicial
                    </span>
                    <p className="text-xs font-bold text-[#111111]">
                      {armedPkgInfo.nombre} — ${armedPkgInfo.precio.toFixed(2)}
                    </p>
                  </div>
                  <p className="text-[11px] text-[#6B7280] mt-1 leading-relaxed">
                    Incluye:{' '}
                    {value.armedPack.selections.map((s) => `${s.cantidad}x ${s.nombre}`).join(', ')}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => openPackBuilder(armedPkgInfo)}
                    className="px-2.5 py-1 rounded-lg bg-[#EBF4ED] text-[#1A4E26] text-[11px] font-bold hover:bg-[#D7E8DA]"
                  >
                    Editar
                  </button>
                  <button
                    type="button"
                    onClick={removeArmedPack}
                    className="p-1.5 rounded-lg text-[#9CA3AF] hover:text-red-600 hover:bg-red-50"
                    title="Quitar paquete"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            )}

            {value.individualItems.length > 0 && (
              <div className="bg-white/90 border border-[#C8D8CB] rounded-xl px-3.5 py-2.5">
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-[#374151]">
                    <Layers size={10} className="text-[#1A4E26]" />
                    {value.armedPack
                      ? 'Productos adicionales (Pedido #2 · Recompra con comisiones de red)'
                      : 'Productos elegidos para Compra Inicial'}
                  </span>
                  <button
                    type="button"
                    onClick={clearIndividualItems}
                    className="text-[10px] font-bold text-red-600 hover:underline"
                  >
                    Vaciar productos
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {value.individualItems.map((it) => (
                    <span
                      key={it.codigo}
                      className="inline-flex items-center gap-1.5 bg-[#F4F7F5] border border-[#C8D8CB] text-[#111111] text-[11px] font-semibold rounded-full px-2.5 py-0.5"
                    >
                      <span className="font-bold text-[#1A4E26]">{it.cantidad}×</span>
                      <span className="max-w-[160px] truncate">{it.nombre}</span>
                      <span className="font-mono text-[10px] text-[#6B7280]">
                        ${(it.precio * it.cantidad).toFixed(2)}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── SECCIÓN 1: PAQUETES DE AFILIACIÓN ─────────────── */}
      <div>
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Package size={18} className="text-[#1A4E26]" />
            <h3 className="font-heading font-bold text-base text-[#111111]">
              1. Paquetes de Afiliación SUMAK
            </h3>
            <span className="text-[10px] font-bold uppercase tracking-widest text-[#92680A] bg-[#D4AF37]/15 border border-[#D4AF37]/35 rounded-full px-2 py-0.5">
              Recomendado · Arma el pack
            </span>
          </div>
          <p className="text-xs text-[#6B7280]">
            Elige un paquete y selecciona con el cliente los productos incluidos
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {affiliatePackages.map((pack) => {
            const Icon =
              pack.paqueteKey === 'basico'
                ? Star
                : pack.paqueteKey === 'emprendedor'
                ? Award
                : Crown;
            const accent = pack.paqueteKey === 'lider' ? '#B8860B' : '#1A4E26';
            const isArmed = value.armedPack?.paquete === pack.paqueteKey;
            const armedCount = isArmed
              ? value.armedPack!.selections.reduce((s, x) => s + x.cantidad, 0)
              : 0;

            return (
              <div
                key={pack.slug}
                className={`relative bg-white rounded-2xl border-2 overflow-hidden flex flex-col transition-all ${
                  isArmed
                    ? 'border-[#1A4E26] ring-2 ring-[#1A4E26]/15 shadow-md'
                    : pack.destacado
                    ? 'border-[#D4AF37]/60 hover:border-[#1A4E26]/50'
                    : 'border-[#C8D8CB] hover:border-[#1A4E26]/50'
                }`}
              >
                {pack.destacado && !isArmed && (
                  <span className="absolute top-2.5 right-2.5 z-10 bg-[#D4AF37] text-[#0B2913] text-[9px] font-extrabold uppercase tracking-widest px-2 py-0.5 rounded-full shadow">
                    Popular
                  </span>
                )}
                {isArmed && (
                  <span className="absolute top-2.5 right-2.5 z-10 bg-[#1A4E26] text-white text-[9px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded-full shadow inline-flex items-center gap-1">
                    <Check size={10} /> Armado ({armedCount} u.)
                  </span>
                )}

                <div
                  className="aspect-[16/9] overflow-hidden"
                  style={{ background: 'linear-gradient(135deg, #EBF4ED 0%, #D5ECD9 100%)' }}
                >
                  <img
                    src={pack.imagen}
                    alt={pack.nombre}
                    loading="lazy"
                    className="w-full h-full object-cover"
                  />
                </div>

                <div className="p-4 flex flex-col flex-1">
                  <div className="flex items-center gap-2 mb-1.5">
                    <div
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-white shrink-0"
                      style={{ backgroundColor: accent }}
                    >
                      <Icon size={13} />
                    </div>
                    <h4 className="font-heading font-bold text-[#111111] text-sm">{pack.nombre}</h4>
                  </div>

                  <p className="text-[#6B7280] text-xs line-clamp-2 mb-3">{pack.tagline}</p>

                  <div className="flex items-baseline justify-between mb-3 pt-2 border-t border-[#E5ECE7]">
                    <div>
                      <p className="font-heading font-black text-2xl" style={{ color: accent }}>
                        ${pack.precio}
                      </p>
                      <p className="text-[10px] text-[#6B7280]">
                        Cupo ${pack.precio} · {pack.puntos} pts
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[9px] uppercase tracking-wider font-bold text-[#9CA3AF]">
                        Bono 40%
                      </p>
                      <p className="text-xs font-extrabold text-[#1A4E26]">
                        ${(pack.precio * 0.4).toFixed(2)}
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => openPackBuilder(pack)}
                    className={`mt-auto w-full py-2.5 rounded-xl text-xs font-bold transition-all ${
                      isArmed
                        ? 'bg-[#EBF4ED] text-[#1A4E26] border border-[#1A4E26]/30 hover:bg-[#D7E8DA]'
                        : 'bg-[#1A4E26] text-white hover:bg-[#163F1E]'
                    }`}
                  >
                    {isArmed ? 'Modificar productos del pack' : `Elegir y armar ${pack.nombre}`}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ── SECCIÓN 2: CATÁLOGO DE PRODUCTOS INDIVIDUALES ─── */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
        <div className="px-5 py-4 bg-[#F4F7F5] border-b border-[#C8D8CB] flex items-center justify-between flex-wrap gap-3">
          <div>
            <h3 className="font-heading font-bold text-base text-[#111111] flex items-center gap-2">
              <Leaf size={16} className="text-[#1A4E26]" />
              {value.armedPack
                ? '2. Agregar productos adicionales (opcional)'
                : '2. O elige productos individuales de la Tienda (50% off distribuidor)'}
            </h3>
            <p className="text-xs text-[#6B7280] mt-0.5">
              {value.armedPack
                ? 'Si el cliente desea llevar productos extra aparte de su pack inicial, agrégalos aquí.'
                : 'Arma la compra inicial directamente eligiendo productos del catálogo (mínimo $125.00).'}
            </p>
          </div>
          {value.armedPack && (
            <button
              type="button"
              onClick={() => setShowCatalogWhenArmed((v) => !v)}
              className="px-3.5 py-2 rounded-xl bg-white border border-[#C8D8CB] text-xs font-bold text-[#1A4E26] hover:border-[#1A4E26]"
            >
              {catalogOpen ? 'Ocultar catálogo adicional' : '+ Agregar productos extra'}
            </button>
          )}
        </div>

        {catalogOpen && (
          <div className="p-4 sm:p-5 space-y-4">
            {/* Buscador + orden */}
            <div className="flex flex-col sm:flex-row gap-3">
              <div className="relative flex-1">
                <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Buscar producto por nombre, código o categoría..."
                  className="w-full pl-10 pr-9 py-2.5 bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26] focus:bg-white"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-full hover:bg-[#E5ECE7] text-[#6B7280]"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <label className="inline-flex items-center gap-2 text-xs bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl px-3 py-2 shrink-0">
                <SlidersHorizontal size={13} className="text-[#6B7280]" />
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortKey)}
                  className="bg-transparent text-xs font-semibold text-[#111111] focus:outline-none cursor-pointer"
                >
                  <option value="destacado">Más relevantes</option>
                  <option value="precio-asc">Precio: menor a mayor</option>
                  <option value="precio-desc">Precio: mayor a menor</option>
                  <option value="nombre">Nombre (A-Z)</option>
                </select>
              </label>
            </div>

            {/* Categorías */}
            <div className="overflow-x-auto pb-1">
              <div className="flex gap-1.5 min-w-max">
                {categoryFilters.map((cat) => {
                  const active = activeCategory === cat.key;
                  const count =
                    cat.key === 'todos'
                      ? products.filter((p) => !p.proximamente).length
                      : products.filter((p) => !p.proximamente && p.categoriaKey === cat.key).length;
                  return (
                    <button
                      key={cat.key}
                      type="button"
                      onClick={() => setActiveCategory(cat.key)}
                      className={`px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                        active
                          ? 'bg-[#1A4E26] text-white'
                          : 'bg-[#F4F7F5] border border-[#C8D8CB] text-[#6B7280] hover:text-[#111111]'
                      }`}
                    >
                      {cat.label}
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.2 rounded-full ${
                          active ? 'bg-white/20 text-white' : 'bg-[#1A4E26]/10 text-[#1A4E26]'
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Grid de productos */}
            {filteredProducts.length === 0 ? (
              <div className="text-center py-10 text-[#9CA3AF]">
                <Leaf size={32} className="mx-auto mb-2 opacity-40" />
                <p className="text-sm font-semibold text-[#6B7280]">No encontramos productos con ese filtro</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3 max-h-[460px] overflow-y-auto pr-1">
                {filteredProducts.map((p) => {
                  const qty = qtyOf(p.codigo);
                  const precio = getPrecioDistribuidor(p);
                  const inCart = qty > 0;
                  return (
                    <div
                      key={p.codigo}
                      className={`bg-white border rounded-xl overflow-hidden flex flex-col transition-all ${
                        inCart
                          ? 'border-[#1A4E26] bg-[#F7FBF8] shadow-sm'
                          : 'border-[#C8D8CB] hover:border-[#A8C2AD]'
                      }`}
                    >
                      <div
                        className="relative h-32 overflow-hidden"
                        style={{ background: 'linear-gradient(160deg, #EBF4ED 0%, #D5ECD9 100%)' }}
                      >
                        {p.imagen ? (
                          <img
                            src={p.imagen}
                            alt={p.nombre}
                            loading="lazy"
                            className="w-full h-full object-contain p-2"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <Leaf size={28} className="text-[#1A4E26] opacity-30" />
                          </div>
                        )}
                        {p.bestseller && (
                          <span className="absolute top-2 left-2 bg-[#D4AF37] text-[#0B2913] text-[8px] font-bold uppercase px-1.5 py-0.5 rounded-full">
                            Top
                          </span>
                        )}
                        {inCart && (
                          <span className="absolute top-2 right-2 bg-[#1A4E26] text-white text-[10px] font-bold rounded-full min-w-[22px] h-[22px] px-1.5 flex items-center justify-center">
                            {qty}
                          </span>
                        )}
                      </div>

                      <div className="p-3 flex flex-col flex-1">
                        <p className="text-[9px] font-bold uppercase tracking-wider text-[#1A4E26]">
                          {p.categoria}
                        </p>
                        <p className="font-heading font-bold text-[#111111] text-xs leading-tight line-clamp-2 mt-0.5 mb-1.5 min-h-[30px]">
                          {p.nombre}
                        </p>
                        <div className="mb-2">
                          <StockBadge stock={p.stock ?? (p.bestseller ? 4 : 18)} />
                        </div>

                        <div className="mt-auto pt-2 border-t border-[#E5ECE7] flex items-end justify-between gap-2">
                          <div>
                            <p className="text-[9px] text-[#9CA3AF] line-through">PVP ${p.pvp.toFixed(2)}</p>
                            <p className="font-heading font-extrabold text-[#1A4E26] text-base leading-none">
                              ${precio.toFixed(2)}
                            </p>
                            <p className="text-[9px] text-[#92680A] font-semibold">★ {Math.round(precio)} pts</p>
                          </div>

                          {inCart ? (
                            <div className="flex items-center gap-1 bg-[#1A4E26] rounded-lg p-0.5">
                              <button
                                type="button"
                                onClick={() => setItemQty(p, qty - 1)}
                                className="w-6 h-6 rounded text-white flex items-center justify-center hover:bg-white/20"
                                aria-label="Disminuir"
                              >
                                <Minus size={11} />
                              </button>
                              <span className="text-white font-bold text-xs w-5 text-center">{qty}</span>
                              <button
                                type="button"
                                onClick={() => setItemQty(p, qty + 1)}
                                className="w-6 h-6 rounded text-white flex items-center justify-center hover:bg-white/20"
                                aria-label="Aumentar"
                              >
                                <Plus size={11} />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setItemQty(p, 1)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1A4E26] text-white text-[11px] font-bold hover:bg-[#163F1E]"
                            >
                              <Plus size={12} /> Agregar
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
