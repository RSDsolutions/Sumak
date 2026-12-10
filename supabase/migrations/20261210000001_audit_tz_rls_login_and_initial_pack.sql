-- ============================================================
-- SUMAK — Migration 20261210000001
-- 1) Tabla central de auditoría (admin_audit_logs)
-- 2) Zona horaria Ecuador (America/Guayaquil) en activación y KPIs
-- 3) Fix cancel_pedido (también cancela retenidas y re-evalúa activación)
-- 4) Fix RLS pedido_items para rol operaciones
-- 5) Flujo sin duplicados para Pedido Inicial ("Armar mi pack") + copy doc_voucher
-- 6) Validación server-side de precios en submit_pedido
-- 7) Login 3 vías: usuario, cédula (normalizada) o correo electrónico
-- ============================================================

-- ─────────────────────────────────────────────────────────────
-- 1) Tabla central de auditoría admin/operaciones
-- ─────────────────────────────────────────────────────────────
create table if not exists public.admin_audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references public.profiles(id) on delete set null,
  actor_rol text,
  accion text not null,
  entidad text not null,
  entidad_id uuid,
  antes jsonb,
  despues jsonb,
  motivo text,
  created_at timestamptz not null default now()
);

create index if not exists idx_admin_audit_logs_created_at
  on public.admin_audit_logs (created_at desc);
create index if not exists idx_admin_audit_logs_entidad
  on public.admin_audit_logs (entidad, entidad_id);
create index if not exists idx_admin_audit_logs_actor
  on public.admin_audit_logs (actor_id);

alter table public.admin_audit_logs enable row level security;

drop policy if exists "Admin lee audit logs" on public.admin_audit_logs;
create policy "Admin lee audit logs" on public.admin_audit_logs
  for select to authenticated
  using (public.is_admin());

