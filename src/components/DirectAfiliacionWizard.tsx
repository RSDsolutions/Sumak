import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  User, AtSign, KeyRound, Eye, EyeOff, RefreshCw, Upload, CheckCircle2,
  AlertCircle, Network, Users, ShoppingBag, Receipt, Landmark, Copy, Check,
  Sparkles, Package, ArrowLeft, ArrowRight, ShieldCheck, MessageCircle,
  Banknote, Star, Award, Crown, FileText, Search, Gift, Layers, ExternalLink,
  UserPlus, X,
} from 'lucide-react';
import { supabase, callEdgeFunction } from '../lib/supabase';
import { useToast } from '../lib/toast';
import { logger } from '../lib/logger';
import { affiliatePackages, bankAccounts, planConfig } from '../data';
import { explicarCedulaInvalida, validarCedulaEcuatoriana } from '../lib/validators';
import { getCurrentEcMonth, getEcMonthBoundsIso } from '../lib/ecuadorTime';
import type { PaqueteKey } from '../lib/types';
import AfiliacionStorePicker, {
  computeStorePurchaseTotals,
  type StorePurchaseValue,
} from './AfiliacionStorePicker';

type WizardStep = 1 | 2 | 3 | 4 | 'done';
type CompraMode = 'tienda_ahora' | 'voucher_paquete';
type PaymentKind = 'transferencia' | 'efectivo';
type PosicionDeseada = 'izquierda' | 'derecha' | 'frontal' | 'auto';

interface ProfileOption {
  id: string;
  codigo_distribuidor: string | null;
  nombre_completo: string | null;
  username: string | null;
  cedula: string | null;
  email: string;
  rol: string;
  estado: string;
}

interface RedNodeLite {
  id: string;
  distribuidor_id: string | null;
  padre_id: string | null;
  posicion: 'izquierda' | 'derecha' | null;
  nivel: number;
}

interface DirectAfiliacionResult {
  ok: boolean;
  user_id: string;
  afiliacion_id: string;
  codigo: string;
  username: string;
  nombre_completo: string;
  cedula: string;
  email: string;
  telefono: string;
  passwordApplied: string;
  paquete: PaqueteKey;
  pack_armado: boolean;
  pedido_inicial_id: string;
  pedido_inicial_numero: number | null;
  total_inicial: number;
  puntos_inicial: number;
  pedido_extra_id: string | null;
  pedido_extra_numero: number | null;
  total_extra: number;
  bono_afiliacion_monto: number;
  bono_afiliacion_estado: 'pendiente' | 'retenida';
  patrocinador_nombre: string | null;
  posicion_asignada: string;
}

interface DirectAfiliacionWizardProps {
  basePath: string;
  onCancel: () => void;
  onCompleted: () => void;
}

const DEFAULT_PASSWORD = 'Sumak2026@';
const USERNAME_REGEX = /^[a-z0-9_]{3,30}$/;

function validarUsername(value: string): string | null {
  if (!value) return 'Elige un nombre de usuario.';
  if (value.length < 3) return 'Mínimo 3 caracteres.';
  if (value.length > 30) return 'Máximo 30 caracteres.';
  if (!/^[a-z0-9_]+$/.test(value)) return 'Solo minúsculas, números y guion bajo.';
  if (value.startsWith('_') || value.endsWith('_')) return 'No puede iniciar ni terminar en guion bajo.';
  return null;
}

function suggestUsernameFromName(fullName: string): string {
  const cleaned = fullName
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim();
  if (!cleaned) return '';
  const parts = cleaned.split(/\s+/).filter(Boolean);
  const joined = parts.slice(0, 2).join('').slice(0, 24);
  return joined.length >= 3 ? joined : `${joined}sumak`.slice(0, 24);
}

function generateRandomPassword(): string {
  const charset = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let s = '';
  for (const b of bytes) s += charset[b % charset.length];
  return `Sumak${s}!`;
}

function isValidEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.trim()) && s.trim().length <= 254;
}

function formatNv(num: number | null | undefined, id: string | null | undefined): string {
  if (num) return `NV-${String(num).padStart(6, '0')}`;
  if (id) return `NV-${id.slice(0, 8).toUpperCase()}`;
  return '—';
}

function normalizeEcPhoneForWhatsapp(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('593')) return digits;
  if (digits.startsWith('0') && digits.length === 10) return `593${digits.slice(1)}`;
  if (digits.length === 9) return `593${digits}`;
  return digits;
}

async function uploadAfiliacionDoc(file: File, cedula: string, slug: string): Promise<string> {
  const ext = file.name.split('.').pop()?.toLowerCase() ?? 'jpg';
  const path = `${cedula}/${Date.now()}-${slug}.${ext}`;
  const { error } = await supabase.storage
    .from('documentos-afiliacion')
    .upload(path, file, { upsert: false });
  if (error) {
    throw new Error(`No se pudo subir ${slug}: ${error.message}`);
  }
  return path;
}

function CompactDocUpload({
  label,
  file,
  onFile,
  onClear,
}: {
  label: string;
  file: File | null;
  onFile: (f: File) => void;
  onClear: () => void;
}) {
  return (
    <div
      className={`relative rounded-xl border-2 border-dashed p-3 transition-all ${
        file
          ? 'border-[#1A4E26]/45 bg-[#EBF4ED]'
          : 'border-[#C8D8CB] bg-[#F8FAF9] hover:border-[#1A4E26]/40'
      }`}
    >
      {file ? (
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 size={16} className="text-[#1A4E26] shrink-0" />
            <div className="min-w-0">
              <p className="text-[11px] font-bold text-[#1A4E26] truncate">{label}</p>
              <p className="text-[10px] text-[#374151] truncate">{file.name}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClear}
            className="p-1 rounded-lg text-[#6B7280] hover:text-red-600 hover:bg-white"
            aria-label={`Quitar ${label}`}
          >
            <X size={13} />
          </button>
        </div>
      ) : (
        <label className="flex items-center gap-2.5 cursor-pointer">
          <input
            type="file"
            accept=".jpg,.jpeg,.png,.webp,.pdf"
            className="sr-only"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onFile(f);
            }}
          />
          <div className="w-8 h-8 rounded-lg bg-white border border-[#C8D8CB] flex items-center justify-center text-[#6B7280] shrink-0">
            <Upload size={14} />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[#111111] truncate">{label}</p>
            <p className="text-[10px] text-[#9CA3AF]">JPG, PNG o PDF · Máx 5 MB</p>
          </div>
        </label>
      )}
    </div>
  );
}

