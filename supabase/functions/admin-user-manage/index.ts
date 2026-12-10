// ============================================================
// SUMAK — Edge Function: admin-user-manage
// ============================================================
// Permite a un admin activo:
//   1) Resetear la contraseña de cualquier distribuidor/usuario
//      (por defecto "Sumak2026@" o personalizada) en auth.users.
//   2) Editar integralmente el perfil de un distribuidor (sincronizando
//      email en auth.users, validando username/cédula/código y
//      registrando todo en public.admin_audit_logs).
// ============================================================

import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const DEFAULT_RESET_PASSWORD = "Sumak2026@";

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
  return s.length >= 3 && s.length <= 30 && /^[a-z0-9_]+$/.test(s) && !s.startsWith("_") && !s.endsWith("_");
}

interface RequestBody {
  target_user_id?: string;
  action?: "reset_password" | "update_profile";
  new_password?: string;
  new_email?: string;
  motivo?: string;
  profile?: {
    nombre_completo?: string | null;
    cedula?: string | null;
    username?: string | null;
    telefono?: string | null;
    direccion?: string | null;
    ciudad?: string | null;
    codigo_distribuidor?: string | null;
    paquete?: "basico" | "emprendedor" | "lider" | null;
    puntos?: number;
    estado?: "activo" | "suspendido";
    patrocinador_id?: string | null;
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  // 1) Validar JWT y rol admin activo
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
    return jsonResponse({ error: "Token inválido o expirado. Vuelve a iniciar sesión." }, 401);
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

  if (!callerProfile || callerProfile.rol !== "admin" || callerProfile.estado !== "activo") {
    return jsonResponse({ error: "Solo un administrador activo puede realizar esta operación" }, 403);
  }

  // 2) Parsear payload
  let body: RequestBody;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Body JSON inválido" }, 400);
  }

  const { target_user_id, action, new_password, new_email, profile, motivo } = body;
  if (!target_user_id || typeof target_user_id !== "string") {
    return jsonResponse({ error: "Falta target_user_id" }, 400);
  }

  const { data: targetProfile, error: targetErr } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", target_user_id)
    .maybeSingle();

  if (targetErr) {
    return jsonResponse({ error: "Error consultando usuario: " + targetErr.message }, 500);
  }
  if (!targetProfile) {
    return jsonResponse({ error: "Usuario no encontrado" }, 404);
  }

  // ── ACCIÓN 1: RESET DE CONTRASEÑA ──
  if (action === "reset_password" || (new_password !== undefined && !profile && !new_email)) {
    const pwdToSet = (typeof new_password === "string" && new_password.trim().length > 0)
      ? new_password.trim()
      : DEFAULT_RESET_PASSWORD;

    if (pwdToSet.length < 8 || pwdToSet.length > 128) {
      return jsonResponse({ error: "La contraseña debe tener entre 8 y 128 caracteres" }, 400);
    }

    const { error: pwdErr } = await supabaseAdmin.auth.admin.updateUserById(target_user_id, {
      password: pwdToSet,
    });
    if (pwdErr) {
      return jsonResponse({ error: `No se pudo cambiar la contraseña: ${pwdErr.message}` }, 500);
    }

    await supabaseAdmin.from("admin_audit_logs").insert({
      actor_id: callerId,
      actor_rol: callerProfile.rol,
      accion: "reset_user_password",
      entidad: "profiles",
      entidad_id: target_user_id,
      antes: { email: targetProfile.email, codigo: targetProfile.codigo_distribuidor },
      despues: { password_reset: true, used_default: pwdToSet === DEFAULT_RESET_PASSWORD },
      motivo: motivo?.trim() || "Reset de contraseña por administrador",
    });

    return jsonResponse({
      ok: true,
      action: "reset_password",
      password_applied: pwdToSet,
      user_name: targetProfile.nombre_completo || targetProfile.username || targetProfile.email,
      user_email: targetProfile.email,
    });
  }

  // ── ACCIÓN 2: ACTUALIZACIÓN COMPLETA DE PERFIL (+ EMAIL/PASSWORD OPCIONAL) ──
  const authPatch: { email?: string; password?: string } = {};
  const profilePatch: Record<string, unknown> = {};

