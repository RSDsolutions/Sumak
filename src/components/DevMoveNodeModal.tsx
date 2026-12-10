import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle, ArrowRight, CheckCircle2, Code2, GitBranch, Search, ShieldAlert, X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { useToast } from '../lib/toast';
import { displayName } from '../lib/profile';
import type { NodoBinario, PosicionBinaria, PreviewMoveRedResponse, Profile } from '../lib/types';

interface CandidateNode {
  nodeId: string;
  profileId: string;
  nombre: string;
  codigo: string | null;
  username: string | null;
  rol: string;
  nivel: number;
  hasLeft: boolean;
  hasRight: boolean;
}

interface DevMoveNodeModalProps {
  targetProfileId: string;
  targetName?: string;
  targetCodigo?: string | null;
  onClose: () => void;
  onSuccess: () => void;
}

export default function DevMoveNodeModal({
  targetProfileId,
  targetName,
  targetCodigo,
  onClose,
  onSuccess,
}: DevMoveNodeModalProps) {
  const toast = useToast();

  const [candidates, setCandidates] = useState<CandidateNode[]>([]);
  const [loadingNodes, setLoadingNodes] = useState(true);
  const [parentSearch, setParentSearch] = useState('');
  const [selectedParentProfileId, setSelectedParentProfileId] = useState('');
  const [selectedPos, setSelectedPos] = useState<PosicionBinaria | 'frontal'>('izquierda');
  const [syncPatrocinador, setSyncPatrocinador] = useState(false);

  const [preview, setPreview] = useState<PreviewMoveRedResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');

  const [motivo, setMotivo] = useState('');
  const [executing, setExecuting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoadingNodes(true);
      try {
        const [{ data: nodesData }, { data: profsData }] = await Promise.all([
          supabase.from('red_binaria').select('*').limit(5000),
          supabase.from('profiles').select('id, nombre_completo, username, codigo_distribuidor, rol, estado'),
        ]);
        if (cancelled) return;

        const nodes = (nodesData ?? []) as NodoBinario[];
        const profMap = new Map<string, Profile>();
        for (const p of (profsData ?? []) as Profile[]) profMap.set(p.id, p);

        const childrenByNode = new Map<string, NodoBinario[]>();
        for (const n of nodes) {
          if (n.padre_id) {
            const arr = childrenByNode.get(n.padre_id) ?? [];
            arr.push(n);
            childrenByNode.set(n.padre_id, arr);
          }
        }

        const list: CandidateNode[] = [];
        for (const n of nodes) {
          if (n.distribuidor_id === targetProfileId) continue;
          const prof = profMap.get(n.distribuidor_id);
          if (!prof) continue;
          const kids = childrenByNode.get(n.id) ?? [];
          list.push({
            nodeId: n.id,
            profileId: prof.id,
            nombre: displayName(prof),
            codigo: prof.codigo_distribuidor,
            username: prof.username,
            rol: prof.rol,
            nivel: n.nivel,
            hasLeft: kids.some((k) => k.posicion === 'izquierda'),
            hasRight: kids.some((k) => k.posicion === 'derecha'),
          });
        }

        // Admin primero, luego por nivel y nombre
        list.sort((a, b) => {
          if (a.rol === 'admin' && b.rol !== 'admin') return -1;
          if (b.rol === 'admin' && a.rol !== 'admin') return 1;
          if (a.nivel !== b.nivel) return a.nivel - b.nivel;
          return a.nombre.localeCompare(b.nombre);
        });
        setCandidates(list);
      } finally {
        if (!cancelled) setLoadingNodes(false);
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [targetProfileId]);

  const selectedParent = useMemo(
    () => candidates.find((c) => c.profileId === selectedParentProfileId) ?? null,
    [candidates, selectedParentProfileId],
  );

  // Al cambiar de padre, elegir automáticamente una posición válida/libre
  useEffect(() => {
    setPreview(null);
    setPreviewError('');
    if (!selectedParent) return;
    if (selectedParent.rol === 'admin') {
      setSelectedPos('frontal');
    } else if (!selectedParent.hasLeft) {
      setSelectedPos('izquierda');
    } else if (!selectedParent.hasRight) {
      setSelectedPos('derecha');
    } else {
      setSelectedPos('izquierda');
    }
  }, [selectedParent]);

  const filteredCandidates = useMemo(() => {
    if (!parentSearch.trim()) return candidates;
    const q = parentSearch.toLowerCase().trim();
    return candidates.filter((c) =>
      c.nombre.toLowerCase().includes(q) ||
      (c.codigo ?? '').toLowerCase().includes(q) ||
      (c.username ?? '').toLowerCase().includes(q),
    );
  }, [candidates, parentSearch]);

  async function handleSimulate() {
    if (!selectedParent) {
      setPreviewError('Selecciona un nodo padre destino.');
      return;
    }
    setPreviewLoading(true);
    setPreviewError('');
    setPreview(null);
    try {
      const posParam = selectedParent.rol === 'admin' ? null : (selectedPos === 'frontal' ? 'izquierda' : selectedPos);
      const { data, error } = await supabase.rpc('preview_move_red_binaria', {
        p_distribuidor_id: targetProfileId,
        p_nuevo_padre_profile_id: selectedParent.profileId,
        p_nueva_posicion: posParam,
      });
      if (error) throw error;
      const res = data as PreviewMoveRedResponse;
      if (!res?.ok) {
        setPreviewError(res?.error || 'Movimiento no válido.');
        return;
      }
      setPreview(res);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'No pudimos simular el movimiento.');
    } finally {
      setPreviewLoading(false);
    }
  }

  async function handleConfirmMove() {
    if (!selectedParent || !preview?.ok) return;
    if (motivo.trim().length < 4) {
      setPreviewError('Ingresa el motivo de la reubicación (mínimo 4 caracteres) para la auditoría.');
      return;
    }
    setExecuting(true);
    setPreviewError('');
    try {
      const posParam = selectedParent.rol === 'admin' ? null : (selectedPos === 'frontal' ? 'izquierda' : selectedPos);
      const { data, error } = await supabase.rpc('move_red_binaria_node', {
        p_distribuidor_id: targetProfileId,
        p_nuevo_padre_profile_id: selectedParent.profileId,
        p_nueva_posicion: posParam,
        p_sync_patrocinador: syncPatrocinador,
        p_motivo: motivo.trim(),
      });
      if (error) throw error;
      const res = data as { ok?: boolean; nodos_recalculados?: number } | null;
      if (!res?.ok) throw new Error('No se pudo completar la reubicación.');

      toast.success(
        `Nodo reubicado correctamente (${res.nodos_recalculados ?? 1} nodo${(res.nodos_recalculados ?? 1) !== 1 ? 's' : ''} recalculado${(res.nodos_recalculados ?? 1) !== 1 ? 's' : ''}).`,
      );
      onSuccess();
      onClose();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : 'Error ejecutando la reubicación.');
    } finally {
      setExecuting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center px-3 sm:px-4 bg-black/60 backdrop-blur-sm overflow-y-auto py-6"
      onClick={() => { if (!executing) onClose(); }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white border-2 border-amber-400 rounded-3xl w-full max-w-2xl shadow-2xl my-auto max-h-[92vh] flex flex-col overflow-hidden"
      >
        {/* Header Modo Dev */}
        <div className="px-6 py-4 bg-gradient-to-r from-[#111827] via-[#1F2937] to-[#0F2E18] text-white flex items-start justify-between gap-3 shrink-0">
          <div>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-widest bg-amber-400/20 text-amber-300 border border-amber-400/40 mb-1.5">
              <Code2 size={11} /> Modo Desarrollador · Solo Admin
            </span>
            <h3 className="font-heading font-bold text-lg text-white">
              Reubicar en la Red Binaria
            </h3>
            <p className="text-xs text-slate-300 mt-0.5">
              Distribuidor: <strong className="text-white">{targetName || 'Usuario'}</strong>
              {targetCodigo && <span className="font-mono text-amber-300 ml-1.5">({targetCodigo})</span>}
            </p>
          </div>
          <button
            type="button"
            disabled={executing}
            onClick={onClose}
            className="text-slate-400 hover:text-white p-1"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-5 flex-1">
          {/* Paso 1: Elegir nuevo padre y posición */}
          <div className="space-y-3">
            <p className="text-xs font-extrabold uppercase tracking-wider text-[#111111] flex items-center gap-1.5">
              <GitBranch size={14} className="text-[#1A4E26]" /> 1. Selecciona el nuevo padre y posición
            </p>

            <div className="relative">
              <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
              <input
                type="text"
                value={parentSearch}
                onChange={(e) => setParentSearch(e.target.value)}
                placeholder="Filtrar posible nuevo padre por nombre, código o @usuario..."
                className="w-full pl-9 pr-3 py-2 bg-[#FAFBFA] border border-[#C8D8CB] rounded-xl text-xs text-[#111111] focus:outline-none focus:border-[#1A4E26]"
              />
            </div>

            {loadingNodes ? (
              <div className="py-6 text-center text-xs text-[#6B7280]">Cargando nodos de la red…</div>
            ) : (
              <div className="max-h-48 overflow-y-auto border border-[#C8D8CB] rounded-xl divide-y divide-[#E5ECE7]">
                {filteredCandidates.map((c) => {
                  const isSel = c.profileId === selectedParentProfileId;
                  const full = c.rol !== 'admin' && c.hasLeft && c.hasRight;
                  return (
                    <button
                      key={c.profileId}
                      type="button"
                      disabled={full}
                      onClick={() => setSelectedParentProfileId(c.profileId)}
                      className={`w-full text-left px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs transition-colors ${
                        isSel
                          ? 'bg-[#EBF4ED] font-bold'
                          : full
                            ? 'bg-slate-50 text-slate-400 cursor-not-allowed'
                            : 'hover:bg-[#FAFBFA]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[#111111]">
                          {c.nombre}
                          {c.rol === 'admin' && (
                            <span className="ml-1.5 text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-[#D4AF37]/20 text-[#92680A]">
                              ADMIN ROOT
                            </span>
                          )}
                        </p>
                        <p className="text-[10px] font-mono text-[#6B7280]">
                          {c.codigo || '—'} · Nivel {c.nivel}
                          {c.username ? ` · @${c.username}` : ''}
                        </p>
                      </div>
                      <div className="shrink-0 flex items-center gap-1 text-[10px] font-bold">
                        {c.rol === 'admin' ? (
                          <span className="px-2 py-0.5 rounded-full bg-[#D4AF37]/15 text-[#92680A]">Frontal libre</span>
                        ) : full ? (
                          <span className="px-2 py-0.5 rounded-full bg-red-50 text-red-500">Sin cupos</span>
                        ) : (
                          <>
                            <span className={`px-1.5 py-0.5 rounded ${c.hasLeft ? 'bg-slate-100 text-slate-400 line-through' : 'bg-emerald-50 text-[#1A4E26]'}`}>
                              Izq
                            </span>
                            <span className={`px-1.5 py-0.5 rounded ${c.hasRight ? 'bg-slate-100 text-slate-400 line-through' : 'bg-emerald-50 text-[#1A4E26]'}`}>
                              Der
                            </span>
                          </>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Posición */}
            {selectedParent && (
              <div className="bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#111111]">Posición bajo {selectedParent.nombre}:</span>
                  {selectedParent.rol === 'admin' ? (
                    <span className="px-3 py-1 rounded-lg bg-[#D4AF37]/20 text-[#92680A] text-xs font-bold">
                      ★ Frontal directo del Admin (multi-pierna)
                    </span>
                  ) : (
                    <div className="flex gap-2">
                      {(['izquierda', 'derecha'] as const).map((pos) => {
                        const occupied = pos === 'izquierda' ? selectedParent.hasLeft : selectedParent.hasRight;
                        return (
                          <button
                            key={pos}
                            type="button"
                            disabled={occupied}
                            onClick={() => { setSelectedPos(pos); setPreview(null); }}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold capitalize border transition-all ${
                              occupied
                                ? 'bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed line-through'
                                : selectedPos === pos
                                  ? 'bg-[#1A4E26] text-white border-[#1A4E26]'
                                  : 'bg-white text-[#111111] border-[#C8D8CB] hover:border-[#1A4E26]'
                            }`}
                          >
                            {pos === 'izquierda' ? '← Izquierda' : '→ Derecha'}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>

                <label className="flex items-start gap-2 text-xs text-[#374151] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncPatrocinador}
                    onChange={(e) => setSyncPatrocinador(e.target.checked)}
                    className="mt-0.5 rounded border-[#C8D8CB]"
                  />
                  <span>
                    También actualizar <strong>patrocinador directo</strong> (`patrocinador_id`) al nuevo padre (normalmente se deja desmarcado para respetar quién lo reclutó).
                  </span>
                </label>

                <button
                  type="button"
                  disabled={previewLoading}
                  onClick={() => void handleSimulate()}
                  className="w-full py-2.5 rounded-xl bg-[#111827] text-white text-xs font-bold hover:bg-[#1F2937] transition-all inline-flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <AlertTriangle size={14} className="text-amber-400" />
                  {previewLoading ? 'Analizando impacto en la red…' : 'Simular impacto antes de confirmar'}
                </button>
              </div>
            )}
          </div>

          {previewError && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3.5 text-red-700 text-xs flex items-start gap-2">
              <ShieldAlert size={16} className="shrink-0 mt-0.5" />
              <span>{previewError}</span>
            </div>
          )}

          {/* Paso 2: Reporte de Impacto */}
          {preview?.ok && (
            <div className="space-y-4 pt-2 border-t border-[#C8D8CB]">
              <p className="text-xs font-extrabold uppercase tracking-wider text-amber-800 flex items-center gap-1.5">
                <AlertTriangle size={14} className="text-amber-600" /> 2. Impacto real de esta reubicación
              </p>

              {/* Resumen numérico */}
              <div className="grid grid-cols-3 gap-2.5 text-center">
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3">
                  <p className="text-[10px] font-bold uppercase text-amber-800">Nodos que se mueven</p>
                  <p className="font-heading font-extrabold text-xl text-amber-900 mt-0.5">
                    {preview.subarbol_total_nodos ?? 1}
                  </p>
                  <p className="text-[10px] text-amber-700">
                    1 + {preview.subarbol_descendientes ?? 0} descendiente(s)
                  </p>
                </div>
                <div className="bg-blue-50 border border-blue-200 rounded-xl p-3">
                  <p className="text-[10px] font-bold uppercase text-blue-800">Cambio de nivel</p>
                  <p className="font-heading font-extrabold text-xl text-blue-900 mt-0.5">
                    N{preview.target?.nivel_actual} → N{preview.nuevo_nivel}
                  </p>
                  <p className="text-[10px] text-blue-700">
                    Delta {(preview.delta_nivel ?? 0) >= 0 ? `+${preview.delta_nivel}` : preview.delta_nivel}
                  </p>
                </div>
                <div className="bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl p-3">
                  <p className="text-[10px] font-bold uppercase text-[#6B7280]">Com. pendientes</p>
                  <p className="font-heading font-extrabold text-xl text-[#111111] mt-0.5">
                    {(preview.comisiones_pendientes_origen ?? 0) + (preview.comisiones_pendientes_benef ?? 0)}
                  </p>
                  <p className="text-[10px] text-[#6B7280]">No se borran</p>
                </div>
              </div>

              {/* Comparativa Uplines */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mb-2">
                    Uplines actuales (Antes)
                  </p>
                  {(preview.uplines_antes ?? []).length === 0 ? (
                    <p className="text-slate-400 italic">Sin uplines</p>
                  ) : (
                    <ul className="space-y-1">
                      {(preview.uplines_antes ?? []).slice(0, 6).map((u) => (
                        <li key={u.salto} className="flex items-center justify-between gap-2">
                          <span className="truncate text-slate-700">
                            <strong className="font-mono text-slate-500">N{u.salto}:</strong> {u.nombre}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">{u.codigo}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="bg-[#EBF4ED] border border-[#1A4E26]/30 rounded-xl p-3">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#1A4E26] mb-2">
                    Nuevos uplines (Después · comisiones futuras)
                  </p>
                  {(preview.uplines_despues ?? []).length === 0 ? (
                    <p className="text-[#6B7280] italic">Sin uplines</p>
                  ) : (
                    <ul className="space-y-1">
                      {(preview.uplines_despues ?? []).slice(0, 6).map((u) => (
                        <li key={u.salto} className="flex items-center justify-between gap-2">
                          <span className="truncate text-[#111111] font-medium">
                            <strong className="font-mono text-[#1A4E26]">N{u.salto}:</strong> {u.nombre}
                          </span>
                          <span className="font-mono text-[10px] text-[#1A4E26]">{u.codigo}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Advertencias explícitas */}
              <div className="bg-amber-50 border border-amber-300 rounded-xl p-4 space-y-1.5">
                <p className="text-xs font-extrabold text-amber-900">¿Qué afecta este cambio?</p>
                <ul className="list-disc pl-4 space-y-1 text-xs text-amber-900/90">
                  {(preview.advertencias ?? []).map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                  {syncPatrocinador && (
                    <li>
                      <strong>Patrocinador directo:</strong> también se actualizará `patrocinador_id` al nuevo padre seleccionado.
                    </li>
                  )}
                </ul>
              </div>

              {/* Motivo obligatorio */}
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-1.5">
                  Motivo de la reubicación (obligatorio para auditoría) *
                </label>
                <textarea
                  rows={2}
                  value={motivo}
                  onChange={(e) => setMotivo(e.target.value)}
                  placeholder="Ej: Corrección de ubicación inicial solicitada por liderazgo / reacomodo de rama..."
                  className="w-full bg-white border border-[#C8D8CB] rounded-xl px-3.5 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-amber-500 resize-none"
                />
              </div>

              <div className="flex gap-3">
                <button
                  type="button"
                  disabled={executing}
                  onClick={onClose}
                  className="flex-1 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:bg-[#F4F7F5]"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={executing || motivo.trim().length < 4}
                  onClick={() => void handleConfirmMove()}
                  className="flex-[1.6] py-3 rounded-xl bg-amber-600 text-white text-sm font-bold hover:bg-amber-700 disabled:opacity-50 inline-flex items-center justify-center gap-2 shadow-md"
                >
                  <CheckCircle2 size={15} />
                  {executing ? 'Reubicando nodo…' : 'Confirmar reubicación'}
                  <ArrowRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
