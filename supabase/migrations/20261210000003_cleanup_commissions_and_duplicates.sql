-- ============================================================
-- SUMAK — Migration 20261210000003
-- Limpieza auditada y respaldada de datos históricos:
--   1) Tabla de respaldo _backup_comisiones_limpieza_202612 (RLS admin-only)
--   2) Reconciliar los 4 pares de pedidos pack duplicados (SUMAK-00117/120/148/150)
--      y cancelar el duplicado activo NV-000032 de SUMAK-00120 (-125 pts)
--   3) Eliminar las 135 comisiones de nivel NO pagadas generadas en compras
--      iniciales obligatorias / packs duplicados (conservando las 31 ya pagadas)
--   4) Cancelar comisiones retenidas restantes pertenecientes a pedidos cancelados
--   5) Liberar bonos legítimos de octubre de SUMAK-00134 afectados por bug UTC
-- ============================================================

create table if not exists public._backup_comisiones_limpieza_202612 (
  backup_id uuid primary key default gen_random_uuid(),
  backed_up_at timestamptz not null default now(),
  razon_limpieza text not null,
  comision_id uuid not null,
  beneficiario_id uuid,
  origen_id uuid,
  pedido_id uuid,
  tipo text,
  nivel_red integer,
  monto numeric,
  estado text,
  descripcion text,
  created_at timestamptz,
  pagado_at timestamptz,
  pagado_por uuid,
  voucher_url text,
  voucher_numero text
);

alter table public._backup_comisiones_limpieza_202612 enable row level security;

drop policy if exists "Admin lee backup comisiones limpieza" on public._backup_comisiones_limpieza_202612;
create policy "Admin lee backup comisiones limpieza" on public._backup_comisiones_limpieza_202612
  for select to authenticated
  using (public.is_admin());

do $$
declare
  v_nv26 uuid;
  v_nv28 uuid;
  v_nv32 uuid;
  v_nv33 uuid;
  v_nv106 uuid;
  v_nv107 uuid;
  v_nv111 uuid;
  v_nv112 uuid;
  v_sumak120_id uuid;
  v_sumak134_id uuid;
  v_nv32_estado text;