  if (new_email !== undefined) {
    const cleanEmail = String(new_email).trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      return jsonResponse({ error: "Correo electrónico inválido" }, 400);
    }
    if (cleanEmail !== String(targetProfile.email ?? "").trim().toLowerCase()) {
      authPatch.email = cleanEmail;
      profilePatch.email = cleanEmail;
    }
  }

  if (new_password !== undefined && String(new_password).trim().length > 0) {
    const pwd = String(new_password).trim();
    if (pwd.length < 8 || pwd.length > 128) {
      return jsonResponse({ error: "La contraseña debe tener entre 8 y 128 caracteres" }, 400);
    }
    authPatch.password = pwd;
  }

  if (profile && typeof profile === "object") {
    if (profile.nombre_completo !== undefined) {
      const val = profile.nombre_completo === null ? null : String(profile.nombre_completo).trim();
      if (val !== null && val.length > 0 && val.length < 2) {
        return jsonResponse({ error: "Nombre completo demasiado corto" }, 400);
      }
      profilePatch.nombre_completo = val || null;
    }
    if (profile.cedula !== undefined) {
      const val = profile.cedula === null ? null : String(profile.cedula).trim();
      profilePatch.cedula = val || null;
    }
    if (profile.username !== undefined) {
      const raw = profile.username === null ? "" : String(profile.username).trim().replace(/^@/, "").toLowerCase();
      if (raw.length > 0 && !isValidUsername(raw)) {
        return jsonResponse({
          error: "Usuario inválido: usa 3-30 caracteres en minúsculas, números o guion bajo (sin iniciar/terminar en _).",
        }, 400);
      }
      profilePatch.username = raw || null;
    }
    if (profile.telefono !== undefined) {
      profilePatch.telefono = profile.telefono === null ? null : String(profile.telefono).trim() || null;
    }
    if (profile.direccion !== undefined) {
      profilePatch.direccion = profile.direccion === null ? null : String(profile.direccion).trim() || null;
    }
    if (profile.ciudad !== undefined) {
      profilePatch.ciudad = profile.ciudad === null ? null : String(profile.ciudad).trim() || null;
    }
    if (profile.codigo_distribuidor !== undefined) {
      const val = profile.codigo_distribuidor === null ? null : String(profile.codigo_distribuidor).trim().toUpperCase();
      profilePatch.codigo_distribuidor = val || null;
    }
    if (profile.paquete !== undefined) {
      if (profile.paquete !== null && !["basico", "emprendedor", "lider"].includes(profile.paquete)) {
        return jsonResponse({ error: "Paquete inválido" }, 400);
      }
      profilePatch.paquete = profile.paquete;
    }
    if (profile.puntos !== undefined) {
      const pts = Number(profile.puntos);
      if (!Number.isFinite(pts) || pts < 0 || !Number.isInteger(pts)) {
        return jsonResponse({ error: "Los puntos deben ser un número entero mayor o igual a 0" }, 400);
      }
      profilePatch.puntos = pts;
    }
    if (profile.estado !== undefined) {
      if (!["activo", "suspendido"].includes(profile.estado)) {
        return jsonResponse({ error: "Estado inválido" }, 400);
      }
      if (target_user_id === callerId && profile.estado === "suspendido") {
        return jsonResponse({ error: "No puedes suspender tu propia cuenta de administrador" }, 400);
      }
      profilePatch.estado = profile.estado;
    }
    if (profile.patrocinador_id !== undefined) {
      if (profile.patrocinador_id === target_user_id) {
        return jsonResponse({ error: "Un usuario no puede ser su propio patrocinador" }, 400);
      }
      if (profile.patrocinador_id === null || profile.patrocinador_id === "") {
        profilePatch.patrocinador_id = null;
        profilePatch.codigo_patrocinador = null;
      } else {
        const { data: pat } = await supabaseAdmin
          .from("profiles")
          .select("id, codigo_distribuidor")
          .eq("id", profile.patrocinador_id)
          .maybeSingle();
        if (!pat) {
          return jsonResponse({ error: "El patrocinador seleccionado no existe" }, 400);
        }
        profilePatch.patrocinador_id = pat.id;
        profilePatch.codigo_patrocinador = pat.codigo_distribuidor ?? null;
      }
    }
  }

  if (Object.keys(authPatch).length === 0 && Object.keys(profilePatch).length === 0) {
    return jsonResponse({ error: "No hay cambios para guardar" }, 400);
  }

  if (Object.keys(authPatch).length > 0) {
    const { error: authErr } = await supabaseAdmin.auth.admin.updateUserById(target_user_id, {
      ...authPatch,
      ...(authPatch.email ? { email_confirm: true } : {}),
    });
    if (authErr) {
      return jsonResponse({ error: `Error actualizando credenciales Auth: ${authErr.message}` }, 400);
    }
  }

  if (Object.keys(profilePatch).length > 0) {
    const { error: profErr } = await supabaseAdmin
      .from("profiles")
      .update(profilePatch)
      .eq("id", target_user_id);
    if (profErr) {
      return jsonResponse({ error: `Error actualizando perfil: ${profErr.message}` }, 400);
    }
  }

  const antesSnapshot: Record<string, unknown> = {};
  for (const k of Object.keys(profilePatch)) {
    antesSnapshot[k] = (targetProfile as Record<string, unknown>)[k];
  }

  await supabaseAdmin.from("admin_audit_logs").insert({
    actor_id: callerId,
    actor_rol: callerProfile.rol,
    accion: "admin_update_user",
    entidad: "profiles",
    entidad_id: target_user_id,
    antes: antesSnapshot,
    despues: { ...profilePatch, ...(authPatch.password ? { password_changed: true } : {}) },
    motivo: motivo?.trim() || "Edición de usuario por administrador",
  });

  const { data: updatedProfile } = await supabaseAdmin
    .from("profiles")
    .select("*")
    .eq("id", target_user_id)
    .single();

  return jsonResponse({
    ok: true,
    action: "update_profile",
    profile: updatedProfile,
    updated: {
      email: !!authPatch.email,
      password: !!authPatch.password,
      fields: Object.keys(profilePatch),
    },
  });
});
