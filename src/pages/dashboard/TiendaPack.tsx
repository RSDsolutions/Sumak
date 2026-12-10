import { useEffect, useState } from 'react';
import { Link, useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  ArrowLeft, ShoppingCart, Check, Package, Sparkles, TrendingUp,
  Award, Crown, Star, AlertCircle, Plus, ArrowRight, Gift, CheckCircle2,
} from 'lucide-react';
import { getPackBySlug, affiliatePackages } from '../../data';
import { useCart, type PackSelection } from '../../lib/cart';
import { useToast } from '../../lib/toast';
import { useAuth } from '../../lib/auth';
import { supabase } from '../../lib/supabase';
import type { Pedido } from '../../lib/types';
import PackBuilder from '../../components/PackBuilder';

export default function TiendaPack() {
  const { slug } = useParams<{ slug: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { addItem } = useCart();
  const { user, profile } = useAuth();
  const toast = useToast();

  const [selections, setSelections] = useState<PackSelection[]>([]);
  const [totalValue, setTotalValue] = useState(0);
  const [isComplete, setIsComplete] = useState(false);
  const [justAdded, setJustAdded] = useState(false);

  // Modo Pack Inicial (afiliación ya pagada — evita pedidos duplicados)
  const inicialParamId = searchParams.get('inicial');
  const [initialPedido, setInitialPedido] = useState<Pedido | null>(null);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [useInitialMode, setUseInitialMode] = useState(false);
  const [initialNotes, setInitialNotes] = useState('');
  const [savingInitial, setSavingInitial] = useState(false);

  const totalUnits = selections.reduce((s, x) => s + x.cantidad, 0);
  const pack = slug ? getPackBySlug(slug) : undefined;

  useEffect(() => {
    if (!user || !pack) return;
    let cancelled = false;

    async function checkInitialOrder() {
      setLoadingInitial(true);
      try {
        let query = supabase
          .from('pedidos')
          .select('id, numero_pedido, total, estado, es_pedido_inicial, pack_armado, notas')
          .eq('distribuidor_id', user!.id)
          .eq('es_pedido_inicial', true)
          .eq('pack_armado', false)
          .neq('estado', 'cancelado');

        if (inicialParamId) {
          query = query.eq('id', inicialParamId);
        }

        const { data } = await query.order('created_at', { ascending: false }).limit(1);
        const found = (data?.[0] as Pedido | undefined) ?? null;

        if (!cancelled) {
          // Activar modo pack inicial si viene ?inicial= o si coincide con su paquete de afiliación
          const matchesPack =
            Boolean(inicialParamId) ||
            (profile?.paquete && pack?.paqueteKey === profile.paquete);
          if (found && matchesPack) {
            setInitialPedido(found);
            setUseInitialMode(true);
          } else {
            setInitialPedido(null);
            setUseInitialMode(false);
          }
        }
      } finally {
        if (!cancelled) setLoadingInitial(false);
      }
    }

    void checkInitialOrder();
    return () => {
      cancelled = true;
    };
  }, [user, pack, inicialParamId, profile?.paquete]);

  if (!pack) {
    return (
      <div className="text-center py-20">
        <Package size={48} className="text-[#9CA3AF] mx-auto mb-3 opacity-50" />
        <h2 className="font-heading font-bold text-xl text-[#111111] mb-2">Pack no encontrado</h2>
        <p className="text-[#6B7280] text-sm mb-6">
          El pack que buscas no existe o fue removido.
        </p>
        <Link
          to="/dashboard/tienda"
          className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#1A4E26] text-white text-sm font-bold hover:bg-[#163F1E] transition-all"
        >
          <ArrowLeft size={15} /> Volver a la tienda
        </Link>
      </div>
    );
  }

  const remainingValue = Math.round((pack.precio - totalValue) * 100) / 100;

  async function handleConfirmInitialPack() {
    if (!initialPedido) return;
    if (!isComplete) {
      toast.error(
        `Aún te falta llenar $${remainingValue.toFixed(2)} de tu cupo para completar el ${pack!.nombre}.`,
      );
      return;
    }

    setSavingInitial(true);
    try {
      const { data, error } = await supabase.rpc('armar_pack_inicial', {
        p_pedido_id: initialPedido.id,
        p_selections: selections.map((s) => ({
          codigo: s.codigo,
          nombre: s.nombre,
          cantidad: s.cantidad,
        })),
        p_notas: initialNotes.trim() || null,
      });

      if (error) throw error;
      const res = data as { ok?: boolean } | null;
      if (!res?.ok) throw new Error('No se pudo guardar la selección de tu pack inicial.');

      toast.success('¡Tu pack inicial quedó armado! Operaciones preparará tu envío sin cargos adicionales.');
      navigate('/dashboard/pedidos', { replace: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al guardar tu pack inicial.';
      toast.error(msg);
    } finally {
      setSavingInitial(false);
    }
  }

  function handleAddToCart() {
    if (!isComplete) {
      toast.error(
        `Aún te falta llenar $${remainingValue.toFixed(2)} de tu cupo para completar el ${pack!.nombre}.`,
      );
      return;
    }
    const packCode = `PKG-${pack!.paqueteKey.toUpperCase()}`;
    addItem({
      codigo: packCode,
      nombre: pack!.nombre,
      pvp: pack!.precio,
      precio: pack!.precio,
      imagen: pack!.imagen,
      packSelections: selections,
    }, 1);
    toast.success(`${pack!.nombre} agregado al carrito con ${totalUnits} producto${totalUnits !== 1 ? 's' : ''} elegidos`);
    setJustAdded(true);
    setTimeout(() => setJustAdded(false), 3000);
  }

  const packIcon = pack.paqueteKey === 'basico' ? Star
    : pack.paqueteKey === 'emprendedor' ? Award
    : Crown;

  return (
    <div>
      {/* Breadcrumb */}
      <Link
        to="/dashboard/tienda"
        className="inline-flex items-center gap-1.5 text-[#6B7280] hover:text-[#1A4E26] text-sm mb-4 transition-colors"
      >
        <ArrowLeft size={14} /> Volver a la tienda
      </Link>

      {/* Banner Pack Inicial ya pagado */}
      {!loadingInitial && initialPedido && useInitialMode && (
        <motion.div
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="mb-6 rounded-2xl border-2 border-[#1A4E26]/30 bg-gradient-to-r from-[#EBF4ED] via-[#F4FAF5] to-[#FFFDF0] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
        >
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-[#1A4E26] text-white flex items-center justify-center shrink-0">
              <Gift size={18} />
            </div>
            <div>
              <p className="text-xs font-extrabold uppercase tracking-wider text-[#1A4E26]">
                Pack Inicial de Afiliación ya pagado ·{' '}
                {initialPedido.numero_pedido
                  ? `NV-${String(initialPedido.numero_pedido).padStart(6, '0')}`
                  : `#${initialPedido.id.slice(0, 8).toUpperCase()}`}
              </p>
              <p className="text-sm text-[#111111] font-medium mt-0.5">
                Elige los productos que deseas recibir en tu pedido inicial. <strong>No volverás a pagar ni subir voucher</strong>: al confirmar, actualizaremos tu pedido existente directamente para despacho.
              </p>
            </div>
          </div>
          {!inicialParamId && (
            <button
              type="button"
              onClick={() => setUseInitialMode(false)}
              className="shrink-0 text-xs font-semibold text-[#6B7280] hover:text-[#1A4E26] underline"
            >
              Quiero comprar un pack adicional
            </button>
          )}
        </motion.div>
      )}

      {/* Hero del pack */}
      <div className="grid grid-cols-1 lg:grid-cols-5 gap-6 mb-6">
        {/* Imagen */}
        <motion.div
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.5 }}
          className="lg:col-span-2"
        >
          <div className="relative bg-white border border-[#C8D8CB] rounded-3xl overflow-hidden aspect-square shadow-lg">
            <img
              src={pack.imagen}
              alt={pack.nombre}
              className="w-full h-full object-cover"
            />
            {pack.destacado && (
              <span className="absolute top-4 left-4 bg-[#D4AF37] text-[#0B2913] text-xs font-bold uppercase tracking-widest px-3 py-1.5 rounded-full shadow-md">
                <Star size={11} className="inline mr-1" fill="currentColor" /> Más popular
              </span>
            )}
          </div>
        </motion.div>

        {/* Info */}
        <motion.div
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.5, delay: 0.1 }}
          className="lg:col-span-3 bg-gradient-to-br from-white to-[#F4F7F5] border border-[#C8D8CB] rounded-3xl p-6 sm:p-8 flex flex-col"
        >
          <div className="flex items-center gap-2 mb-3">
            <div className="w-10 h-10 rounded-xl bg-[#1A4E26] flex items-center justify-center text-white">
              {(() => {
                const Icon = packIcon;
                return <Icon size={18} />;
              })()}
            </div>
            <span className="text-[10px] font-bold uppercase tracking-[0.2em] text-[#1A4E26]">
              {useInitialMode ? 'Armado de Pack Inicial (Ya pagado)' : 'Paquete de Afiliación / Recompra'}
            </span>
          </div>

          <h1 className="font-heading font-black text-3xl sm:text-4xl text-[#111111] leading-tight mb-2">
            {pack.nombre}
          </h1>
          <p className="text-[#1A4E26] text-base italic mb-4">{pack.tagline}</p>
          <p className="text-[#6B7280] text-sm leading-relaxed mb-6">{pack.descripcion}</p>

          {/* Stats */}
          <div className="grid grid-cols-3 gap-3 mb-6">
            <div className="bg-white border border-[#C8D8CB] rounded-xl p-3 text-center">
              <p className="text-[10px] uppercase tracking-wider text-[#9CA3AF] font-bold mb-1">
                {useInitialMode ? 'Estado pago' : 'Precio'}
              </p>
              <p className="font-heading font-black text-2xl text-[#1A4E26]">
                {useInitialMode ? 'Pagado' : `$${pack.precio}`}
              </p>
            </div>
            <div className="bg-white border border-[#C8D8CB] rounded-xl p-3 text-center">
              <p className="text-[10px] uppercase tracking-wider text-[#9CA3AF] font-bold mb-1">Puntos</p>
              <p className="font-heading font-black text-2xl text-[#D4AF37]">{pack.puntos}</p>
            </div>
            <div className="bg-white border border-[#C8D8CB] rounded-xl p-3 text-center">
              <p className="text-[10px] uppercase tracking-wider text-[#9CA3AF] font-bold mb-1">Cupo</p>
              <p className="font-heading font-black text-2xl text-[#111111]">${pack.precio}</p>
              <p className="text-[9px] text-[#9CA3AF] mt-0.5">a precio distribuidor</p>
            </div>
          </div>

          {/* Beneficios */}
          <div className="mt-auto">
            <p className="text-[10px] font-bold uppercase tracking-widest text-[#6B7280] mb-2 flex items-center gap-1.5">
              <Sparkles size={11} className="text-[#D4AF37]" /> Incluye además
            </p>
            <ul className="space-y-1.5">
              {pack.beneficios.map((b) => (
                <li key={b} className="flex items-center gap-2 text-xs text-[#374151]">
                  <Check size={12} className="text-[#1A4E26] shrink-0" />
                  {b}
                </li>
              ))}
            </ul>
          </div>
        </motion.div>
      </div>

      {/* Pack builder */}
      <motion.div
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, delay: 0.2 }}
      >
        <div className="flex items-center gap-2 mb-3">
          <TrendingUp size={18} className="text-[#1A4E26]" />
          <h2 className="font-heading font-bold text-lg text-[#111111]">
            Elige los productos que incluye tu pack
          </h2>
        </div>
        <p className="text-[#6B7280] text-sm mb-4">
          Tu cupo es de <strong className="text-[#1A4E26]">${pack.precio}</strong> a precio de distribuidor.
          La cantidad de productos depende de lo que elijas: opciones más accesibles te dan más
          unidades, opciones premium te dan menos. Puedes repetir el mismo producto varias veces.
        </p>

        <PackBuilder
          pack={pack}
          onSelectionsChange={(sels, total, complete) => {
            setSelections(sels);
            setTotalValue(total);
            setIsComplete(complete);
          }}
        />

        {/* Notas de envío en modo Pack Inicial */}
        {useInitialMode && initialPedido && (
          <div className="mt-5 bg-white border border-[#C8D8CB] rounded-2xl p-4 sm:p-5">
            <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-2">
              Notas de envío para tu pack inicial (opcional)
            </label>
            <textarea
              value={initialNotes}
              onChange={(e) => setInitialNotes(e.target.value)}
              rows={2}
              placeholder="Ej: referencia de dirección, horario preferido de entrega o teléfono alterno..."
              className="w-full bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm text-[#111111] placeholder-[#9CA3AF] focus:outline-none focus:border-[#1A4E26] resize-none"
            />
          </div>
        )}
      </motion.div>

      {/* Footer CTA — sticky */}
      <div className="sticky bottom-4 mt-6 z-20">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.3 }}
          className="bg-white border border-[#C8D8CB] rounded-2xl shadow-[0_20px_50px_rgba(26,78,38,0.18)] p-4 sm:p-5"
        >
          <div className="flex items-center gap-4 flex-wrap">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap mb-1">
                <p className="font-heading font-bold text-[#111111] text-base">{pack.nombre}</p>
                <span className={`text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${
                  isComplete
                    ? 'bg-[#D4AF37] text-[#0B2913]'
                    : totalValue > 0
                    ? 'bg-[#1A4E26] text-white'
                    : 'bg-[#F4F7F5] border border-[#C8D8CB] text-[#9CA3AF]'
                }`}>
                  ${totalValue.toFixed(2)} / ${pack.precio} · {totalUnits} unid.
                </span>
              </div>
              <p className="text-[#6B7280] text-xs">
                {isComplete && remainingValue > 0
                  ? `Cupo lleno. Te queda $${remainingValue.toFixed(2)} de margen sin canjear (dentro del margen permitido).`
                  : isComplete
                  ? useInitialMode
                    ? '¡Cupo completo! Confirma para guardar estos productos en tu pedido inicial sin volver a pagar.'
                    : '¡Cupo completo! Listo para agregar al carrito.'
                  : `Te faltan $${remainingValue.toFixed(2)} de cupo para completar tu selección.`}
              </p>
            </div>
            <div className="flex items-center gap-3 flex-wrap">
              <div className="text-right">
                <p className="text-[10px] text-[#9CA3AF] uppercase tracking-wider">
                  {useInitialMode ? 'Costo adicional' : 'Precio'}
                </p>
                <p className="font-heading font-black text-2xl text-[#1A4E26]">
                  {useInitialMode ? '$0.00' : `$${pack.precio}`}
                </p>
              </div>
              {useInitialMode && initialPedido ? (
                <button
                  type="button"
                  onClick={handleConfirmInitialPack}
                  disabled={!isComplete || savingInitial}
                  className={`inline-flex items-center gap-2 px-5 py-3.5 rounded-xl text-sm font-bold transition-all ${
                    isComplete
                      ? 'bg-[#1A4E26] text-white hover:bg-[#163F1E] shadow-[0_4px_16px_rgba(26,78,38,0.3)]'
                      : 'bg-[#F4F7F5] border border-[#C8D8CB] text-[#9CA3AF] cursor-not-allowed'
                  } disabled:opacity-60`}
                >
                  {savingInitial ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Guardando pack…
                    </>
                  ) : isComplete ? (
                    <>
                      <CheckCircle2 size={16} /> Confirmar productos de mi pack inicial
                    </>
                  ) : (
                    <>
                      <AlertCircle size={15} /> Te faltan ${remainingValue.toFixed(2)}
                    </>
                  )}
                </button>
              ) : (
                <>
                  <button
                    onClick={handleAddToCart}
                    disabled={!isComplete}
                    className={`inline-flex items-center gap-2 px-5 py-3.5 rounded-xl text-sm font-bold transition-all ${
                      isComplete
                        ? justAdded
                          ? 'bg-[#D4AF37] text-[#0B2913] hover:bg-[#E8C94A] shadow-[0_4px_16px_rgba(212,175,55,0.4)]'
                          : 'bg-[#1A4E26] text-white hover:bg-[#163F1E] shadow-[0_4px_16px_rgba(26,78,38,0.3)]'
                        : 'bg-[#F4F7F5] border border-[#C8D8CB] text-[#9CA3AF] cursor-not-allowed'
                    }`}
                  >
                    {justAdded ? (
                      <>
                        <Check size={16} /> Agregado al carrito
                      </>
                    ) : isComplete ? (
                      <>
                        <ShoppingCart size={16} /> Agregar al carrito
                      </>
                    ) : (
                      <>
                        <AlertCircle size={15} /> Te faltan ${remainingValue.toFixed(2)}
                      </>
                    )}
                  </button>
                  {justAdded && (
                    <button
                      onClick={() => navigate('/dashboard/pedido/nuevo')}
                      className="inline-flex items-center gap-1.5 px-4 py-3.5 rounded-xl bg-white border border-[#1A4E26] text-[#1A4E26] text-sm font-bold hover:bg-[#EBF4ED] transition-all"
                    >
                      Ir al carrito <ArrowRight size={14} />
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </motion.div>
      </div>

      {/* Otros packs */}
      {!useInitialMode && (
        <div className="mt-10">
          <h3 className="font-heading font-bold text-base text-[#111111] mb-3 flex items-center gap-2">
            <Plus size={15} className="text-[#1A4E26]" /> Otros paquetes disponibles
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {affiliatePackages
              .filter((p) => p.slug !== pack.slug)
              .map((p) => (
                <Link
                  key={p.slug}
                  to={`/dashboard/tienda/pack/${p.slug}`}
                  className="flex items-center gap-3 p-3 bg-white border border-[#C8D8CB] rounded-xl hover:border-[#1A4E26]/40 hover:bg-[#FAFBFA] transition-all group"
                >
                  <img
                    src={p.imagen}
                    alt={p.nombre}
                    className="w-16 h-16 rounded-lg object-cover shrink-0"
                  />
                  <div className="flex-1 min-w-0">
                    <p className="font-bold text-[#111111] text-sm group-hover:text-[#1A4E26] transition-colors">
                      {p.nombre}
                    </p>
                    <p className="text-[10px] text-[#6B7280] truncate">{p.tagline}</p>
                    <p className="text-sm font-bold text-[#1A4E26] mt-0.5">
                      ${p.precio} · {p.productos} productos
                    </p>
                  </div>
                  <ArrowRight size={15} className="text-[#9CA3AF] group-hover:text-[#1A4E26] transition-colors shrink-0" />
                </Link>
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
