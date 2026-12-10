// ============================================================
// SUMAK — Edge Function: direct-afiliacion
// ============================================================
// Permite a un admin u operaciones (Secretaría) activo afiliar
// directamente a un nuevo distribuidor junto con el cliente:
//   1. Valida JWT y rol activo ('admin' o 'operaciones').
//   2. Valida datos personales, cédula ecuatoriana, usuario y email.
//   3. Pre-checks de duplicados (cédula, email, username).
//   4. Crea el usuario en auth.users con service_role (sin cerrar la
//      sesión del operador) y contraseña elegida o por defecto "Sumak2026@".
//   5. Ejecuta la RPC atómica public.create_direct_afiliacion que:
//      - Crea registro en afiliaciones (aprobada) + profiles + red_binaria
//      - Crea el pedido inicial (modo 'voucher_paquete' o 'tienda_ahora')
//      - Valúa todos los productos server-side
//      - Genera SOLO el bono de afiliación (40%) por la compra inicial
//      - Si hay productos extra sobre un pack armado, crea el pedido
//        adicional con comisiones de nivel (14 niveles)
//      - Registra auditoría en admin_audit_logs
//   6. Si la RPC falla -> rollback completo de auth.users.
// ============================================================

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const DEFAULT_PASSWORD = "Sumak2026@";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isValidEmail(s: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 254;
}

function isValidUsername(s: string): boolean {
  return (
    s.length >= 3 &&
    s.length <= 30 &&
    /^[a-z0-9_]+$/.test(s) &&
    !s.startsWith("_") &&
    !s.endsWith("_")
  );
}

function isValidCedulaEc(cedula: string): boolean {
  const c = cedula.trim();
  if (!/^\d{10}$/.test(c)) return false;
  const prov = parseInt(c.slice(0, 2), 10);
  if (!((prov >= 1 && prov <= 24) || prov === 30)) return false;
  const tercer = parseInt(c[2], 10);
  if (tercer > 5) return false;
  let suma = 0;
  for (let i = 0; i < 9; i++) {
    const d = parseInt(c[i], 10);
    let prod = d * (i % 2 === 0 ? 2 : 1);
    if (prod >= 10) prod -= 9;
    suma += prod;
  }
  const decenaSup = Math.ceil(suma / 10) * 10;
  let verif = decenaSup - suma;
  if (verif === 10) verif = 0;
  return verif === parseInt(c[9], 10);
}

interface ItemInput {
  codigo: string;
  nombre?: string;
  cantidad: number;
}

