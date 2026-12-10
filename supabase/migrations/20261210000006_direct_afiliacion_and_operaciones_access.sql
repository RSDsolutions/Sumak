-- ============================================================
-- SUMAK — Migration 20261210000006
-- 1) Habilitar rol operaciones (Secretaría) en Solicitudes y Afiliación
--    (RLS en public.afiliaciones y lectura en documentos-afiliacion).
-- 2) Fix en finish_approve_afiliacion: guardar username en profiles,
--    registrar ubicado_por/ubicado_at en red_binaria y generar código
--    SUMAK-XXXXX con advisory lock si no se pasa o colisiona.
-- 3) RPC atómica public.create_direct_afiliacion para afiliar
--    directamente desde el panel Admin / Operaciones con dos modos:
--      - 'voucher_paquete': solo paquete + voucher (pack_armado = false)
--      - 'tienda_ahora': compra en tienda (pack armado + extras opcionales,
--        o productos individuales >= $125, pack_armado = true),
--        100% valuado server-side y respetando la regla sagrada de que
--        la compra inicial genera SOLO bono de afiliación (40%) y NO
--        comisiones por nivel (las compras extra adicionales sí generan nivel).
-- ============================================================

-- ─────────────────────────────────────────────────────────────
-- 1) RLS para operaciones (Secretaría) en afiliaciones y documentos
-- ─────────────────────────────────────────────────────────────
drop policy if exists "Admin lee afiliaciones" on public.afiliaciones;
create policy "Ops/admin leen afiliaciones" on public.afiliaciones
  for select to authenticated
  using (public.is_operaciones_or_admin());

drop policy if exists "Admin actualiza afiliaciones" on public.afiliaciones;
create policy "Ops/admin actualizan afiliaciones" on public.afiliaciones
  for update to authenticated
  using (public.is_operaciones_or_admin())
  with check (public.is_operaciones_or_admin());

drop policy if exists "Admins can read documents" on storage.objects;
create policy "Ops/admin leen documentos afiliacion" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'documentos-afiliacion'
    and public.is_operaciones_or_admin()
  );

-- ─────────────────────────────────────────────────────────────
-- 2) Helper interno: siguiente código SUMAK-XXXXX libre con lock
-- ─────────────────────────────────────────────────────────────
create or replace function public.next_sumak_codigo()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_next_num integer;
begin
  perform pg_advisory_xact_lock(hashtext('sumak_codigo_distribuidor'));
  select coalesce(
    max(
      case
        when codigo_distribuidor ~ '^SUMAK-[0-9]+$'
          then substring(codigo_distribuidor from '[0-9]+')::integer
        else 0
      end
    ),
    0
  ) + 1
    into v_next_num
    from public.profiles;

  return 'SUMAK-' || lpad(v_next_num::text, 5, '0');
end;
$$;

revoke all on function public.next_sumak_codigo() from public, anon, authenticated;
grant execute on function public.next_sumak_codigo() to service_role;

