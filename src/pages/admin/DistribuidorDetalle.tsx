import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft, AlertCircle, Users, Network, ShoppingBag, DollarSign,
  Star, TrendingUp, Calendar, CheckCircle2, XCircle, User, Crown,
  ChevronDown, ChevronRight, ArrowUpRight, Award, Sparkles, KeyRound,
  Pencil, Copy, Check, GitBranch, Receipt, ExternalLink, Lock,
  FileText, GraduationCap, Activity, Eye, CreditCard, Gift,
} from 'lucide-react';
import { supabase, callEdgeFunction } from '../../lib/supabase';
import { useAuth } from '../../lib/auth';
import { useAdminBasePath } from '../../lib/useAdminBasePath';
import { displayName } from '../../lib/profile';
import { logger } from '../../lib/logger';
import { useToast } from '../../lib/toast';
import { planConfig, getRangoActual, getNextRango } from '../../data';
import type {
  Profile, Comision, Pedido, PedidoItem, NodoBinario, Afiliacion,
  PaqueteKey, EstadoDistribuidor, EstadoComision,
} from '../../lib/types';
import {
  comisionBadgeClass, comisionLabel,
  tipoComisionBadgeClass, tipoComisionLabel,
  pedidoBadgeClass, pedidoLabel,
} from '../../lib/badges';
import {
  formatEcDate, formatEcDateTime, formatEcMonthLabel,
  getCurrentEcMonth, getEcMonthBoundsIso, getEcMonthKey, isPastEcMonth,
} from '../../lib/ecuadorTime';
import { signVoucherPath } from '../../lib/vouchers';
import Modal from '../../components/Modal';
import ComisionDetalleModal from '../../components/ComisionDetalleModal';
import DevMoveNodeModal from '../../components/DevMoveNodeModal';

const DEFAULT_RESET_PASSWORD = 'Sumak2026@';

type DetailTab = 'resumen' | 'compras' | 'comisiones' | 'operaciones' | 'red' | 'afiliacion';

interface TreeNode extends NodoBinario {
  profile: Profile;
  children: TreeNode[];
}

interface PedidoFull extends Pedido {
  items: PedidoItem[];
}

interface ComisionExt extends Comision {
  origen_nombre?: string;
  origen_codigo?: string;
  beneficiario_nombre?: string;
  beneficiario_codigo?: string;
  pedido_numero?: number | null;
  pedido_total?: number | null;
}

interface PagoRow {
  id: string;
  pedido_id: string | null;
  afiliacion_id: string | null;
  provider: string | null;
  payment_method: string | null;
  transaction_id: string | null;
  amount: number | null;
  currency: string | null;
  status: string | null;
  created_at: string;
  paid_at: string | null;
}

interface AcademyEnrollmentRow {
  id: string;
  status: string;
  progress_percentage: number;
  enrolled_at: string;
  payment_status: string | null;
  payment_method: string | null;
  course?: { title?: string | null } | null;
}

interface AcademyRecipeRow {
  id: string;
  status: string;
  total_amount: number | null;
  payment_method: string | null;
  created_at: string;
}

interface AcademyDiplomaRow {
  id: string;
  diploma_number: string | null;
  verification_code: string | null;
  program_name: string | null;
  course_name: string | null;
  status: string;
  issued_at: string | null;
}

interface Stats {
  directos: number;
  redTotal: number;
  izquierdaCount: number;
  derechaCount: number;
  volumenIzq: number;
  volumenDer: number;
  pedidosTotales: number;
  totalCompradoHistorico: number;
  pedidosMes: number;
  totalCompradoMes: number;
  activacionMes: boolean;
  maxPedidoMes: number;
  totalComisionesGanadas: number;
  totalComisionesPendientes: number;
  totalComisionesRetenidas: number;
  totalComisionesCanceladas: number;
  comisionesAfiliacion: number;
  comisionesNivel: number;
  comisionesBinaria: number;
}

