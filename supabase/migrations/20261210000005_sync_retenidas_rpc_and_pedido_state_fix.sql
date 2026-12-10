-- ============================================================
-- SUMAK — Migration 20261210000005
-- 1) RPC global public.sincronizar_comisiones_retenidas() (0 args)
--    para re-evaluar y liberar automaticamente cualquier comision
--    retenida cuyo beneficiario SI estuvo activo ($100+ en ese mes EC).
-- 2) Mejora en admin_change_pedido_estado: si un pedido activo vuelve
--    a 'pendiente', re-evaluar retencion de comisiones impagas del mes.
-- 3) Guard extra en liberar_retenidas_por_activacion: no liberar
--    comisiones cuyo pedido origen este cancelado.
-- ============================================================

-- 1) Guard en trigger liberar_retenidas_por_activacion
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

  update public.comisiones c
     set estado = 'pendiente'
   where c.beneficiario_id = NEW.distribuidor_id
     and c.estado = 'retenida'
     and c.created_at >= v_mes_inicio
     and c.created_at <  v_mes_fin
     and not exists (
       select 1 from public.pedidos po
        where po.id = c.pedido_id
          and po.estado = 'cancelado'
     );

  get diagnostics v_liberadas = row_count;
  if v_liberadas > 0 then
    raise notice 'Liberadas % comisiones retenidas de % por activacion EC (pedido %)',
      v_liberadas, NEW.distribuidor_id, NEW.id;
  end if;
  return NEW;
end;
$$;

-- 2) RPC global 0-args: sincronizar_comisiones_retenidas()
create or replace function public.sincronizar_comisiones_retenidas()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_liberadas int := 0;
  v_monto numeric := 0;
  v_detalles jsonb := '[]'::jsonb;
begin
  if not public.is_operaciones_or_admin() then
    raise exception 'No autorizado' using errcode = '42501';
  end if;

  with updated as (
    update public.comisiones c
       set estado = 'pendiente'
     where c.estado = 'retenida'
       and public.distribuidor_activo_en_mes_de(c.beneficiario_id, c.created_at)
       and not exists (
         select 1 from public.pedidos po
          where po.id = c.pedido_id
            and po.estado = 'cancelado'
       )
    returning c.id, c.beneficiario_id, c.monto, c.tipo, c.created_at
  )
  select
    count(*),
    coalesce(round(sum(u.monto)::numeric, 2), 0),
    coalesce(
      jsonb_agg(
        jsonb_build_object(
          'comision_id', u.id,
          'beneficiario_id', u.beneficiario_id,
          'monto', u.monto,
          'tipo', u.tipo,
          'mes_ec', to_char(u.created_at at time zone 'America/Guayaquil', 'YYYY-MM')
        )
      ),
      '[]'::jsonb
    )
    into v_liberadas, v_monto, v_detalles
    from updated u;

  if v_liberadas > 0 then
    perform public.log_admin_audit(
      'sync_comisiones_retenidas',
      'comisiones',
      null,
      null,
      jsonb_build_object('liberadas', v_liberadas, 'monto', v_monto, 'detalles', v_detalles),
      'Re-evaluacion global de comisiones retenidas (hora Ecuador)'
    );
  end if;

  return jsonb_build_object(
    'ok', true,
    'liberadas', v_liberadas,
    'monto', v_monto,
    'detalles', v_detalles
  );
end;
$$;

revoke execute on function public.sincronizar_comisiones_retenidas() from public, anon;
grant execute on function public.sincronizar_comisiones_retenidas() to authenticated;

-- 3) Mejora en admin_change_pedido_estado: si un pedido activo pasa a 'pendiente',
--    re-retener comisiones impagas del mes si el comprador deja de estar activo.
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
  v_mes_inicio timestamptz;
  v_mes_fin timestamptz;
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

  -- Caso 1: Cancelacion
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

    if p_nuevo_estado in ('procesando', 'enviado', 'entregado') and coalesce(v_pedido.puntos_generados, 0) > 0 then
      update public.profiles
         set puntos = coalesce(puntos, 0) + v_pedido.puntos_generados
       where id = v_pedido.distribuidor_id;
    end if;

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

    if p_nuevo_estado = 'pendiente' and not public.distribuidor_activo_en_mes_de(v_pedido.distribuidor_id, v_pedido.created_at) then
      select mb.mes_inicio, mb.mes_fin into v_mes_inicio, v_mes_fin
        from public.ec_month_bounds(v_pedido.created_at) mb;
      update public.comisiones
         set estado = 'retenida'
       where beneficiario_id = v_pedido.distribuidor_id
         and estado = 'pendiente'
         and created_at >= v_mes_inicio
         and created_at <  v_mes_fin;
    end if;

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

  -- Caso 4: Transiciones normales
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
         incidencia_at = case when p_nuevo_estado = 'entregado' then null else incidencia_at end,
         notas = case
           when v_motivo is not null then coalesce(notas || ' | ', '') || 'Cambio estado (' || v_pedido.estado || ' -> ' || p_nuevo_estado || '): ' || v_motivo
           else notas
         end
   where id = p_pedido_id;

  -- Si volvio a 'pendiente' desde estado activo, re-evaluar activacion mensual del comprador
  if v_pedido.estado in ('procesando', 'enviado') and p_nuevo_estado = 'pendiente' then
    if not public.distribuidor_activo_en_mes_de(v_pedido.distribuidor_id, v_pedido.created_at) then
      select mb.mes_inicio, mb.mes_fin into v_mes_inicio, v_mes_fin
        from public.ec_month_bounds(v_pedido.created_at) mb;
      update public.comisiones
         set estado = 'retenida'
       where beneficiario_id = v_pedido.distribuidor_id
         and estado = 'pendiente'
         and created_at >= v_mes_inicio
         and created_at <  v_mes_fin;
    end if;
  end if;

  perform public.log_admin_audit(
    'change_pedido_estado',
    'pedidos',
    p_pedido_id,
    jsonb_build_object('estado', v_pedido.estado),
    jsonb_build_object('estado', p_nuevo_estado, 'envio_numero', p_envio_numero),
    v_motivo
  );

  return jsonb_build_object(
    'ok', true,
    'estado_anterior', v_pedido.estado,
    'estado_nuevo', p_nuevo_estado
  );
end;
$$;

revoke execute on function public.admin_change_pedido_estado(uuid, text, text, text, text) from public, anon;
grant execute on function public.admin_change_pedido_estado(uuid, text, text, text, text) to authenticated;