-- ─────────────────────────────────────────────────────────────
-- 3) Actualizar finish_approve_afiliacion (copia username + código seguro)
-- ─────────────────────────────────────────────────────────────
create or replace function public.finish_approve_afiliacion(
  p_afiliacion_id uuid,
  p_user_id uuid,
  p_codigo text default null,
  p_padre_profile_id uuid default null,
  p_abrir_como_frontal boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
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
  v_codigo_final text;
  v_username_clean text;
begin
  select * into v_afiliacion from public.afiliaciones where id = p_afiliacion_id for update;
  if not found then
    raise exception 'Afiliacion % no encontrada', p_afiliacion_id using errcode = 'P0001';
  end if;
  if v_afiliacion.estado <> 'pendiente' then
    raise exception 'La afiliacion % ya esta en estado %', p_afiliacion_id, v_afiliacion.estado using errcode = 'P0001';
  end if;

  -- Código libre garantizado con advisory lock si no vino o si ya existe
  v_codigo_final := nullif(trim(coalesce(p_codigo, '')), '');
  if v_codigo_final is null or exists (select 1 from public.profiles where codigo_distribuidor = v_codigo_final) then
    v_codigo_final := public.next_sumak_codigo();
  end if;

  v_username_clean := nullif(lower(trim(coalesce(v_afiliacion.username, ''))), '');
  if v_username_clean is not null and exists (
    select 1 from public.profiles where lower(username) = v_username_clean
  ) then
    raise exception 'El nombre de usuario @% ya esta en uso por otro distribuidor', v_username_clean using errcode = '23505';
  end if;

  v_paquete_puntos := case v_afiliacion.paquete_seleccionado
    when 'basico' then 125
    when 'emprendedor' then 225
    when 'lider' then 525
    else 0 end;
  v_paquete_precio := v_paquete_puntos;
  v_paquete_nombre := case v_afiliacion.paquete_seleccionado
    when 'basico' then 'Básico'
    when 'emprendedor' then 'Emprendedor'
    when 'lider' then 'Líder'
    else initcap(v_afiliacion.paquete_seleccionado)
  end;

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
    id, codigo_distribuidor, username, nombre_completo, cedula, email, telefono,
    direccion, ciudad, codigo_patrocinador, patrocinador_id, paquete,
    puntos, rol, estado, fecha_aprobacion
  ) values (
    p_user_id, v_codigo_final, v_username_clean, v_afiliacion.nombre_completo, v_afiliacion.cedula,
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
        'El padre seleccionado ya tiene Izquierda y Derecha ocupadas. Marca "Abrir como frontal" o elige otro patrocinador.'
        using errcode = 'P0001';
      end if;
    end if;
  end if;

  insert into public.red_binaria (distribuidor_id, padre_id, posicion, nivel, ubicado_at)
    values (p_user_id, v_padre_nodo_id, v_posicion, coalesce(v_padre_nivel, 0) + 1, now());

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

  return jsonb_build_object('ok', true, 'codigo', v_codigo_final, 'pedido_id', v_pedido_id);

exception when others then
  raise;
end;
$$;

revoke all on function public.finish_approve_afiliacion(uuid, uuid, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.finish_approve_afiliacion(uuid, uuid, text, uuid, boolean) to service_role;

-- ─────────────────────────────────────────────────────────────
-- 4) RPC atómica: public.create_direct_afiliacion
--    Solo invocable por service_role desde la Edge Function
--    direct-afiliacion (que valida JWT + rol admin/operaciones).
-- ─────────────────────────────────────────────────────────────
create or replace function public.create_direct_afiliacion(
  p_actor_id uuid,
  p_actor_rol text,
  p_user_id uuid,
  p_username text,
  p_nombre_completo text,
  p_cedula text,
  p_email text,
  p_telefono text,
  p_direccion text,
  p_ciudad text,
  p_patrocinador_id uuid default null,
  p_padre_profile_id uuid default null,
  p_posicion_deseada text default 'auto', -- 'auto' | 'izquierda' | 'derecha' | 'frontal'
  p_modo_compra text default 'voucher_paquete', -- 'voucher_paquete' | 'tienda_ahora'
  p_paquete text default null, -- 'basico' | 'emprendedor' | 'lider' (requerido en voucher_paquete o cuando hay pack en tienda_ahora)
  p_pack_selections jsonb default null, -- [{codigo, nombre, cantidad}] cuando eligió pack en tienda_ahora
  p_extra_items jsonb default null, -- [{codigo, nombre, cantidad}] productos individuales (extras sobre pack, o compra directa sin pack >= $125)
  p_doc_cedula_frente text default null,
  p_doc_cedula_reverso text default null,
  p_doc_planilla text default null,
  p_doc_voucher text default null, -- path relativo en documentos-afiliacion (o null si pago en efectivo)
  p_banco_destino text default null,
  p_voucher_numero text default null,
  p_notas text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin_id uuid;
  v_patrocinador record;
  v_patrocinador_id uuid;
  v_patrocinador_codigo text;
  v_patrocinador_nombre text;
  v_actor_nombre text;
  v_codigo text;
  v_username_clean text;
  v_email_clean text;
  v_cedula_clean text;
  v_padre_target_id uuid;
  v_padre_nodo_id uuid;
  v_padre_nivel integer := 0;
  v_padre_rol text;
  v_posicion text;
  v_tiene_izq boolean;
  v_tiene_der boolean;
  v_afiliacion_id uuid;

  -- Compra inicial
  v_paquete_final text;
  v_paquete_precio numeric := 0;
  v_paquete_nombre text;
  v_pack_resumen text := '';
  v_pack_sel_total numeric := 0;
  v_custom_total numeric := 0;
  v_custom_items jsonb := '[]'::jsonb;
  v_extra_total numeric := 0;
  v_extra_puntos integer := 0;
  v_extra_items_resolved jsonb := '[]'::jsonb;

  v_item record;
  v_prod record;
  v_precio_unit numeric;

  v_initial_total numeric := 0;
  v_initial_puntos integer := 0;
  v_initial_pack_armado boolean := false;
  v_initial_voucher text := null;
  v_notas_clean text := nullif(trim(coalesce(p_notas, '')), '');
  v_banco_clean text := nullif(trim(coalesce(p_banco_destino, '')), '');
  v_vnum_clean text := nullif(trim(coalesce(p_voucher_numero, '')), '');

  v_pedido_inicial_id uuid;
  v_pedido_inicial_num integer;
  v_pedido_extra_id uuid := null;
  v_pedido_extra_num integer := null;

  v_bono_monto numeric := 0;
  v_bono_estado text := 'pendiente';
  v_nivel_count integer := 0;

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
  -- 1) Validaciones básicas
  if p_actor_rol not in ('admin', 'operaciones') then
    raise exception 'Rol de operador no autorizado: %', coalesce(p_actor_rol, 'null') using errcode = '42501';
  end if;

  if p_modo_compra not in ('voucher_paquete', 'tienda_ahora') then
    raise exception 'Modo de compra invalido: %', coalesce(p_modo_compra, 'null') using errcode = '22023';
  end if;

  if p_posicion_deseada not in ('auto', 'izquierda', 'derecha', 'frontal') then
    raise exception 'Posicion deseada invalida: %', coalesce(p_posicion_deseada, 'null') using errcode = '22023';
  end if;

  v_username_clean := lower(trim(coalesce(p_username, '')));
  v_email_clean := lower(trim(coalesce(p_email, '')));
  v_cedula_clean := trim(coalesce(p_cedula, ''));

  if char_length(v_username_clean) < 3 or char_length(v_username_clean) > 30
     or v_username_clean !~ '^[a-z0-9_]+$'
     or v_username_clean ~ '^_' or v_username_clean ~ '_$' then
    raise exception 'Nombre de usuario invalido: %', v_username_clean using errcode = '22023';
  end if;

  if exists (select 1 from public.profiles where lower(username) = v_username_clean) then
    raise exception 'El nombre de usuario @% ya esta registrado', v_username_clean using errcode = '23505';
  end if;
  if exists (select 1 from public.profiles where cedula = v_cedula_clean) then
    raise exception 'La cedula % ya esta registrada', v_cedula_clean using errcode = '23505';
  end if;
  if exists (select 1 from public.profiles where lower(email) = v_email_clean) then
    raise exception 'El correo % ya esta registrado', v_email_clean using errcode = '23505';
  end if;

  select nombre_completo into v_actor_nombre from public.profiles where id = p_actor_id;

  -- Admin fallback
  select id into v_admin_id from public.profiles where rol = 'admin' order by fecha_registro limit 1;
  if v_admin_id is null then
    raise exception 'No hay admin configurado en profiles' using errcode = 'P0001';
  end if;

  -- 2) Resolver patrocinador
  if p_patrocinador_id is not null then
    select id, codigo_distribuidor, nombre_completo
      into v_patrocinador
      from public.profiles
     where id = p_patrocinador_id;
    if not found then
      raise exception 'El patrocinador seleccionado no existe' using errcode = 'P0001';
    end if;
    v_patrocinador_id := v_patrocinador.id;
    v_patrocinador_codigo := v_patrocinador.codigo_distribuidor;
    v_patrocinador_nombre := v_patrocinador.nombre_completo;
  else
    select id, codigo_distribuidor, nombre_completo
      into v_patrocinador
      from public.profiles
     where id = v_admin_id;
    v_patrocinador_id := v_patrocinador.id;
    v_patrocinador_codigo := null; -- sin patrocinador declarado -> comision al admin
    v_patrocinador_nombre := v_patrocinador.nombre_completo;
  end if;

  -- 3) Resolver voucher path (guardado en documentos-afiliacion)
  if p_doc_voucher is not null and trim(p_doc_voucher) <> '' then
    v_initial_voucher := 'documentos-afiliacion:' || trim(p_doc_voucher);
  else
    v_initial_voucher := null;
  end if;

  -- 4) Validar y valuar compra inicial SERVER-SIDE
  if p_modo_compra = 'voucher_paquete' then
    if p_paquete not in ('basico', 'emprendedor', 'lider') then
      raise exception 'Debes seleccionar un paquete valido (basico, emprendedor o lider)' using errcode = '22023';
    end if;
    if v_initial_voucher is null then
      raise exception 'En el modo Subir voucher es obligatorio adjuntar el comprobante de pago' using errcode = '22023';
    end if;

    v_paquete_final := p_paquete;
    v_paquete_precio := case v_paquete_final
      when 'basico' then 125.00
      when 'emprendedor' then 225.00
      when 'lider' then 525.00
    end;
    v_paquete_nombre := case v_paquete_final
      when 'basico' then 'Básico'
      when 'emprendedor' then 'Emprendedor'
      when 'lider' then 'Líder'
    end;
    v_initial_total := v_paquete_precio;
    v_initial_puntos := round(v_initial_total)::integer;
    v_initial_pack_armado := false;

  else
    -- MODO: 'tienda_ahora'
    -- Puede ser:
    --   (A) Paquete armado (p_paquete in basico|emprendedor|lider + p_pack_selections) [+ p_extra_items opcionales]
    --   (B) Solo productos individuales del catálogo (p_paquete IS NULL + p_extra_items >= $125)
    if p_paquete is not null and trim(p_paquete) <> '' then
      if p_paquete not in ('basico', 'emprendedor', 'lider') then
        raise exception 'Paquete invalido: %', p_paquete using errcode = '22023';
      end if;
      if p_pack_selections is null or jsonb_typeof(p_pack_selections) <> 'array' or jsonb_array_length(p_pack_selections) = 0 then
        raise exception 'Debes elegir los productos dentro del paquete seleccionado' using errcode = '22023';
      end if;

      v_paquete_final := p_paquete;
      v_paquete_precio := case v_paquete_final
        when 'basico' then 125.00
        when 'emprendedor' then 225.00
        when 'lider' then 525.00
      end;
      v_paquete_nombre := case v_paquete_final
        when 'basico' then 'Básico'
        when 'emprendedor' then 'Emprendedor'
        when 'lider' then 'Líder'
      end;

      for v_item in
        select * from jsonb_to_recordset(p_pack_selections) as x(codigo text, nombre text, cantidad integer)
      loop
        if v_item.cantidad is null or v_item.cantidad <= 0 then
          raise exception 'Cantidad invalida para producto % en el paquete', v_item.codigo using errcode = '22023';
        end if;
        select codigo, nombre, pvp, precio_distribuidor, activo
          into v_prod
          from public.productos
         where codigo = v_item.codigo;
        if not found or not v_prod.activo then
          raise exception 'Producto % no disponible en catalogo', v_item.codigo using errcode = '22023';
        end if;
        v_precio_unit := coalesce(v_prod.precio_distribuidor, round((v_prod.pvp * 0.50)::numeric, 2));
        v_pack_sel_total := v_pack_sel_total + (v_precio_unit * v_item.cantidad);
        v_pack_resumen := v_pack_resumen
          || case when v_pack_resumen = '' then '' else ', ' end
          || v_item.cantidad || 'x ' || v_prod.nombre;
      end loop;

      if v_pack_sel_total > (v_paquete_precio + 0.05) then
        raise exception 'Los productos elegidos ($%) superan el cupo del paquete ($%)', round(v_pack_sel_total, 2), v_paquete_precio using errcode = '22023';
      end if;
      if v_pack_sel_total < (v_paquete_precio * 0.80) then
        raise exception 'Debes llenar al menos el 80%% del cupo del paquete ($%)', v_paquete_precio using errcode = '22023';
      end if;

      v_initial_total := v_paquete_precio;
      v_initial_puntos := round(v_initial_total)::integer;
      v_initial_pack_armado := true;

      -- Validar productos extra adicionales (si el cliente agregó aparte de su pack)
      if p_extra_items is not null and jsonb_typeof(p_extra_items) = 'array' and jsonb_array_length(p_extra_items) > 0 then
        for v_item in
          select * from jsonb_to_recordset(p_extra_items) as x(codigo text, nombre text, cantidad integer)
        loop
          if v_item.cantidad is null or v_item.cantidad <= 0 then
            raise exception 'Cantidad invalida para producto adicional %', v_item.codigo using errcode = '22023';
          end if;
          select codigo, nombre, pvp, precio_distribuidor, activo
            into v_prod
            from public.productos
           where codigo = v_item.codigo;
          if not found or not v_prod.activo then
            raise exception 'Producto adicional % no disponible en catalogo', v_item.codigo using errcode = '22023';
          end if;
          v_precio_unit := coalesce(v_prod.precio_distribuidor, round((v_prod.pvp * 0.50)::numeric, 2));
          v_extra_total := v_extra_total + round((v_precio_unit * v_item.cantidad)::numeric, 2);
          v_extra_items_resolved := v_extra_items_resolved || jsonb_build_array(
            jsonb_build_object(
              'codigo', v_prod.codigo,
              'nombre', v_prod.nombre,
              'cantidad', v_item.cantidad,
              'precio', v_precio_unit
            )
          );
        end loop;
        v_extra_puntos := round(v_extra_total)::integer;
      end if;

    else
      -- Sub-caso B: Solo productos individuales del catálogo (sin pack card)
      if p_extra_items is null or jsonb_typeof(p_extra_items) <> 'array' or jsonb_array_length(p_extra_items) = 0 then
        raise exception 'Debes elegir un paquete o productos del catalogo para realizar la compra inicial' using errcode = '22023';
      end if;

      for v_item in
        select * from jsonb_to_recordset(p_extra_items) as x(codigo text, nombre text, cantidad integer)
      loop
        if v_item.cantidad is null or v_item.cantidad <= 0 then
          raise exception 'Cantidad invalida para producto %', v_item.codigo using errcode = '22023';
        end if;
        select codigo, nombre, pvp, precio_distribuidor, activo
          into v_prod
          from public.productos
         where codigo = v_item.codigo;
        if not found or not v_prod.activo then
          raise exception 'Producto % no disponible en catalogo', v_item.codigo using errcode = '22023';
        end if;
        v_precio_unit := coalesce(v_prod.precio_distribuidor, round((v_prod.pvp * 0.50)::numeric, 2));
        v_custom_total := v_custom_total + round((v_precio_unit * v_item.cantidad)::numeric, 2);
        v_custom_items := v_custom_items || jsonb_build_array(
          jsonb_build_object(
            'codigo', v_prod.codigo,
            'nombre', v_prod.nombre,
            'cantidad', v_item.cantidad,
            'precio', v_precio_unit
          )
        );
      end loop;

      if v_custom_total < 125.00 then
        raise exception 'La compra inicial de una cuenta nueva debe ser de al menos $125.00 (actual: $%)', round(v_custom_total, 2) using errcode = '22023';
      end if;

      v_paquete_final := case
        when v_custom_total >= 525.00 then 'lider'
        when v_custom_total >= 225.00 then 'emprendedor'
        else 'basico'
      end;
      v_paquete_nombre := case v_paquete_final
        when 'basico' then 'Básico'
        when 'emprendedor' then 'Emprendedor'
        when 'lider' then 'Líder'
      end;
      v_initial_total := round(v_custom_total, 2);
      v_initial_puntos := round(v_initial_total)::integer;
      v_initial_pack_armado := true;
    end if;
  end if;

  -- 5) Generar código distribuidor único SUMAK-XXXXX con lock
  v_codigo := public.next_sumak_codigo();

  -- 6) Resolver ubicación en red binaria ANTES de insertar
  v_padre_target_id := coalesce(p_padre_profile_id, v_patrocinador_id, v_admin_id);

  select rb.id, rb.nivel, pr.rol
    into v_padre_nodo_id, v_padre_nivel, v_padre_rol
    from public.red_binaria rb
    join public.profiles pr on pr.id = rb.distribuidor_id
   where rb.distribuidor_id = v_padre_target_id;

  if v_padre_nodo_id is null then
    select rol into v_padre_rol from public.profiles where id = v_padre_target_id;
    if v_padre_rol = 'admin' then
      insert into public.red_binaria (distribuidor_id, padre_id, posicion, nivel)
        values (v_padre_target_id, null, null, 1)
        returning id, nivel into v_padre_nodo_id, v_padre_nivel;
    else
      raise exception 'El usuario padre seleccionado no tiene nodo en la red binaria' using errcode = 'P0001';
    end if;
  end if;

  if v_padre_rol = 'admin' or p_posicion_deseada = 'frontal' then
    v_posicion := null;
  else
    select
      bool_or(posicion = 'izquierda'),
      bool_or(posicion = 'derecha')
      into v_tiene_izq, v_tiene_der
    from public.red_binaria
    where padre_id = v_padre_nodo_id;

    if p_posicion_deseada = 'izquierda' then
      if coalesce(v_tiene_izq, false) then
        raise exception 'La posicion Izquierda bajo el padre seleccionado ya esta ocupada' using errcode = 'P0001';
      end if;
      v_posicion := 'izquierda';
    elsif p_posicion_deseada = 'derecha' then
      if coalesce(v_tiene_der, false) then
        raise exception 'La posicion Derecha bajo el padre seleccionado ya esta ocupada' using errcode = 'P0001';
      end if;
      v_posicion := 'derecha';
    else
      -- auto
      if not coalesce(v_tiene_izq, false) then v_posicion := 'izquierda';
      elsif not coalesce(v_tiene_der, false) then v_posicion := 'derecha';
      else
        raise exception 'El padre seleccionado ya tiene Izquierda y Derecha ocupadas. Elige "Abrir como frontal" o selecciona otro padre.' using errcode = 'P0001';
      end if;
    end if;
  end if;

  -- 7) Registrar ficha en public.afiliaciones (estado = 'aprobada') para trazabilidad completa
  insert into public.afiliaciones (
    username, nombre_completo, cedula, email, telefono, direccion, ciudad,
    codigo_patrocinador, paquete_seleccionado, estado,
    doc_cedula_frente, doc_cedula_reverso, doc_planilla, doc_voucher, notas_admin
  ) values (
    v_username_clean,
    trim(p_nombre_completo),
    v_cedula_clean,
    v_email_clean,
    trim(p_telefono),
    trim(p_direccion),
    trim(p_ciudad),
    v_patrocinador_codigo,
    v_paquete_final,
    'aprobada',
    nullif(trim(coalesce(p_doc_cedula_frente, '')), ''),
    nullif(trim(coalesce(p_doc_cedula_reverso, '')), ''),
    nullif(trim(coalesce(p_doc_planilla, '')), ''),
    nullif(trim(coalesce(p_doc_voucher, '')), ''),
    'Afiliación directa ('
      || case when p_modo_compra = 'tienda_ahora' then 'Compra en tienda ahora' else 'Voucher directo de paquete' end
      || ') por ' || coalesce(v_actor_nombre, p_actor_rol)
      || case when v_notas_clean is not null then ' | ' || v_notas_clean else '' end
  ) returning id into v_afiliacion_id;

  -- 8) Crear perfil del nuevo distribuidor
  insert into public.profiles (
    id, codigo_distribuidor, username, nombre_completo, cedula, email, telefono,
    direccion, ciudad, codigo_patrocinador, patrocinador_id, paquete,
    puntos, rol, estado, fecha_aprobacion
  ) values (
    p_user_id, v_codigo, v_username_clean, trim(p_nombre_completo), v_cedula_clean,
    v_email_clean, trim(p_telefono), trim(p_direccion), trim(p_ciudad),
    v_patrocinador_codigo, v_patrocinador_id, v_paquete_final,
    v_initial_puntos + v_extra_puntos, 'distribuidor', 'activo', now()
  );

  -- 9) Insertar en red binaria
  insert into public.red_binaria (
    distribuidor_id, padre_id, posicion, nivel, ubicado_por, ubicado_at
  ) values (
    p_user_id, v_padre_nodo_id, v_posicion, coalesce(v_padre_nivel, 0) + 1, p_actor_id, now()
  );

  -- 10) Crear pedido inicial obligatorio (es_pedido_inicial = true)
  insert into public.pedidos (
    distribuidor_id, estado, tipo_precio, total, puntos_generados,
    voucher_url, voucher_numero, banco_destino, notas,
    es_pedido_inicial, pack_armado
  ) values (
    p_user_id,
    'procesando',
    'distribuidor',
    v_initial_total,
    v_initial_puntos,
    v_initial_voucher,
    v_vnum_clean,
    v_banco_clean,
    case
      when p_modo_compra = 'voucher_paquete'
        then 'Pedido inicial - Paquete ' || v_paquete_nombre || ' (afiliacion directa · voucher)'
      when p_paquete is not null and trim(p_paquete) <> ''
        then 'Pedido inicial - Pack ' || v_paquete_nombre || ' armado en afiliacion directa'
      else 'Pedido inicial - Compra en tienda (afiliacion directa · nivel ' || v_paquete_nombre || ')'
    end || case when v_notas_clean is not null then ' | ' || v_notas_clean else '' end,
    true,
    v_initial_pack_armado
  ) returning id, numero_pedido into v_pedido_inicial_id, v_pedido_inicial_num;

  -- Insertar items del pedido inicial
  if p_modo_compra = 'voucher_paquete' then
    insert into public.pedido_items (
      pedido_id, producto_codigo, producto_nombre, cantidad, precio_unitario, subtotal
    ) values (
      v_pedido_inicial_id,
      'PKG-' || upper(v_paquete_final),
      'Paquete ' || v_paquete_nombre || ' (pendiente de armar productos)',
      1, v_initial_total, v_initial_total
    );
  elsif p_paquete is not null and trim(p_paquete) <> '' then
    insert into public.pedido_items (
      pedido_id, producto_codigo, producto_nombre, cantidad, precio_unitario, subtotal
    ) values (
      v_pedido_inicial_id,
      'PKG-' || upper(v_paquete_final),
      'Pack ' || v_paquete_nombre || ' (incluye: ' || v_pack_resumen || ')',
      1, v_initial_total, v_initial_total
    );
  else
    insert into public.pedido_items (
      pedido_id, producto_codigo, producto_nombre, cantidad, precio_unitario, subtotal
    )
    select
      v_pedido_inicial_id,
      x.codigo,
      x.nombre,
      x.cantidad,
      x.precio,
      round((x.precio * x.cantidad)::numeric, 2)
    from jsonb_to_recordset(v_custom_items) as x(codigo text, nombre text, cantidad integer, precio numeric);
  end if;

  -- 11) Bono de afiliación (40%) ÚNICAMENTE sobre la compra inicial — SIN comisiones por nivel
  v_bono_monto := round((v_initial_total * 0.40)::numeric, 2);
  v_bono_estado := case
    when public.distribuidor_activo_en_mes_de(v_patrocinador_id, now()) then 'pendiente'
    else 'retenida'
  end;

  if v_patrocinador_id is not null and v_bono_monto > 0 then
    insert into public.comisiones (
      beneficiario_id, origen_id, pedido_id, tipo, monto, estado, descripcion
    ) values (
      v_patrocinador_id,
      p_user_id,
      v_pedido_inicial_id,
      'afiliacion',
      v_bono_monto,
      v_bono_estado,
      'Comision referido (40%) - ' || trim(p_nombre_completo) || ' - paquete ' || v_paquete_final
    );
  end if;

  -- 12) Si el cliente armó un pack Y ADEMÁS agregó productos extra en tienda_ahora,
  --     registrar esos extras como pedido adicional (recompra) con sus comisiones por nivel
  if p_modo_compra = 'tienda_ahora'
     and p_paquete is not null and trim(p_paquete) <> ''
     and v_extra_total > 0 then

    insert into public.pedidos (
      distribuidor_id, estado, tipo_precio, total, puntos_generados,
      voucher_url, voucher_numero, banco_destino, notas,
      es_pedido_inicial, pack_armado
    ) values (
      p_user_id,
      'procesando',
      'distribuidor',
      v_extra_total,
      v_extra_puntos,
      v_initial_voucher,
      v_vnum_clean,
      v_banco_clean,
      'Compra adicional en afiliacion directa' || case when v_notas_clean is not null then ' | ' || v_notas_clean else '' end,
      false,
      true
    ) returning id, numero_pedido into v_pedido_extra_id, v_pedido_extra_num;

    insert into public.pedido_items (
      pedido_id, producto_codigo, producto_nombre, cantidad, precio_unitario, subtotal
    )
    select
      v_pedido_extra_id,
      x.codigo,
      x.nombre,
      x.cantidad,
      x.precio,
      round((x.precio * x.cantidad)::numeric, 2)
    from jsonb_to_recordset(v_extra_items_resolved) as x(codigo text, nombre text, cantidad integer, precio numeric);

    if v_extra_puntos > 0 then
      insert into public.comisiones (
        beneficiario_id, origen_id, pedido_id, tipo, nivel_red,
        monto, estado, descripcion
      )
      select
        bu.upline_id,
        p_user_id,
        v_pedido_extra_id,
        'nivel',
        bu.nivel,
        round((v_extra_puntos * (pc.value->>'porcentaje')::numeric / 100.0)::numeric, 2),
        case when public.distribuidor_activo_en_mes_de(bu.upline_id, now())
             then 'pendiente'
             else 'retenida'
        end,
        'Comision nivel ' || bu.nivel
      from public.get_binary_upline_chain(p_user_id, 14) bu
      join lateral (
        select value from jsonb_array_elements(v_porcentajes) j(value)
         where (j.value->>'nivel')::int = bu.nivel
         limit 1
      ) pc on true
      where round((v_extra_puntos * (pc.value->>'porcentaje')::numeric / 100.0)::numeric, 2) > 0;

      get diagnostics v_nivel_count = row_count;
    end if;
  end if;

  -- 13) Registrar auditoría
  insert into public.admin_audit_logs (
    actor_id, actor_rol, accion, entidad, entidad_id, antes, despues, motivo
  ) values (
    p_actor_id,
    p_actor_rol,
    'direct_afiliacion',
    'profiles',
    p_user_id,
    null,
    jsonb_build_object(
      'codigo', v_codigo,
      'username', v_username_clean,
      'email', v_email_clean,
      'cedula', v_cedula_clean,
      'paquete', v_paquete_final,
      'modo_compra', p_modo_compra,
      'pack_armado', v_initial_pack_armado,
      'total_inicial', v_initial_total,
      'total_extra', v_extra_total,
      'pedido_inicial_id', v_pedido_inicial_id,
      'pedido_extra_id', v_pedido_extra_id,
      'patrocinador_id', v_patrocinador_id,
      'padre_profile_id', v_padre_target_id,
      'posicion', coalesce(v_posicion, 'frontal'),
      'bono_afiliacion_monto', v_bono_monto,
      'bono_afiliacion_estado', v_bono_estado,
      'comisiones_nivel_extra', v_nivel_count
    ),
    coalesce(v_notas_clean, 'Afiliación directa desde panel')
  );

  return jsonb_build_object(
    'ok', true,
    'user_id', p_user_id,
    'afiliacion_id', v_afiliacion_id,
    'codigo', v_codigo,
    'username', v_username_clean,
    'paquete', v_paquete_final,
    'pack_armado', v_initial_pack_armado,
    'pedido_inicial_id', v_pedido_inicial_id,
    'pedido_inicial_numero', v_pedido_inicial_num,
    'total_inicial', v_initial_total,
    'puntos_inicial', v_initial_puntos,
    'pedido_extra_id', v_pedido_extra_id,
    'pedido_extra_numero', v_pedido_extra_num,
    'total_extra', v_extra_total,
    'bono_afiliacion_monto', v_bono_monto,
    'bono_afiliacion_estado', v_bono_estado,
    'patrocinador_nombre', v_patrocinador_nombre,
    'posicion_asignada', coalesce(v_posicion, 'frontal')
  );

exception when others then
  raise;
end;
$$;

revoke all on function public.create_direct_afiliacion(
  uuid, text, uuid, text, text, text, text, text, text, text,
  uuid, uuid, text, text, text, jsonb, jsonb, text, text, text, text, text, text, text
) from public, anon, authenticated;

grant execute on function public.create_direct_afiliacion(
  uuid, text, uuid, text, text, text, text, text, text, text,
  uuid, uuid, text, text, text, jsonb, jsonb, text, text, text, text, text, text, text
) to service_role;