begin
  perform set_config('app.allow_entregado_override', 'on', true);

  -- ── 1) Reconciliar los 4 pares de pedidos iniciales duplicados ──
  select id into v_nv26  from public.pedidos where numero_pedido = 26;
  select id into v_nv28  from public.pedidos where numero_pedido = 28;
  select id into v_nv32  from public.pedidos where numero_pedido = 32;
  select id into v_nv33  from public.pedidos where numero_pedido = 33;
  select id into v_nv106 from public.pedidos where numero_pedido = 106;
  select id into v_nv107 from public.pedidos where numero_pedido = 107;
  select id into v_nv111 from public.pedidos where numero_pedido = 111;
  select id into v_nv112 from public.pedidos where numero_pedido = 112;

  -- SUMAK-00117: NV-28 es su pack inicial real entregado
  if v_nv26 is not null and v_nv28 is not null then
    update public.pedidos set es_pedido_inicial = true, pack_armado = true where id = v_nv28;
    update public.comisiones set pedido_id = v_nv28 where pedido_id = v_nv26 and tipo = 'afiliacion';
  end if;

  -- SUMAK-00120: NV-33 es su pack inicial real entregado; cancelar duplicado NV-32 y restar 125 pts
  if v_nv32 is not null and v_nv33 is not null then
    select estado, distribuidor_id into v_nv32_estado, v_sumak120_id from public.pedidos where id = v_nv32;
    update public.pedidos set es_pedido_inicial = true, pack_armado = true where id = v_nv33;
    update public.comisiones set pedido_id = v_nv33 where pedido_id = v_nv32 and tipo = 'afiliacion';
    if v_nv32_estado <> 'cancelado' then
      update public.pedidos
         set estado = 'cancelado',
             notas = coalesce(notas || ' | ', '') || 'Cancelado por saneamiento: pedido inicial duplicado de NV-000033'
       where id = v_nv32;
      update public.profiles
         set puntos = greatest(0, coalesce(puntos, 0) - 125)
       where id = v_sumak120_id;
    end if;
  end if;

  -- SUMAK-00148: NV-107 es su pack inicial real enviado
  if v_nv106 is not null and v_nv107 is not null then
    update public.pedidos set es_pedido_inicial = true, pack_armado = true where id = v_nv107;
    update public.comisiones set pedido_id = v_nv107 where pedido_id = v_nv106 and tipo = 'afiliacion';
  end if;

  -- SUMAK-00150: NV-112 es su pack inicial real enviado; restaurar bono 40% cancelado accidentalmente
  if v_nv111 is not null and v_nv112 is not null then
    update public.pedidos set es_pedido_inicial = true, pack_armado = true where id = v_nv112;
    update public.comisiones c
       set pedido_id = v_nv112,
           estado = case
             when c.estado = 'cancelado' then
               case when public.distribuidor_activo_en_mes_de(c.beneficiario_id, c.created_at) then 'pendiente' else 'retenida' end
             else c.estado
           end
     where c.pedido_id = v_nv111
       and c.tipo = 'afiliacion';
  end if;

  -- ── 2) Respaldar y eliminar comisiones de NIVEL NO pagadas en compras iniciales / packs duplicados ──
  insert into public._backup_comisiones_limpieza_202612 (
    razon_limpieza, comision_id, beneficiario_id, origen_id, pedido_id,
    tipo, nivel_red, monto, estado, descripcion, created_at,
    pagado_at, pagado_por, voucher_url, voucher_numero
  )
  select
    'nivel_en_compra_inicial_obligatoria_no_pagada',
    c.id, c.beneficiario_id, c.origen_id, c.pedido_id,
    c.tipo, c.nivel_red, c.monto, c.estado, c.descripcion, c.created_at,
    c.pagado_at, c.pagado_por, c.voucher_url, c.voucher_numero
  from public.comisiones c
  join public.pedidos p on p.id = c.pedido_id
  where c.tipo = 'nivel'
    and c.estado in ('pendiente', 'retenida', 'cancelado')
    and (
      p.es_pedido_inicial = true
      or p.notas ilike '%Pedido inicial%'
      or p.notas ilike '%(afiliacion)%'
      or exists (select 1 from public.comisiones c2 where c2.pedido_id = p.id and c2.tipo = 'afiliacion')
    )
    and not exists (
      select 1 from public._backup_comisiones_limpieza_202612 b where b.comision_id = c.id
    );

  delete from public.comisiones c
   where c.id in (
     select comision_id from public._backup_comisiones_limpieza_202612
      where razon_limpieza = 'nivel_en_compra_inicial_obligatoria_no_pagada'
   );

  -- ── 3) Cancelar comisiones retenidas restantes cuyo pedido origen esta cancelado ──
  insert into public._backup_comisiones_limpieza_202612 (
    razon_limpieza, comision_id, beneficiario_id, origen_id, pedido_id,
    tipo, nivel_red, monto, estado, descripcion, created_at,
    pagado_at, pagado_por, voucher_url, voucher_numero
  )
  select
    'retenida_de_pedido_cancelado',
    c.id, c.beneficiario_id, c.origen_id, c.pedido_id,
    c.tipo, c.nivel_red, c.monto, c.estado, c.descripcion, c.created_at,
    c.pagado_at, c.pagado_por, c.voucher_url, c.voucher_numero
  from public.comisiones c
  join public.pedidos p on p.id = c.pedido_id
  where p.estado = 'cancelado'
    and c.estado = 'retenida'
    and not exists (
      select 1 from public._backup_comisiones_limpieza_202612 b where b.comision_id = c.id
    );

  update public.comisiones c
     set estado = 'cancelado'
    from public.pedidos p
   where p.id = c.pedido_id
     and p.estado = 'cancelado'
     and c.estado = 'retenida';

  -- ── 4) Liberar comisiones legítimas de octubre de SUMAK-00134 (pedido NV-101 el 31 oct 20:05 EC) ──
  select id into v_sumak134_id from public.profiles where codigo_distribuidor = 'SUMAK-00134';
  if v_sumak134_id is not null then
    update public.comisiones c
       set estado = 'pendiente'
     where c.beneficiario_id = v_sumak134_id
       and c.estado = 'retenida'
       and public.distribuidor_activo_en_mes_de(c.beneficiario_id, c.created_at) = true;
  end if;

  -- Liberar en general cualquier retenida cuyo beneficiario YA califique activo en hora Ecuador
  update public.comisiones c
     set estado = 'pendiente'
   where c.estado = 'retenida'
     and public.distribuidor_activo_en_mes_de(c.beneficiario_id, c.created_at) = true
     and not exists (
       select 1 from public.pedidos p where p.id = c.pedido_id and p.estado = 'cancelado'
     );

  perform set_config('app.allow_entregado_override', 'off', true);
end $$;
