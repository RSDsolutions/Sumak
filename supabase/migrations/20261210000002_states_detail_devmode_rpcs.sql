-- ============================================================
-- SUMAK — Migration 20261210000002
-- 1) admin_change_pedido_estado: estados múltiples con reglas por rol y auditoría
-- 2) admin_change_comision_estado: estados múltiples para comisiones y bonos
-- 3) get_comision_detalle: trazabilidad completa (pedido, ítems, conversión, ruta red)
-- 4) preview_move_red_binaria + move_red_binaria_node (Modo Desarrollador Admin)
-- ============================================================

-- ─────────────────────────────────────────────────────────────
-- 1) RPC: admin_change_pedido_estado
-- ─────────────────────────────────────────────────────────────
create or replace function public.admin_change_pedido_estado(
  p_pedido_id uuid,
  p_nuevo_estado text,
  p_motivo text default null,
  p_envio_voucher_url text default null,
  p_envio_numero text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_es_admin boolean := public.is_admin();
  v_es_ops boolean := public.is_operaciones_or_admin();
  v_pedido record;
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
  v_coms_restauradas int := 0;
  v_res jsonb;
begin
  if not v_es_ops then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  if p_nuevo_estado not in ('pendiente', 'procesando', 'enviado', 'entregado', 'cancelado') then
    raise exception 'Estado de pedido invalido: %', p_nuevo_estado using errcode = '22023';
  end if;

  select * into v_pedido from public.pedidos where id = p_pedido_id for update;
  if not found then
    raise exception 'Pedido % no encontrado', p_pedido_id using errcode = 'P0001';
  end if;

  -- Permitir actualizar tracking/guia sobre un pedido ya enviado sin cambiar estado
  if v_pedido.estado = p_nuevo_estado then
    if p_nuevo_estado = 'enviado' and (p_envio_voucher_url is not null or nullif(trim(coalesce(p_envio_numero, '')), '') is not null) then
      update public.pedidos
         set envio_voucher_url = coalesce(p_envio_voucher_url, envio_voucher_url),
             envio_numero = coalesce(nullif(trim(coalesce(p_envio_numero, '')), ''), envio_numero),
             enviado_por = auth.uid()
       where id = p_pedido_id;
      return jsonb_build_object('ok', true, 'estado_anterior', v_pedido.estado, 'estado_nuevo', p_nuevo_estado, 'updated_tracking', true);
    end if;
    return jsonb_build_object('ok', true, 'estado_anterior', v_pedido.estado, 'estado_nuevo', p_nuevo_estado, 'noop', true);
  end if;

  -- Reglas estrictas para Operaciones (no admin)
  if not v_es_admin then
    if p_nuevo_estado in ('cancelado', 'entregado') then
      raise exception 'Solo el administrador puede cambiar un pedido a %', p_nuevo_estado using errcode = '42501';
    end if;
    if v_pedido.estado in ('entregado', 'cancelado') then
      raise exception 'Solo el administrador puede modificar un pedido en estado %', v_pedido.estado using errcode = '42501';
    end if;
    if v_pedido.estado = 'enviado' and p_nuevo_estado in ('pendiente', 'procesando') then
      raise exception 'Solo el administrador puede revertir un pedido enviado' using errcode = '42501';
    end if;
  end if;

  -- Caso 1: Cancelación -> delegar a cancel_pedido (o con override si estaba entregado y es admin)
  if p_nuevo_estado = 'cancelado' then
    if v_pedido.estado = 'entregado' then
      if v_motivo is null then
        raise exception 'Se requiere un motivo obligatorio para cancelar un pedido ya entregado' using errcode = '22023';
      end if;
      perform set_config('app.allow_entregado_override', 'on', true);
      update public.pedidos set estado = 'enviado', recibido_at = null where id = p_pedido_id;
      perform set_config('app.allow_entregado_override', 'off', true);
    end if;
    v_res := public.cancel_pedido(p_pedido_id, v_motivo);
    return v_res || jsonb_build_object('estado_anterior', v_pedido.estado, 'estado_nuevo', 'cancelado');
  end if;

  -- Caso 2: Reabrir pedido cancelado (solo Admin + motivo obligatorio)
  if v_pedido.estado = 'cancelado' then
    if v_motivo is null then
      raise exception 'Debes indicar un motivo para reactivar un pedido cancelado' using errcode = '22023';
    end if;

    update public.pedidos
       set estado = p_nuevo_estado,
           envio_voucher_url = case when p_nuevo_estado = 'enviado' then coalesce(p_envio_voucher_url, envio_voucher_url) else envio_voucher_url end,
           envio_numero = case when p_nuevo_estado = 'enviado' then coalesce(nullif(trim(coalesce(p_envio_numero, '')), ''), envio_numero) else envio_numero end,
           enviado_por = case when p_nuevo_estado = 'enviado' then auth.uid() else enviado_por end,
           recibido_at = case when p_nuevo_estado = 'entregado' then now() else null end,
           notas = coalesce(notas || ' | ', '') || 'Reactivado (' || p_nuevo_estado || '): ' || v_motivo
     where id = p_pedido_id;

    -- Restaurar puntos si pasa a estado activo
    if p_nuevo_estado in ('procesando', 'enviado', 'entregado') and coalesce(v_pedido.puntos_generados, 0) > 0 then
      update public.profiles
         set puntos = coalesce(puntos, 0) + v_pedido.puntos_generados
       where id = v_pedido.distribuidor_id;
    end if;

    -- Restaurar comisiones canceladas de este pedido evaluando activacion EC
    update public.comisiones c
       set estado = case
         when public.distribuidor_activo_en_mes_de(c.beneficiario_id, c.created_at) then 'pendiente'
         else 'retenida'
       end
     where c.pedido_id = p_pedido_id
       and c.estado = 'cancelado';
    get diagnostics v_coms_restauradas = row_count;

    perform public.log_admin_audit(
      'reopen_pedido',
      'pedidos',
      p_pedido_id,
      jsonb_build_object('estado', v_pedido.estado),
      jsonb_build_object('estado', p_nuevo_estado, 'comisiones_restauradas', v_coms_restauradas),
      v_motivo
    );

    return jsonb_build_object(
      'ok', true,
      'estado_anterior', v_pedido.estado,
      'estado_nuevo', p_nuevo_estado,
      'comisiones_restauradas', v_coms_restauradas
    );
  end if;

  -- Caso 3: Modificar un pedido ya entregado (solo Admin + motivo obligatorio)
  if v_pedido.estado = 'entregado' then
    if v_motivo is null then
      raise exception 'Debes indicar un motivo para modificar un pedido entregado' using errcode = '22023';
    end if;
    perform set_config('app.allow_entregado_override', 'on', true);
    update public.pedidos
       set estado = p_nuevo_estado,
           recibido_at = null,
           notas = coalesce(notas || ' | ', '') || 'Reversion desde entregado (' || p_nuevo_estado || '): ' || v_motivo
     where id = p_pedido_id;
    perform set_config('app.allow_entregado_override', 'off', true);

    perform public.log_admin_audit(
      'revert_entregado_pedido',
      'pedidos',
      p_pedido_id,
      jsonb_build_object('estado', v_pedido.estado, 'recibido_at', v_pedido.recibido_at),
      jsonb_build_object('estado', p_nuevo_estado),
      v_motivo
    );

    return jsonb_build_object('ok', true, 'estado_anterior', v_pedido.estado, 'estado_nuevo', p_nuevo_estado);
  end if;

  -- Caso 4: Transiciones normales (pendiente / procesando / enviado / entregado por admin)
  if v_pedido.estado = 'enviado' and p_nuevo_estado in ('pendiente', 'procesando') and v_motivo is null then
    raise exception 'Debes indicar un motivo para retroceder un pedido enviado' using errcode = '22023';
  end if;

  update public.pedidos
     set estado = p_nuevo_estado,
         envio_voucher_url = case when p_nuevo_estado = 'enviado' then coalesce(p_envio_voucher_url, envio_voucher_url) else envio_voucher_url end,
         envio_numero = case when p_nuevo_estado = 'enviado' then coalesce(nullif(trim(coalesce(p_envio_numero, '')), ''), envio_numero) else envio_numero end,
         enviado_por = case when p_nuevo_estado = 'enviado' then auth.uid() else enviado_por end,
         recibido_at = case when p_nuevo_estado = 'entregado' then now() else recibido_at end,
         incidencia = case when p_nuevo_estado = 'entregado' then null else incidencia end,
         incidencia_at = case when p_nuevo_estado = 'entregado' then null else incidencia_at end
   where id = p_pedido_id;

  -- Si estaba en 'pendiente' (no sumaba puntos ni activaba) y pasa a estado activo, sumar puntos
  if v_pedido.estado = 'pendiente' and p_nuevo_estado in ('procesando', 'enviado', 'entregado') and coalesce(v_pedido.puntos_generados, 0) > 0 then
    update public.profiles
       set puntos = coalesce(puntos, 0) + v_pedido.puntos_generados
     where id = v_pedido.distribuidor_id;
  end if;

  perform public.log_admin_audit(
    'change_pedido_estado',
    'pedidos',
    p_pedido_id,
    jsonb_build_object('estado', v_pedido.estado, 'envio_numero', v_pedido.envio_numero),
    jsonb_build_object('estado', p_nuevo_estado, 'envio_numero', coalesce(nullif(trim(coalesce(p_envio_numero, '')), ''), v_pedido.envio_numero)),
    v_motivo
  );

  return jsonb_build_object('ok', true, 'estado_anterior', v_pedido.estado, 'estado_nuevo', p_nuevo_estado);
end;
$$;

revoke all on function public.admin_change_pedido_estado(uuid, text, text, text, text) from public;
grant execute on function public.admin_change_pedido_estado(uuid, text, text, text, text) to authenticated;

-- ─────────────────────────────────────────────────────────────
-- 2) RPC: admin_change_comision_estado (estados múltiples con reglas)
-- ─────────────────────────────────────────────────────────────
create or replace function public.admin_change_comision_estado(
  p_comision_id uuid,
  p_nuevo_estado text,
  p_motivo text default null,
  p_voucher_url text default null,
  p_voucher_numero text default null,
  p_forzar_liberacion boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_es_admin boolean := public.is_admin();
  v_es_ops boolean := public.is_operaciones_or_admin();
  v_com record;
  v_pedido_estado text;
  v_benef_activo boolean;
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
  v_vnum text := nullif(trim(coalesce(p_voucher_numero, '')), '');
begin
  if not v_es_ops then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  if p_nuevo_estado not in ('pendiente', 'retenida', 'pagado', 'cancelado') then
    raise exception 'Estado de comision invalido: %', p_nuevo_estado using errcode = '22023';
  end if;

  select * into v_com from public.comisiones where id = p_comision_id for update;
  if not found then
    raise exception 'Comision % no encontrada', p_comision_id using errcode = 'P0001';
  end if;

  if v_com.pedido_id is not null then
    select estado into v_pedido_estado from public.pedidos where id = v_com.pedido_id;
  end if;

  v_benef_activo := public.distribuidor_activo_en_mes_de(v_com.beneficiario_id, v_com.created_at);

  -- Actualizar voucher en una comision ya pagada (permitido para admin/ops)
  if v_com.estado = 'pagado' and p_nuevo_estado = 'pagado' then
    update public.comisiones
       set voucher_url = coalesce(p_voucher_url, voucher_url),
           voucher_numero = coalesce(v_vnum, voucher_numero)
     where id = p_comision_id;

    perform public.log_admin_audit(
      'update_comision_voucher',
      'comisiones',
      p_comision_id,
      jsonb_build_object('voucher_url', v_com.voucher_url, 'voucher_numero', v_com.voucher_numero),
      jsonb_build_object('voucher_url', coalesce(p_voucher_url, v_com.voucher_url), 'voucher_numero', coalesce(v_vnum, v_com.voucher_numero)),
      v_motivo
    );
    return jsonb_build_object('ok', true, 'estado_anterior', v_com.estado, 'estado_nuevo', 'pagado', 'updated_voucher', true);
  end if;

  if v_com.estado = p_nuevo_estado then
    return jsonb_build_object('ok', true, 'estado_anterior', v_com.estado, 'estado_nuevo', p_nuevo_estado, 'noop', true);
  end if;

  -- Reglas estrictas para Operaciones (no admin)
  if not v_es_admin then
    -- Operaciones solo puede: pendiente -> pagado, o retenida -> pendiente (si esta activo en el mes)
    if v_com.estado = 'pendiente' and p_nuevo_estado = 'pagado' then
      null; -- permitido
    elsif v_com.estado = 'retenida' and p_nuevo_estado = 'pendiente' then
      if not v_benef_activo then
        raise exception 'No se puede liberar: el beneficiario no cumplio >= $100 en ese mes (solo admin puede forzar con justificacion).' using errcode = '22023';
      end if;
    else
      raise exception 'Operaciones solo puede marcar comisiones pendientes como pagadas o liberar retenidas calificadas.' using errcode = '42501';
    end if;
  end if;

  -- Regla de integridad: nunca pagar/reactivar una comision cuyo pedido origen esta cancelado
  if p_nuevo_estado in ('pendiente', 'pagado', 'retenida') and v_pedido_estado = 'cancelado' then
    raise exception 'El pedido origen esta cancelado. Primero reactiva el pedido antes de habilitar esta comision.' using errcode = '22023';
  end if;

  -- Transicion hacia PAGADO
  if p_nuevo_estado = 'pagado' then
    if v_com.estado = 'cancelado' then
      raise exception 'No se puede pagar directamente una comision cancelada. Restaurala primero a pendiente.' using errcode = '22023';
    end if;
    if v_com.estado = 'retenida' then
      if not v_benef_activo and not (v_es_admin and p_forzar_liberacion) then
        raise exception 'Comision retenida: el beneficiario no activo >= $100 en ese mes. Liberala primero o usa liberacion excepcional con motivo.' using errcode = '22023';
      end if;
      if not v_benef_activo and v_motivo is null then
        raise exception 'Se requiere motivo obligatorio para pagar una comision retenida sin activacion mensual.' using errcode = '22023';
      end if;
    end if;

    update public.comisiones
       set estado = 'pagado',
           pagado_at = now(),
           pagado_por = auth.uid(),
           voucher_url = coalesce(p_voucher_url, voucher_url),
           voucher_numero = coalesce(v_vnum, voucher_numero)
     where id = p_comision_id;

  -- Transicion hacia PENDIENTE
  elsif p_nuevo_estado = 'pendiente' then
    if v_com.estado = 'retenida' then
      if not v_benef_activo then
        if not (v_es_admin and p_forzar_liberacion) then
          raise exception 'El beneficiario no tiene pedido >= $100 en ese mes. Para liberar por excepcion (solo Admin), activa liberacion forzada e indica el motivo.' using errcode = '22023';
        end if;
        if v_motivo is null then
          raise exception 'Se requiere motivo obligatorio para liberacion excepcional.' using errcode = '22023';
        end if;
      end if;
    elsif v_com.estado in ('pagado', 'cancelado') then
      if v_motivo is null then
        raise exception 'Se requiere motivo obligatorio para cambiar una comision de % a pendiente.', v_com.estado using errcode = '22023';
      end if;
    end if;

    update public.comisiones
       set estado = 'pendiente',
           pagado_at = case when v_com.estado = 'pagado' then null else pagado_at end,
           pagado_por = case when v_com.estado = 'pagado' then null else pagado_por end
     where id = p_comision_id;

  -- Transicion hacia RETENIDA (solo admin)
  elsif p_nuevo_estado = 'retenida' then
    if v_motivo is null then
      raise exception 'Se requiere motivo obligatorio para pasar una comision a retenida.' using errcode = '22023';
    end if;

    update public.comisiones
       set estado = 'retenida',
           pagado_at = null,
           pagado_por = null
     where id = p_comision_id;

  -- Transicion hacia CANCELADO (solo admin)
  elsif p_nuevo_estado = 'cancelado' then
    if v_motivo is null then
      raise exception 'Se requiere motivo obligatorio para cancelar una comision.' using errcode = '22023';
    end if;

    update public.comisiones
       set estado = 'cancelado',
           pagado_at = case when v_com.estado = 'pagado' then null else pagado_at end,
           pagado_por = case when v_com.estado = 'pagado' then null else pagado_por end
     where id = p_comision_id;
  end if;

  perform public.log_admin_audit(
    'change_comision_estado',
    'comisiones',
    p_comision_id,
    jsonb_build_object('estado', v_com.estado, 'monto', v_com.monto, 'pagado_at', v_com.pagado_at, 'voucher_numero', v_com.voucher_numero),
    jsonb_build_object('estado', p_nuevo_estado, 'forzada', p_forzar_liberacion, 'benef_activo_mes', v_benef_activo),
    v_motivo
  );

  return jsonb_build_object(
    'ok', true,
    'estado_anterior', v_com.estado,
    'estado_nuevo', p_nuevo_estado,
    'benef_activo_mes', v_benef_activo
  );
end;
$$;

revoke all on function public.admin_change_comision_estado(uuid, text, text, text, text, boolean) from public;
grant execute on function public.admin_change_comision_estado(uuid, text, text, text, text, boolean) to authenticated;

-- ─────────────────────────────────────────────────────────────
-- 3) RPC: get_comision_detalle (trazabilidad completa)
-- ─────────────────────────────────────────────────────────────
create or replace function public.get_comision_detalle(p_comision_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_es_staff boolean := public.is_operaciones_or_admin();
  v_com record;
  v_benef record;
  v_origen record;
  v_pagador_nombre text;
  v_pedido record;
  v_items jsonb := '[]'::jsonb;
  v_porcentaje numeric;
  v_formula text;
  v_tipo_compra text;
  v_ruta jsonb := '[]'::jsonb;
  v_mes_inicio timestamptz;
  v_mes_fin timestamptz;
  v_mes_actual_inicio timestamptz;
  v_benef_activo boolean;
  v_pedido_activador jsonb := null;
  v_max_pedido_mes numeric := 0;
  v_historial jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'No autenticado' using errcode = '42501';
  end if;

  select * into v_com from public.comisiones where id = p_comision_id;
  if not found then
    raise exception 'Comision no encontrada' using errcode = 'P0001';
  end if;

  if not v_es_staff and v_com.beneficiario_id <> v_uid then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  select id, nombre_completo, codigo_distribuidor, username, email, paquete, rol
    into v_benef
    from public.profiles where id = v_com.beneficiario_id;

  if v_com.origen_id is not null then
    select id, nombre_completo, codigo_distribuidor, username, email, paquete, rol
      into v_origen
      from public.profiles where id = v_com.origen_id;
  end if;

  if v_com.pagado_por is not null then
    select nombre_completo into v_pagador_nombre from public.profiles where id = v_com.pagado_por;
  end if;

  -- Pedido origen + items
  if v_com.pedido_id is not null then
    select * into v_pedido from public.pedidos where id = v_com.pedido_id;
    if found then
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'id', pi.id,
          'producto_codigo', pi.producto_codigo,
          'producto_nombre', pi.producto_nombre,
          'cantidad', pi.cantidad,
          'precio_unitario', pi.precio_unitario,
          'subtotal', pi.subtotal
        ) order by pi.id
      ), '[]'::jsonb)
      into v_items
      from public.pedido_items pi
      where pi.pedido_id = v_pedido.id;
    end if;
  end if;

  -- Porcentaje y formula explicita
  v_porcentaje := case
    when v_com.tipo = 'afiliacion' then 40.0
    when v_com.tipo = 'binaria' then 50.0
    when v_com.tipo = 'nivel' then
      case v_com.nivel_red
        when 1 then 5.0
        when 2 then 20.0
        when 3 then 5.0
        when 4 then 4.0
        when 5 then 3.0
        when 6 then 2.0
        when 7 then 1.0
        else 0.5
      end
    else null
  end;

  v_tipo_compra := case
    when v_pedido.id is not null and (v_pedido.es_pedido_inicial or v_pedido.notas ilike '%Pedido inicial%' or v_pedido.notas ilike '%(afiliacion)%')
      then 'Inscripción inicial (Paquete)'
    when v_pedido.id is not null
      then 'Recompra en tienda'
    else 'Sin pedido asociado'
  end;

  if v_com.tipo = 'afiliacion' and v_pedido.id is not null then
    v_formula := 'Paquete inicial $' || to_char(v_pedido.total, 'FM999990.00') || ' × 40% (Bono referido directo) = $' || to_char(v_com.monto, 'FM999990.00');
  elsif v_com.tipo = 'nivel' and v_pedido.id is not null then
    v_formula := 'Compra $' || to_char(v_pedido.total, 'FM999990.00') || ' (' || coalesce(v_pedido.puntos_generados, 0) || ' pts) × ' || v_porcentaje || '% (Nivel ' || coalesce(v_com.nivel_red, 0) || ') = $' || to_char(v_com.monto, 'FM999990.00');
  else
    v_formula := coalesce(v_com.descripcion, 'Comisión registrada') || ' = $' || to_char(v_com.monto, 'FM999990.00');
  end if;

  -- Ruta en red binaria desde el origen hasta el beneficiario (si tipo = nivel)
  if v_com.tipo = 'nivel' and v_com.origen_id is not null then
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'nivel', bu.nivel,
        'id', pr.id,
        'codigo', pr.codigo_distribuidor,
        'nombre', pr.nombre_completo,
        'es_beneficiario', (pr.id = v_com.beneficiario_id)
      ) order by bu.nivel
    ), '[]'::jsonb)
    into v_ruta
    from public.get_binary_upline_chain(v_com.origen_id, coalesce(v_com.nivel_red, 14)) bu
    join public.profiles pr on pr.id = bu.upline_id;
  end if;

  -- Activacion mensual EC del beneficiario en el mes de la comision
  select mb.mes_inicio, mb.mes_fin into v_mes_inicio, v_mes_fin
    from public.ec_month_bounds(v_com.created_at) mb;
  select mb.mes_inicio into v_mes_actual_inicio
    from public.ec_month_bounds(now()) mb;

  v_benef_activo := public.distribuidor_activo_en_mes_de(v_com.beneficiario_id, v_com.created_at);

  select jsonb_build_object(
    'id', pe.id,
    'numero_pedido', pe.numero_pedido,
    'total', pe.total,
    'estado', pe.estado,
    'created_at', pe.created_at
  )
  into v_pedido_activador
  from public.pedidos pe
  where pe.distribuidor_id = v_com.beneficiario_id
    and pe.estado in ('procesando', 'enviado', 'entregado')
    and pe.total >= 100
    and pe.created_at >= v_mes_inicio
    and pe.created_at <  v_mes_fin
  order by pe.created_at asc
  limit 1;

  select coalesce(max(pe.total), 0)
    into v_max_pedido_mes
    from public.pedidos pe
   where pe.distribuidor_id = v_com.beneficiario_id
     and pe.estado in ('procesando', 'enviado', 'entregado')
     and pe.created_at >= v_mes_inicio
     and pe.created_at <  v_mes_fin;

  -- Historial de auditoria (solo admin/ops)
  if v_es_staff then
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', l.id,
        'accion', l.accion,
        'actor_rol', l.actor_rol,
        'actor_nombre', pr.nombre_completo,
        'antes', l.antes,
        'despues', l.despues,
        'motivo', l.motivo,
        'created_at', l.created_at
      ) order by l.created_at desc
    ), '[]'::jsonb)
    into v_historial
    from public.admin_audit_logs l
    left join public.profiles pr on pr.id = l.actor_id
    where l.entidad = 'comisiones' and l.entidad_id = p_comision_id;
  end if;

  return jsonb_build_object(
    'comision', jsonb_build_object(
      'id', v_com.id,
      'tipo', v_com.tipo,
      'nivel_red', v_com.nivel_red,
      'monto', v_com.monto,
      'estado', v_com.estado,
      'descripcion', v_com.descripcion,
      'created_at', v_com.created_at,
      'pagado_at', v_com.pagado_at,
      'pagado_por', v_com.pagado_por,
      'pagado_por_nombre', v_pagador_nombre,
      'voucher_url', v_com.voucher_url,
      'voucher_numero', v_com.voucher_numero
    ),
    'beneficiario', case when v_benef.id is not null then jsonb_build_object(
      'id', v_benef.id,
      'nombre_completo', v_benef.nombre_completo,
      'codigo_distribuidor', v_benef.codigo_distribuidor,
      'username', v_benef.username,
      'email', case when v_es_staff or v_benef.id = v_uid then v_benef.email else null end,
      'rol', v_benef.rol
    ) else null end,
    'origen', case when v_origen.id is not null then jsonb_build_object(
      'id', v_origen.id,
      'nombre_completo', v_origen.nombre_completo,
      'codigo_distribuidor', v_origen.codigo_distribuidor,
      'username', v_origen.username,
      'email', case when v_es_staff then v_origen.email else null end,
      'paquete', v_origen.paquete
    ) else null end,
    'pedido', case when v_pedido.id is not null then jsonb_build_object(
      'id', v_pedido.id,
      'numero_pedido', v_pedido.numero_pedido,
      'total', v_pedido.total,
      'puntos_generados', v_pedido.puntos_generados,
      'estado', v_pedido.estado,
      'es_pedido_inicial', v_pedido.es_pedido_inicial,
      'banco_destino', case when v_es_staff then v_pedido.banco_destino else null end,
      'voucher_numero', case when v_es_staff then v_pedido.voucher_numero else null end,
      'voucher_url', case when v_es_staff then v_pedido.voucher_url else null end,
      'notas', case when v_es_staff then v_pedido.notas else null end,
      'created_at', v_pedido.created_at,
      'items', v_items
    ) else null end,
    'calculo', jsonb_build_object(
      'porcentaje', v_porcentaje,
      'base_total', coalesce(v_pedido.total, 0),
      'base_puntos', coalesce(v_pedido.puntos_generados, 0),
      'tipo_compra', v_tipo_compra,
      'formula', v_formula
    ),
    'ruta_red', v_ruta,
    'activacion', jsonb_build_object(
      'activo_en_mes', v_benef_activo,
      'es_admin', (v_benef.rol = 'admin'),
      'mes_ec', to_char(v_com.created_at at time zone 'America/Guayaquil', 'YYYY-MM'),
      'es_mes_actual', (v_mes_inicio = v_mes_actual_inicio),
      'es_mes_cerrado', (v_mes_inicio < v_mes_actual_inicio),
      'max_pedido_mes', v_max_pedido_mes,
      'faltante_para_100', greatest(0, 100 - v_max_pedido_mes),
      'pedido_activador', v_pedido_activador
    ),
    'historial_cambios', v_historial
  );
