import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Search, ChevronRight, UserPlus, Sparkles, Clock, CheckCircle2, XCircle, FileCheck } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAdminBasePath } from '../../lib/useAdminBasePath';
import type { Afiliacion, EstadoAfiliacion } from '../../lib/types';
import DirectAfiliacionWizard from '../../components/DirectAfiliacionWizard';

type FilterTab = 'todas' | EstadoAfiliacion;

function estadoBadge(estado: string) {
  const map: Record<string, string> = {
    pendiente: 'bg-amber-50 text-amber-600 border border-amber-200',
    aprobada: 'bg-[#EBF4ED] text-[#1A4E26] border border-[#1A4E26]/30',
    rechazada: 'bg-red-50 text-red-600 border border-red-200',
  };
  return map[estado] ?? 'bg-[#F4F7F5] text-[#6B7280]';
}

function paqueteBadge(paquete: string) {
  const map: Record<string, string> = {
    basico: 'bg-[#F4F7F5] text-[#6B7280]',
    emprendedor: 'bg-[#EBF4ED] text-[#1A4E26]',
    lider: 'bg-[#D4AF37]/15 text-[#92680A]',
  };
  return map[paquete] ?? '';
}

const paqueteLabel: Record<string, string> = {
  basico: 'Básico',
  emprendedor: 'Emprendedor',
  lider: 'Líder',
};