function Spinner() {
  return (
    <div className="flex items-center justify-center py-20">
      <div className="w-8 h-8 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

function countSubtree(node: TreeNode): number {
  return node.children.reduce((s, c) => s + 1 + countSubtree(c), 0);
}

function sumPuntos(node: TreeNode): number {
  return (node.profile.puntos ?? 0) + node.children.reduce((s, c) => s + sumPuntos(c), 0);
}

function notaLabel(p: Pick<Pedido, 'id' | 'numero_pedido'>): string {
  return p.numero_pedido
    ? `NV-${String(p.numero_pedido).padStart(6, '0')}`
    : `NV-${p.id.slice(0, 8).toUpperCase()}`;
}

function TreeBranches({ children, gap = 12, drop = 16 }: {
  children: React.ReactNode[];
  gap?: number;
  drop?: number;
}) {
  if (children.length === 0) return null;
  if (children.length === 1) {
    return (
      <div className="flex justify-center">
        <div className="relative" style={{ paddingTop: drop }}>
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-px bg-[#C8D8CB]" style={{ height: drop }} />
          {children[0]}
        </div>
      </div>
    );
  }
  return (
    <div className="flex justify-center" style={{ gap }}>
      {children.map((child, i) => {
        const isFirst = i === 0;
        const isLast = i === children.length - 1;
        return (
          <div key={i} className="relative" style={{ paddingTop: drop }}>
            <div
              className="absolute top-0 h-px bg-[#C8D8CB]"
              style={{ left: isFirst ? '50%' : -gap / 2, right: isLast ? '50%' : -gap / 2 }}
            />
            <div className="absolute top-0 left-1/2 -translate-x-1/2 w-px bg-[#C8D8CB]" style={{ height: drop }} />
            {child}
          </div>
        );
      })}
    </div>
  );
}

function MiniNode({ node, depth, maxDepth, isRoot }: {
  node: TreeNode;
  depth: number;
  maxDepth: number;
  isRoot?: boolean;
}) {
  if (depth > maxDepth) return null;
  const sinPerfil = !node.profile.nombre_completo;
  const isAdmin = node.profile.rol === 'admin';

  return (
    <div className="flex flex-col items-center">
      <div
        className={`border rounded-lg text-center transition-all w-28 p-1.5 ${
          isRoot
            ? 'border-2 border-[#1A4E26] bg-gradient-to-br from-[#EBF4ED] to-[#D5ECD9] shadow-sm'
            : isAdmin
              ? 'border-[#D4AF37] bg-gradient-to-br from-[#0F2E18] to-[#1A4E26]'
              : 'border-[#C8D8CB] bg-white'
        }`}
      >
        <div className={`flex items-center justify-center gap-1 ${isAdmin ? 'text-[#D4AF37]' : 'text-[#1A4E26]'}`}>
          {isAdmin ? <Crown size={10} /> : <User size={10} />}
          <p className="font-mono text-[9px] font-bold truncate">{node.profile.codigo_distribuidor ?? '—'}</p>
        </div>
        <p
          className={`text-[9px] font-bold leading-tight line-clamp-1 mt-0.5 ${
            isAdmin ? 'text-white' : sinPerfil ? 'text-[#9CA3AF] italic' : 'text-[#111111]'
          }`}
          title={displayName(node.profile)}
        >
          {sinPerfil ? 'Sin perfil' : displayName(node.profile)}
        </p>
        <div className="flex items-center justify-center gap-0.5 mt-0.5 text-[8px] font-bold text-[#D4AF37]">
          <Star size={7} />
          {node.profile.puntos ?? 0}
        </div>
      </div>

      {node.children.length > 0 && depth < maxDepth && (
        <TreeBranches gap={12} drop={16}>
          {node.children.map((child) => (
            <MiniNode key={child.id} node={child} depth={depth + 1} maxDepth={maxDepth} />
          ))}
        </TreeBranches>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// Pagina Principal
// ─────────────────────────────────────────────────────────────
export default function DistribuidorDetalle() {
  const basePath = useAdminBasePath();
  const { isAdmin } = useAuth();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();

  const [activeTab, setActiveTab] = useState<DetailTab>('resumen');
  const [profile, setProfile] = useState<Profile | null>(null);
  const [patrocinador, setPatrocinador] = useState<Profile | null>(null);
  const [allProfilesList, setAllProfilesList] = useState<Profile[]>([]);

  const [pedidos, setPedidos] = useState<PedidoFull[]>([]);
  const [comisionesGanadas, setComisionesGanadas] = useState<ComisionExt[]>([]);
  const [comisionesGeneradas, setComisionesGeneradas] = useState<ComisionExt[]>([]);
  const [pagos, setPagos] = useState<PagoRow[]>([]);
  const [afiliacion, setAfiliacion] = useState<Afiliacion | null>(null);
  const [enrollments, setEnrollments] = useState<AcademyEnrollmentRow[]>([]);
  const [recipes, setRecipes] = useState<AcademyRecipeRow[]>([]);
  const [diplomas, setDiplomas] = useState<AcademyDiplomaRow[]>([]);

  const [stats, setStats] = useState<Stats | null>(null);
  const [rootNode, setRootNode] = useState<TreeNode | null>(null);
  const [afiliados, setAfiliados] = useState<TreeNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [toggling, setToggling] = useState(false);

  // UI sub-states
  const [maxDepth, setMaxDepth] = useState(4);
  const [showAfiliados, setShowAfiliados] = useState(false);
  const [expandedPedidos, setExpandedPedidos] = useState<Set<string>>(new Set());
  const [comFilterEstado, setComFilterEstado] = useState<EstadoComision | 'todas'>('todas');
  const [detalleComisionId, setDetalleComisionId] = useState<string | null>(null);
  const [openingDocKey, setOpeningDocKey] = useState<string | null>(null);

  // Admin Modals: Reset Password
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetPasswordInput, setResetPasswordInput] = useState(DEFAULT_RESET_PASSWORD);
  const [resetMotivo, setResetMotivo] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetResult, setResetResult] = useState<{
    password: string;
    userName: string;
    userEmail: string;
  } | null>(null);
  const [copiedPwd, setCopiedPwd] = useState(false);

  // Admin Modals: Edit User Profile
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editForm, setEditForm] = useState({
    nombre_completo: '',
    cedula: '',
    username: '',
    email: '',
    telefono: '',
    ciudad: '',
    direccion: '',
    codigo_distribuidor: '',
    paquete: '' as '' | PaqueteKey,
    puntos: '0',
    estado: 'activo' as EstadoDistribuidor,
    patrocinador_id: '',
    motivo: '',
  });
  const [patSearch, setPatSearch] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState('');

  // Admin Modal: Dev Move Node
  const [devMoveOpen, setDevMoveOpen] = useState(false);

  const loadAll = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    try {
      const uid = id;
      const { startIso, endIso } = getEcMonthBoundsIso(getCurrentEcMonth());

      const [
        profileRes,
        comGanadasRes,
        comGeneradasRes,
        pedidosRes,
        hijosRes,
        pagosRes,
        enrollRes,
        recipeRes,
        diplomaRes,
      ] = await Promise.all([
        supabase.from('profiles').select('*').eq('id', uid).single(),
        supabase
          .from('comisiones')
          .select('*, origen:profiles!origen_id(nombre_completo, codigo_distribuidor), pedido:pedidos!pedido_id(numero_pedido, total)')
          .eq('beneficiario_id', uid)
          .order('created_at', { ascending: false }),
        supabase
          .from('comisiones')
          .select('*, beneficiario:profiles!beneficiario_id(nombre_completo, codigo_distribuidor), pedido:pedidos!pedido_id(numero_pedido, total)')
          .eq('origen_id', uid)
          .order('created_at', { ascending: false }),
        supabase
          .from('pedidos')
          .select('*, items:pedido_items(*)')
          .eq('distribuidor_id', uid)
          .order('created_at', { ascending: false }),
        supabase.from('profiles').select('id, fecha_aprobacion, fecha_registro').eq('patrocinador_id', uid),
        supabase.from('pagos').select('*').eq('user_id', uid).order('created_at', { ascending: false }),
        supabase
          .from('academy_enrollments')
          .select('id, status, progress_percentage, enrolled_at, payment_status, payment_method, course:course_id(title)')
          .eq('user_id', uid)
          .order('enrolled_at', { ascending: false }),
        supabase
          .from('academy_recipe_purchases')
          .select('id, status, total_amount, payment_method, created_at')
          .eq('user_id', uid)
          .order('created_at', { ascending: false }),
        supabase
          .from('academy_diploma_issuances')
          .select('id, diploma_number, verification_code, program_name, course_name, status, issued_at')
          .eq('user_id', uid)
          .order('issued_at', { ascending: false }),
      ]);

      const p = profileRes.data as Profile | null;
      setProfile(p);
      if (!p) {
        setLoading(false);
        return;
      }

      // Cargar patrocinador y afiliación original en paralelo
      const [patRes, afilByEmailRes, afilByCedulaRes] = await Promise.all([
        p.patrocinador_id
          ? supabase.from('profiles').select('*').eq('id', p.patrocinador_id).maybeSingle()
          : Promise.resolve({ data: null }),
        p.email
          ? supabase.from('afiliaciones').select('*').ilike('email', p.email).order('created_at', { ascending: false }).limit(1)
          : Promise.resolve({ data: [] }),
        p.cedula
          ? supabase.from('afiliaciones').select('*').eq('cedula', p.cedula).order('created_at', { ascending: false }).limit(1)
          : Promise.resolve({ data: [] }),
      ]);

      setPatrocinador((patRes.data as Profile | null) ?? null);
      const foundAfil = ((afilByEmailRes.data ?? [])[0] ?? (afilByCedulaRes.data ?? [])[0] ?? null) as Afiliacion | null;
      setAfiliacion(foundAfil);

      const mapCom = (rows: unknown[]): ComisionExt[] =>
        rows.map((raw) => {
          const r = raw as Record<string, unknown>;
          const ori = r.origen as { nombre_completo?: string; codigo_distribuidor?: string } | null;
          const ben = r.beneficiario as { nombre_completo?: string; codigo_distribuidor?: string } | null;
          const ped = r.pedido as { numero_pedido?: number | null; total?: number | null } | null;
          return {
            ...(r as unknown as Comision),
            origen_nombre: ori?.nombre_completo ?? '',
            origen_codigo: ori?.codigo_distribuidor ?? '',
            beneficiario_nombre: ben?.nombre_completo ?? '',
            beneficiario_codigo: ben?.codigo_distribuidor ?? '',
            pedido_numero: ped?.numero_pedido ?? null,
            pedido_total: ped?.total ?? null,
          };
        });

      const ganadas = mapCom(comGanadasRes.data ?? []);
      const generadas = mapCom(comGeneradasRes.data ?? []);
      const allPedidos = ((pedidosRes.data ?? []) as PedidoFull[]).map((pe) => ({
        ...pe,
        items: pe.items ?? [],
      }));

      setComisionesGanadas(ganadas);
      setComisionesGeneradas(generadas);
      setPedidos(allPedidos);
      setPagos((pagosRes.data ?? []) as PagoRow[]);
      setEnrollments((enrollRes.data ?? []) as unknown as AcademyEnrollmentRow[]);
      setRecipes((recipeRes.data ?? []) as AcademyRecipeRow[]);
      setDiplomas((diplomaRes.data ?? []) as AcademyDiplomaRow[]);

      // Sub-árbol binario
      const { data: myNode } = await supabase
        .from('red_binaria')
        .select('*')
        .eq('distribuidor_id', uid)
        .maybeSingle();

      let myTreeNode: TreeNode | null = null;
      const flatSubtree: TreeNode[] = [];

      const { data: allProfilesData } = await supabase
        .from('profiles')
        .select('id, nombre_completo, username, codigo_distribuidor, rol, estado, paquete, puntos, email, cedula, telefono, direccion, ciudad, codigo_patrocinador, patrocinador_id, avatar_url, fecha_registro, fecha_aprobacion')
        .order('nombre_completo', { ascending: true });
      const allProfs = (allProfilesData ?? []) as Profile[];
      setAllProfilesList(allProfs);

      if (myNode) {
        const { data: allNodes } = await supabase.from('red_binaria').select('*').limit(5000);
        const nodes = (allNodes ?? []) as NodoBinario[];
        const profileMap = new Map<string, Profile>();
        for (const pr of allProfs) profileMap.set(pr.id, pr);
        profileMap.set(p.id, p);

        const nodeMap = new Map<string, TreeNode>();
        for (const n of nodes) {
          const prof = profileMap.get(n.distribuidor_id);
          if (!prof) continue;
          nodeMap.set(n.id, { ...(n as TreeNode), profile: prof, children: [] });
        }
        for (const [, node] of nodeMap) {
          if (node.padre_id) {
            const parent = nodeMap.get(node.padre_id);
            if (parent) parent.children.push(node);
          }
        }
        myTreeNode = nodeMap.get(myNode.id) ?? null;
        if (myTreeNode) {
          const collect = (n: TreeNode) => {
            for (const c of n.children) { flatSubtree.push(c); collect(c); }
          };
          collect(myTreeNode);
        }
      }

      setRootNode(myTreeNode);
      setAfiliados(flatSubtree);

      // Estadísticas reales (SIN truncamiento + zona horaria Ecuador!)
      const startMs = new Date(startIso).getTime();
      const endMs = new Date(endIso).getTime();
      const pedidosValidos = allPedidos.filter((pe) => pe.estado !== 'cancelado');
      const pedidosMes = pedidosValidos.filter((pe) => {
        const t = new Date(pe.created_at).getTime();
        return t >= startMs && t < endMs;
      });
      const pedidosMesCalif = pedidosMes.filter((pe) => ['procesando', 'enviado', 'entregado'].includes(pe.estado));
      const maxPedidoMes = pedidosMesCalif.length === 0 ? 0 : Math.max(...pedidosMesCalif.map((pe) => Number(pe.total)));

      const leftChild = myTreeNode?.children.find((c) => c.posicion === 'izquierda');
      const rightChild = myTreeNode?.children.find((c) => c.posicion === 'derecha');
      const izquierdaCount = leftChild ? 1 + countSubtree(leftChild) : 0;
      const derechaCount = rightChild ? 1 + countSubtree(rightChild) : 0;
      const volumenIzq = leftChild ? sumPuntos(leftChild) : 0;
      const volumenDer = rightChild ? sumPuntos(rightChild) : 0;
      const redTotal = myTreeNode ? countSubtree(myTreeNode) : 0;

      const directosMes = ((hijosRes.data ?? []) as { fecha_aprobacion: string | null; fecha_registro: string | null }[])
        .filter((h) => {
          const dateStr = h.fecha_aprobacion ?? h.fecha_registro;
          if (!dateStr) return false;
          const t = new Date(dateStr).getTime();
          return t >= startMs && t < endMs;
        }).length;

      const ganadasActivas = ganadas.filter((c) => c.estado !== 'cancelado');

      setStats({
        directos: directosMes,
        redTotal,
        izquierdaCount,
        derechaCount,
        volumenIzq,
        volumenDer,
        pedidosTotales: pedidosValidos.length,
        totalCompradoHistorico: pedidosValidos.reduce((s, pe) => s + Number(pe.total), 0),
        pedidosMes: pedidosMes.length,
        totalCompradoMes: pedidosMes.reduce((s, pe) => s + Number(pe.total), 0),
        activacionMes: maxPedidoMes >= planConfig.minActivacionMensual,
        maxPedidoMes,
        totalComisionesGanadas: ganadas.filter((c) => c.estado === 'pagado').reduce((s, c) => s + Number(c.monto), 0),
        totalComisionesPendientes: ganadas.filter((c) => c.estado === 'pendiente').reduce((s, c) => s + Number(c.monto), 0),
        totalComisionesRetenidas: ganadas.filter((c) => c.estado === 'retenida').reduce((s, c) => s + Number(c.monto), 0),
        totalComisionesCanceladas: ganadas.filter((c) => c.estado === 'cancelado').reduce((s, c) => s + Number(c.monto), 0),
        comisionesAfiliacion: ganadasActivas.filter((c) => c.tipo === 'afiliacion').reduce((s, c) => s + Number(c.monto), 0),
        comisionesNivel: ganadasActivas.filter((c) => c.tipo === 'nivel').reduce((s, c) => s + Number(c.monto), 0),
        comisionesBinaria: ganadasActivas.filter((c) => c.tipo === 'binaria').reduce((s, c) => s + Number(c.monto), 0),
      });
    } catch (err) {
      logger.error('DistribuidorDetalle loadAll error', err);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function openSignedDocument(rawPath: string, defaultBucket: 'pedidos-vouchers' | 'pedidos-envios' | 'documentos-afiliacion', key: string) {
    setOpeningDocKey(key);
    try {
      const url = await signVoucherPath(rawPath, defaultBucket, true);
      if (!url) throw new Error('No se pudo generar el enlace del documento.');
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No pudimos abrir el documento.');
    } finally {
      setOpeningDocKey(null);
    }
  }

  async function toggleEstado() {
    if (!profile || !id) return;
    setToggling(true);
    try {
      const newEstado: EstadoDistribuidor = profile.estado === 'activo' ? 'suspendido' : 'activo';
      const { error } = await supabase.rpc('admin_set_distribuidor_estado', {
        p_id: id,
        p_estado: newEstado,
      });
      if (error) throw error;
      setProfile({ ...profile, estado: newEstado });
      toast.success(`Usuario ${newEstado === 'activo' ? 'activado' : 'suspendido'}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'No se pudo cambiar el estado.');
    } finally {
      setToggling(false);
    }
  }

  async function handleResetPassword() {
    if (!profile || !id) return;
    const pwd = resetPasswordInput.trim() || DEFAULT_RESET_PASSWORD;
    if (pwd.length < 8) {
      toast.error('La contraseña debe tener al menos 8 caracteres.');
      return;
    }
    setResetting(true);
    try {
      const res = await callEdgeFunction<{
        ok: boolean;
        password_applied: string;
        user_name: string;
        user_email: string;
      }>('admin-user-manage', {
        target_user_id: id,
        action: 'reset_password',
        new_password: pwd,
        motivo: resetMotivo.trim() || 'Reset de contraseña por administrador',
      });
      setResetModalOpen(false);
      setResetResult({
        password: res.password_applied,
        userName: res.user_name,
        userEmail: res.user_email,
      });
      setCopiedPwd(false);
      toast.success(`Contraseña cambiada correctamente a ${res.password_applied}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Error al resetear contraseña.');
    } finally {
      setResetting(false);
    }
  }

  function openEditModal() {
    if (!profile) return;
    setEditForm({
      nombre_completo: profile.nombre_completo ?? '',
      cedula: profile.cedula ?? '',
      username: profile.username ?? '',
      email: profile.email ?? '',
      telefono: profile.telefono ?? '',
      ciudad: profile.ciudad ?? '',
      direccion: profile.direccion ?? '',
      codigo_distribuidor: profile.codigo_distribuidor ?? '',
      paquete: profile.paquete ?? '',
      puntos: String(profile.puntos ?? 0),
      estado: profile.estado,
      patrocinador_id: profile.patrocinador_id ?? '',
      motivo: '',
    });
    setPatSearch('');
    setEditError('');
    setEditModalOpen(true);
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || !id) return;
    setEditError('');
    setSavingEdit(true);
    try {
      const pts = Number(editForm.puntos);
      if (!Number.isFinite(pts) || pts < 0 || !Number.isInteger(pts)) {
        setEditError('Los puntos deben ser un entero mayor o igual a 0.');
        setSavingEdit(false);
        return;
      }

      await callEdgeFunction('admin-user-manage', {
        target_user_id: id,
        action: 'update_profile',
        new_email: editForm.email.trim(),
        motivo: editForm.motivo.trim() || 'Edición de perfil por administrador',
        profile: {
          nombre_completo: editForm.nombre_completo.trim() || null,
          cedula: editForm.cedula.trim() || null,
          username: editForm.username.trim() || null,
          telefono: editForm.telefono.trim() || null,
          ciudad: editForm.ciudad.trim() || null,
          direccion: editForm.direccion.trim() || null,
          codigo_distribuidor: editForm.codigo_distribuidor.trim() || null,
          paquete: editForm.paquete || null,
          puntos: pts,
          estado: editForm.estado,
          patrocinador_id: editForm.patrocinador_id || null,
        },
      });

      toast.success('Datos del usuario actualizados correctamente.');
      setEditModalOpen(false);
      await loadAll();
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Error guardando los cambios.');
    } finally {
      setSavingEdit(false);
    }
  }

  function togglePedidoExpand(pedidoId: string) {
    setExpandedPedidos((prev) => {
      const next = new Set(prev);
      if (next.has(pedidoId)) next.delete(pedidoId);
      else next.add(pedidoId);
      return next;
    });
  }

  const rango = useMemo(() => (stats ? getRangoActual(stats.directos) : null), [stats]);
  const nextRango = useMemo(() => (stats ? getNextRango(stats.directos) : null), [stats]);
  const progresoActivacion = useMemo(
    () => (stats ? Math.min(100, (stats.maxPedidoMes / planConfig.minActivacionMensual) * 100) : 0),
    [stats],
  );

  const filteredComGanadas = useMemo(
    () => (comFilterEstado === 'todas' ? comisionesGanadas : comisionesGanadas.filter((c) => c.estado === comFilterEstado)),
    [comisionesGanadas, comFilterEstado],
  );

  const filteredPatrocinadores = useMemo(() => {
    const q = patSearch.toLowerCase().trim();
    return allProfilesList
      .filter((p) => p.id !== id)
      .filter((p) =>
        !q ||
        (p.nombre_completo ?? '').toLowerCase().includes(q) ||
        (p.codigo_distribuidor ?? '').toLowerCase().includes(q) ||
        (p.username ?? '').toLowerCase().includes(q),
      )
      .slice(0, 60);
  }, [allProfilesList, id, patSearch]);

  if (loading) return <Spinner />;
  if (!profile) return <div className="text-center py-20 text-[#6B7280]">Distribuidor no encontrado.</div>;

  const paqueteLabel: Record<string, string> = {
    basico: 'Básico',
    emprendedor: 'Emprendedor',
    lider: 'Líder',
  };
  const monthLabel = formatEcMonthLabel(getCurrentEcMonth());
  const monthName = monthLabel.split(' ')[0].toLowerCase();

  const TABS: { key: DetailTab; label: string; count?: number; icon: React.ReactNode }[] = [
    { key: 'resumen', label: 'Resumen y Perfil', icon: <User size={13} /> },
    { key: 'compras', label: 'Compras y Pedidos', count: pedidos.length, icon: <ShoppingBag size={13} /> },
    { key: 'comisiones', label: 'Comisiones Ganadas', count: comisionesGanadas.length, icon: <DollarSign size={13} /> },
    { key: 'operaciones', label: 'Operaciones y Red Generada', count: comisionesGeneradas.length + pagos.length, icon: <Activity size={13} /> },
    { key: 'red', label: 'Red Binaria', count: stats?.redTotal ?? 0, icon: <Network size={13} /> },
    { key: 'afiliacion', label: 'Afiliación y Academia', count: enrollments.length + recipes.length + diplomas.length, icon: <GraduationCap size={13} /> },
  ];

  return (
    <div className="space-y-4">
      {/* ── Header + Barra de acciones Admin ── */}
      <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div className="flex items-start gap-3 min-w-0">
            <button
              onClick={() => navigate(`${basePath}/distribuidores`)}
              className="mt-1 p-1.5 rounded-lg text-[#6B7280] hover:text-[#111111] hover:bg-[#F4F7F5] transition-colors shrink-0"
            >
              <ArrowLeft size={18} />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="font-heading font-extrabold text-xl text-[#111111] truncate">
                  {profile.nombre_completo ?? displayName(profile)}
                </h1>
                <span className="font-mono text-xs text-[#1A4E26] font-bold bg-[#EBF4ED] px-2 py-0.5 rounded-md">
                  {profile.codigo_distribuidor ?? '—'}
                </span>
                {profile.username && <span className="text-[#6B7280] text-xs font-semibold">@{profile.username}</span>}
                <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold capitalize ${
                  profile.estado === 'activo'
                    ? 'bg-[#EBF4ED] text-[#1A4E26] border border-[#1A4E26]/30'
                    : 'bg-red-50 text-red-600 border border-red-200'
                }`}>
                  {profile.estado}
                </span>
                {profile.paquete && (
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#92680A] bg-[#D4AF37]/15 border border-[#D4AF37]/35 rounded-full px-2 py-0.5">
                    {paqueteLabel[profile.paquete]}
                  </span>
                )}
                {rango && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#D4AF37]/10 text-[#92680A] border border-[#D4AF37]/30">
                    <Award size={10} /> {rango.rango} · {monthName}
                  </span>
                )}
                {stats?.activacionMes ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#EBF4ED] text-[#1A4E26] border border-[#1A4E26]/30">
                    <CheckCircle2 size={10} /> Activo {monthName}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                    <XCircle size={10} /> Inactivo {monthName}
                  </span>
                )}
              </div>
              <p className="text-xs text-[#6B7280] mt-1">
                {profile.email} {profile.cedula ? `· CI ${profile.cedula}` : ''} {profile.telefono ? `· ${profile.telefono}` : ''}
              </p>
            </div>
          </div>

          {/* Acciones Admin vs Solo lectura Operaciones */}
          {isAdmin ? (
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={openEditModal}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#EBF4ED] border border-[#1A4E26]/30 text-[#1A4E26] text-xs font-bold hover:bg-[#D9ECD9] transition-all"
              >
                <Pencil size={13} /> Editar usuario
              </button>
              <button
                type="button"
                onClick={() => {
                  setResetPasswordInput(DEFAULT_RESET_PASSWORD);
                  setResetMotivo('');
                  setResetModalOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 text-xs font-bold hover:bg-amber-100 transition-all"
              >
                <KeyRound size={13} /> Resetear contraseña
              </button>
              {profile.rol !== 'admin' && rootNode && (
                <button
                  type="button"
                  onClick={() => setDevMoveOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#111827] text-amber-300 text-xs font-bold hover:bg-[#1F2937] transition-all"
                >
                  <GitBranch size={13} /> Reubicar en Red
                </button>
              )}
              <button
                type="button"
                onClick={() => void toggleEstado()}
                disabled={toggling}
                className={`px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                  profile.estado === 'activo'
                    ? 'bg-red-600 hover:bg-red-700 text-white'
                    : 'bg-[#1A4E26] hover:bg-[#163F1E] text-white'
                } disabled:opacity-60`}
              >
                {toggling ? '…' : profile.estado === 'activo' ? 'Suspender' : 'Activar'}
              </button>
            </div>
          ) : (
            <span className="px-2.5 py-1 rounded-lg text-[10px] font-bold uppercase tracking-widest text-[#6B7280] bg-[#F4F7F5] border border-[#C8D8CB]">
              Vista de Operaciones (solo lectura)
            </span>
          )}
        </div>

        {/* Barra de Tabs */}
        <div className="flex gap-1.5 pt-3 border-t border-[#E5ECE7] overflow-x-auto">
          {TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setActiveTab(t.key)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                activeTab === t.key
                  ? 'bg-[#1A4E26] text-white shadow-xs'
                  : 'bg-[#F4F7F5] text-[#6B7280] hover:text-[#111111]'
              }`}
            >
              {t.icon}
              {t.label}
              {t.count !== undefined && (
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${
                  activeTab === t.key ? 'bg-white/20 text-white' : 'bg-white text-[#1A4E26] border border-[#C8D8CB]'
                }`}>
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      {/* ═══════════════════════════════════════════════════════════
          TAB 1: RESUMEN Y PERFIL
         ═══════════════════════════════════════════════════════════ */}
      {activeTab === 'resumen' && stats && (
        <div className="space-y-4">
          {/* KPI strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
            {[
              { label: 'Directos mes', value: String(stats.directos), color: 'text-[#1A4E26]', bg: 'bg-[#EBF4ED]', icon: <Users size={12} /> },
              { label: 'Red total', value: String(stats.redTotal), color: 'text-[#1A4E26]', bg: 'bg-[#EBF4ED]', icon: <Network size={12} /> },
              { label: 'Izq / Der', value: `${stats.izquierdaCount} / ${stats.derechaCount}`, color: 'text-[#1A4E26]', bg: 'bg-white', icon: <GitBranch size={12} /> },
              { label: 'Puntos', value: `★ ${profile.puntos ?? 0}`, color: 'text-[#D4AF37]', bg: 'bg-[#FFFDF5]', icon: <Star size={12} /> },
              { label: 'Compras', value: `$${stats.totalCompradoHistorico.toFixed(0)}`, color: 'text-blue-600', bg: 'bg-white', icon: <ShoppingBag size={12} /> },
              { label: 'Pendientes', value: `$${stats.totalComisionesPendientes.toFixed(2)}`, color: 'text-amber-600', bg: 'bg-amber-50/50', icon: <DollarSign size={12} /> },
              { label: 'Retenidas', value: `$${stats.totalComisionesRetenidas.toFixed(2)}`, color: 'text-slate-600', bg: 'bg-slate-50', icon: <Lock size={12} /> },
              { label: 'Pagadas', value: `$${stats.totalComisionesGanadas.toFixed(2)}`, color: 'text-[#1A4E26]', bg: 'bg-[#EBF4ED]/50', icon: <CheckCircle2 size={12} /> },
            ].map((s) => (
              <div key={s.label} className={`border border-[#C8D8CB] rounded-xl p-3 ${s.bg}`}>
                <div className={`flex items-center gap-1 mb-1 ${s.color}`}>
                  {s.icon}
                  <p className="text-[9px] uppercase tracking-wider font-bold truncate">{s.label}</p>
                </div>
                <p className="font-heading font-extrabold text-sm sm:text-base text-[#111111] truncate">{s.value}</p>
              </div>
            ))}
          </div>

          {/* Activación del mes Ecuador */}
          <div className={`rounded-2xl px-4 py-3 border flex items-center gap-3 flex-wrap ${
            stats.activacionMes ? 'border-[#1A4E26]/30 bg-[#EBF4ED]' : 'border-amber-300 bg-[#FFF8E6]'
          }`}>
            <Calendar size={15} className={stats.activacionMes ? 'text-[#1A4E26]' : 'text-amber-600'} />
            <span className={`text-xs font-bold ${stats.activacionMes ? 'text-[#1A4E26]' : 'text-amber-800'}`}>
              Activación {monthLabel} (Ecuador): ${stats.maxPedidoMes.toFixed(2)} / ${planConfig.minActivacionMensual.toFixed(2)}
            </span>
            <div className="flex-1 min-w-[140px] h-2 rounded-full overflow-hidden bg-white border border-[#C8D8CB]/60">
              <div
                className="h-full rounded-full transition-all"
                style={{
                  width: `${progresoActivacion}%`,
                  background: stats.activacionMes ? 'linear-gradient(90deg, #1A4E26, #D4AF37)' : 'linear-gradient(90deg, #F59E0B, #FBBF24)',
                }}
              />
            </div>
            <span className="text-xs text-[#6B7280] font-medium">
              {stats.pedidosMes} pedido(s) · ${stats.totalCompradoMes.toFixed(2)} este mes
            </span>
          </div>

          {/* Info personal + Patrocinador + Comisiones */}
          <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
            <div className="lg:col-span-2 bg-white border border-[#C8D8CB] rounded-2xl p-5">
              <h2 className="text-[10px] uppercase tracking-widest text-[#9CA3AF] font-bold mb-3 flex items-center gap-1.5">
                <User size={12} className="text-[#1A4E26]" /> Información Personal y Acceso
              </h2>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs">
                {[
                  { label: 'Nombre completo', value: profile.nombre_completo ?? '—' },
                  { label: 'Usuario (@)', value: profile.username ? `@${profile.username}` : '—' },
                  { label: 'Email (login)', value: profile.email },
                  { label: 'Cédula (login)', value: profile.cedula ?? '—' },
                  { label: 'Teléfono', value: profile.telefono ?? '—' },
                  { label: 'Ciudad', value: profile.ciudad ?? '—' },
                  { label: 'Dirección', value: profile.direccion ?? '—' },
                  { label: 'Fecha registro', value: formatEcDate(profile.fecha_registro) },
                  { label: 'Fecha aprobación', value: formatEcDate(profile.fecha_aprobacion) },
                  { label: 'Volumen Izq / Der', value: `★${stats.volumenIzq} / ★${stats.volumenDer}` },
                ].map(({ label, value }) => (
                  <div key={label} className="min-w-0">
                    <dt className="text-[#9CA3AF] text-[9px] font-bold uppercase tracking-wider">{label}</dt>
                    <dd className="text-[#111111] font-medium text-xs truncate mt-0.5" title={String(value)}>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>

            <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 space-y-4">
              <div>
                <h2 className="text-[10px] uppercase tracking-widest text-[#9CA3AF] font-bold mb-2.5 flex items-center gap-1.5">
                  <ArrowUpRight size={12} className="text-[#1A4E26]" /> Patrocinador Directo
                </h2>
                {patrocinador ? (
                  <button
                    onClick={() => navigate(`${basePath}/distribuidores/${patrocinador.id}`)}
                    className="w-full text-left bg-[#F4F7F5] hover:bg-[#EBF4ED] border border-[#C8D8CB] rounded-xl p-3 transition-colors"
                  >
                    <p className="text-[#111111] font-bold text-xs truncate">{displayName(patrocinador)}</p>
                    <p className="text-[#1A4E26] font-mono text-[10px] font-bold mt-0.5">{patrocinador.codigo_distribuidor ?? '—'}</p>
                    <p className="text-[#9CA3AF] text-[10px] mt-1 inline-flex items-center gap-1">
                      Ver perfil <ChevronRight size={10} />
                    </p>
                  </button>
                ) : (
                  <div className="text-[#6B7280] text-xs bg-[#F4F7F5] rounded-xl p-3">Sin patrocinador registrado.</div>
                )}
              </div>

              {rango && (
                <div className="pt-3 border-t border-[#E5ECE7]">
                  <p className="text-[10px] uppercase tracking-widest text-[#9CA3AF] font-bold mb-1">Rango del mes</p>
                  <p className="font-heading font-bold text-base text-[#92680A]">{rango.rango}</p>
                  <p className="text-[11px] text-[#6B7280] mt-0.5">
                    {nextRango ? `${stats.directos}/${nextRango.personasDirectas} directos para ${nextRango.rango}` : 'Rango máximo alcanzado'}
                  </p>
                </div>
              )}
            </div>

            <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5">
              <h2 className="text-[10px] uppercase tracking-widest text-[#9CA3AF] font-bold mb-3 flex items-center gap-1.5">
                <Sparkles size={12} className="text-[#D4AF37]" /> Balance de Comisiones (Real)
              </h2>
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#1A4E26] font-bold">Pagadas</span>
                  <span className="text-[#1A4E26] font-extrabold">${stats.totalComisionesGanadas.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-amber-600 font-bold">Pendientes</span>
                  <span className="text-amber-600 font-extrabold">${stats.totalComisionesPendientes.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600 font-bold">Retenidas</span>
                  <span className="text-slate-700 font-extrabold">${stats.totalComisionesRetenidas.toFixed(2)}</span>
                </div>
                <div className="pt-2 mt-2 border-t border-[#E5ECE7] space-y-1.5 text-[11px]">
                  <div className="flex justify-between">
                    <span className="text-[#6B7280]">Por afiliación</span>
                    <span className="text-blue-600 font-bold">${stats.comisionesAfiliacion.toFixed(2)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#6B7280]">Por nivel (N1–N14)</span>
                    <span className="text-[#92680A] font-bold">${stats.comisionesNivel.toFixed(2)}</span>
                  </div>
                  {stats.comisionesBinaria > 0 && (
                    <div className="flex justify-between">
                      <span className="text-[#6B7280]">Binaria</span>
                      <span className="text-purple-600 font-bold">${stats.comisionesBinaria.toFixed(2)}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════
          TAB 2: TODAS LAS COMPRAS Y PEDIDOS (DETALLADO)
         ═══════════════════════════════════════════════════════════ */}
      {activeTab === 'compras' && (
        <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#C8D8CB] bg-[#F4F7F5] flex items-center justify-between flex-wrap gap-2">
            <div>
              <h2 className="font-heading font-bold text-sm text-[#111111]">
                Historial Completo de Compras ({pedidos.length})
              </h2>
              <p className="text-xs text-[#6B7280]">
                Total histórico válido: <strong className="text-[#1A4E26]">${(stats?.totalCompradoHistorico ?? 0).toFixed(2)}</strong> · Haz clic en un pedido para expandir los productos.
              </p>
            </div>
          </div>

          {pedidos.length === 0 ? (
            <div className="py-14 text-center text-sm text-[#6B7280]">Este usuario no tiene pedidos registrados.</div>
          ) : (
            <div className="divide-y divide-[#E5ECE7]">
              {pedidos.map((p) => {
                const isExp = expandedPedidos.has(p.id);
                return (
                  <div key={p.id} className="p-4 sm:p-5 hover:bg-[#FAFBFA] transition-colors">
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <button
                        type="button"
                        onClick={() => togglePedidoExpand(p.id)}
                        className="flex items-start gap-2.5 text-left flex-1 min-w-[220px]"
                      >
                        <span className="mt-0.5 text-[#6B7280]">
                          {isExp ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                        </span>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="font-mono font-extrabold text-sm text-[#111111]">{notaLabel(p)}</span>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${pedidoBadgeClass(p.estado)}`}>
                              {pedidoLabel(p.estado)}
                            </span>
                            {p.es_pedido_inicial ? (
                              <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#D4AF37]/15 text-[#92680A]">
                                <Gift size={10} /> Inscripción inicial
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-[#1A4E26]">
                                Recompra
                              </span>
                            )}
                            {Number(p.total) >= 100 && p.estado !== 'cancelado' && (
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700">
                                Activador $100+
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-[#6B7280] mt-1">
                            {formatEcDateTime(p.created_at)} (EC) · {p.items.length} ítem(s)
                            {p.banco_destino ? ` · ${p.banco_destino}` : ''}
                            {p.voucher_numero ? ` · Ref: ${p.voucher_numero}` : ''}
                          </p>
                        </div>
                      </button>

                      <div className="flex items-center gap-3">
                        <div className="text-right">
                          <p className="font-heading font-extrabold text-base text-[#1A4E26]">${Number(p.total).toFixed(2)}</p>
                          <p className="text-[10px] font-bold text-[#D4AF37]">★ {p.puntos_generados} pts</p>
                        </div>
                        {p.voucher_url && (
                          <button
                            type="button"
                            disabled={openingDocKey === `v-${p.id}`}
                            onClick={() => void openSignedDocument(p.voucher_url!, 'pedidos-vouchers', `v-${p.id}`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EBF4ED] text-[#1A4E26] text-xs font-bold hover:bg-[#D9ECD9]"
                          >
                            <Receipt size={12} /> Voucher
                          </button>
                        )}
                        {p.envio_voucher_url && (
                          <button
                            type="button"
                            disabled={openingDocKey === `e-${p.id}`}
                            onClick={() => void openSignedDocument(p.envio_voucher_url!, 'pedidos-envios', `e-${p.id}`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-purple-50 text-purple-700 text-xs font-bold hover:bg-purple-100"
                          >
                            <ExternalLink size={12} /> Guía
                          </button>
                        )}
                      </div>
                    </div>

                    {isExp && (
                      <div className="mt-3 pl-6 space-y-2">
                        {p.items.length > 0 ? (
                          <div className="bg-white border border-[#C8D8CB] rounded-xl divide-y divide-[#F0F4F1] overflow-hidden">
                            {p.items.map((it) => (
                              <div key={it.id} className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
                                <div className="min-w-0">
                                  <p className="font-semibold text-[#111111]">{it.producto_nombre}</p>
                                  <p className="text-[10px] font-mono text-[#9CA3AF]">
                                    #{it.producto_codigo} · {it.cantidad} × ${Number(it.precio_unitario).toFixed(2)}
                                  </p>
                                </div>
                                <span className="font-bold text-[#111111] whitespace-nowrap">
                                  ${Number(it.subtotal).toFixed(2)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-[#9CA3AF] italic">Sin ítems detallados.</p>
                        )}
                        {p.notas && (
                          <p className="text-xs text-[#6B7280] bg-[#F4F7F5] rounded-xl px-3 py-2">
                            <strong>Notas:</strong> {p.notas}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════
          TAB 3: TODAS LAS COMISIONES GANADAS (BENEFICIARIO)
         ═══════════════════════════════════════════════════════════ */}
      {activeTab === 'comisiones' && (
        <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 border-b border-[#C8D8CB] bg-[#F4F7F5] flex items-center justify-between flex-wrap gap-3">
            <div>
              <h2 className="font-heading font-bold text-sm text-[#111111]">
                Comisiones Ganadas por este Usuario ({comisionesGanadas.length})
              </h2>
              <p className="text-xs text-[#6B7280]">Haz clic en cualquier fila para ver la compra origen, productos y fórmula exacta.</p>
            </div>
            <div className="flex gap-1 bg-white border border-[#C8D8CB] rounded-xl p-1">
              {(['todas', 'pendiente', 'retenida', 'pagado', 'cancelado'] as const).map((est) => (
                <button
                  key={est}
                  type="button"
                  onClick={() => setComFilterEstado(est)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize ${
                    comFilterEstado === est ? 'bg-[#1A4E26] text-white' : 'text-[#6B7280] hover:text-[#111111]'
                  }`}
                >
                  {est === 'todas' ? 'Todas' : comisionLabel(est)}
                </button>
              ))}
            </div>
          </div>

          {filteredComGanadas.length === 0 ? (
            <div className="py-14 text-center text-sm text-[#6B7280]">Sin comisiones en este filtro.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[#C8D8CB] bg-[#FAFBFA]">
                    {['Origen / Pedido', 'Tipo / Nivel', 'Monto', 'Estado', 'Fecha (EC)', ''].map((h) => (
                      <th key={h} className="px-4 py-2.5 text-left text-[10px] font-bold uppercase text-[#6B7280]">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredComGanadas.map((c) => (
                    <tr
                      key={c.id}
                      onClick={() => setDetalleComisionId(c.id)}
                      className="border-b border-[#E5ECE7] last:border-0 hover:bg-[#F7FAF8] cursor-pointer"
                    >
                      <td className="px-4 py-2.5">
                        <p className="font-bold text-[#111111]">{c.origen_nombre || '—'}</p>
                        <p className="text-[10px] text-[#6B7280] font-mono">
                          {c.origen_codigo}
                          {c.pedido_numero ? ` · NV-${String(c.pedido_numero).padStart(6, '0')}` : ''}
                          {c.pedido_total != null ? ` ($${Number(c.pedido_total).toFixed(2)})` : ''}
                        </p>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${tipoComisionBadgeClass(c.tipo)}`}>
                          {tipoComisionLabel(c.tipo)}{c.nivel_red ? ` · N${c.nivel_red}` : ''}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-heading font-extrabold text-sm text-[#111111]">
                        ${Number(c.monto).toFixed(2)}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${comisionBadgeClass(c.estado)}`}>
                          {comisionLabel(c.estado)}
                        </span>
                        {c.estado === 'retenida' && (
                          <p className={`text-[9px] font-semibold mt-0.5 ${isPastEcMonth(c.created_at) ? 'text-slate-500' : 'text-amber-700'}`}>
                            Sin compra $100 en {formatEcMonthLabel(getEcMonthKey(c.created_at), true)}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-[#6B7280] whitespace-nowrap">{formatEcDateTime(c.created_at)}</td>
                      <td className="px-4 py-2.5 text-right">
                        <span className="inline-flex items-center gap-1 text-[#1A4E26] font-bold">
                          <Eye size={12} /> Origen
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════
          TAB 4: OPERACIONES Y COMISIONES QUE SUS COMPRAS GENERARON
         ═══════════════════════════════════════════════════════════ */}
      {activeTab === 'operaciones' && (
        <div className="space-y-4">
          {/* Comisiones generadas a la red por compras/afiliación de este usuario */}
          <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#C8D8CB] bg-[#F4F7F5]">
              <h2 className="font-heading font-bold text-sm text-[#111111]">
                Comisiones Generadas a la Red por {displayName(profile)} ({comisionesGeneradas.length})
              </h2>
              <p className="text-xs text-[#6B7280]">
                Muestra exactamente qué bonos y comisiones generaron la afiliación y las compras de este usuario hacia sus uplines.
              </p>
            </div>
            {comisionesGeneradas.length === 0 ? (
              <div className="py-10 text-center text-sm text-[#6B7280]">
                Este usuario aún no ha generado comisiones hacia sus uplines.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[#C8D8CB] bg-[#FAFBFA]">
                      {['Beneficiario (Upline)', 'Pedido Origen', 'Tipo / Nivel', 'Monto', 'Estado', 'Fecha (EC)', ''].map((h) => (
                        <th key={h} className="px-4 py-2.5 text-left text-[10px] font-bold uppercase text-[#6B7280]">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {comisionesGeneradas.map((c) => (
                      <tr
                        key={c.id}
                        onClick={() => setDetalleComisionId(c.id)}
                        className="border-b border-[#E5ECE7] last:border-0 hover:bg-[#F7FAF8] cursor-pointer"
                      >
                        <td className="px-4 py-2.5">
                          <p className="font-bold text-[#111111]">{c.beneficiario_nombre || '—'}</p>
                          <p className="text-[10px] font-mono text-[#1A4E26]">{c.beneficiario_codigo}</p>
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#111111]">
                          {c.pedido_numero ? `NV-${String(c.pedido_numero).padStart(6, '0')}` : 'Afiliación'}
                          {c.pedido_total != null && (
                            <span className="block text-[10px] font-sans text-[#6B7280]">Compra ${Number(c.pedido_total).toFixed(2)}</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${tipoComisionBadgeClass(c.tipo)}`}>
                            {tipoComisionLabel(c.tipo)}{c.nivel_red ? ` · N${c.nivel_red}` : ''}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 font-heading font-extrabold text-sm text-[#111111]">
                          ${Number(c.monto).toFixed(2)}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${comisionBadgeClass(c.estado)}`}>
                            {comisionLabel(c.estado)}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-[#6B7280] whitespace-nowrap">{formatEcDateTime(c.created_at)}</td>
                        <td className="px-4 py-2.5 text-right">
                          <span className="inline-flex items-center gap-1 text-[#1A4E26] font-bold">
                            <Eye size={12} /> Ver
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Registros en tabla pagos */}
          <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#C8D8CB] bg-[#F4F7F5] flex items-center gap-2">
              <CreditCard size={15} className="text-[#1A4E26]" />
              <h2 className="font-heading font-bold text-sm text-[#111111]">
                Transacciones en Pasarelas / Pagos ({pagos.length})
              </h2>
            </div>
            {pagos.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#6B7280]">Sin registros en pasarela de pagos.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-[#C8D8CB] bg-[#FAFBFA]">
                      {['Fecha (EC)', 'Proveedor / Método', 'Referencia', 'Monto', 'Estado'].map((h) => (
                        <th key={h} className="px-4 py-2.5 text-left text-[10px] font-bold uppercase text-[#6B7280]">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {pagos.map((pg) => (
                      <tr key={pg.id} className="border-b border-[#E5ECE7] last:border-0">
                        <td className="px-4 py-2.5 text-[#6B7280]">{formatEcDateTime(pg.created_at)}</td>
                        <td className="px-4 py-2.5 font-semibold text-[#111111] capitalize">
                          {pg.provider || '—'} {pg.payment_method ? `· ${pg.payment_method}` : ''}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[#6B7280]">{pg.transaction_id || pg.id.slice(0, 8)}</td>
                        <td className="px-4 py-2.5 font-bold text-[#1A4E26]">
                          ${Number(pg.amount ?? 0).toFixed(2)} {pg.currency || 'USD'}
                        </td>
                        <td className="px-4 py-2.5 capitalize font-semibold">{pg.status || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════
          TAB 5: RED BINARIA
         ═══════════════════════════════════════════════════════════ */}
      {activeTab === 'red' && (
        <div className="bg-white border border-[#C8D8CB] rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#C8D8CB] bg-[#FAFBFA] flex items-center justify-between flex-wrap gap-2">
            <h2 className="font-heading font-bold text-[#111111] text-sm flex items-center gap-2">
              <Network size={14} className="text-[#1A4E26]" />
              Red binaria · {stats?.redTotal ?? 0} personas debajo · Nivel {rootNode?.nivel ?? '—'}
            </h2>
            <div className="flex items-center gap-2 flex-wrap">
              <label className="text-xs text-[#6B7280] flex items-center gap-1">
                Profundidad:
                <select
                  value={maxDepth}
                  onChange={(e) => setMaxDepth(parseInt(e.target.value, 10))}
                  className="bg-white border border-[#C8D8CB] rounded-lg px-2 py-1 text-xs font-medium text-[#111111]"
                >
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((d) => <option key={d} value={d}>{d}</option>)}
                  <option value={14}>Toda</option>
                </select>
              </label>
              {afiliados.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowAfiliados(!showAfiliados)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EBF4ED] text-[#1A4E26] text-xs font-bold"
                >
                  {showAfiliados ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  Lista ({afiliados.length})
                </button>
              )}
              {isAdmin && profile.rol !== 'admin' && rootNode && (
                <button
                  type="button"
                  onClick={() => setDevMoveOpen(true)}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-amber-500 text-white text-xs font-bold hover:bg-amber-600"
                >
                  <GitBranch size={12} /> Reubicar nodo
                </button>
              )}
            </div>
          </div>

          <div className={`grid ${showAfiliados ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}>
            <div className="p-5 overflow-auto max-h-[420px]">
              {!rootNode ? (
                <div className="text-center py-10 text-[#6B7280]">
                  <Network size={28} className="mx-auto mb-2 opacity-30" />
                  <p className="font-bold text-sm text-[#111111]">No está ubicado en la red binaria</p>
                </div>
              ) : (
                <div className="flex justify-center min-w-max mx-auto">
                  <MiniNode node={rootNode} depth={0} maxDepth={maxDepth} isRoot />
                </div>
              )}
            </div>

            {showAfiliados && afiliados.length > 0 && (
              <div className="border-t lg:border-t-0 lg:border-l border-[#C8D8CB] overflow-auto max-h-[420px]">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[#F4F7F5]">
                    <tr className="border-b border-[#C8D8CB]">
                      {['Código', 'Nombre', 'Pos', 'Nivel'].map((h) => (
                        <th key={h} className="px-3 py-2 text-left text-[10px] font-bold uppercase text-[#6B7280]">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {afiliados.map((node) => (
                      <tr
                        key={node.id}
                        onClick={() => navigate(`${basePath}/distribuidores/${node.profile.id}`)}
                        className="border-b border-[#E5ECE7] hover:bg-[#FAFBFA] cursor-pointer"
                      >
                        <td className="px-3 py-2 font-mono font-bold text-[#1A4E26]">{node.profile.codigo_distribuidor ?? '—'}</td>
                        <td className="px-3 py-2 font-semibold text-[#111111] truncate max-w-[180px]">{displayName(node.profile)}</td>
                        <td className="px-3 py-2 capitalize text-[#6B7280]">{node.posicion ?? 'Frontal'}</td>
                        <td className="px-3 py-2 text-[#6B7280]">N{node.nivel}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ═══════════════════════════════════════════════════════════
          TAB 6: AFILIACIÓN ORIGINAL Y ACADEMIA SUMAK
         ═══════════════════════════════════════════════════════════ */}
      {activeTab === 'afiliacion' && (
        <div className="space-y-4">
          {/* Solicitud de afiliación */}
          <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5">
            <h2 className="font-heading font-bold text-sm text-[#111111] mb-3 flex items-center gap-2">
              <FileText size={15} className="text-[#1A4E26]" /> Solicitud de Afiliación Original
            </h2>
            {!afiliacion ? (
              <p className="text-xs text-[#6B7280]">No se encontró solicitud de afiliación vinculada (puede ser usuario creado por carga inicial o administrador).</p>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-[#F4F7F5] rounded-xl p-3.5">
                  <div>
                    <p className="text-[10px] uppercase font-bold text-[#9CA3AF]">Estado</p>
                    <p className="font-bold capitalize text-[#111111] mt-0.5">{afiliacion.estado}</p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase font-bold text-[#9CA3AF]">Paquete</p>
                    <p className="font-bold capitalize text-[#1A4E26] mt-0.5">{afiliacion.paquete_seleccionado}</p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase font-bold text-[#9CA3AF]">Cód. Patrocinador</p>
                    <p className="font-mono font-bold text-[#111111] mt-0.5">{afiliacion.codigo_patrocinador || '—'}</p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase font-bold text-[#9CA3AF]">Fecha solicitud</p>
                    <p className="font-semibold text-[#111111] mt-0.5">{formatEcDateTime(afiliacion.created_at)}</p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  {[
                    { label: 'Cédula Frente', path: afiliacion.doc_cedula_frente, key: 'cf' },
                    { label: 'Cédula Reverso', path: afiliacion.doc_cedula_reverso, key: 'cr' },
                    { label: 'Planilla Servicios', path: afiliacion.doc_planilla, key: 'pl' },
                    { label: 'Voucher Afiliación', path: afiliacion.doc_voucher, key: 'va' },
                  ].map((doc) =>
                    doc.path ? (
                      <button
                        key={doc.key}
                        type="button"
                        disabled={openingDocKey === doc.key}
                        onClick={() => void openSignedDocument(doc.path!, 'documentos-afiliacion', doc.key)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#EBF4ED] border border-[#1A4E26]/25 text-[#1A4E26] text-xs font-bold hover:bg-[#D9ECD9]"
                      >
                        <ExternalLink size={12} /> {doc.label}
                      </button>
                    ) : null,
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Academia SUMAK */}
          <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 space-y-4">
            <h2 className="font-heading font-bold text-sm text-[#111111] flex items-center gap-2">
              <GraduationCap size={15} className="text-[#92680A]" /> Actividad en Academia SUMAK
            </h2>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="bg-[#FAFBFA] border border-[#E5ECE7] rounded-xl p-3.5">
                <p className="text-[10px] font-bold uppercase text-[#6B7280] mb-2">Cursos inscritos ({enrollments.length})</p>
                {enrollments.length === 0 ? (
                  <p className="text-[#9CA3AF]">Sin cursos</p>
                ) : (
                  <ul className="space-y-2">
                    {enrollments.map((e) => (
                      <li key={e.id} className="bg-white border border-[#E5ECE7] rounded-lg p-2">
                        <p className="font-bold text-[#111111]">{e.course?.title || 'Curso'}</p>
                        <p className="text-[10px] text-[#6B7280] mt-0.5 capitalize">
                          {e.status} · Avance {Math.round(e.progress_percentage ?? 0)}% · {formatEcDate(e.enrolled_at)}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="bg-[#FAFBFA] border border-[#E5ECE7] rounded-xl p-3.5">
                <p className="text-[10px] font-bold uppercase text-[#6B7280] mb-2">Recetas adquiridas ({recipes.length})</p>
                {recipes.length === 0 ? (
                  <p className="text-[#9CA3AF]">Sin compras de recetas</p>
                ) : (
                  <ul className="space-y-2">
                    {recipes.map((r) => (
                      <li key={r.id} className="bg-white border border-[#E5ECE7] rounded-lg p-2">
                        <p className="font-bold text-[#111111]">${Number(r.total_amount ?? 0).toFixed(2)} · <span className="capitalize">{r.status}</span></p>
                        <p className="text-[10px] text-[#6B7280] mt-0.5">{r.payment_method || '—'} · {formatEcDate(r.created_at)}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="bg-[#FAFBFA] border border-[#E5ECE7] rounded-xl p-3.5">
                <p className="text-[10px] font-bold uppercase text-[#6B7280] mb-2">Diplomas / Certificados ({diplomas.length})</p>
                {diplomas.length === 0 ? (
                  <p className="text-[#9CA3AF]">Sin diplomas emitidos</p>
                ) : (
                  <ul className="space-y-2">
                    {diplomas.map((d) => (
                      <li key={d.id} className="bg-white border border-[#E5ECE7] rounded-lg p-2">
                        <p className="font-bold text-[#111111]">{d.program_name || d.course_name || 'Credencial'}</p>
                        <p className="text-[10px] font-mono text-[#1A4E26] mt-0.5">{d.diploma_number || d.verification_code || '—'}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal Detalle de Comisión (Origen y Fórmula) ── */}
      {detalleComisionId && (
        <ComisionDetalleModal comisionId={detalleComisionId} onClose={() => setDetalleComisionId(null)} />
      )}

      {/* ── Modal Resetear Contraseña (Admin) ── */}
      <Modal
        open={resetModalOpen}
        onClose={() => { if (!resetting) setResetModalOpen(false); }}
        title="Resetear contraseña del usuario"
        subtitle={`Cuenta: ${displayName(profile)} (${profile.email})`}
        size="md"
        labelledById="reset-pwd-title"
      >
        <div className="px-6 py-5 space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-xs text-amber-900">
            Al confirmar, la contraseña de acceso de este usuario en Supabase Auth se actualizará inmediatamente. El usuario podrá iniciar sesión con su <strong>usuario, cédula o correo</strong> usando esta nueva clave.
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-bold uppercase tracking-wider text-[#6B7280]">
                Nueva contraseña *
              </label>
              <button
                type="button"
                onClick={() => setResetPasswordInput(DEFAULT_RESET_PASSWORD)}
                className="text-[11px] font-bold text-[#1A4E26] hover:underline"
              >
                Usar estándar ({DEFAULT_RESET_PASSWORD})
              </button>
            </div>
            <input
              type="text"
              value={resetPasswordInput}
              onChange={(e) => setResetPasswordInput(e.target.value)}
              className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 font-mono font-bold text-sm text-[#111111] focus:outline-none focus:border-[#1A4E26]"
            />
          </div>

          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-1.5">
              Motivo (opcional)
            </label>
            <input
              type="text"
              value={resetMotivo}
              onChange={(e) => setResetMotivo(e.target.value)}
              placeholder="Ej: Usuario olvidó su contraseña y solicitó restablecimiento"
              className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-xs text-[#111111] focus:outline-none focus:border-[#1A4E26]"
            />
          </div>

          <div className="flex gap-3 pt-1">
            <button
              type="button"
              disabled={resetting}
              onClick={() => setResetModalOpen(false)}
              className="flex-1 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={resetting || resetPasswordInput.trim().length < 8}
              onClick={() => void handleResetPassword()}
              className="flex-[1.5] py-3 rounded-xl bg-amber-600 text-white text-sm font-bold hover:bg-amber-700 disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              <KeyRound size={15} /> {resetting ? 'Cambiando…' : 'Confirmar cambio de clave'}
            </button>
          </div>
        </div>
      </Modal>

      {/* ── Modal Confirmación de Contraseña Cambiada (Aviso claro con botón Copiar) ── */}
      <Modal
        open={!!resetResult}
        onClose={() => setResetResult(null)}
        title="¡Contraseña actualizada con éxito!"
        subtitle="Comparte esta contraseña temporal con el usuario"
        size="sm"
        labelledById="reset-pwd-done-title"
      >
        {resetResult && (
          <div className="px-6 py-5 space-y-4">
            <div className="bg-[#EBF4ED] border border-[#1A4E26]/30 rounded-2xl p-4 space-y-2 text-center">
              <CheckCircle2 size={32} className="text-[#1A4E26] mx-auto" />
              <p className="text-xs text-[#1A4E26]">
                Se cambió la contraseña de <strong>{resetResult.userName}</strong> ({resetResult.userEmail}) a:
              </p>
              <div className="bg-white border-2 border-[#1A4E26]/40 rounded-xl px-4 py-3 font-mono font-extrabold text-xl text-[#111111] tracking-wide">
                {resetResult.password}
              </div>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(resetResult.password);
                    setCopiedPwd(true);
                    setTimeout(() => setCopiedPwd(false), 2000);
                  } catch { /* ignore */ }
                }}
                className="w-full py-2.5 rounded-xl bg-[#1A4E26] text-white text-xs font-bold hover:bg-[#163F1E] inline-flex items-center justify-center gap-1.5"
              >
                {copiedPwd ? <><Check size={14} /> ¡Contraseña copiada!</> : <><Copy size={14} /> Copiar contraseña</>}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setResetResult(null)}
              className="w-full py-2.5 rounded-xl border border-[#C8D8CB] text-xs font-bold text-[#6B7280] hover:bg-[#F4F7F5]"
            >
              Cerrar aviso
            </button>
          </div>
        )}
      </Modal>

      {/* ── Modal Editar Usuario Completo (Admin) ── */}
      <Modal
        open={editModalOpen}
        onClose={() => { if (!savingEdit) setEditModalOpen(false); }}
        title="Editar datos del usuario"
        subtitle="Modifica perfil, credenciales (email) y atributos comerciales con auditoría"
        size="lg"
        labelledById="edit-user-title"
      >
        <form onSubmit={handleSaveEdit} className="px-6 py-5 space-y-4 max-h-[75vh] overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Nombre completo</label>
              <input
                type="text"
                value={editForm.nombre_completo}
                onChange={(e) => setEditForm({ ...editForm, nombre_completo: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm text-[#111111]"
              />
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Cédula (acceso login)</label>
              <input
                type="text"
                value={editForm.cedula}
                onChange={(e) => setEditForm({ ...editForm, cedula: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm font-mono text-[#111111]"
              />
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Nombre de usuario (sin @)</label>
              <input
                type="text"
                value={editForm.username}
                onChange={(e) => setEditForm({ ...editForm, username: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm font-mono text-[#111111]"
              />
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Correo electrónico (sincroniza Auth)</label>
              <input
                type="email"
                required
                value={editForm.email}
                onChange={(e) => setEditForm({ ...editForm, email: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm text-[#111111]"
              />
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Teléfono</label>
              <input
                type="text"
                value={editForm.telefono}
                onChange={(e) => setEditForm({ ...editForm, telefono: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm text-[#111111]"
              />
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Ciudad</label>
              <input
                type="text"
                value={editForm.ciudad}
                onChange={(e) => setEditForm({ ...editForm, ciudad: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm text-[#111111]"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Dirección</label>
              <input
                type="text"
                value={editForm.direccion}
                onChange={(e) => setEditForm({ ...editForm, direccion: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm text-[#111111]"
              />
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Código distribuidor</label>
              <input
                type="text"
                value={editForm.codigo_distribuidor}
                onChange={(e) => setEditForm({ ...editForm, codigo_distribuidor: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm font-mono text-[#111111]"
              />
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Paquete</label>
              <select
                value={editForm.paquete}
                onChange={(e) => setEditForm({ ...editForm, paquete: e.target.value as '' | PaqueteKey })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm text-[#111111] bg-white"
              >
                <option value="">Sin paquete</option>
                <option value="basico">Básico</option>
                <option value="emprendedor">Emprendedor</option>
                <option value="lider">Líder</option>
              </select>
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Puntos acumulados</label>
              <input
                type="number"
                min={0}
                step={1}
                value={editForm.puntos}
                onChange={(e) => setEditForm({ ...editForm, puntos: e.target.value })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm font-mono text-[#111111]"
              />
            </div>
            <div>
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Estado cuenta</label>
              <select
                value={editForm.estado}
                onChange={(e) => setEditForm({ ...editForm, estado: e.target.value as EstadoDistribuidor })}
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-sm text-[#111111] bg-white"
              >
                <option value="activo">Activo</option>
                <option value="suspendido">Suspendido</option>
              </select>
            </div>

            {/* Selector patrocinador */}
            <div className="sm:col-span-2 bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl p-3 space-y-2">
              <label className="block font-bold uppercase text-[10px] text-[#6B7280]">Patrocinador directo</label>
              <input
                type="text"
                value={patSearch}
                onChange={(e) => setPatSearch(e.target.value)}
                placeholder="Filtrar patrocinador por nombre o código…"
                className="w-full bg-white border border-[#C8D8CB] rounded-lg px-3 py-1.5 text-xs"
              />
              <select
                value={editForm.patrocinador_id}
                onChange={(e) => setEditForm({ ...editForm, patrocinador_id: e.target.value })}
                className="w-full bg-white border border-[#C8D8CB] rounded-lg px-3 py-2 text-xs text-[#111111]"
              >
                <option value="">— Sin patrocinador —</option>
                {filteredPatrocinadores.map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {displayName(pr)} ({pr.codigo_distribuidor ?? 'sin código'})
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="block font-bold uppercase text-[10px] text-[#6B7280] mb-1">Motivo de la edición (auditoría)</label>
              <input
                type="text"
                value={editForm.motivo}
                onChange={(e) => setEditForm({ ...editForm, motivo: e.target.value })}
                placeholder="Ej: Corrección de cédula y correo solicitada por el distribuidor"
                className="w-full border border-[#C8D8CB] rounded-xl px-3 py-2 text-xs text-[#111111]"
              />
            </div>
          </div>

          {editError && (
            <div className="bg-red-50 border border-red-200 rounded-xl px-3.5 py-2.5 text-red-600 text-xs flex items-start gap-2">
              <AlertCircle size={14} className="shrink-0 mt-0.5" /> {editError}
            </div>
          )}

          <div className="flex gap-3 pt-2">
            <button
              type="button"
              disabled={savingEdit}
              onClick={() => setEditModalOpen(false)}
              className="flex-1 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={savingEdit}
              className="flex-[1.5] py-3 rounded-xl bg-[#1A4E26] text-white text-sm font-bold hover:bg-[#163F1E] disabled:opacity-60"
            >
              {savingEdit ? 'Guardando cambios…' : 'Guardar cambios'}
            </button>
          </div>
        </form>
      </Modal>

      {/* ── Modal Modo Dev: Reubicar este usuario en la Red ── */}
      {devMoveOpen && isAdmin && (
        <DevMoveNodeModal
          targetProfileId={profile.id}
          targetName={displayName(profile)}
          targetCodigo={profile.codigo_distribuidor}
          onClose={() => setDevMoveOpen(false)}
          onSuccess={() => { void loadAll(); }}
        />
      )}
    </div>
  );
}