-- Helper interno para registrar auditoría (solo desde RPCs SECURITY DEFINER)
create or replace function public.log_admin_audit(
  p_accion text,
  p_entidad text,
  p_entidad_id uuid,
  p_antes jsonb default null,
  p_despues jsonb default null,
  p_motivo text default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rol text;
begin
  select rol into v_rol from public.profiles where id = auth.uid();
  insert into public.admin_audit_logs (
    actor_id, actor_rol, accion, entidad, entidad_id, antes, despues, motivo
  ) values (
    auth.uid(), coalesce(v_rol, 'system'), p_accion, p_entidad, p_entidad_id,
    p_antes, p_despues, nullif(trim(coalesce(p_motivo, '')), '')
  );
end;
$$;

revoke all on function public.log_admin_audit(text, text, uuid, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.log_admin_audit(text, text, uuid, jsonb, jsonb, text) to service_role;

-- ─────────────────────────────────────────────────────────────
-- 2) Helper centralizado: límites de mes calendario en hora Ecuador
--    Garantiza que compras del último día hasta las 23:59:59 EC
--    cuenten en ese mes y NO salten al mes siguiente por UTC.
-- ─────────────────────────────────────────────────────────────
create or replace function public.ec_month_bounds(p_ts timestamptz)
returns table(mes_inicio timestamptz, mes_fin timestamptz)
language sql
immutable
set search_path = public
as $$
  select
    (date_trunc('month', p_ts at time zone 'America/Guayaquil') at time zone 'America/Guayaquil') as mes_inicio,
    ((date_trunc('month', p_ts at time zone 'America/Guayaquil') + interval '1 month') at time zone 'America/Guayaquil') as mes_fin;
$$;

revoke all on function public.ec_month_bounds(timestamptz) from public;
grant execute on function public.ec_month_bounds(timestamptz) to authenticated, service_role;

-- Actualizar distribuidor_activo_en_mes_de usando America/Guayaquil
create or replace function public.distribuidor_activo_en_mes_de(
  p_distribuidor_id uuid,
  p_fecha timestamptz
) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when exists (
      select 1 from public.profiles
       where id = p_distribuidor_id and rol = 'admin'
    ) then true
    else exists (
      select 1
        from public.pedidos pe
        cross join public.ec_month_bounds(p_fecha) mb
       where pe.distribuidor_id = p_distribuidor_id
         and pe.estado in ('procesando','enviado','entregado')
         and pe.total >= 100
         and pe.created_at >= mb.mes_inicio
         and pe.created_at <  mb.mes_fin
    )
  end;
$$;

revoke all on function public.distribuidor_activo_en_mes_de(uuid, timestamptz) from public;
grant execute on function public.distribuidor_activo_en_mes_de(uuid, timestamptz) to authenticated, service_role;

-- Alinear función legacy distribuidor_activo_mes con la misma lógica
create or replace function public.distribuidor_activo_mes(
  p_distribuidor_id uuid,
  p_mes date default (date_trunc('month', now() at time zone 'America/Guayaquil'))::date
) returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.distribuidor_activo_en_mes_de(
    p_distribuidor_id,
    ((p_mes::timestamp + interval '12 hours') at time zone 'America/Guayaquil')
  );
$$;

revoke all on function public.distribuidor_activo_mes(uuid, date) from public;
grant execute on function public.distribuidor_activo_mes(uuid, date) to authenticated, service_role;

-- Actualizar trigger de liberación automática usando America/Guayaquil
create or replace function public.liberar_retenidas_por_activacion()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mes_inicio timestamptz;
  v_mes_fin timestamptz;
  v_liberadas int;
begin
  if NEW.total is null or NEW.total < 100 then
    return NEW;
  end if;
  if NEW.estado not in ('procesando','enviado','entregado') then
    return NEW;
  end if;

  select mb.mes_inicio, mb.mes_fin
    into v_mes_inicio, v_mes_fin
    from public.ec_month_bounds(NEW.created_at) mb;

  update public.comisiones
     set estado = 'pendiente'
   where beneficiario_id = NEW.distribuidor_id
     and estado = 'retenida'
     and created_at >= v_mes_inicio
     and created_at <  v_mes_fin;

  get diagnostics v_liberadas = row_count;
  if v_liberadas > 0 then
    raise notice 'Liberadas % comisiones retenidas de % por activacion EC (pedido %)',
      v_liberadas, NEW.distribuidor_id, NEW.id;
  end if;
  return NEW;
end;
$$;

-- Actualizar RPC manual de liberación usando America/Guayaquil
create or replace function public.liberar_comisiones_retenidas(
  p_distribuidor_id uuid,
  p_mes date default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ref_ts timestamptz;
  v_mes_inicio timestamptz;
  v_mes_fin timestamptz;
  v_liberadas int;
begin
  if not public.is_operaciones_or_admin() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  if p_mes is null then
    v_ref_ts := now();
  else
    v_ref_ts := ((p_mes::timestamp + interval '12 hours') at time zone 'America/Guayaquil');
  end if;

  select mb.mes_inicio, mb.mes_fin
    into v_mes_inicio, v_mes_fin
    from public.ec_month_bounds(v_ref_ts) mb;

  if not public.distribuidor_activo_en_mes_de(p_distribuidor_id, v_ref_ts) then
    return jsonb_build_object(
      'ok', false,
      'error', 'El distribuidor no esta activo en el mes indicado (sin pedido >= $100 procesando/enviado/entregado en hora Ecuador).',
      'liberadas', 0
    );
  end if;

  update public.comisiones
     set estado = 'pendiente'
   where beneficiario_id = p_distribuidor_id
     and estado = 'retenida'
     and created_at >= v_mes_inicio
     and created_at <  v_mes_fin;

  get diagnostics v_liberadas = row_count;
  return jsonb_build_object('ok', true, 'liberadas', v_liberadas);
end;
$$;

-- Actualizar admin_kpis con zona horaria Ecuador + desglose claro de pendientes y retenidas
create or replace function public.admin_kpis()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v jsonb;
  v_mes_inicio timestamptz;
  v_mes_fin timestamptz;
  v_hoy_inicio timestamptz := (date_trunc('day', now() at time zone 'America/Guayaquil') at time zone 'America/Guayaquil');
begin
  if not public.is_operaciones_or_admin() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select mb.mes_inicio, mb.mes_fin
    into v_mes_inicio, v_mes_fin
    from public.ec_month_bounds(now()) mb;

  select jsonb_build_object(
    'afiliaciones_pendientes', (select count(*) from public.afiliaciones where estado = 'pendiente'),
    'afiliaciones_hoy',        (select count(*) from public.afiliaciones where created_at >= v_hoy_inicio),
    'distribuidores_activos',  (select count(*) from public.profiles where rol = 'distribuidor' and estado = 'activo'),
    'distribuidores_suspendidos', (select count(*) from public.profiles where rol = 'distribuidor' and estado = 'suspendido'),
    'distribuidores_nuevos_mes', (select count(*) from public.profiles where rol = 'distribuidor' and fecha_registro >= v_mes_inicio and fecha_registro < v_mes_fin),
    'comisiones_pendientes_monto', coalesce((select sum(monto) from public.comisiones where estado = 'pendiente'), 0),
    'comisiones_pendientes_count', (select count(*) from public.comisiones where estado = 'pendiente'),
    'comisiones_pendientes_red_dist_monto', coalesce((
      select sum(c.monto) from public.comisiones c
      join public.profiles p on p.id = c.beneficiario_id
      where c.estado = 'pendiente' and c.tipo <> 'afiliacion' and p.rol <> 'admin'
    ), 0),
    'comisiones_pendientes_red_dist_count', (
      select count(*) from public.comisiones c
      join public.profiles p on p.id = c.beneficiario_id
      where c.estado = 'pendiente' and c.tipo <> 'afiliacion' and p.rol <> 'admin'
    ),
    'comisiones_pendientes_afiliacion_monto', coalesce((
      select sum(c.monto) from public.comisiones c
      where c.estado = 'pendiente' and c.tipo = 'afiliacion'
    ), 0),
    'comisiones_pendientes_afiliacion_count', (
      select count(*) from public.comisiones c
      where c.estado = 'pendiente' and c.tipo = 'afiliacion'
    ),
    'comisiones_pendientes_admin_monto', coalesce((
      select sum(c.monto) from public.comisiones c
      join public.profiles p on p.id = c.beneficiario_id
      where c.estado = 'pendiente' and c.tipo <> 'afiliacion' and p.rol = 'admin'
    ), 0),
    'comisiones_pendientes_admin_count', (
      select count(*) from public.comisiones c
      join public.profiles p on p.id = c.beneficiario_id
      where c.estado = 'pendiente' and c.tipo <> 'afiliacion' and p.rol = 'admin'
    ),
    'comisiones_retenidas_mes_monto', coalesce((
      select sum(monto) from public.comisiones
      where estado = 'retenida' and created_at >= v_mes_inicio and created_at < v_mes_fin
    ), 0),
    'comisiones_retenidas_mes_count', (
      select count(*) from public.comisiones
      where estado = 'retenida' and created_at >= v_mes_inicio and created_at < v_mes_fin
    ),
    'comisiones_pagadas_mes_monto', coalesce((select sum(monto) from public.comisiones where estado = 'pagado' and pagado_at >= v_mes_inicio and pagado_at < v_mes_fin), 0),
    'comisiones_pagadas_mes_count', (select count(*) from public.comisiones where estado = 'pagado' and pagado_at >= v_mes_inicio and pagado_at < v_mes_fin),
    'pedidos_pendientes',      (select count(*) from public.pedidos where estado = 'pendiente'),
    'pedidos_procesando',      (select count(*) from public.pedidos where estado = 'procesando'),
    'pedidos_enviados',        (select count(*) from public.pedidos where estado = 'enviado'),
    'pedidos_mes_count',       (select count(*) from public.pedidos where created_at >= v_mes_inicio and created_at < v_mes_fin and estado <> 'cancelado'),
    'pedidos_mes_total',       coalesce((select sum(total) from public.pedidos where created_at >= v_mes_inicio and created_at < v_mes_fin and estado <> 'cancelado'), 0),
    'incidencias_abiertas',    (select count(*) from public.pedidos where incidencia is not null)
  ) into v;
  return v;
end;
$$;

-- ─────────────────────────────────────────────────────────────
-- 3) Fix cancel_pedido: cancelar también 'retenida', re-evaluar
--    activación mensual del comprador y registrar en auditoría
-- ─────────────────────────────────────────────────────────────
create or replace function public.cancel_pedido(
  p_pedido_id uuid,
  p_motivo text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pedido record;
  v_mes_inicio timestamptz;
  v_mes_fin timestamptz;
  v_coms_canceladas int := 0;
  v_coms_re_retenidas int := 0;
begin
  if not public.is_admin() then
    raise exception 'Solo admin puede cancelar pedidos' using errcode = '42501';
  end if;

  select * into v_pedido from public.pedidos where id = p_pedido_id for update;
  if not found then
    raise exception 'Pedido % no encontrado', p_pedido_id using errcode = 'P0001';
  end if;

  if v_pedido.estado = 'cancelado' then
    return jsonb_build_object('ok', true, 'already_cancelled', true);
  end if;

  if v_pedido.estado = 'entregado' then
    raise exception 'No se puede cancelar un pedido ya entregado. Use la correccion de estado con motivo.' using errcode = '22023';
  end if;

  -- Revertir puntos si el pedido ya habia sumado puntos
  if v_pedido.estado in ('procesando','enviado') and coalesce(v_pedido.puntos_generados, 0) > 0 then
    update public.profiles
       set puntos = greatest(0, coalesce(puntos, 0) - v_pedido.puntos_generados)
     where id = v_pedido.distribuidor_id;
  end if;

  -- Cancelar comisiones pendientes Y retenidas originadas por este pedido
  update public.comisiones
     set estado = 'cancelado'
   where pedido_id = p_pedido_id
     and estado in ('pendiente', 'retenida');
  get diagnostics v_coms_canceladas = row_count;

  -- Marcar el pedido como cancelado
  update public.pedidos
     set estado = 'cancelado',
         notas = coalesce(notas || ' | ', '') || 'Cancelado: ' || coalesce(nullif(trim(p_motivo), ''), 'sin motivo')
   where id = p_pedido_id;

  -- Si este pedido calificaba (>= $100), verificar si el comprador sigue activo en ese mes EC;
  -- si ya no tiene otro pedido >= $100, volver a retener sus comisiones no pagadas de ese mes.
  if coalesce(v_pedido.total, 0) >= 100 then
    if not public.distribuidor_activo_en_mes_de(v_pedido.distribuidor_id, v_pedido.created_at) then
      select mb.mes_inicio, mb.mes_fin
        into v_mes_inicio, v_mes_fin
        from public.ec_month_bounds(v_pedido.created_at) mb;

      update public.comisiones
         set estado = 'retenida'
       where beneficiario_id = v_pedido.distribuidor_id
         and estado = 'pendiente'
         and created_at >= v_mes_inicio
         and created_at <  v_mes_fin;
      get diagnostics v_coms_re_retenidas = row_count;
    end if;
  end if;

  perform public.log_admin_audit(
    'cancel_pedido',
    'pedidos',
    p_pedido_id,
    jsonb_build_object('estado', v_pedido.estado, 'total', v_pedido.total, 'puntos', v_pedido.puntos_generados),
    jsonb_build_object('estado', 'cancelado', 'comisiones_canceladas', v_coms_canceladas, 'comisiones_re_retenidas', v_coms_re_retenidas),
    p_motivo
  );

  return jsonb_build_object(
    'ok', true,
    'already_cancelled', false,
    'comisiones_canceladas', v_coms_canceladas,
    'comisiones_re_retenidas', v_coms_re_retenidas
  );
end;
$$;

-- ─────────────────────────────────────────────────────────────
-- 4) Fix RLS en pedido_items: Operaciones también puede leer items
-- ─────────────────────────────────────────────────────────────
drop policy if exists "Users can read own items" on public.pedido_items;
create policy "Users can read own items" on public.pedido_items
  for select to public
  using (
    (pedido_id in (select id from public.pedidos where distribuidor_id = (select auth.uid())))
    or public.is_operaciones_or_admin()
  );

-- ─────────────────────────────────────────────────────────────
-- 5) Flujo sin duplicados para Pedido Inicial ("Armar mi pack")
-- ─────────────────────────────────────────────────────────────
-- Permitir override controlado en pedidos_lock_entregado solo desde
-- migraciones o RPCs SECURITY DEFINER de Admin con app.allow_entregado_override='on'
create or replace function public.pedidos_lock_entregado()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if OLD.estado = 'entregado'
     and coalesce(current_setting('app.allow_entregado_override', true), '') <> 'on' then
    raise exception 'No se puede modificar un pedido entregado (es inmutable). Pedido: %', OLD.id
      using errcode = '22023';
  end if;
  return NEW;