interface DirectAfiliacionBody {
  username?: string;
  nombre_completo?: string;
  cedula?: string;
  email?: string;
  telefono?: string;
  direccion?: string;
  ciudad?: string;
  password?: string;
  patrocinador_id?: string | null;
  padre_profile_id?: string | null;
  posicion_deseada?: "auto" | "izquierda" | "derecha" | "frontal";
  modo_compra?: "voucher_paquete" | "tienda_ahora";
  metodo_pago?: "transferencia" | "efectivo";
  paquete?: "basico" | "emprendedor" | "lider" | null;
  pack_selections?: ItemInput[] | null;
  extra_items?: ItemInput[] | null;
  doc_cedula_frente?: string | null;
  doc_cedula_reverso?: string | null;
  doc_planilla?: string | null;
  doc_voucher?: string | null;
  banco_destino?: string | null;
  voucher_numero?: string | null;
  notas?: string | null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  // 1) Validar JWT del operador
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Falta el header Authorization" }, 401);
  }
  const jwt = authHeader.slice("Bearer ".length).trim();
  if (!jwt) {
    return jsonResponse({ error: "Token vacío" }, 401);
  }

  const supabaseAnon = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const { data: userRes, error: userErr } = await supabaseAnon.auth.getUser(jwt);
  if (userErr || !userRes?.user) {
    return jsonResponse({
      error: `Sesión inválida o expirada${userErr ? `: ${userErr.message}` : ""}. Vuelve a iniciar sesión.`,
    }, 401);
  }
  const callerId = userRes.user.id;

  const supabaseAdmin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: callerProfile } = await supabaseAdmin
    .from("profiles")
    .select("id, rol, estado, nombre_completo")
    .eq("id", callerId)
    .maybeSingle();

  if (
    !callerProfile ||
    callerProfile.estado !== "activo" ||
    (callerProfile.rol !== "admin" && callerProfile.rol !== "operaciones")
  ) {
    return jsonResponse({
      error: "Solo un administrador o personal de operaciones (secretaría) activo puede afiliar distribuidores",
    }, 403);
  }

  // 2) Parsear y validar body
  let body: DirectAfiliacionBody;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Body JSON inválido" }, 400);
  }

  const username = String(body.username ?? "").trim().replace(/^@/, "").toLowerCase();
  const nombre = String(body.nombre_completo ?? "").trim();
  const cedula = String(body.cedula ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const telefono = String(body.telefono ?? "").trim();
  const direccion = String(body.direccion ?? "").trim();
  const ciudad = String(body.ciudad ?? "").trim();
  const password = String(body.password ?? "").trim() || DEFAULT_PASSWORD;
  const posicionDeseada = body.posicion_deseada ?? "auto";
  const modoCompra = body.modo_compra ?? "voucher_paquete";
  const metodoPago = body.metodo_pago ?? "transferencia";

  if (!isValidUsername(username)) {
    return jsonResponse({
      error: "Nombre de usuario inválido: usa 3-30 caracteres (solo minúsculas, números y guion bajo, sin iniciar ni terminar en _).",
    }, 400);
  }
  if (nombre.length < 2) {
    return jsonResponse({ error: "Ingresa el nombre completo del afiliado." }, 400);
  }
  if (!isValidCedulaEc(cedula)) {
    return jsonResponse({ error: "La cédula ecuatoriana ingresada no es válida (verifica los 10 dígitos)." }, 400);
  }
  if (!isValidEmail(email)) {
    return jsonResponse({ error: "El correo electrónico no tiene un formato válido." }, 400);
  }
  if (!telefono || !direccion || !ciudad) {
    return jsonResponse({ error: "Completa teléfono, dirección y ciudad." }, 400);
  }
  if (password.length < 8 || password.length > 128) {
    return jsonResponse({ error: "La contraseña debe tener entre 8 y 128 caracteres." }, 400);
  }
  if (!["voucher_paquete", "tienda_ahora"].includes(modoCompra)) {
    return jsonResponse({ error: "Modo de compra inválido." }, 400);
  }
  if (!["auto", "izquierda", "derecha", "frontal"].includes(posicionDeseada)) {
    return jsonResponse({ error: "Posición binaria inválida." }, 400);
  }

  const docVoucher = body.doc_voucher ? String(body.doc_voucher).trim() : null;
  let bancoDestino = body.banco_destino ? String(body.banco_destino).trim() : null;
  const voucherNumero = body.voucher_numero ? String(body.voucher_numero).trim() : null;

  if (modoCompra === "voucher_paquete") {
    if (!body.paquete || !["basico", "emprendedor", "lider"].includes(body.paquete)) {
      return jsonResponse({ error: "Debes seleccionar el paquete comprado (Básico, Emprendedor o Líder)." }, 400);
    }
    if (!docVoucher) {
      return jsonResponse({ error: "Debes subir el voucher de compra del paquete." }, 400);
    }
  } else {
    const hasPack = Boolean(body.paquete && ["basico", "emprendedor", "lider"].includes(body.paquete));
    const hasPackSels = Array.isArray(body.pack_selections) && body.pack_selections.length > 0;
    const hasExtras = Array.isArray(body.extra_items) && body.extra_items.length > 0;

    if (hasPack && !hasPackSels) {
      return jsonResponse({ error: "Debes elegir los productos incluidos dentro del paquete seleccionado." }, 400);
    }
    if (!hasPack && !hasExtras) {
      return jsonResponse({ error: "Selecciona un paquete o agrega productos de la tienda (mínimo $125)." }, 400);
    }
    if (metodoPago === "transferencia" && !docVoucher) {
      return jsonResponse({ error: "Debes subir el voucher de pago para la transferencia bancaria." }, 400);
    }
    if (metodoPago === "efectivo" && !bancoDestino) {
      bancoDestino = "Efectivo (Oficina SUMAK)";
    }
  }

  // 3) Pre-checks de duplicados en profiles
  const [byCedula, byEmail, byUsername] = await Promise.all([
    supabaseAdmin
      .from("profiles")
      .select("id, codigo_distribuidor, nombre_completo, email")
      .eq("cedula", cedula)
      .maybeSingle(),
    supabaseAdmin
      .from("profiles")
      .select("id, codigo_distribuidor, nombre_completo, cedula")
      .ilike("email", email)
      .maybeSingle(),
    supabaseAdmin
      .from("profiles")
      .select("id, codigo_distribuidor, nombre_completo, username")
      .ilike("username", username)
      .maybeSingle(),
  ]);

  if (byCedula.data) {
    return jsonResponse({
      error: `Ya existe un distribuidor con la cédula ${cedula}: ${byCedula.data.codigo_distribuidor} - ${byCedula.data.nombre_completo} (${byCedula.data.email}).`,
    }, 409);
  }
  if (byEmail.data) {
    return jsonResponse({
      error: `Ya existe un distribuidor con el correo ${email}: ${byEmail.data.codigo_distribuidor} - ${byEmail.data.nombre_completo}.`,
    }, 409);
  }
  if (byUsername.data) {
    return jsonResponse({
      error: `El nombre de usuario @${username} ya está en uso por ${byUsername.data.codigo_distribuidor} - ${byUsername.data.nombre_completo}.`,
    }, 409);
  }

  // 4) Crear auth.users server-side (sin afectar la sesión actual del admin/operaciones)
  const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: {
      full_name: nombre,
      username,
    },
  });

  if (authErr || !authData?.user) {
    const rawMsg = authErr?.message ?? "Error desconocido creando usuario";
    const isDup = /already been registered|already exists|duplicate/i.test(rawMsg);
    return jsonResponse({
      error: isDup
        ? `El correo ${email} ya existe en el sistema de autenticación. Usa otro correo o revisa si la cuenta ya fue creada.`
        : `Error creando cuenta de acceso: ${rawMsg}`,
    }, isDup ? 409 : 500);
  }

  const newUserId = authData.user.id;

  // 5) Ejecutar RPC atómica public.create_direct_afiliacion (si falla -> rollback de auth.users)
  const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc("create_direct_afiliacion", {
    p_actor_id: callerId,
    p_actor_rol: callerProfile.rol,
    p_user_id: newUserId,
    p_username: username,
    p_nombre_completo: nombre,
    p_cedula: cedula,
    p_email: email,
    p_telefono: telefono,
    p_direccion: direccion,
    p_ciudad: ciudad,
    p_patrocinador_id: body.patrocinador_id || null,
    p_padre_profile_id: body.padre_profile_id || null,
    p_posicion_deseada: posicionDeseada,
    p_modo_compra: modoCompra,
    p_paquete: body.paquete || null,
    p_pack_selections: body.pack_selections ?? null,
    p_extra_items: body.extra_items ?? null,
    p_doc_cedula_frente: body.doc_cedula_frente || null,
    p_doc_cedula_reverso: body.doc_cedula_reverso || null,
    p_doc_planilla: body.doc_planilla || null,
    p_doc_voucher: docVoucher,
    p_banco_destino: bancoDestino,
    p_voucher_numero: voucherNumero,
    p_notas: body.notas || null,
  });

  if (rpcErr) {
    await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => {});
    const status =
      rpcErr.code === "23505" ? 409
      : rpcErr.code === "22023" || rpcErr.code === "P0001" ? 400
      : 500;
    return jsonResponse({
      error: `${rpcErr.message ?? "Error procesando afiliación"} (se revirtió la creación de cuenta).`,
    }, status);
  }

  const res = rpcResult as Record<string, unknown> | null;
  if (!res?.ok) {
    await supabaseAdmin.auth.admin.deleteUser(newUserId).catch(() => {});
    return jsonResponse({ error: "No se pudo completar la afiliación directa (rollback aplicado)." }, 500);
  }

  return jsonResponse({
    ...res,
    ok: true,
    passwordApplied: password,
    email,
    nombre_completo: nombre,
    cedula,
    telefono,
  });
});