end;
$$;

revoke all on function public.get_comision_detalle(uuid) from public;
grant execute on function public.get_comision_detalle(uuid) to authenticated;

-- ─────────────────────────────────────────────────────────────
-- 4) Modo Desarrollador (Admin): Simulador + Reubicación Red Binaria
-- ─────────────────────────────────────────────────────────────
create or replace function public.preview_move_red_binaria(
  p_distribuidor_id uuid,
  p_nuevo_padre_profile_id uuid,
  p_nueva_posicion text -- 'izquierda' | 'derecha' | 'frontal'
) returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_nodo record;
  v_nodo_prof record;
  v_padre_actual record;
  v_nuevo_padre record;
  v_nuevo_padre_prof record;
  v_pos_final text;
  v_es_descendiente boolean := false;
  v_subarbol_count int := 0;
  v_max_sub_rel_depth int := 0;
  v_nivel_nuevo int;
  v_delta_nivel int;
  v_uplines_antes jsonb := '[]'::jsonb;
  v_uplines_despues jsonb := '[]'::jsonb;
  v_advertencias jsonb := '[]'::jsonb;
  v_slot_ocupado record;
begin
  if not public.is_admin() then
    raise exception 'Solo el administrador puede usar el Modo Desarrollador' using errcode = '42501';
  end if;

  if p_nueva_posicion not in ('izquierda', 'derecha', 'frontal') then
    return jsonb_build_object('valid', false, 'error', 'Posición inválida (esperado: izquierda, derecha o frontal).');
  end if;

  select * into v_nodo from public.red_binaria where distribuidor_id = p_distribuidor_id;
  if not found then
    return jsonb_build_object('valid', false, 'error', 'El usuario seleccionado no tiene nodo en red_binaria.');
  end if;

  select id, nombre_completo, codigo_distribuidor, rol, patrocinador_id
    into v_nodo_prof from public.profiles where id = p_distribuidor_id;

  if v_nodo.padre_id is null or v_nodo_prof.rol = 'admin' then
    return jsonb_build_object('valid', false, 'error', 'No se puede mover al nodo raíz (Administrador).');
  end if;

  if p_distribuidor_id = p_nuevo_padre_profile_id then
    return jsonb_build_object('valid', false, 'error', 'Un usuario no puede ser su propio padre en la red.');
  end if;

  select * into v_nuevo_padre from public.red_binaria where distribuidor_id = p_nuevo_padre_profile_id;
  if not found then
    return jsonb_build_object('valid', false, 'error', 'El nuevo padre seleccionado no está ubicado en la red binaria.');
  end if;

  select id, nombre_completo, codigo_distribuidor, rol
    into v_nuevo_padre_prof from public.profiles where id = p_nuevo_padre_profile_id;

  -- Prevención de ciclos: verificar si el nuevo padre está dentro del subárbol del nodo movido
  with recursive sub as (
    select id, 0 as rel_depth from public.red_binaria where id = v_nodo.id
    union all
    select rb.id, s.rel_depth + 1
      from public.red_binaria rb
      join sub s on rb.padre_id = s.id
  )
  select
    exists(select 1 from sub where id = v_nuevo_padre.id),
    count(*) - 1,
    coalesce(max(rel_depth), 0)
  into v_es_descendiente, v_subarbol_count, v_max_sub_rel_depth
  from sub;

  if v_es_descendiente then
    return jsonb_build_object('valid', false, 'error', 'Movimiento prohibido: el nuevo padre pertenece al subárbol del usuario (crearía un ciclo en el árbol).');
  end if;

  -- Determinar posición final
  if v_nuevo_padre_prof.rol = 'admin' or p_nueva_posicion = 'frontal' then
    v_pos_final := null;
  else
    v_pos_final := p_nueva_posicion;
    -- Verificar disponibilidad del slot (excluyendo el propio nodo si solo cambia posicion bajo el mismo padre)
    select rb.id, pr.codigo_distribuidor, pr.nombre_completo
      into v_slot_ocupado
      from public.red_binaria rb
      join public.profiles pr on pr.id = rb.distribuidor_id
     where rb.padre_id = v_nuevo_padre.id
       and rb.posicion = v_pos_final
       and rb.id <> v_nodo.id
     limit 1;
    if found then
      return jsonb_build_object(
        'valid', false,
        'error', 'La posición ' || v_pos_final || ' bajo ' || coalesce(v_nuevo_padre_prof.codigo_distribuidor, '') || ' ya está ocupada por ' || coalesce(v_slot_ocupado.nombre_completo, v_slot_ocupado.codigo_distribuidor) || '. Usa la otra pierna o elige "Frontal".'
      );
    end if;
  end if;

  if v_nodo.padre_id = v_nuevo_padre.id and (v_nodo.posicion is not distinct from v_pos_final) then
    return jsonb_build_object('valid', false, 'error', 'El usuario ya se encuentra exactamente en esa posición.');
  end if;

  -- Padre actual
  select pr.id, pr.codigo_distribuidor, pr.nombre_completo
    into v_padre_actual
    from public.red_binaria rb
    join public.profiles pr on pr.id = rb.distribuidor_id
   where rb.id = v_nodo.padre_id;

  v_nivel_nuevo := v_nuevo_padre.nivel + 1;
  v_delta_nivel := v_nivel_nuevo - v_nodo.nivel;

  -- Uplines actuales (hasta 14 niveles)
  select coalesce(jsonb_agg(
    jsonb_build_object('nivel', bu.nivel, 'id', pr.id, 'codigo', pr.codigo_distribuidor, 'nombre', pr.nombre_completo)
    order by bu.nivel
  ), '[]'::jsonb)
  into v_uplines_antes
  from public.get_binary_upline_chain(p_distribuidor_id, 14) bu
  join public.profiles pr on pr.id = bu.upline_id;

  -- Uplines nuevos simulados (nuevo padre es nivel 1, y sus uplines son niveles 2..14)
  with sim as (
    select 1 as nivel, v_nuevo_padre_prof.id as upline_id
    union all
    select bu.nivel + 1, bu.upline_id
      from public.get_binary_upline_chain(p_nuevo_padre_profile_id, 13) bu
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('nivel', s.nivel, 'id', pr.id, 'codigo', pr.codigo_distribuidor, 'nombre', pr.nombre_completo)
    order by s.nivel
  ), '[]'::jsonb)
  into v_uplines_despues
  from sim s
  join public.profiles pr on pr.id = s.upline_id;

  -- Construir lista explícita de advertencias de impacto
  if v_subarbol_count > 0 then
    v_advertencias := v_advertencias || to_jsonb('Se moverá toda la rama completa: este usuario + ' || v_subarbol_count || ' persona(s) en su subárbol.');
  end if;
  if v_delta_nivel <> 0 then
    v_advertencias := v_advertencias || to_jsonb('El nivel cambiará de N' || v_nodo.nivel || ' a N' || v_nivel_nuevo || ' (ajuste automático de ' || case when v_delta_nivel > 0 then '+' else '' end || v_delta_nivel || ' niveles en el subárbol).');
  end if;
  if (v_nivel_nuevo + v_max_sub_rel_depth) > 14 then
    v_advertencias := v_advertencias || to_jsonb('Atención: el subárbol alcanzará profundidad N' || (v_nivel_nuevo + v_max_sub_rel_depth) || ' (supera los 14 niveles comisionables desde la raíz).');
  end if;
  v_advertencias := v_advertencias || to_jsonb('Todas las recompras FUTURAS de este usuario y su subárbol pagarán comisiones por nivel a la nueva cadena de uplines.');
  v_advertencias := v_advertencias || to_jsonb('Las comisiones HISTÓRICAS ya generadas/pagadas NO se alteran automáticamente.');

  return jsonb_build_object(
    'valid', true,
    'nodo', jsonb_build_object(
      'id', v_nodo.id,
      'distribuidor_id', p_distribuidor_id,
      'codigo', v_nodo_prof.codigo_distribuidor,
      'nombre', v_nodo_prof.nombre_completo,
      'nivel_actual', v_nodo.nivel,
      'posicion_actual', coalesce(v_nodo.posicion, 'frontal')
    ),
    'padre_actual', case when v_padre_actual.id is not null then jsonb_build_object(
      'id', v_padre_actual.id,
      'codigo', v_padre_actual.codigo_distribuidor,
      'nombre', v_padre_actual.nombre_completo
    ) else null end,
    'nuevo_padre', jsonb_build_object(
      'id', v_nuevo_padre_prof.id,
      'codigo', v_nuevo_padre_prof.codigo_distribuidor,
      'nombre', v_nuevo_padre_prof.nombre_completo,
      'nivel', v_nuevo_padre.nivel
    ),
    'posicion_final', coalesce(v_pos_final, 'frontal'),
    'subarbol_count', v_subarbol_count,
    'nivel_anterior', v_nodo.nivel,
    'nivel_nuevo', v_nivel_nuevo,
    'delta_nivel', v_delta_nivel,
    'profundidad_max_resultante', v_nivel_nuevo + v_max_sub_rel_depth,
    'uplines_anteriores', v_uplines_antes,
    'uplines_nuevos', v_uplines_despues,
    'advertencias', v_advertencias
  );
