-- ============================================================
-- SUMAK — No generar comisiones por nivel en la inscripción inicial
-- ============================================================
-- Regla de negocio actualizada:
--   - Al aprobar la afiliación inicial de un nuevo usuario
--     (`finish_approve_afiliacion`), en esa primera compra de
--     inscripción SOLO se genera el bono directo de afiliación
--     (tipo = 'afiliacion', 40% del paquete para el patrocinador).
--   - Ya NO se generan comisiones por nivel (tipo = 'nivel') sobre
--     el paquete inicial de inscripción.
--   - Las comisiones por nivel (14 niveles con porcentajes oficiales
--     5/20/5/4/3/2/1/0.5x7 y estado pendiente/retenida) continúan
--     generándose normalmente en `submit_pedido` para todas las
--     recompras y compras adicionales posteriores al primer registro.
--
-- Idempotente. No modifica comisiones históricas existentes.
-- ============================================================

drop function if exists public.finish_approve_afiliacion(uuid, uuid, text, uuid);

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
      distribuidor_id, estado, tipo_precio, total, puntos_generados, notas
    ) values (
      p_user_id, 'procesando', 'distribuidor', v_paquete_precio, v_paquete_puntos,
      'Pedido inicial - Paquete ' || v_paquete_nombre || ' (afiliacion)'
    ) returning id into v_pedido_id;

    insert into public.pedido_items (
      pedido_id, producto_codigo, producto_nombre, cantidad, precio_unitario, subtotal
    ) values (
      v_pedido_id,
      'PKG-' || upper(v_afiliacion.paquete_seleccionado::text),
      'Paquete ' || v_paquete_nombre,
      1, v_paquete_precio, v_paquete_precio
    );
  end if;

  -- Bono directo de afiliacion (40% del paquete) al patrocinador.
  -- En la compra inicial de inscripcion SOLO se genera este bono directo;
  -- las comisiones por nivel se generan exclusivamente en recompras / compras posteriores (submit_pedido).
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

comment on function public.finish_approve_afiliacion(uuid, uuid, text, uuid, boolean) is
  'Aprobacion atomica de afiliado: profile, red binaria, pedido inicial e items, y unicamente bono directo de afiliacion (40%) al patrocinador. No genera comisiones por nivel en la inscripcion inicial; estas aplican en recompras posteriores via submit_pedido.';