end;
$$;

alter table public.pedidos
  add column if not exists es_pedido_inicial boolean not null default false,
  add column if not exists pack_armado boolean not null default false;

do $$
begin
  perform set_config('app.allow_entregado_override', 'on', true);

  -- Backfill pedidos iniciales existentes
  update public.pedidos
     set es_pedido_inicial = true
   where notas ilike '%Pedido inicial%'
      or notas ilike '%(afiliacion)%';

  -- Marcar como ya armados los iniciales que ya fueron enviados/entregados/cancelados
  -- o cuyo distribuidor ya tiene otro pedido PKG-* posterior
  update public.pedidos p
     set pack_armado = true
   where p.es_pedido_inicial = true
     and (
       p.estado in ('enviado', 'entregado', 'cancelado')
       or exists (
         select 1 from public.pedidos p2
         join public.pedido_items pi2 on pi2.pedido_id = p2.id
         where p2.distribuidor_id = p.distribuidor_id
           and p2.id <> p.id
           and pi2.producto_codigo like 'PKG-%'
       )
     );

  -- Backfill voucher_url en pedidos iniciales desde afiliaciones.doc_voucher
  -- usando prefijo 'documentos-afiliacion:' para resolver el bucket correcto
  update public.pedidos p
     set voucher_url = 'documentos-afiliacion:' || a.doc_voucher
    from public.profiles pr
    join public.afiliaciones a
      on (
        (pr.cedula is not null and a.cedula = pr.cedula)
        or lower(a.email) = lower(pr.email)
      )
   where p.distribuidor_id = pr.id
     and p.es_pedido_inicial = true
     and p.voucher_url is null
     and a.estado = 'aprobada'
     and a.doc_voucher is not null
     and trim(a.doc_voucher) <> '';

  perform set_config('app.allow_entregado_override', 'off', true);