function Spinner() {
  return (
    <div className="flex items-center justify-center py-16">
      <div className="w-8 h-8 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

const TABS: { key: FilterTab; label: string }[] = [
  { key: 'todas', label: 'Todas' },
  { key: 'pendiente', label: 'Pendientes' },
  { key: 'aprobada', label: 'Aprobadas' },
  { key: 'rechazada', label: 'Rechazadas' },
];

export default function Solicitudes() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // Detecta si estamos en /admin o /operaciones para que los links
  // a detalle no reboten al usuario de operaciones a su home.
  const basePath = useAdminBasePath();

  const [afiliaciones, setAfiliaciones] = useState<Afiliacion[]>([]);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<FilterTab>('todas');
  const [search, setSearch] = useState('');
  const [showDirectWizard, setShowDirectWizard] = useState(
    () => searchParams.get('nueva') === '1',
  );

  // Sincronizar si el usuario llega por enlace con ?nueva=1
  useEffect(() => {
    if (searchParams.get('nueva') === '1') {
      setShowDirectWizard(true);
    }
  }, [searchParams]);

  const loadAfiliaciones = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await supabase
        .from('afiliaciones')
        .select('*')
        .order('created_at', { ascending: false });
      setAfiliaciones((data ?? []) as Afiliacion[]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAfiliaciones();
  }, [loadAfiliaciones]);

  const counts = useMemo(() => {
    let pendiente = 0;
    let aprobada = 0;
    let rechazada = 0;
    for (const a of afiliaciones) {
      if (a.estado === 'pendiente') pendiente++;
      else if (a.estado === 'aprobada') aprobada++;
      else if (a.estado === 'rechazada') rechazada++;
    }
    return { todas: afiliaciones.length, pendiente, aprobada, rechazada };
  }, [afiliaciones]);

  const filtered = useMemo(() => {
    return afiliaciones.filter((a) => {
      if (tab !== 'todas' && a.estado !== tab) return false;
      if (!search.trim()) return true;
      const q = search.toLowerCase().trim();
      return (
        a.nombre_completo.toLowerCase().includes(q) ||
        a.cedula.includes(q) ||
        a.email.toLowerCase().includes(q) ||
        (a.username ?? '').toLowerCase().includes(q)
      );
    });
  }, [afiliaciones, tab, search]);

  function openDirectWizard() {
    setShowDirectWizard(true);
  }

  function closeDirectWizard() {
    setShowDirectWizard(false);
    if (searchParams.has('nueva')) {
      const next = new URLSearchParams(searchParams);
      next.delete('nueva');
      setSearchParams(next, { replace: true });
    }
  }

  // Modo Afiliación Directa (pantalla completa dentro del layout)
  if (showDirectWizard) {
    return (
      <DirectAfiliacionWizard
        basePath={basePath}
        onCancel={closeDirectWizard}
        onCompleted={() => {
          void loadAfiliaciones();
        }}
      />
    );
  }

  return (
    <div>
      {/* Header con botón de Afiliación Directa */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="font-heading font-bold text-2xl sm:text-3xl text-[#111111]">
            Solicitudes y Afiliación
          </h1>
          <p className="text-[#6B7280] text-sm mt-1">
            Revisa solicitudes web pendientes o afilia directamente a un nuevo distribuidor junto con el cliente
          </p>
        </div>

        <button
          type="button"
          onClick={openDirectWizard}
          className="inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-[#1A4E26] to-[#256B36] text-white text-sm font-bold hover:from-[#163F1E] hover:to-[#1F5A2D] shadow-[0_8px_20px_-6px_rgba(26,78,38,0.45)] transition-all shrink-0 cursor-pointer"
        >
          <UserPlus size={17} />
          Afiliar Directamente
        </button>
      </div>

      {/* KPIs rápidos */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-6">
        <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
            <Clock size={18} />
          </div>
          <div>
            <p className="text-[11px] text-[#6B7280] font-semibold">Pendientes</p>
            <p className="font-heading font-extrabold text-xl text-[#111111]">{counts.pendiente}</p>
          </div>
        </div>
        <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#EBF4ED] text-[#1A4E26] flex items-center justify-center shrink-0">
            <CheckCircle2 size={18} />
          </div>
          <div>
            <p className="text-[11px] text-[#6B7280] font-semibold">Aprobadas</p>
            <p className="font-heading font-extrabold text-xl text-[#1A4E26]">{counts.aprobada}</p>
          </div>
        </div>
        <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-red-50 text-red-600 flex items-center justify-center shrink-0">
            <XCircle size={18} />
          </div>
          <div>
            <p className="text-[11px] text-[#6B7280] font-semibold">Rechazadas</p>
            <p className="font-heading font-extrabold text-xl text-[#111111]">{counts.rechazada}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={openDirectWizard}
          className="text-left bg-gradient-to-br from-[#0F2E18] to-[#1A4E26] text-white rounded-2xl p-4 flex items-center gap-3 hover:brightness-110 transition-all cursor-pointer"
        >
          <div className="w-10 h-10 rounded-xl bg-[#D4AF37]/20 text-[#E8C94A] flex items-center justify-center shrink-0">
            <Sparkles size={18} />
          </div>
          <div className="min-w-0">
            <p className="text-[10px] uppercase tracking-wider font-extrabold text-[#E8C94A]">Atención presencial</p>
            <p className="font-heading font-bold text-sm truncate">Nueva afiliación →</p>
          </div>
        </button>
      </div>

      {/* Tabs + Buscador */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 mb-5">
        <div className="flex flex-wrap gap-1 bg-white border border-[#C8D8CB] rounded-xl p-1 w-fit">
          {TABS.map((t) => {
            const count = counts[t.key];
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`px-3.5 py-2 rounded-lg text-sm font-medium transition-all duration-200 inline-flex items-center gap-1.5 ${
                  tab === t.key
                    ? 'bg-[#1A4E26] text-white shadow-[0_0_8px_rgba(26,78,38,0.2)]'
                    : 'text-[#6B7280] hover:text-[#111111]'
                }`}
              >
                {t.label}
                <span
                  className={`text-[10px] font-bold px-1.5 py-0.5 rounded-full ${
                    tab === t.key
                      ? 'bg-white/20 text-white'
                      : t.key === 'pendiente' && count > 0
                      ? 'bg-amber-100 text-amber-700'
                      : 'bg-[#F4F7F5] text-[#6B7280]'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full md:max-w-sm">
          <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
          <input
            type="text"
            placeholder="Buscar por nombre, usuario, cédula o email..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full bg-white border border-[#C8D8CB] rounded-xl pl-10 pr-4 py-2.5 text-[#111111] text-sm placeholder-[#9CA3AF] focus:outline-none focus:border-[#1A4E26] transition-colors"
          />
        </div>
      </div>

      <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
        {loading ? (
          <Spinner />
        ) : filtered.length === 0 ? (
          <div className="px-6 py-16 text-center text-[#6B7280]">
            <FileCheck size={36} className="mx-auto mb-3 text-[#9CA3AF] opacity-50" />
            <p className="text-lg font-medium mb-1">No hay solicitudes</p>
            <p className="text-sm mb-5">No se encontraron registros con los filtros actuales.</p>
            <button
              type="button"
              onClick={openDirectWizard}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#1A4E26] text-white text-xs font-bold hover:bg-[#163F1E]"
            >
              <UserPlus size={14} /> Afiliar directamente ahora
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[#C8D8CB] bg-[#F4F7F5]">
                  {['Fecha', 'Nombre / Usuario', 'Email', 'Cédula', 'Paquete', 'Origen', 'Estado', ''].map((h, i) => (
                    <th key={i} className="px-5 py-3 text-left text-[#9CA3AF] text-xs font-semibold uppercase tracking-wider whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((a) => {
                  const isDirect = Boolean(a.notas_admin?.startsWith('Afiliación directa'));
                  return (
                    <tr
                      key={a.id}
                      onClick={() => navigate(`${basePath}/solicitudes/${a.id}`)}
                      className="border-b border-[#C8D8CB] hover:bg-[#F4F7F5] cursor-pointer transition-colors"
                    >
                      <td className="px-5 py-4 text-[#6B7280] whitespace-nowrap text-xs">
                        {new Date(a.created_at).toLocaleDateString('es-EC')}
                      </td>
                      <td className="px-5 py-4 whitespace-nowrap">
                        <p className="text-[#111111] font-medium">{a.nombre_completo}</p>
                        {a.username && (
                          <p className="text-[11px] font-mono text-[#1A4E26]">@{a.username}</p>
                        )}
                      </td>
                      <td className="px-5 py-4 text-[#6B7280] text-xs">{a.email}</td>
                      <td className="px-5 py-4 text-[#6B7280] font-mono text-xs">{a.cedula}</td>
                      <td className="px-5 py-4">
                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${paqueteBadge(a.paquete_seleccionado)}`}>
                          {paqueteLabel[a.paquete_seleccionado] ?? a.paquete_seleccionado}
                        </span>
                      </td>
                      <td className="px-5 py-4 whitespace-nowrap">
                        {isDirect ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#EBF4ED] text-[#1A4E26] border border-[#1A4E26]/25">
                            <Sparkles size={9} /> Directa
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F4F7F5] text-[#6B7280] border border-[#DCE7DF]">
                            Web
                          </span>
                        )}
                      </td>
                      <td className="px-5 py-4">
                        <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium capitalize ${estadoBadge(a.estado)}`}>
                          {a.estado}
                        </span>
                      </td>
                      <td className="px-5 py-4 text-[#9CA3AF]">
                        <ChevronRight size={16} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