end;
$$;

revoke all on function public.preview_move_red_binaria(uuid, uuid, text) from public;
grant execute on function public.preview_move_red_binaria(uuid, uuid, text) to authenticated;

create or replace function public.move_red_binaria_node(
  p_distribuidor_id uuid,
  p_nuevo_padre_profile_id uuid,
  p_nueva_posicion text,
  p_sync_patrocinador boolean default false,
  p_motivo text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_preview jsonb;
  v_motivo text := nullif(trim(coalesce(p_motivo, '')), '');
  v_nodo record;
  v_nuevo_padre record;
  v_nuevo_padre_prof record;
  v_pos_final text;
  v_delta int;
  v_nodos_actualizados int := 0;
  v_antes jsonb;
begin
  if not public.is_admin() then
    raise exception 'Solo el administrador puede mover nodos de la red binaria' using errcode = '42501';
  end if;

  if v_motivo is null then
    raise exception 'Debes ingresar un motivo obligatorio para registrar la reubicacion en auditoria.' using errcode = '22023';
  end if;

  v_preview := public.preview_move_red_binaria(p_distribuidor_id, p_nuevo_padre_profile_id, p_nueva_posicion);
  if not coalesce((v_preview->>'valid')::boolean, false) then
    raise exception '%', coalesce(v_preview->>'error', 'Movimiento invalido') using errcode = '22023';
  end if;

  -- Lock del nodo y nuevo padre
  select * into v_nodo from public.red_binaria where distribuidor_id = p_distribuidor_id for update;
  select * into v_nuevo_padre from public.red_binaria where distribuidor_id = p_nuevo_padre_profile_id for update;
  select id, rol, codigo_distribuidor into v_nuevo_padre_prof from public.profiles where id = p_nuevo_padre_profile_id;

  v_pos_final := case
    when v_nuevo_padre_prof.rol = 'admin' or p_nueva_posicion = 'frontal' then null
    else p_nueva_posicion
  end;
  v_delta := (v_nuevo_padre.nivel + 1) - v_nodo.nivel;

  v_antes := jsonb_build_object(
    'padre_id', v_nodo.padre_id,
    'posicion', v_nodo.posicion,
    'nivel', v_nodo.nivel,
    'patrocinador_id', (select patrocinador_id from public.profiles where id = p_distribuidor_id)
  );

  -- 1) Actualizar padre_id, posicion y ubicacion del nodo principal
  update public.red_binaria
     set padre_id = v_nuevo_padre.id,
         posicion = v_pos_final,
         ubicado_por = auth.uid(),
         ubicado_at = now()
   where id = v_nodo.id;

  -- 2) Recalcular nivel recursivamente para el nodo y TODO su subarbol
  with recursive sub as (
    select id, (v_nuevo_padre.nivel + 1) as new_nivel
      from public.red_binaria
     where id = v_nodo.id
    union all
    select rb.id, s.new_nivel + 1
      from public.red_binaria rb
      join sub s on rb.padre_id = s.id
  )
  update public.red_binaria rb
     set nivel = s.new_nivel
    from sub s
   where rb.id = s.id;
  get diagnostics v_nodos_actualizados = row_count;

  -- 3) Sincronizar patrocinador_id si el admin lo solicito explicitamente
  if coalesce(p_sync_patrocinador, false) then
    update public.profiles
       set patrocinador_id = p_nuevo_padre_profile_id,
           codigo_patrocinador = v_nuevo_padre_prof.codigo_distribuidor
     where id = p_distribuidor_id;
  end if;

  -- 4) Auditoria obligatoria
  perform public.log_admin_audit(
    'move_red_binaria_node',
    'red_binaria',
    v_nodo.id,
    v_antes,
    jsonb_build_object(
      'padre_id', v_nuevo_padre.id,
      'nuevo_padre_profile_id', p_nuevo_padre_profile_id,
      'posicion', v_pos_final,
      'nivel', v_nuevo_padre.nivel + 1,
      'nodos_actualizados', v_nodos_actualizados,
      'sync_patrocinador', coalesce(p_sync_patrocinador, false)
    ),
    v_motivo
  );

  return jsonb_build_object(
    'ok', true,
    'nodos_actualizados', v_nodos_actualizados,
    'nivel_nuevo', v_nuevo_padre.nivel + 1,
    'posicion_final', coalesce(v_pos_final, 'frontal'),
    'sync_patrocinador', coalesce(p_sync_patrocinador, false)
  );
end;
$$;

revoke all on function public.move_red_binaria_node(uuid, uuid, text, boolean, text) from public;
grant execute on function public.move_red_binaria_node(uuid, uuid, text, boolean, text) to authenticated;