end $$;

-- Actualizar finish_approve_afiliacion: copiar doc_voucher + marcar es_pedido_inicial=true, pack_armado=false
create or replace function public.finish_approve_afiliacion(
  p_afiliacion_id uuid,
  p_user_id uuid,
  p_codigo text,
  p_padre_profile_id uuid default null,
  p_abrir_como_frontal boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_afiliacion record;
  v_patrocinador_id uuid;
  v_admin_id uuid;
  v_padre_nodo_id uuid;
  v_padre_nivel integer := 0;
  v_padre_rol text;
  v_posicion text;
  v_tiene_izq boolean;
  v_tiene_der boolean;
  v_paquete_puntos integer;
  v_paquete_precio numeric;
  v_paquete_nombre text;
  v_pedido_id uuid;
  v_initial_voucher text;
begin
  select * into v_afiliacion from public.afiliaciones where id = p_afiliacion_id;
  if not found then
    raise exception 'Afiliacion % no encontrada', p_afiliacion_id using errcode = 'P0001';
  end if;
  if v_afiliacion.estado <> 'pendiente' then
    raise exception 'La afiliacion % ya esta en estado %', p_afiliacion_id, v_afiliacion.estado using errcode = 'P0001';
  end if;

  v_paquete_puntos := case v_afiliacion.paquete_seleccionado
    when 'basico' then 125
    when 'emprendedor' then 225
    when 'lider' then 525
    else 0 end;
  v_paquete_precio := v_paquete_puntos;
  v_paquete_nombre := initcap(v_afiliacion.paquete_seleccionado);

  if v_afiliacion.doc_voucher is not null and trim(v_afiliacion.doc_voucher) <> '' then
    v_initial_voucher := 'documentos-afiliacion:' || trim(v_afiliacion.doc_voucher);
  else
    v_initial_voucher := null;
  end if;

  select id into v_admin_id from public.profiles where rol = 'admin' order by fecha_registro limit 1;
  if v_admin_id is null then
    raise exception 'No hay admin configurado en profiles' using errcode = 'P0001';
  end if;

  if v_afiliacion.codigo_patrocinador is not null then
    select id into v_patrocinador_id
      from public.profiles
      where codigo_distribuidor = v_afiliacion.codigo_patrocinador
      limit 1;
  end if;
  if v_patrocinador_id is null then v_patrocinador_id := v_admin_id; end if;

  insert into public.profiles (
    id, codigo_distribuidor, nombre_completo, cedula, email, telefono,
    direccion, ciudad, codigo_patrocinador, patrocinador_id, paquete,
    puntos, rol, estado, fecha_aprobacion
  ) values (
    p_user_id, p_codigo, v_afiliacion.nombre_completo, v_afiliacion.cedula,
    v_afiliacion.email, v_afiliacion.telefono, v_afiliacion.direccion,
    v_afiliacion.ciudad, v_afiliacion.codigo_patrocinador, v_patrocinador_id,
    v_afiliacion.paquete_seleccionado::text, v_paquete_puntos,
    'distribuidor', 'activo', now()
  );

  if p_padre_profile_id is not null then
    select rb.id, rb.nivel, pr.rol
      into v_padre_nodo_id, v_padre_nivel, v_padre_rol
      from public.red_binaria rb
      join public.profiles pr on pr.id = rb.distribuidor_id
      where rb.distribuidor_id = p_padre_profile_id;

    if v_padre_nodo_id is null then
      select rol into v_padre_rol from public.profiles where id = p_padre_profile_id;
      if v_padre_rol = 'admin' then
        insert into public.red_binaria (distribuidor_id, padre_id, posicion, nivel)
          values (p_padre_profile_id, null, null, 1)
          returning id, nivel into v_padre_nodo_id, v_padre_nivel;
      end if;
    end if;
  end if;

  if v_padre_nodo_id is not null then
    if v_padre_rol = 'admin' or coalesce(p_abrir_como_frontal, false) then
      v_posicion := null;
    else
      select
        bool_or(posicion = 'izquierda'),
        bool_or(posicion = 'derecha')
        into v_tiene_izq, v_tiene_der
      from public.red_binaria where padre_id = v_padre_nodo_id;
      if not coalesce(v_tiene_izq, false) then v_posicion := 'izquierda';
      elsif not coalesce(v_tiene_der, false) then v_posicion := 'derecha';
      else raise exception
        'El padre seleccionado ya tiene Izquierda y Derecha ocupadas. Marca "Abrir como frontal" o elegi otro patrocinador.'
        using errcode = 'P0001';
      end if;
    end if;
  end if;

  insert into public.red_binaria (distribuidor_id, padre_id, posicion, nivel)
    values (p_user_id, v_padre_nodo_id, v_posicion, coalesce(v_padre_nivel, 0) + 1);

  update public.afiliaciones set estado = 'aprobada' where id = p_afiliacion_id;

  if v_paquete_precio > 0 then
    insert into public.pedidos (
      distribuidor_id, estado, tipo_precio, total, puntos_generados,
      voucher_url, notas, es_pedido_inicial, pack_armado
    ) values (
      p_user_id, 'procesando', 'distribuidor', v_paquete_precio, v_paquete_puntos,
      v_initial_voucher,
      'Pedido inicial - Paquete ' || v_paquete_nombre || ' (afiliacion)',
      true, false
    ) returning id into v_pedido_id;

    insert into public.pedido_items (
      pedido_id, producto_codigo, producto_nombre, cantidad, precio_unitario, subtotal
    ) values (
      v_pedido_id,
      'PKG-' || upper(v_afiliacion.paquete_seleccionado::text),
      'Paquete ' || v_paquete_nombre || ' (pendiente de armar productos)',
      1, v_paquete_precio, v_paquete_precio
    );
  end if;

  -- Bono directo de afiliacion (40% del paquete) al patrocinador.
  -- En la compra inicial de inscripcion SOLO se genera este bono directo;
  -- las comisiones por nivel se generan exclusivamente en recompras / compras posteriores.
  if v_patrocinador_id is not null and v_paquete_precio > 0 then
    insert into public.comisiones (
      beneficiario_id, origen_id, pedido_id, tipo, monto, estado, descripcion
    ) values (
      v_patrocinador_id, p_user_id, v_pedido_id, 'afiliacion',
      round((v_paquete_precio * 0.40)::numeric, 2),
      case when public.distribuidor_activo_en_mes_de(v_patrocinador_id, now())
           then 'pendiente'
           else 'retenida'
      end,
      'Comision referido (40%) - ' || v_afiliacion.nombre_completo || ' - paquete ' || v_afiliacion.paquete_seleccionado::text
    );
  end if;

  return jsonb_build_object('ok', true, 'codigo', p_codigo, 'pedido_id', v_pedido_id);

exception when others then
  raise;
end;
$fn$;

revoke all on function public.finish_approve_afiliacion(uuid, uuid, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.finish_approve_afiliacion(uuid, uuid, text, uuid, boolean) to service_role;

-- RPC para armar el pack inicial SIN crear pedido duplicado ni comisiones de nivel
create or replace function public.armar_pack_inicial(
  p_pedido_id uuid,
  p_selections jsonb,
  p_notas text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_pedido record;
  v_profile record;
  v_item record;
  v_prod record;
  v_precio_unit numeric;
  v_total_sel numeric := 0;
  v_resumen text := '';
  v_pack_nombre text;
  v_pack_codigo text;
begin
  if v_user_id is null then
    raise exception 'No autenticado' using errcode = '42501';
  end if;

  select * into v_pedido from public.pedidos where id = p_pedido_id for update;
  if not found then
    raise exception 'Pedido inicial no encontrado' using errcode = 'P0001';
  end if;
  if v_pedido.distribuidor_id <> v_user_id then
    raise exception 'No autorizado sobre este pedido' using errcode = '42501';
  end if;
  if not v_pedido.es_pedido_inicial then
    raise exception 'Este pedido no es un pedido inicial de afiliacion' using errcode = '22023';
  end if;
  if v_pedido.pack_armado then
    return jsonb_build_object('ok', true, 'already_armed', true, 'pedido_id', v_pedido.id);
  end if;
  if v_pedido.estado in ('cancelado', 'entregado') then
    raise exception 'No se puede armar un pedido en estado %', v_pedido.estado using errcode = '22023';
  end if;

  if p_selections is null or jsonb_typeof(p_selections) <> 'array' or jsonb_array_length(p_selections) = 0 then
    raise exception 'Debes seleccionar al menos un producto para tu paquete' using errcode = '22023';
  end if;

  -- Validar cada producto contra public.productos y calcular total real
  for v_item in
    select * from jsonb_to_recordset(p_selections) as x(codigo text, nombre text, cantidad integer)
  loop
    if v_item.cantidad is null or v_item.cantidad <= 0 then
      raise exception 'Cantidad invalida para %', v_item.codigo using errcode = '22023';
    end if;

    select codigo, nombre, pvp, precio_distribuidor, activo
      into v_prod
      from public.productos
     where codigo = v_item.codigo;

    if not found or not v_prod.activo then
      raise exception 'Producto % no disponible en catalogo', v_item.codigo using errcode = '22023';
    end if;

    v_precio_unit := coalesce(v_prod.precio_distribuidor, round((v_prod.pvp * 0.50)::numeric, 2));
    v_total_sel := v_total_sel + (v_precio_unit * v_item.cantidad);
    v_resumen := v_resumen || case when v_resumen = '' then '' else ', ' end || v_item.cantidad || 'x ' || v_prod.nombre;
  end loop;

  if v_total_sel > (v_pedido.total + 0.05) then
    raise exception 'La seleccion ($%) supera el cupo de tu paquete ($%)', round(v_total_sel, 2), v_pedido.total using errcode = '22023';
  end if;
  if v_total_sel < (v_pedido.total * 0.80) then
    raise exception 'Debes completar al menos el 80%% del cupo de tu paquete ($%)', v_pedido.total using errcode = '22023';
  end if;

  select paquete into v_profile from public.profiles where id = v_user_id;
  v_pack_codigo := 'PKG-' || upper(coalesce(v_profile.paquete, 'BASICO'));
  v_pack_nombre := case coalesce(v_profile.paquete, 'basico')
    when 'emprendedor' then 'Pack Emprendedor'
    when 'lider' then 'Pack Líder'
    else 'Pack Básico'
  end;

  -- Reemplazar el item generico por el detalle armado
  delete from public.pedido_items where pedido_id = v_pedido.id;

  insert into public.pedido_items (
    pedido_id, producto_codigo, producto_nombre, cantidad, precio_unitario, subtotal
  ) values (
    v_pedido.id,
    v_pack_codigo,
    v_pack_nombre || ' (incluye: ' || v_resumen || ')',
    1,
    v_pedido.total,
    v_pedido.total
  );

  update public.pedidos
     set pack_armado = true,
         notas = case
           when nullif(trim(coalesce(p_notas, '')), '') is not null
             then coalesce(notas || ' | ', '') || 'Envío/Notas: ' || trim(p_notas)
           else notas
         end
   where id = v_pedido.id;

  return jsonb_build_object(
    'ok', true,
    'already_armed', false,
    'pedido_id', v_pedido.id,
    'resumen', v_resumen
  );
end;
$$;

revoke all on function public.armar_pack_inicial(uuid, jsonb, text) from public;
grant execute on function public.armar_pack_inicial(uuid, jsonb, text) to authenticated;

-- ─────────────────────────────────────────────────────────────
-- 6) Hardening de submit_pedido: precios validados en servidor + EC TZ
-- ─────────────────────────────────────────────────────────────
create or replace function public.submit_pedido(
  p_idempotency_key uuid,
  p_items jsonb,
  p_voucher_url text,
  p_voucher_numero text,
  p_banco_destino text,
  p_notas text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid := auth.uid();
  v_item record;
  v_prod record;
  v_precio_real numeric;
  v_total numeric := 0;
  v_puntos integer := 0;
  v_pedido_id uuid;
  v_existing_id uuid;
  v_items_resolved jsonb := '[]'::jsonb;
  v_porcentajes constant jsonb := '[
    {"nivel":1,"porcentaje":5.0},
    {"nivel":2,"porcentaje":20.0},
    {"nivel":3,"porcentaje":5.0},
    {"nivel":4,"porcentaje":4.0},
    {"nivel":5,"porcentaje":3.0},
    {"nivel":6,"porcentaje":2.0},
    {"nivel":7,"porcentaje":1.0},
    {"nivel":8,"porcentaje":0.5},
    {"nivel":9,"porcentaje":0.5},
    {"nivel":10,"porcentaje":0.5},
    {"nivel":11,"porcentaje":0.5},
    {"nivel":12,"porcentaje":0.5},
    {"nivel":13,"porcentaje":0.5},
    {"nivel":14,"porcentaje":0.5}
  ]'::jsonb;
begin
  if v_user_id is null then
    raise exception 'No autenticado' using errcode = '42501';
  end if;

  -- Idempotencia
  select id into v_existing_id from public.pedidos where idempotency_key = p_idempotency_key;
  if v_existing_id is not null then
    return jsonb_build_object('ok', true, 'pedido_id', v_existing_id, 'duplicated', true);
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'El pedido debe contener al menos un producto' using errcode = 'P0001';
  end if;

  -- Resolver precios oficiales en servidor (evita manipulacion de precios cliente)
  for v_item in select * from jsonb_to_recordset(p_items) as x(
    codigo text, nombre text, cantidad integer, precio numeric, pvp numeric
  ) loop
    if v_item.cantidad is null or v_item.cantidad <= 0 then
      raise exception 'Cantidad invalida para %', v_item.codigo using errcode = 'P0001';
    end if;

    if v_item.codigo = 'PKG-BASICO' then
      v_precio_real := 125.00;
    elsif v_item.codigo = 'PKG-EMPRENDEDOR' then
      v_precio_real := 225.00;
    elsif v_item.codigo = 'PKG-LIDER' then
      v_precio_real := 525.00;
    else
      select codigo, pvp, precio_distribuidor, activo
        into v_prod
        from public.productos
       where codigo = v_item.codigo;

      if found then
        v_precio_real := coalesce(v_prod.precio_distribuidor, round((v_prod.pvp * 0.50)::numeric, 2));
      else
        raise exception 'Producto invalido o inexistente: %', v_item.codigo using errcode = 'P0001';
      end if;
    end if;

    v_total := v_total + (v_precio_real * v_item.cantidad);
    v_items_resolved := v_items_resolved || jsonb_build_array(
      jsonb_build_object(
        'codigo', v_item.codigo,
        'nombre', v_item.nombre,
        'cantidad', v_item.cantidad,
        'precio', v_precio_real
      )
    );
  end loop;
  v_puntos := round(v_total)::integer;

  insert into public.pedidos (
    distribuidor_id, estado, tipo_precio, total, puntos_generados, notas,
    voucher_url, voucher_numero, banco_destino, idempotency_key,
    es_pedido_inicial, pack_armado
  ) values (
    v_user_id, 'procesando', 'distribuidor', v_total, v_puntos, p_notas,
    p_voucher_url, p_voucher_numero, p_banco_destino, p_idempotency_key,
    false, true
  ) returning id into v_pedido_id;

  insert into public.pedido_items (
    pedido_id, producto_codigo, producto_nombre, cantidad, precio_unitario, subtotal
  )
  select v_pedido_id, x.codigo, x.nombre, x.cantidad, x.precio, round((x.precio * x.cantidad)::numeric, 2)
  from jsonb_to_recordset(v_items_resolved) as x(codigo text, nombre text, cantidad integer, precio numeric);

  if v_puntos > 0 then
    update public.profiles
       set puntos = coalesce(puntos, 0) + v_puntos
     where id = v_user_id;
  end if;

  -- Comisiones por nivel (cadena binaria, 14 niveles, activacion en mes Ecuador)
  if v_puntos > 0 then
    insert into public.comisiones (
      beneficiario_id, origen_id, pedido_id, tipo, nivel_red,
      monto, estado, descripcion
    )
    select
      bu.upline_id,
      v_user_id,
      v_pedido_id,
      'nivel',
      bu.nivel,
      round((v_puntos * (pc.value->>'porcentaje')::numeric / 100.0)::numeric, 2),
      case when public.distribuidor_activo_en_mes_de(bu.upline_id, now())
           then 'pendiente'
           else 'retenida'
      end,
      'Comision nivel ' || bu.nivel
    from public.get_binary_upline_chain(v_user_id, 14) bu
    join lateral (
      select value from jsonb_array_elements(v_porcentajes) j(value)
       where (j.value->>'nivel')::int = bu.nivel
       limit 1
    ) pc on true
   where round((v_puntos * (pc.value->>'porcentaje')::numeric / 100.0)::numeric, 2) > 0;
  end if;

  return jsonb_build_object('ok', true, 'pedido_id', v_pedido_id, 'duplicated', false);
end;
$$;

-- ─────────────────────────────────────────────────────────────
-- 7) Login 3 vías: nombre de usuario, cédula o correo electrónico
-- ─────────────────────────────────────────────────────────────
create index if not exists idx_profiles_cedula_norm
  on public.profiles (regexp_replace(lower(trim(cedula)), '[^0-9a-z]', '', 'g'))
  where cedula is not null;

create or replace function public.get_email_for_login(p_username text)
returns text
language sql
security definer
set search_path = public
as $$
  with input as (
    select
      lower(trim(coalesce(p_username, ''))) as raw_lower,
      lower(regexp_replace(trim(coalesce(p_username, '')), '^@', '')) as user_clean,
      regexp_replace(lower(trim(coalesce(p_username, ''))), '[^0-9a-z]', '', 'g') as cedula_clean
  )
  select p.email
    from public.profiles p
    cross join input i
   where p.estado = 'activo'
     and i.raw_lower <> ''
     and (
       lower(trim(p.email)) = i.raw_lower
       or (p.username is not null and lower(trim(p.username)) = i.user_clean)
       or (
         p.cedula is not null
         and length(i.cedula_clean) >= 5
         and regexp_replace(lower(trim(p.cedula)), '[^0-9a-z]', '', 'g') = i.cedula_clean
       )
     )
   limit 1;
$$;

revoke all on function public.get_email_for_login(text) from public;
grant execute on function public.get_email_for_login(text) to anon, authenticated;