export default function DirectAfiliacionWizard({
  basePath,
  onCancel,
  onCompleted,
}: DirectAfiliacionWizardProps) {
  const toast = useToast();
  const [step, setStep] = useState<WizardStep>(1);

  // Catálogos de red para paso 2 y chequeo de duplicados
  const [profiles, setProfiles] = useState<ProfileOption[]>([]);
  const [redNodes, setRedNodes] = useState<RedNodeLite[]>([]);
  const [loadingNetwork, setLoadingNetwork] = useState(true);

  // ── Paso 1: Datos personales, acceso y docs ──
  const [nombre, setNombre] = useState('');
  const [username, setUsername] = useState('');
  const [usernameChecking, setUsernameChecking] = useState(false);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [cedula, setCedula] = useState('');
  const [email, setEmail] = useState('');
  const [telefono, setTelefono] = useState('');
  const [direccion, setDireccion] = useState('');
  const [ciudad, setCiudad] = useState('');
  const [password, setPassword] = useState(DEFAULT_PASSWORD);
  const [showPassword, setShowPassword] = useState(true);

  const [docCedulaFrente, setDocCedulaFrente] = useState<File | null>(null);
  const [docCedulaReverso, setDocCedulaReverso] = useState<File | null>(null);
  const [docPlanilla, setDocPlanilla] = useState<File | null>(null);

  // ── Paso 2: Patrocinador y red binaria ──
  const [sponsorSearch, setSponsorSearch] = useState('');
  const [patrocinadorId, setPatrocinadorId] = useState<string>(''); // '' = sin patrocinador (al admin)
  const [sponsorActiveMonth, setSponsorActiveMonth] = useState<boolean | null>(null);
  const [sameAsSponsor, setSameAsSponsor] = useState(true);
  const [padreSearch, setPadreSearch] = useState('');
  const [padreProfileId, setPadreProfileId] = useState<string>('');
  const [posicionDeseada, setPosicionDeseada] = useState<PosicionDeseada>('auto');

  // ── Paso 3: Compra inicial (dos modos) ──
  const [modoCompra, setModoCompra] = useState<CompraMode>('tienda_ahora');
  // Opción A: Tienda ahora
  const [storeValue, setStoreValue] = useState<StorePurchaseValue>({
    armedPack: null,
    individualItems: [],
  });
  const [metodoPago, setMetodoPago] = useState<PaymentKind>('transferencia');
  // Opción B: Subir voucher directamente (solo paquete)
  const [voucherPaquete, setVoucherPaquete] = useState<PaqueteKey | ''>('');
  // Datos de pago compartidos
  const [bancoDestino, setBancoDestino] = useState('');
  const [voucherNumero, setVoucherNumero] = useState('');
  const [voucherFile, setVoucherFile] = useState<File | null>(null);
  const [voucherPreview, setVoucherPreview] = useState<string | null>(null);
  const [notas, setNotas] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  // Submit state
  const [submitting, setSubmitting] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [submitError, setSubmitError] = useState('');
  const [result, setResult] = useState<DirectAfiliacionResult | null>(null);

  // Cargar distribuidores y red binaria
  useEffect(() => {
    let cancelled = false;
    async function loadNetwork() {
      setLoadingNetwork(true);
      try {
        const [profRes, redRes] = await Promise.all([
          supabase
            .from('profiles')
            .select('id, codigo_distribuidor, nombre_completo, username, cedula, email, rol, estado')
            .order('codigo_distribuidor', { ascending: true }),
          supabase
            .from('red_binaria')
            .select('id, distribuidor_id, padre_id, posicion, nivel'),
        ]);
        if (cancelled) return;
        const profList = (profRes.data ?? []) as ProfileOption[];
        setProfiles(profList);
        setRedNodes((redRes.data ?? []) as RedNodeLite[]);
        const admin = profList.find((p) => p.rol === 'admin');
        if (admin) {
          setPadreProfileId(admin.id);
        }
      } finally {
        if (!cancelled) setLoadingNetwork(false);
      }
    }
    void loadNetwork();
    return () => { cancelled = true; };
  }, []);

  const adminProfile = useMemo(
    () => profiles.find((p) => p.rol === 'admin') ?? null,
    [profiles],
  );

  // Verificación live de username vía RPC pública
  useEffect(() => {
    const u = username.trim().toLowerCase();
    if (!u || validarUsername(u)) {
      setUsernameAvailable(null);
      setUsernameChecking(false);
      return;
    }
    setUsernameChecking(true);
    const timer = setTimeout(async () => {
      const { data, error } = await supabase.rpc('check_username_available', { p_username: u });
      setUsernameAvailable(error ? null : Boolean(data));
      setUsernameChecking(false);
    }, 350);
    return () => clearTimeout(timer);
  }, [username]);

  // Chequeos live de duplicados en profiles cargados
  const existingCedula = useMemo(() => {
    const c = cedula.trim();
    if (c.length < 10) return null;
    return profiles.find((p) => (p.cedula ?? '').trim() === c) ?? null;
  }, [cedula, profiles]);

  const existingEmail = useMemo(() => {
    const e = email.trim().toLowerCase();
    if (!e || !isValidEmail(e)) return null;
    return profiles.find((p) => p.email.trim().toLowerCase() === e) ?? null;
  }, [email, profiles]);

  // Patrocinador efectivo y verificación de activación mensual del patrocinador
  const selectedSponsor = useMemo(
    () => profiles.find((p) => p.id === patrocinadorId) ?? null,
    [profiles, patrocinadorId],
  );

  useEffect(() => {
    if (!patrocinadorId) {
      setSponsorActiveMonth(true); // Sin patrocinador -> comisión al admin (siempre activo)
      return;
    }
    const sp = profiles.find((p) => p.id === patrocinadorId);
    if (sp?.rol === 'admin') {
      setSponsorActiveMonth(true);
      return;
    }
    let cancelled = false;
    setSponsorActiveMonth(null);
    const { startIso, endIso } = getEcMonthBoundsIso(getCurrentEcMonth());
    supabase
      .from('pedidos')
      .select('id, total')
      .eq('distribuidor_id', patrocinadorId)
      .in('estado', ['procesando', 'enviado', 'entregado'])
      .gte('total', 100)
      .gte('created_at', startIso)
      .lt('created_at', endIso)
      .limit(1)
      .then(({ data }) => {
        if (!cancelled) setSponsorActiveMonth((data?.length ?? 0) > 0);
      });
    return () => { cancelled = true; };
  }, [patrocinadorId, profiles]);

  // Sincronizar padre binario si sameAsSponsor está activo
  const effectivePadreId = useMemo(() => {
    if (sameAsSponsor) {
      return patrocinadorId || adminProfile?.id || '';
    }
    return padreProfileId || adminProfile?.id || '';
  }, [sameAsSponsor, patrocinadorId, padreProfileId, adminProfile]);

  const selectedPadre = useMemo(
    () => profiles.find((p) => p.id === effectivePadreId) ?? adminProfile,
    [profiles, effectivePadreId, adminProfile],
  );

  // Inspección en vivo de slots izquierdo / derecho del padre elegido
  const padreSlotInfo = useMemo(() => {
    if (!selectedPadre) {
      return { isAdmin: true, izqOcupadoPor: null as ProfileOption | null, derOcupadoPor: null as ProfileOption | null };
    }
    if (selectedPadre.rol === 'admin') {
      return { isAdmin: true, izqOcupadoPor: null, derOcupadoPor: null };
    }
    const padreNode = redNodes.find((n) => n.distribuidor_id === selectedPadre.id);
    if (!padreNode) {
      return { isAdmin: false, izqOcupadoPor: null, derOcupadoPor: null };
    }
    const children = redNodes.filter((n) => n.padre_id === padreNode.id);
    const izqNode = children.find((c) => c.posicion === 'izquierda');
    const derNode = children.find((c) => c.posicion === 'derecha');
    const izqProf = izqNode ? profiles.find((p) => p.id === izqNode.distribuidor_id) ?? null : null;
    const derProf = derNode ? profiles.find((p) => p.id === derNode.distribuidor_id) ?? null : null;
    return { isAdmin: false, izqOcupadoPor: izqProf, derOcupadoPor: derProf };
  }, [selectedPadre, redNodes, profiles]);

  // Auto-seleccionar una posición válida cada vez que cambia el padre
  useEffect(() => {
    if (padreSlotInfo.isAdmin) {
      setPosicionDeseada('frontal');
      return;
    }
    if (!padreSlotInfo.izqOcupadoPor) {
      setPosicionDeseada('izquierda');
    } else if (!padreSlotInfo.derOcupadoPor) {
      setPosicionDeseada('derecha');
    } else {
      setPosicionDeseada('frontal');
    }
  }, [effectivePadreId, padreSlotInfo.isAdmin, padreSlotInfo.izqOcupadoPor, padreSlotInfo.derOcupadoPor]);

  // Filtros buscables para patrocinador y padre
  const activeNetworkCandidates = useMemo(
    () => profiles.filter((p) => p.estado === 'activo' && (p.rol === 'distribuidor' || p.rol === 'admin')),
    [profiles],
  );

  const filteredSponsors = useMemo(() => {
    const q = sponsorSearch.trim().toLowerCase();
    if (!q) return activeNetworkCandidates.slice(0, 60);
    return activeNetworkCandidates.filter(
      (p) =>
        (p.nombre_completo ?? '').toLowerCase().includes(q) ||
        (p.codigo_distribuidor ?? '').toLowerCase().includes(q) ||
        (p.username ?? '').toLowerCase().includes(q) ||
        (p.cedula ?? '').includes(q),
    );
  }, [activeNetworkCandidates, sponsorSearch]);

  const filteredPadres = useMemo(() => {
    const q = padreSearch.trim().toLowerCase();
    const withNodes = activeNetworkCandidates.filter(
      (p) => p.rol === 'admin' || redNodes.some((n) => n.distribuidor_id === p.id),
    );
    if (!q) return withNodes.slice(0, 60);
    return withNodes.filter(
      (p) =>
        (p.nombre_completo ?? '').toLowerCase().includes(q) ||
        (p.codigo_distribuidor ?? '').toLowerCase().includes(q) ||
        (p.username ?? '').toLowerCase().includes(q) ||
        (p.cedula ?? '').includes(q),
    );
  }, [activeNetworkCandidates, redNodes, padreSearch]);

  // Cálculos de compra del paso 3
  const storeTotals = useMemo(() => computeStorePurchaseTotals(storeValue), [storeValue]);

  const voucherPkgObj = useMemo(
    () => affiliatePackages.find((p) => p.paqueteKey === voucherPaquete) ?? null,
    [voucherPaquete],
  );

  // Validaciones por paso
  const cedulaError = cedula.length >= 10 ? explicarCedulaInvalida(cedula) : null;
  const usernameError = username ? validarUsername(username) : null;

  const step1Valid = Boolean(
    nombre.trim().length >= 2 &&
    username &&
    USERNAME_REGEX.test(username) &&
    usernameAvailable === true &&
    validarCedulaEcuatoriana(cedula) &&
    !existingCedula &&
    isValidEmail(email) &&
    !existingEmail &&
    telefono.trim().length >= 7 &&
    direccion.trim().length >= 3 &&
    ciudad.trim().length >= 2 &&
    password.trim().length >= 8,
  );

  const step2Valid = Boolean(
    !loadingNetwork &&
    selectedPadre &&
    (padreSlotInfo.isAdmin ||
      posicionDeseada === 'frontal' ||
      (posicionDeseada === 'izquierda' && !padreSlotInfo.izqOcupadoPor) ||
      (posicionDeseada === 'derecha' && !padreSlotInfo.derOcupadoPor)),
  );

  const step3Valid = useMemo(() => {
    if (modoCompra === 'voucher_paquete') {
      return Boolean(voucherPaquete && voucherFile);
    }
    if (!storeTotals.isValid) return false;
    if (metodoPago === 'transferencia') {
      return Boolean(voucherFile && bancoDestino);
    }
    return true; // efectivo en oficina
  }, [modoCompra, voucherPaquete, voucherFile, storeTotals.isValid, metodoPago, bancoDestino]);

  function onSelectVoucherFile(file: File) {
    if (file.size > 5 * 1024 * 1024) {
      toast.error('El archivo del voucher no debe superar los 5 MB.');
      return;
    }
    setVoucherFile(file);
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e) => setVoucherPreview(e.target?.result as string);
      reader.readAsDataURL(file);
    } else {
      setVoucherPreview(null);
    }
  }

  function copyText(text: string, key: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 1800);
    });
  }

  async function handleConfirmSubmit() {
    setSubmitting(true);
    setSubmitError('');
    try {
      let pathCedFrente: string | null = null;
      let pathCedReverso: string | null = null;
      let pathPlanilla: string | null = null;
      let pathVoucher: string | null = null;

      if (docCedulaFrente) {
        setProgressText('Subiendo cédula (frente)...');
        pathCedFrente = await uploadAfiliacionDoc(docCedulaFrente, cedula.trim(), 'cedula-frente');
      }
      if (docCedulaReverso) {
        setProgressText('Subiendo cédula (reverso)...');
        pathCedReverso = await uploadAfiliacionDoc(docCedulaReverso, cedula.trim(), 'cedula-reverso');
      }
      if (docPlanilla) {
        setProgressText('Subiendo planilla de servicios...');
        pathPlanilla = await uploadAfiliacionDoc(docPlanilla, cedula.trim(), 'planilla');
      }
      if (voucherFile) {
        setProgressText('Subiendo voucher de compra...');
        pathVoucher = await uploadAfiliacionDoc(voucherFile, cedula.trim(), 'voucher');
      }

      setProgressText('Creando cuenta, ubicando en la red y registrando compra...');

      const payload: Record<string, unknown> = {
        username: username.trim().toLowerCase(),
        nombre_completo: nombre.trim(),
        cedula: cedula.trim(),
        email: email.trim().toLowerCase(),
        telefono: telefono.trim(),
        direccion: direccion.trim(),
        ciudad: ciudad.trim(),
        password: password.trim(),
        patrocinador_id: patrocinadorId || null,
        padre_profile_id: selectedPadre?.id || null,
        posicion_deseada: padreSlotInfo.isAdmin ? 'frontal' : posicionDeseada,
        modo_compra: modoCompra,
        metodo_pago: modoCompra === 'voucher_paquete' ? 'transferencia' : metodoPago,
        doc_cedula_frente: pathCedFrente,
        doc_cedula_reverso: pathCedReverso,
        doc_planilla: pathPlanilla,
        doc_voucher: pathVoucher,
        banco_destino:
          modoCompra === 'tienda_ahora' && metodoPago === 'efectivo'
            ? bancoDestino || 'Efectivo (Oficina SUMAK)'
            : bancoDestino || null,
        voucher_numero: voucherNumero.trim() || null,
        notas: notas.trim() || null,
      };

      if (modoCompra === 'voucher_paquete') {
        payload.paquete = voucherPaquete;
      } else {
        if (storeValue.armedPack) {
          payload.paquete = storeValue.armedPack.paquete;
          payload.pack_selections = storeValue.armedPack.selections.map((s) => ({
            codigo: s.codigo,
            nombre: s.nombre,
            cantidad: s.cantidad,
          }));
          payload.extra_items = storeValue.individualItems.map((i) => ({
            codigo: i.codigo,
            nombre: i.nombre,
            cantidad: i.cantidad,
          }));
        } else {
          payload.paquete = null;
          payload.extra_items = storeValue.individualItems.map((i) => ({
            codigo: i.codigo,
            nombre: i.nombre,
            cantidad: i.cantidad,
          }));
        }
      }

      const resp = await callEdgeFunction<DirectAfiliacionResult>('direct-afiliacion', payload);
      if (!resp?.ok || !resp.codigo) {
        throw new Error('No se recibió confirmación completa de la afiliación.');
      }

      setResult(resp);
      setStep('done');
      toast.success(`¡${resp.nombre_completo} fue afiliado con código ${resp.codigo}!`);
    } catch (err) {
      logger.error('DirectAfiliacion submit error', err);
      const msg = err instanceof Error ? err.message : 'Error inesperado al crear la afiliación.';
      setSubmitError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
      setProgressText('');
    }
  }

  function resetForAnother() {
    setNombre('');
    setUsername('');
    setUsernameAvailable(null);
    setCedula('');
    setEmail('');
    setTelefono('');
    setDireccion('');
    setCiudad('');
    setPassword(DEFAULT_PASSWORD);
    setDocCedulaFrente(null);
    setDocCedulaReverso(null);
    setDocPlanilla(null);
    setPatrocinadorId('');
    setSameAsSponsor(true);
    setStoreValue({ armedPack: null, individualItems: [] });
    setVoucherPaquete('');
    setBancoDestino('');
    setVoucherNumero('');
    setVoucherFile(null);
    setVoucherPreview(null);
    setNotas('');
    setSubmitError('');
    setResult(null);
    setStep(1);
    onCompleted();
  }

  // Resumen de totales para paso 4
  const summaryInitialTotal =
    modoCompra === 'voucher_paquete'
      ? voucherPkgObj?.precio ?? 0
      : storeTotals.initialTotal;
  const summaryExtraTotal = modoCompra === 'tienda_ahora' ? storeTotals.extraTotal : 0;
  const summaryGrandTotal = Math.round((summaryInitialTotal + summaryExtraTotal) * 100) / 100;
  const summaryBono40 = Math.round(summaryInitialTotal * 0.4 * 100) / 100;
  const summaryPaqueteKey: PaqueteKey | null =
    modoCompra === 'voucher_paquete'
      ? (voucherPaquete || null)
      : storeTotals.effectivePaquete;

  const STEPS: { num: 1 | 2 | 3 | 4; label: string; icon: React.ReactNode }[] = [
    { num: 1, label: 'Datos y Acceso', icon: <User size={14} /> },
    { num: 2, label: 'Patrocinador y Red', icon: <Network size={14} /> },
    { num: 3, label: 'Compra Inicial', icon: <ShoppingBag size={14} /> },
    { num: 4, label: 'Confirmar', icon: <ShieldCheck size={14} /> },
  ];

  // ═══════════════════════════════════════════════════════════
  // PANTALLA DE ÉXITO
  // ═══════════════════════════════════════════════════════════
  if (step === 'done' && result) {
    const nvInicial = formatNv(result.pedido_inicial_numero, result.pedido_inicial_id);
    const nvExtra = result.pedido_extra_id
      ? formatNv(result.pedido_extra_numero, result.pedido_extra_id)
      : null;
    const pkgLabel = planConfig.paquetes[result.paquete]?.etiqueta ?? result.paquete;

    const welcomeMsg = [
      `¡Bienvenido/a a SUMAK Vida Ecuador, ${result.nombre_completo}! 🌿`,
      ``,
      `Tu cuenta de distribuidor ya está activa:`,
      `• Código: ${result.codigo}`,
      `• Usuario: @${result.username}`,
      `• Cédula: ${result.cedula}`,
      `• Correo: ${result.email}`,
      `• Contraseña: ${result.passwordApplied}`,
      `• Paquete: ${pkgLabel} (Pedido ${nvInicial})`,
      result.pack_armado
        ? `• Tus productos iniciales ya fueron seleccionados y están en proceso de despacho.`
        : `• Recuerda ingresar a tu panel para elegir los productos de tu Paquete ${pkgLabel} sin costo adicional.`,
      ``,
      `Puedes ingresar con tu usuario, cédula o correo en: ${window.location.origin}/login`,
    ].join('\n');

    const waPhone = normalizeEcPhoneForWhatsapp(result.telefono);

    return (
      <div className="max-w-3xl mx-auto">
        <div className="bg-white border-2 border-[#1A4E26]/30 rounded-3xl overflow-hidden shadow-xl">
          <div className="bg-gradient-to-br from-[#0F2E18] via-[#1A4E26] to-[#256B36] px-6 sm:px-8 py-8 text-center text-white">
            <div className="w-16 h-16 rounded-full bg-white/15 border border-white/25 flex items-center justify-center mx-auto mb-4">
              <CheckCircle2 size={34} className="text-[#E8C94A]" />
            </div>
            <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-[#E8C94A] mb-1">
              Afiliación Directa Completada
            </p>
            <h2 className="font-heading font-black text-2xl sm:text-3xl">
              ¡{result.nombre_completo} ya es parte de SUMAK!
            </h2>
            <p className="text-white/80 text-sm mt-2 max-w-lg mx-auto">
              Cuenta activada, nodo ubicado en la red binaria, pedido inicial registrado y bono de afiliación calculado.
            </p>
          </div>

          <div className="p-6 sm:p-8 space-y-6">
            {/* Credenciales */}
            <div>
              <p className="text-[11px] font-extrabold uppercase tracking-wider text-[#6B7280] mb-3">
                Credenciales para entregar al nuevo distribuidor
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {[
                  { label: 'Código Distribuidor', value: result.codigo, key: 'cod', mono: true },
                  { label: 'Contraseña de acceso', value: result.passwordApplied, key: 'pwd', mono: true },
                  { label: 'Usuario (Login)', value: `@${result.username}`, copyVal: result.username, key: 'usr', mono: true },
                  { label: 'Correo / Cédula', value: `${result.email} · ${result.cedula}`, copyVal: result.email, key: 'em', mono: false },
                ].map((c) => (
                  <div
                    key={c.key}
                    className="bg-[#F4F7F5] border border-[#C8D8CB] rounded-xl px-4 py-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#9CA3AF]">{c.label}</p>
                      <p className={`text-sm font-bold text-[#111111] truncate mt-0.5 ${c.mono ? 'font-mono text-base text-[#1A4E26]' : ''}`}>
                        {c.value}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => copyText(c.copyVal ?? c.value, c.key)}
                      className="p-2 rounded-lg bg-white border border-[#C8D8CB] text-[#1A4E26] hover:bg-[#EBF4ED] shrink-0"
                      title="Copiar"
                    >
                      {copiedKey === c.key ? <Check size={14} /> : <Copy size={14} />}
                    </button>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-[#6B7280] mt-2">
                El nuevo distribuidor puede iniciar sesión con su <strong>usuario</strong>, <strong>cédula</strong> o <strong>correo electrónico</strong>.
              </p>
            </div>

            {/* Resumen de operación */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="bg-[#F8FAF9] border border-[#DCE7DF] rounded-xl p-4">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#6B7280]">Pedido Inicial</p>
                <p className="font-mono font-extrabold text-base text-[#111111] mt-1">{nvInicial}</p>
                <p className="text-xs font-bold text-[#1A4E26] mt-0.5">
                  ${Number(result.total_inicial).toFixed(2)} · {result.puntos_inicial} pts
                </p>
                <span
                  className={`inline-flex items-center gap-1 mt-2 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    result.pack_armado
                      ? 'bg-[#EBF4ED] text-[#1A4E26]'
                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                  }`}
                >
                  {result.pack_armado ? 'Productos ya armados ✓' : 'Pendiente de armar productos'}
                </span>
              </div>

              <div className="bg-[#F8FAF9] border border-[#DCE7DF] rounded-xl p-4">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#6B7280]">Bono Afiliación (40%)</p>
                <p className="font-heading font-extrabold text-xl text-[#1A4E26] mt-1">
                  ${Number(result.bono_afiliacion_monto).toFixed(2)}
                </p>
                <p className="text-xs text-[#374151] truncate mt-0.5">
                  Para: {result.patrocinador_nombre ?? 'Admin'}
                </p>
                <span
                  className={`inline-flex items-center mt-2 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                    result.bono_afiliacion_estado === 'pendiente'
                      ? 'bg-[#EBF4ED] text-[#1A4E26]'
                      : 'bg-amber-50 text-amber-700 border border-amber-200'
                  }`}
                >
                  {result.bono_afiliacion_estado === 'pendiente'
                    ? 'Pendiente de pago'
                    : 'Retenida (patrocinador sin recompra)'}
                </span>
              </div>

              <div className="bg-[#F8FAF9] border border-[#DCE7DF] rounded-xl p-4">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#6B7280]">Red Binaria</p>
                <p className="font-heading font-extrabold text-base text-[#111111] mt-1 capitalize">
                  {result.posicion_asignada === 'frontal'
                    ? '⭐ Frontal directo'
                    : `Pierna ${result.posicion_asignada}`}
                </p>
                <p className="text-xs text-[#6B7280] mt-0.5">
                  Paquete: <strong className="text-[#111111]">{pkgLabel}</strong>
                </p>
                {nvExtra && (
                  <p className="text-[11px] font-bold text-[#1A4E26] mt-2">
                    + Pedido extra {nvExtra} (${Number(result.total_extra).toFixed(2)})
                  </p>
                )}
              </div>
            </div>

            {/* Acciones rápidas */}
            <div className="flex flex-wrap gap-2.5 pt-2 border-t border-[#E5ECE7]">
              <button
                type="button"
                onClick={() => copyText(welcomeMsg, 'welcome')}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#1A4E26] text-white text-xs font-bold hover:bg-[#163F1E] transition-colors"
              >
                {copiedKey === 'welcome' ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey === 'welcome' ? 'Mensaje copiado' : 'Copiar mensaje de bienvenida'}
              </button>

              {waPhone && (
                <a
                  href={`https://wa.me/${waPhone}?text=${encodeURIComponent(welcomeMsg)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#25D366] text-white text-xs font-bold hover:bg-[#1FB857] transition-colors"
                >
                  <MessageCircle size={14} />
                  Enviar por WhatsApp
                </a>
              )}

              <Link
                to={`${basePath}/distribuidores/${result.user_id}`}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white border border-[#C8D8CB] text-[#111111] text-xs font-bold hover:border-[#1A4E26]"
              >
                Ver ficha del distribuidor <ExternalLink size={12} />
              </Link>

              <button
                type="button"
                onClick={resetForAnother}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#EBF4ED] text-[#1A4E26] text-xs font-bold hover:bg-[#D7E8DA] ml-auto"
              >
                <UserPlus size={14} /> Afiliar otra persona
              </button>

              <button
                type="button"
                onClick={() => {
                  onCompleted();
                  onCancel();
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-xs font-bold hover:text-[#111111]"
              >
                Volver al listado
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ═══════════════════════════════════════════════════════════
  // WIZARD DE 4 PASOS
  // ═══════════════════════════════════════════════════════════
  return (
    <div className="space-y-6">
      {/* Header del wizard */}
      <div className="bg-gradient-to-r from-[#0F2E18] via-[#1A4E26] to-[#246334] rounded-3xl p-5 sm:p-6 text-white shadow-lg">
        <div className="flex items-start justify-between flex-wrap gap-4">
          <div>
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 text-white/75 hover:text-white text-xs font-semibold mb-2 transition-colors"
            >
              <ArrowLeft size={14} /> Volver a Solicitudes y Afiliación
            </button>
            <h2 className="font-heading font-black text-2xl sm:text-3xl flex items-center gap-2.5">
              <UserPlus size={24} className="text-[#E8C94A]" />
              Nueva Afiliación Directa
            </h2>
            <p className="text-white/80 text-xs sm:text-sm mt-1">
              Crea la cuenta del nuevo distribuidor, ubícalo en la red binaria y registra su compra inicial en un solo proceso.
            </p>
          </div>
          <div className="flex items-center gap-1.5 bg-white/10 border border-white/20 rounded-2xl p-1.5">
            {STEPS.map((s) => {
              const active = step === s.num;
              const done = typeof step === 'number' && step > s.num;
              const clickable = done;
              return (
                <button
                  key={s.num}
                  type="button"
                  disabled={!clickable}
                  onClick={() => clickable && setStep(s.num)}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                    active
                      ? 'bg-white text-[#1A4E26] shadow'
                      : done
                      ? 'bg-[#E8C94A]/20 text-[#E8C94A] hover:bg-[#E8C94A]/30 cursor-pointer'
                      : 'text-white/55 cursor-default'
                  }`}
                >
                  <span className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] font-black bg-black/15">
                    {done ? <Check size={11} /> : s.num}
                  </span>
                  <span className="hidden md:inline">{s.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ─── PASO 1: DATOS PERSONALES, ACCESO Y DOCUMENTOS ─── */}
      {step === 1 && (
        <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 sm:p-7 space-y-6">
          <div className="flex items-center gap-3 pb-4 border-b border-[#E5ECE7]">
            <div className="w-10 h-10 rounded-xl bg-[#EBF4ED] text-[#1A4E26] flex items-center justify-center">
              <User size={20} />
            </div>
            <div>
              <h3 className="font-heading font-bold text-lg text-[#111111]">
                Paso 1 · Datos Personales y Acceso
              </h3>
              <p className="text-xs text-[#6B7280]">
                Completa los mismos datos del registro oficial para crear la cuenta activa de inmediato.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Nombre completo */}
            <div>
              <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                Nombre completo <span className="text-[#1A4E26]">*</span>
              </label>
              <input
                type="text"
                value={nombre}
                onChange={(e) => setNombre(e.target.value)}
                placeholder="Ej: María Elena Paredes Castro"
                className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-3 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
              />
            </div>

            {/* Username */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider">
                  Nombre de usuario <span className="text-[#1A4E26]">*</span>
                </label>
                {nombre.trim().length >= 3 && (
                  <button
                    type="button"
                    onClick={() => setUsername(suggestUsernameFromName(nombre))}
                    className="text-[11px] font-bold text-[#1A4E26] hover:underline"
                  >
                    Sugerir desde nombre
                  </button>
                )}
              </div>
              <div className="relative">
                <AtSign size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''))}
                  maxLength={30}
                  placeholder="ej. mariaelena"
                  className={`w-full bg-white border rounded-xl pl-10 pr-4 py-3 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none ${
                    usernameError || usernameAvailable === false
                      ? 'border-red-300 focus:border-red-500'
                      : usernameAvailable === true
                      ? 'border-[#1A4E26]/50 focus:border-[#1A4E26]'
                      : 'border-[#C8D8CB] focus:border-[#1A4E26]'
                  }`}
                />
              </div>
              {usernameError && (
                <p className="mt-1 text-xs text-red-600 flex items-center gap-1">
                  <AlertCircle size={12} /> {usernameError}
                </p>
              )}
              {!usernameError && username && usernameChecking && (
                <p className="mt-1 text-xs text-[#9CA3AF]">Verificando disponibilidad…</p>
              )}
              {!usernameError && username && !usernameChecking && usernameAvailable === true && (
                <p className="mt-1 text-xs text-[#1A4E26] font-medium flex items-center gap-1">
                  <CheckCircle2 size={12} /> @{username} disponible
                </p>
              )}
              {!usernameError && username && !usernameChecking && usernameAvailable === false && (
                <p className="mt-1 text-xs text-red-600 flex items-center gap-1">
                  <AlertCircle size={12} /> Este usuario ya está en uso, elige otro.
                </p>
              )}
            </div>

            {/* Cédula */}
            <div>
              <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                Cédula de identidad (Ecuador) <span className="text-[#1A4E26]">*</span>
              </label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={10}
                value={cedula}
                onChange={(e) => setCedula(e.target.value.replace(/\D/g, ''))}
                placeholder="10 dígitos (ej. 1204567890)"
                className={`w-full bg-white border rounded-xl px-4 py-3 text-sm font-mono text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none ${
                  cedulaError || existingCedula
                    ? 'border-red-300 focus:border-red-500'
                    : cedula.length === 10 && !cedulaError
                    ? 'border-[#1A4E26]/50 focus:border-[#1A4E26]'
                    : 'border-[#C8D8CB] focus:border-[#1A4E26]'
                }`}
              />
              {cedulaError && (
                <p className="mt-1 text-xs text-red-600 flex items-center gap-1">
                  <AlertCircle size={12} /> {cedulaError}
                </p>
              )}
              {!cedulaError && existingCedula && (
                <p className="mt-1 text-xs text-red-600 flex items-center gap-1">
                  <AlertCircle size={12} /> Ya registrada: {existingCedula.codigo_distribuidor} — {existingCedula.nombre_completo}
                </p>
              )}
              {!cedulaError && !existingCedula && cedula.length === 10 && (
                <p className="mt-1 text-xs text-[#1A4E26] font-medium flex items-center gap-1">
                  <CheckCircle2 size={12} /> Cédula ecuatoriana válida y disponible
                </p>
              )}
            </div>

            {/* Email */}
            <div>
              <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                Correo electrónico <span className="text-[#1A4E26]">*</span>
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="cliente@correo.com"
                className={`w-full bg-white border rounded-xl px-4 py-3 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none ${
                  existingEmail || (email && !isValidEmail(email))
                    ? 'border-red-300 focus:border-red-500'
                    : 'border-[#C8D8CB] focus:border-[#1A4E26]'
                }`}
              />
              {existingEmail && (
                <p className="mt-1 text-xs text-red-600 flex items-center gap-1">
                  <AlertCircle size={12} /> Ya registrado: {existingEmail.codigo_distribuidor} — {existingEmail.nombre_completo}
                </p>
              )}
            </div>

            {/* Teléfono */}
            <div>
              <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                Teléfono / WhatsApp <span className="text-[#1A4E26]">*</span>
              </label>
              <input
                type="tel"
                value={telefono}
                onChange={(e) => setTelefono(e.target.value)}
                placeholder="09XXXXXXXX"
                className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-3 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
              />
            </div>

            {/* Ciudad */}
            <div>
              <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                Ciudad <span className="text-[#1A4E26]">*</span>
              </label>
              <input
                type="text"
                value={ciudad}
                onChange={(e) => setCiudad(e.target.value)}
                placeholder="Ej: Babahoyo, Guayaquil, Quito..."
                className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-3 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
              />
            </div>

            {/* Dirección */}
            <div className="md:col-span-2">
              <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                Dirección completa <span className="text-[#1A4E26]">*</span>
              </label>
              <input
                type="text"
                value={direccion}
                onChange={(e) => setDireccion(e.target.value)}
                placeholder="Calle principal, número y referencia"
                className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-3 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
              />
            </div>
          </div>

          {/* Contraseña inicial */}
          <div className="bg-[#F8FAF9] border border-[#DCE7DF] rounded-2xl p-4">
            <div className="flex items-center justify-between flex-wrap gap-2 mb-2">
              <label className="text-xs font-bold uppercase tracking-wider text-[#1A4E26] flex items-center gap-1.5">
                <KeyRound size={14} /> Contraseña inicial de acceso *
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPassword(DEFAULT_PASSWORD)}
                  className="text-[11px] font-bold text-[#1A4E26] bg-white border border-[#C8D8CB] px-2.5 py-1 rounded-lg hover:bg-[#EBF4ED]"
                >
                  Usar {DEFAULT_PASSWORD}
                </button>
                <button
                  type="button"
                  onClick={() => setPassword(generateRandomPassword())}
                  className="inline-flex items-center gap-1 text-[11px] font-bold text-[#374151] bg-white border border-[#C8D8CB] px-2.5 py-1 rounded-lg hover:border-[#1A4E26]"
                >
                  <RefreshCw size={11} /> Aleatoria
                </button>
              </div>
            </div>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Mínimo 8 caracteres"
                className="w-full bg-white border border-[#C8D8CB] rounded-xl pl-4 pr-11 py-2.5 text-sm font-mono font-bold text-[#111111] focus:outline-none focus:border-[#1A4E26]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#111111]"
                aria-label="Mostrar u ocultar contraseña"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            <p className="text-[11px] text-[#6B7280] mt-1.5">
              Por defecto se asigna <code className="font-mono font-bold text-[#1A4E26]">{DEFAULT_PASSWORD}</code>, o puedes escribir la clave que el cliente elija ahora mismo.
            </p>
          </div>

          {/* Documentos opcionales */}
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-[#6B7280] mb-2.5 flex items-center gap-1.5">
              <FileText size={13} /> Documentos del afiliado (opcionales — se guardan en su ficha)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <CompactDocUpload
                label="Cédula (frente)"
                file={docCedulaFrente}
                onFile={setDocCedulaFrente}
                onClear={() => setDocCedulaFrente(null)}
              />
              <CompactDocUpload
                label="Cédula (reverso)"
                file={docCedulaReverso}
                onFile={setDocCedulaReverso}
                onClear={() => setDocCedulaReverso(null)}
              />
              <CompactDocUpload
                label="Planilla servicios básicos"
                file={docPlanilla}
                onFile={setDocPlanilla}
                onClear={() => setDocPlanilla(null)}
              />
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-4 border-t border-[#E5ECE7]">
            <button
              type="button"
              onClick={onCancel}
              className="px-5 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:text-[#111111]"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!step1Valid}
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#1A4E26] text-white text-sm font-bold hover:bg-[#163F1E] disabled:opacity-40 disabled:cursor-not-allowed transition-all"
            >
              Siguiente: Patrocinador y Red <ArrowRight size={15} />
            </button>
          </div>
        </div>
      )}

      {/* ─── PASO 2: PATROCINADOR Y UBICACIÓN EN LA RED ───── */}
      {step === 2 && (
        <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 sm:p-7 space-y-6">
          <div className="flex items-center gap-3 pb-4 border-b border-[#E5ECE7]">
            <div className="w-10 h-10 rounded-xl bg-[#EBF4ED] text-[#1A4E26] flex items-center justify-center">
              <Network size={20} />
            </div>
            <div>
              <h3 className="font-heading font-bold text-lg text-[#111111]">
                Paso 2 · Patrocinador y Ubicación en la Red Binaria
              </h3>
              <p className="text-xs text-[#6B7280]">
                Define quién patrocinó al nuevo afiliado (cobra el bono del 40%) y exactamente dónde se ubicará en el árbol binario.
              </p>
            </div>
          </div>

          {loadingNetwork ? (
            <div className="flex items-center justify-center py-12">
              <div className="w-8 h-8 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Patrocinador */}
              <div className="space-y-3 bg-[#F8FAF9] border border-[#DCE7DF] rounded-2xl p-4 sm:p-5">
                <div className="flex items-center gap-2">
                  <Users size={16} className="text-[#1A4E26]" />
                  <h4 className="font-heading font-bold text-sm text-[#111111]">
                    1. Patrocinador (Bono referido 40%)
                  </h4>
                </div>

                <div className="relative">
                  <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
                  <input
                    type="text"
                    value={sponsorSearch}
                    onChange={(e) => setSponsorSearch(e.target.value)}
                    placeholder="Filtrar patrocinador por código, nombre o cédula..."
                    className="w-full bg-white border border-[#C8D8CB] rounded-xl pl-9 pr-3 py-2.5 text-xs text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
                  />
                </div>

                <select
                  value={patrocinadorId}
                  onChange={(e) => setPatrocinadorId(e.target.value)}
                  className="w-full bg-white border border-[#C8D8CB] rounded-xl px-3.5 py-3 text-sm text-[#111111] focus:outline-none focus:border-[#1A4E26]"
                >
                  <option value="">★ Sin patrocinador declarado (bono 40% al Admin)</option>
                  {filteredSponsors.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.rol === 'admin' ? '★ ' : ''}
                      {d.codigo_distribuidor ?? 'SIN-COD'} — {d.nombre_completo ?? d.email}
                      {d.rol === 'admin' ? ' (Admin)' : ''}
                    </option>
                  ))}
                </select>

                {/* Estado mensual del patrocinador */}
                <div
                  className={`rounded-xl px-3.5 py-3 border text-xs ${
                    sponsorActiveMonth === true
                      ? 'bg-[#EBF4ED] border-[#1A4E26]/25 text-[#1A4E26]'
                      : sponsorActiveMonth === false
                      ? 'bg-amber-50 border-amber-200 text-amber-800'
                      : 'bg-white border-[#C8D8CB] text-[#6B7280]'
                  }`}
                >
                  <p className="font-bold">
                    {selectedSponsor
                      ? `${selectedSponsor.codigo_distribuidor ?? ''} · ${selectedSponsor.nombre_completo}`
                      : `Admin (${adminProfile?.nombre_completo ?? 'SUMAK'})`}
                  </p>
                  <p className="mt-0.5 text-[11px]">
                    {sponsorActiveMonth === null
                      ? 'Verificando activación mensual del patrocinador…'
                      : sponsorActiveMonth
                      ? '✓ Activo este mes (o Admin): el bono del 40% entrará directamente como Pendiente de pago.'
                      : '⏳ Sin recompra de $100 este mes todavía: el bono del 40% quedará Retenido y se liberará automáticamente cuando active en el mes.'}
                  </p>
                </div>
              </div>

              {/* Ubicación binaria */}
              <div className="space-y-3 bg-[#F8FAF9] border border-[#DCE7DF] rounded-2xl p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Network size={16} className="text-[#1A4E26]" />
                    <h4 className="font-heading font-bold text-sm text-[#111111]">
                      2. Ubicación en el Árbol Binario
                    </h4>
                  </div>
                  <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#1A4E26] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sameAsSponsor}
                      onChange={(e) => {
                        setSameAsSponsor(e.target.checked);
                        if (!e.target.checked && !padreProfileId && adminProfile) {
                          setPadreProfileId(patrocinadorId || adminProfile.id);
                        }
                      }}
                      className="accent-[#1A4E26]"
                    />
                    Bajo el mismo patrocinador
                  </label>
                </div>

                {!sameAsSponsor && (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]" />
                      <input
                        type="text"
                        value={padreSearch}
                        onChange={(e) => setPadreSearch(e.target.value)}
                        placeholder="Buscar nodo padre por código o nombre..."
                        className="w-full bg-white border border-[#C8D8CB] rounded-xl pl-9 pr-3 py-2 text-xs text-[#111111] focus:outline-none focus:border-[#1A4E26]"
                      />
                    </div>
                    <select
                      value={padreProfileId}
                      onChange={(e) => setPadreProfileId(e.target.value)}
                      className="w-full bg-white border border-[#C8D8CB] rounded-xl px-3.5 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#1A4E26]"
                    >
                      {filteredPadres.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.rol === 'admin' ? '★ ' : ''}
                          {d.codigo_distribuidor ?? 'SIN-COD'} — {d.nombre_completo ?? d.email}
                          {d.rol === 'admin' ? ' (Admin)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {/* Slots del padre seleccionado */}
                <div className="pt-1">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-[#6B7280] mb-2">
                    Posición bajo {selectedPadre?.codigo_distribuidor ?? 'Admin'} ({selectedPadre?.nombre_completo ?? 'Admin'})
                  </p>

                  {padreSlotInfo.isAdmin ? (
                    <div className="bg-[#EBF4ED] border border-[#1A4E26]/30 rounded-xl p-3.5 text-xs text-[#1A4E26]">
                      <p className="font-bold">★ Frontal directo del Administrador</p>
                      <p className="mt-0.5 text-[11px]">
                        El administrador puede tener ilimitados frontales directos (sin restricción Izquierda/Derecha).
                      </p>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {/* Izquierda */}
                      <button
                        type="button"
                        disabled={Boolean(padreSlotInfo.izqOcupadoPor)}
                        onClick={() => setPosicionDeseada('izquierda')}
                        className={`text-left rounded-xl p-3 border-2 transition-all ${
                          padreSlotInfo.izqOcupadoPor
                            ? 'bg-gray-50 border-gray-200 opacity-60 cursor-not-allowed'
                            : posicionDeseada === 'izquierda'
                            ? 'bg-[#EBF4ED] border-[#1A4E26] shadow-xs'
                            : 'bg-white border-[#C8D8CB] hover:border-[#1A4E26]/50'
                        }`}
                      >
                        <p className="text-xs font-extrabold text-[#111111]">← Izquierda</p>
                        <p className="text-[10px] mt-1 text-[#6B7280] leading-tight">
                          {padreSlotInfo.izqOcupadoPor
                            ? `Ocupada: ${padreSlotInfo.izqOcupadoPor.codigo_distribuidor ?? padreSlotInfo.izqOcupadoPor.nombre_completo}`
                            : 'Disponible'}
                        </p>
                      </button>

                      {/* Derecha */}
                      <button
                        type="button"
                        disabled={Boolean(padreSlotInfo.derOcupadoPor)}
                        onClick={() => setPosicionDeseada('derecha')}
                        className={`text-left rounded-xl p-3 border-2 transition-all ${
                          padreSlotInfo.derOcupadoPor
                            ? 'bg-gray-50 border-gray-200 opacity-60 cursor-not-allowed'
                            : posicionDeseada === 'derecha'
                            ? 'bg-[#EBF4ED] border-[#1A4E26] shadow-xs'
                            : 'bg-white border-[#C8D8CB] hover:border-[#1A4E26]/50'
                        }`}
                      >
                        <p className="text-xs font-extrabold text-[#111111]">Derecha →</p>
                        <p className="text-[10px] mt-1 text-[#6B7280] leading-tight">
                          {padreSlotInfo.derOcupadoPor
                            ? `Ocupada: ${padreSlotInfo.derOcupadoPor.codigo_distribuidor ?? padreSlotInfo.derOcupadoPor.nombre_completo}`
                            : 'Disponible'}
                        </p>
                      </button>

                      {/* Frontal nuevo */}
                      <button
                        type="button"
                        onClick={() => setPosicionDeseada('frontal')}
                        className={`text-left rounded-xl p-3 border-2 transition-all ${
                          posicionDeseada === 'frontal'
                            ? 'bg-[#FFFDF0] border-[#D4AF37] shadow-xs'
                            : 'bg-white border-[#C8D8CB] hover:border-[#D4AF37]/60'
                        }`}
                      >
                        <p className="text-xs font-extrabold text-[#92680A]">⭐ Frontal nuevo</p>
                        <p className="text-[10px] mt-1 text-[#6B7280] leading-tight">
                          Rama paralela sin límite
                        </p>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-between gap-3 pt-4 border-t border-[#E5ECE7]">
            <button
              type="button"
              onClick={() => setStep(1)}
              className="inline-flex items-center gap-1.5 px-5 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:text-[#111111]"
            >
              <ArrowLeft size={15} /> Anterior
            </button>
            <button
              type="button"
              disabled={!step2Valid}
              onClick={() => setStep(3)}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#1A4E26] text-white text-sm font-bold hover:bg-[#163F1E] disabled:opacity-40 disabled:cursor-not-allowed transition-all"
            >
              Siguiente: Compra Inicial <ArrowRight size={15} />
            </button>
          </div>
        </div>
      )}

      {/* ─── PASO 3: COMPRA INICIAL (DOS OPCIONES) ────────── */}
      {step === 3 && (
        <div className="space-y-5">
          {/* Selector de las 2 opciones de compra */}
          <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 sm:p-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-[#EBF4ED] text-[#1A4E26] flex items-center justify-center">
                <ShoppingBag size={20} />
              </div>
              <div>
                <h3 className="font-heading font-bold text-lg text-[#111111]">
                  Paso 3 · Compra Inicial de la Nueva Cuenta
                </h3>
                <p className="text-xs text-[#6B7280]">
                  Elige cómo deseas registrar la compra de afiliación junto con el cliente.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* Opción 1: Realizar compra ahora */}
              <button
                type="button"
                onClick={() => setModoCompra('tienda_ahora')}
                className={`text-left rounded-2xl border-2 p-4 sm:p-5 transition-all ${
                  modoCompra === 'tienda_ahora'
                    ? 'border-[#1A4E26] bg-[#EBF4ED] shadow-[0_6px_24px_rgba(26,78,38,0.12)]'
                    : 'border-[#C8D8CB] bg-white hover:border-[#1A4E26]/40'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                      modoCompra === 'tienda_ahora'
                        ? 'bg-[#1A4E26] text-white'
                        : 'bg-[#F4F7F5] text-[#1A4E26]'
                    }`}
                  >
                    <ShoppingBag size={20} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-heading font-bold text-base text-[#111111]">
                        Realizar compra ahora
                      </p>
                      {modoCompra === 'tienda_ahora' && (
                        <span className="text-[10px] font-extrabold uppercase tracking-wider bg-[#1A4E26] text-white px-2 py-0.5 rounded-full">
                          Activa
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#374151] mt-1 leading-relaxed">
                      Abre la <strong>Tienda SUMAK</strong> para elegir y armar su paquete o seleccionar los productos ahora mismo, con toda la lógica de una cuenta nueva.
                    </p>
                  </div>
                </div>
              </button>

              {/* Opción 2: Subir voucher directamente */}
              <button
                type="button"
                onClick={() => setModoCompra('voucher_paquete')}
                className={`text-left rounded-2xl border-2 p-4 sm:p-5 transition-all ${
                  modoCompra === 'voucher_paquete'
                    ? 'border-[#1A4E26] bg-[#EBF4ED] shadow-[0_6px_24px_rgba(26,78,38,0.12)]'
                    : 'border-[#C8D8CB] bg-white hover:border-[#1A4E26]/40'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${
                      modoCompra === 'voucher_paquete'
                        ? 'bg-[#1A4E26] text-white'
                        : 'bg-[#F4F7F5] text-[#1A4E26]'
                    }`}
                  >
                    <Receipt size={20} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-heading font-bold text-base text-[#111111]">
                        Subir voucher directamente
                      </p>
                      {modoCompra === 'voucher_paquete' && (
                        <span className="text-[10px] font-extrabold uppercase tracking-wider bg-[#1A4E26] text-white px-2 py-0.5 rounded-full">
                          Activa
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#374151] mt-1 leading-relaxed">
                      El cliente ya pagó su paquete: sube el <strong>voucher de compra</strong> y selecciona únicamente <strong>qué paquete compró</strong> (podrá armar sus productos luego).
                    </p>
                  </div>
                </div>
              </button>
            </div>
          </div>

          {/* ── CONTENIDO MODO A: TIENDA EMBEBIDA + PAGO ───── */}
          {modoCompra === 'tienda_ahora' && (
            <div className="space-y-5">
              <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 sm:p-6">
                <AfiliacionStorePicker value={storeValue} onChange={setStoreValue} />
              </div>

              {/* Pago de la compra en tienda */}
              <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 sm:p-6 space-y-5">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <h4 className="font-heading font-bold text-base text-[#111111] flex items-center gap-2">
                    <Landmark size={17} className="text-[#1A4E26]" />
                    Registro del pago ({storeTotals.grandTotal > 0 ? `$${storeTotals.grandTotal.toFixed(2)}` : 'selecciona productos arriba'})
                  </h4>
                </div>

                {/* Método: Transferencia vs Efectivo en oficina */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => setMetodoPago('transferencia')}
                    className={`flex items-center gap-3 p-3.5 rounded-xl border-2 text-left transition-all ${
                      metodoPago === 'transferencia'
                        ? 'border-[#1A4E26] bg-[#EBF4ED]'
                        : 'border-[#C8D8CB] bg-white hover:border-[#A8C2AD]'
                    }`}
                  >
                    <Landmark size={18} className="text-[#1A4E26] shrink-0" />
                    <div>
                      <p className="text-sm font-bold text-[#111111]">Transferencia / Depósito</p>
                      <p className="text-[11px] text-[#6B7280]">Requiere banco y foto/PDF del voucher</p>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMetodoPago('efectivo');
                      if (!bancoDestino) setBancoDestino('Efectivo (Oficina SUMAK)');
                    }}
                    className={`flex items-center gap-3 p-3.5 rounded-xl border-2 text-left transition-all ${
                      metodoPago === 'efectivo'
                        ? 'border-[#1A4E26] bg-[#EBF4ED]'
                        : 'border-[#C8D8CB] bg-white hover:border-[#A8C2AD]'
                    }`}
                  >
                    <Banknote size={18} className="text-[#1A4E26] shrink-0" />
                    <div>
                      <p className="text-sm font-bold text-[#111111]">Efectivo / Pago en oficina</p>
                      <p className="text-[11px] text-[#6B7280]">Pago presencial con admin o secretaría</p>
                    </div>
                  </button>
                </div>

                {/* Cuentas bancarias de referencia si es transferencia */}
                {metodoPago === 'transferencia' && (
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                    {bankAccounts.map((b) => {
                      const selected = bancoDestino === b.banco;
                      return (
                        <div
                          key={b.banco}
                          onClick={() => setBancoDestino(b.banco)}
                          className={`rounded-xl border-2 p-3 cursor-pointer transition-all ${
                            selected
                              ? 'border-[#1A4E26] bg-[#EBF4ED]'
                              : 'border-[#C8D8CB] bg-[#FAFBFA] hover:border-[#1A4E26]/40'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <p className="text-xs font-extrabold text-[#111111]">{b.banco}</p>
                            {selected && <CheckCircle2 size={14} className="text-[#1A4E26]" />}
                          </div>
                          <p className="text-[10px] text-[#6B7280]">{b.tipo} · {b.titular}</p>
                          <div className="flex items-center justify-between gap-2 mt-1.5">
                            <span className="font-mono font-bold text-xs text-[#1A4E26]">{b.numero}</span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                copyText(b.numero, `bk-${b.banco}`);
                              }}
                              className="text-[10px] font-bold text-[#1A4E26] hover:underline"
                            >
                              {copiedKey === `bk-${b.banco}` ? 'Copiado' : 'Copiar'}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                      {metodoPago === 'transferencia' ? 'Banco destino *' : 'Forma de cobro'}
                    </label>
                    {metodoPago === 'transferencia' ? (
                      <select
                        value={bancoDestino}
                        onChange={(e) => setBancoDestino(e.target.value)}
                        className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#1A4E26]"
                      >
                        <option value="">Selecciona un banco...</option>
                        {bankAccounts.map((b) => (
                          <option key={b.banco} value={b.banco}>{b.banco}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        value={bancoDestino}
                        onChange={(e) => setBancoDestino(e.target.value)}
                        placeholder="Efectivo (Oficina SUMAK)"
                        className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#1A4E26]"
                      />
                    )}
                  </div>

                  <div>
                    <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                      {metodoPago === 'transferencia' ? 'N° de comprobante / referencia' : 'N° de recibo (opcional)'}
                    </label>
                    <input
                      type="text"
                      value={voucherNumero}
                      onChange={(e) => setVoucherNumero(e.target.value)}
                      placeholder="Ej: 19122026001234"
                      className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm font-mono text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
                    />
                  </div>
                </div>

                {/* Upload voucher */}
                <div>
                  <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                    Comprobante / Voucher {metodoPago === 'transferencia' ? '*' : '(opcional)'}
                  </label>
                  {voucherFile ? (
                    <div className="bg-[#F4F7F5] border border-[#1A4E26]/40 rounded-xl p-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        {voucherPreview ? (
                          <img src={voucherPreview} alt="Voucher" className="w-16 h-16 object-cover rounded-lg border border-[#C8D8CB]" />
                        ) : (
                          <div className="w-12 h-12 rounded-lg bg-[#EBF4ED] text-[#1A4E26] flex items-center justify-center shrink-0">
                            <FileText size={20} />
                          </div>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-bold text-[#1A4E26] truncate">{voucherFile.name}</p>
                          <p className="text-xs text-[#6B7280]">{(voucherFile.size / 1024).toFixed(0)} KB · Listo para subir</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setVoucherFile(null);
                          setVoucherPreview(null);
                        }}
                        className="px-3 py-1.5 rounded-lg bg-white border border-[#C8D8CB] text-xs font-bold text-red-600 hover:bg-red-50"
                      >
                        Cambiar
                      </button>
                    </div>
                  ) : (
                    <label className="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-[#C8D8CB] hover:border-[#1A4E26]/50 rounded-xl p-6 cursor-pointer bg-[#F8FAF9] transition-colors">
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,application/pdf"
                        className="sr-only"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) onSelectVoucherFile(f);
                        }}
                      />
                      <Upload size={24} className="text-[#1A4E26]" />
                      <p className="text-sm font-semibold text-[#111111]">Subir imagen o PDF del voucher</p>
                      <p className="text-xs text-[#9CA3AF]">JPG, PNG, WEBP o PDF · Máx 5 MB</p>
                    </label>
                  )}
                </div>

                {/* Notas */}
                <div>
                  <label className="block text-[#6B7280] text-xs font-semibold uppercase tracking-wider mb-1.5">
                    Notas de entrega / envío (opcional)
                  </label>
                  <input
                    type="text"
                    value={notas}
                    onChange={(e) => setNotas(e.target.value)}
                    placeholder="Ej: Retira en oficina Babahoyo / Enviar a dirección registrada"
                    className="w-full bg-white border border-[#C8D8CB] rounded-xl px-4 py-2.5 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
                  />
                </div>
              </div>
            </div>
          )}

          {/* ── CONTENIDO MODO B: SOLO PAQUETE + VOUCHER ───── */}
          {modoCompra === 'voucher_paquete' && (
            <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 sm:p-7 space-y-6">
              {/* 1. Elegir qué paquete se compró */}
              <div>
                <h4 className="font-heading font-bold text-base text-[#111111] mb-1 flex items-center gap-2">
                  <Package size={17} className="text-[#1A4E26]" />
                  1. ¿Qué paquete compró el cliente? *
                </h4>
                <p className="text-xs text-[#6B7280] mb-4">
                  Selecciona el paquete correspondiente al comprobante. El cliente podrá elegir sus productos desde su panel sin volver a pagar.
                </p>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {affiliatePackages.map((pkg) => {
                    const selected = voucherPaquete === pkg.paqueteKey;
                    const Icon =
                      pkg.paqueteKey === 'basico'
                        ? Star
                        : pkg.paqueteKey === 'emprendedor'
                        ? Award
                        : Crown;
                    return (
                      <button
                        key={pkg.paqueteKey}
                        type="button"
                        onClick={() => setVoucherPaquete(pkg.paqueteKey)}
                        className={`relative text-left rounded-2xl border-2 p-5 transition-all ${
                          selected
                            ? 'border-[#1A4E26] bg-[#EBF4ED] shadow-[0_8px_24px_rgba(26,78,38,0.12)]'
                            : 'border-[#C8D8CB] bg-white hover:border-[#1A4E26]/45'
                        }`}
                      >
                        {pkg.destacado && (
                          <span className="absolute top-3 right-3 bg-[#D4AF37] text-[#0B2913] text-[9px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full">
                            Popular
                          </span>
                        )}
                        <div className="flex items-center gap-2.5 mb-3">
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center ${
                              selected ? 'bg-[#1A4E26] text-white' : 'bg-[#F4F7F5] text-[#1A4E26]'
                            }`}
                          >
                            <Icon size={17} />
                          </div>
                          <div>
                            <p className="font-heading font-bold text-base text-[#111111]">{pkg.nombre}</p>
                            <p className="text-[11px] text-[#6B7280]">{pkg.productos} productos · {pkg.puntos} pts</p>
                          </div>
                        </div>

                        <div className="flex items-baseline justify-between pt-3 border-t border-black/10">
                          <p className="font-heading font-black text-3xl text-[#1A4E26]">${pkg.precio}</p>
                          <div className="text-right">
                            <p className="text-[9px] font-bold uppercase tracking-wider text-[#6B7280]">Bono 40%</p>
                            <p className="text-xs font-extrabold text-[#1A4E26]">${(pkg.precio * 0.4).toFixed(2)}</p>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 2. Subir el voucher de compra */}
              <div className="pt-2 border-t border-[#E5ECE7]">
                <h4 className="font-heading font-bold text-base text-[#111111] mb-1 flex items-center gap-2">
                  <Receipt size={17} className="text-[#1A4E26]" />
                  2. Subir voucher de compra *
                </h4>
                <p className="text-xs text-[#6B7280] mb-3">
                  Adjunta la foto o PDF del depósito/transferencia. Quedará vinculado tanto a la solicitud como al pedido inicial.
                </p>

                {voucherFile ? (
                  <div className="bg-[#F4F7F5] border-2 border-[#1A4E26]/40 rounded-2xl p-4 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      {voucherPreview ? (
                        <img
                          src={voucherPreview}
                          alt="Voucher"
                          className="w-24 h-24 object-contain rounded-xl bg-white border border-[#C8D8CB]"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-xl bg-[#EBF4ED] text-[#1A4E26] flex items-center justify-center shrink-0">
                          <FileText size={24} />
                        </div>
                      )}
                      <div className="min-w-0">
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold text-[#1A4E26] bg-[#EBF4ED] px-2 py-0.5 rounded-full mb-1">
                          <CheckCircle2 size={11} /> Voucher cargado
                        </span>
                        <p className="text-sm font-bold text-[#111111] truncate">{voucherFile.name}</p>
                        <p className="text-xs text-[#6B7280]">{(voucherFile.size / 1024).toFixed(0)} KB</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setVoucherFile(null);
                        setVoucherPreview(null);
                      }}
                      className="px-3.5 py-2 rounded-xl bg-white border border-[#C8D8CB] text-xs font-bold text-red-600 hover:bg-red-50 shrink-0"
                    >
                      Cambiar
                    </button>
                  </div>
                ) : (
                  <label className="flex flex-col items-center justify-center gap-2.5 border-2 border-dashed border-[#C8D8CB] hover:border-[#1A4E26]/60 rounded-2xl p-8 cursor-pointer bg-[#F8FAF9] transition-all">
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,application/pdf"
                      className="sr-only"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) onSelectVoucherFile(f);
                      }}
                    />
                    <div className="w-12 h-12 rounded-2xl bg-[#EBF4ED] text-[#1A4E26] flex items-center justify-center">
                      <Upload size={22} />
                    </div>
                    <p className="text-sm font-bold text-[#111111]">Haz clic para subir el voucher de pago</p>
                    <p className="text-xs text-[#9CA3AF]">JPG, PNG, WEBP o PDF · Máximo 5 MB</p>
                  </label>
                )}

                {/* Datos opcionales del voucher */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-4">
                  <div>
                    <label className="block text-[#6B7280] text-[11px] font-semibold uppercase tracking-wider mb-1">
                      Banco (opcional)
                    </label>
                    <select
                      value={bancoDestino}
                      onChange={(e) => setBancoDestino(e.target.value)}
                      className="w-full bg-white border border-[#C8D8CB] rounded-xl px-3.5 py-2.5 text-sm text-[#111111] focus:outline-none focus:border-[#1A4E26]"
                    >
                      <option value="">Sin especificar</option>
                      {bankAccounts.map((b) => (
                        <option key={b.banco} value={b.banco}>{b.banco}</option>
                      ))}
                      <option value="Efectivo (Oficina SUMAK)">Efectivo (Oficina SUMAK)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[#6B7280] text-[11px] font-semibold uppercase tracking-wider mb-1">
                      N° comprobante (opcional)
                    </label>
                    <input
                      type="text"
                      value={voucherNumero}
                      onChange={(e) => setVoucherNumero(e.target.value)}
                      placeholder="Referencia bancaria"
                      className="w-full bg-white border border-[#C8D8CB] rounded-xl px-3.5 py-2.5 text-sm font-mono text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
                    />
                  </div>
                  <div>
                    <label className="block text-[#6B7280] text-[11px] font-semibold uppercase tracking-wider mb-1">
                      Nota interna (opcional)
                    </label>
                    <input
                      type="text"
                      value={notas}
                      onChange={(e) => setNotas(e.target.value)}
                      placeholder="Observaciones..."
                      className="w-full bg-white border border-[#C8D8CB] rounded-xl px-3.5 py-2.5 text-sm text-[#111111] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#1A4E26]"
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Footer navegación Paso 3 */}
          <div className="bg-white border border-[#C8D8CB] rounded-2xl p-4 flex items-center justify-between flex-wrap gap-3">
            <button
              type="button"
              onClick={() => setStep(2)}
              className="inline-flex items-center gap-1.5 px-5 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:text-[#111111]"
            >
              <ArrowLeft size={15} /> Anterior
            </button>
            <div className="flex items-center gap-3 flex-wrap">
              {!step3Valid && (
                <p className="text-xs text-amber-700 font-medium">
                  {modoCompra === 'voucher_paquete'
                    ? 'Selecciona un paquete y sube el voucher para continuar.'
                    : !storeTotals.isValid
                    ? storeTotals.validationMessage
                    : 'Selecciona el banco y sube el voucher de transferencia (o elige Efectivo).'}
                </p>
              )}
              <button
                type="button"
                disabled={!step3Valid}
                onClick={() => {
                  setSubmitError('');
                  setStep(4);
                }}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#1A4E26] text-white text-sm font-bold hover:bg-[#163F1E] disabled:opacity-40 disabled:cursor-not-allowed transition-all"
              >
                Revisar y Confirmar <ArrowRight size={15} />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── PASO 4: RESUMEN Y CONFIRMACIÓN FINAL ─────────── */}
      {step === 4 && (
        <div className="bg-white border border-[#C8D8CB] rounded-2xl p-5 sm:p-7 space-y-6">
          <div className="flex items-center gap-3 pb-4 border-b border-[#E5ECE7]">
            <div className="w-10 h-10 rounded-xl bg-[#EBF4ED] text-[#1A4E26] flex items-center justify-center">
              <ShieldCheck size={20} />
            </div>
            <div>
              <h3 className="font-heading font-bold text-lg text-[#111111]">
                Paso 4 · Resumen y Confirmación de Afiliación
              </h3>
              <p className="text-xs text-[#6B7280]">
                Verifica los datos antes de crear la cuenta, el nodo en la red binaria y el pedido inicial.
              </p>
            </div>
          </div>

          {submitError && (
            <div className="flex items-start gap-2.5 bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-red-700 text-sm">
              <AlertCircle size={18} className="shrink-0 mt-0.5" />
              <p>{submitError}</p>
            </div>
          )}

          {submitting && (
            <div className="flex items-center gap-3 bg-[#EBF4ED] border border-[#1A4E26]/30 rounded-xl px-4 py-3 text-sm text-[#1A4E26] font-semibold">
              <div className="w-4 h-4 border-2 border-[#1A4E26] border-t-transparent rounded-full animate-spin shrink-0" />
              <span>{progressText || 'Procesando afiliación...'}</span>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Datos personales */}
            <div className="bg-[#F8FAF9] border border-[#DCE7DF] rounded-2xl p-4 space-y-2 text-xs">
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#1A4E26] mb-2">
                Nuevo Distribuidor
              </p>
              <div className="flex justify-between gap-3"><span className="text-[#6B7280]">Nombre</span><strong className="text-[#111111] text-right">{nombre}</strong></div>
              <div className="flex justify-between gap-3"><span className="text-[#6B7280]">Usuario</span><strong className="font-mono text-[#1A4E26]">@{username}</strong></div>
              <div className="flex justify-between gap-3"><span className="text-[#6B7280]">Cédula</span><strong className="font-mono text-[#111111]">{cedula}</strong></div>
              <div className="flex justify-between gap-3"><span className="text-[#6B7280]">Correo</span><strong className="text-[#111111] text-right break-all">{email}</strong></div>
              <div className="flex justify-between gap-3"><span className="text-[#6B7280]">Teléfono</span><strong className="text-[#111111]">{telefono}</strong></div>
              <div className="flex justify-between gap-3"><span className="text-[#6B7280]">Ciudad / Dir.</span><strong className="text-[#111111] text-right">{ciudad} · {direccion}</strong></div>
              <div className="flex justify-between gap-3 pt-1 border-t border-[#DCE7DF]"><span className="text-[#6B7280]">Contraseña inicial</span><strong className="font-mono text-[#1A4E26]">{password}</strong></div>
            </div>

            {/* Red + Comisiones */}
            <div className="bg-[#F8FAF9] border border-[#DCE7DF] rounded-2xl p-4 space-y-2 text-xs">
              <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#1A4E26] mb-2">
                Red Binaria y Comisiones
              </p>
              <div className="flex justify-between gap-3">
                <span className="text-[#6B7280]">Patrocinador</span>
                <strong className="text-[#111111] text-right">
                  {selectedSponsor
                    ? `${selectedSponsor.codigo_distribuidor} · ${selectedSponsor.nombre_completo}`
                    : `Sin patrocinador (Admin: ${adminProfile?.nombre_completo ?? 'SUMAK'})`}
                </strong>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#6B7280]">Padre en árbol</span>
                <strong className="text-[#111111] text-right">
                  {selectedPadre?.codigo_distribuidor ?? 'Admin'} · {selectedPadre?.nombre_completo ?? 'Admin'}
                </strong>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#6B7280]">Posición</span>
                <strong className="text-[#1A4E26] capitalize">
                  {padreSlotInfo.isAdmin || posicionDeseada === 'frontal'
                    ? '⭐ Frontal directo'
                    : `Pierna ${posicionDeseada}`}
                </strong>
              </div>
              <div className="flex justify-between gap-3 pt-2 border-t border-[#DCE7DF]">
                <span className="text-[#6B7280]">Bono afiliación (40%)</span>
                <strong className="text-[#1A4E26] text-sm">${summaryBono40.toFixed(2)}</strong>
              </div>
              <p className="text-[11px] text-[#6B7280] leading-relaxed">
                {sponsorActiveMonth === false
                  ? 'El bono iniciará en estado Retenida (patrocinador aún sin recompra de $100 este mes). La compra inicial no genera comisiones por nivel.'
                  : 'El bono entrará como Pendiente de pago. La compra inicial genera únicamente el bono de afiliación (sin comisiones por nivel).'}
              </p>
            </div>
          </div>

          {/* Compra inicial */}
          <div className="bg-gradient-to-r from-[#EBF4ED] via-[#F4FAF5] to-[#FFFDF4] border-2 border-[#1A4E26]/30 rounded-2xl p-4 sm:p-5 space-y-3">
            <div className="flex items-start justify-between flex-wrap gap-3">
              <div>
                <p className="text-[10px] font-extrabold uppercase tracking-wider text-[#1A4E26] flex items-center gap-1.5">
                  <Gift size={12} />
                  {modoCompra === 'voucher_paquete'
                    ? 'Modo: Subir voucher directamente (Paquete pendiente de armar)'
                    : 'Modo: Compra en tienda ahora (Productos seleccionados)'}
                </p>
                <p className="font-heading font-bold text-lg text-[#111111] mt-0.5">
                  {summaryPaqueteKey
                    ? `Nivel ${planConfig.paquetes[summaryPaqueteKey].etiqueta}`
                    : 'Compra inicial'}
                  {' '}· Pedido Inicial: ${summaryInitialTotal.toFixed(2)} ({Math.round(summaryInitialTotal)} pts)
                </p>
              </div>
              <div className="text-right">
                <p className="text-[10px] uppercase tracking-wider font-bold text-[#6B7280]">Total cobrado</p>
                <p className="font-heading font-black text-2xl text-[#1A4E26]">${summaryGrandTotal.toFixed(2)}</p>
              </div>
            </div>

            {modoCompra === 'tienda_ahora' && storeValue.armedPack && (
              <div className="bg-white/90 border border-[#C8D8CB] rounded-xl p-3 text-xs">
                <p className="font-bold text-[#111111] mb-1">Productos armados dentro del pack:</p>
                <p className="text-[#374151]">
                  {storeValue.armedPack.selections.map((s) => `${s.cantidad}× ${s.nombre}`).join(', ')}
                </p>
              </div>
            )}

            {modoCompra === 'tienda_ahora' && storeValue.individualItems.length > 0 && (
              <div className="bg-white/90 border border-[#C8D8CB] rounded-xl p-3 text-xs">
                <p className="font-bold text-[#111111] mb-1 flex items-center gap-1.5">
                  <Layers size={12} className="text-[#1A4E26]" />
                  {storeValue.armedPack
                    ? `Pedido adicional #2 (Recompra · $${summaryExtraTotal.toFixed(2)} · genera comisiones por nivel):`
                    : 'Productos elegidos para la compra inicial:'}
                </p>
                <p className="text-[#374151]">
                  {storeValue.individualItems
                    .map((i) => `${i.cantidad}× ${i.nombre} ($${(i.precio * i.cantidad).toFixed(2)})`)
                    .join(', ')}
                </p>
              </div>
            )}

            <div className="flex flex-wrap gap-3 text-xs text-[#374151] pt-1">
              <span>
                <strong>Pago:</strong>{' '}
                {modoCompra === 'tienda_ahora' && metodoPago === 'efectivo'
                  ? bancoDestino || 'Efectivo (Oficina SUMAK)'
                  : bancoDestino || 'Transferencia bancaria'}
              </span>
              {voucherNumero && (
                <span>
                  <strong>Comprobante:</strong> <span className="font-mono">{voucherNumero}</span>
                </span>
              )}
              <span>
                <strong>Voucher adjunto:</strong> {voucherFile ? voucherFile.name : 'Sin adjunto (efectivo)'}
              </span>
            </div>
          </div>

          <div className="flex justify-between gap-3 pt-4 border-t border-[#E5ECE7]">
            <button
              type="button"
              disabled={submitting}
              onClick={() => setStep(3)}
              className="inline-flex items-center gap-1.5 px-5 py-3 rounded-xl border border-[#C8D8CB] text-[#6B7280] text-sm font-semibold hover:text-[#111111] disabled:opacity-40"
            >
              <ArrowLeft size={15} /> Modificar compra
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleConfirmSubmit}
              className="inline-flex items-center gap-2 px-7 py-3.5 rounded-xl bg-gradient-to-r from-[#1A4E26] to-[#256B36] text-white text-sm font-extrabold hover:from-[#163F1E] hover:to-[#1F5A2D] disabled:opacity-50 shadow-[0_8px_24px_-6px_rgba(26,78,38,0.5)] transition-all"
            >
              {submitting ? (
                <>
                  <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  Afiliando...
                </>
              ) : (
                <>
                  <Sparkles size={16} />
                  Confirmar Afiliación y Crear Cuenta
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
