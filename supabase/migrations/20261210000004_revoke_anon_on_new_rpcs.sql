-- ============================================================
-- SUMAK — Hardening de permisos EXECUTE en nuevas RPCs (lint 0028)
-- ============================================================
-- Revoca EXECUTE para PUBLIC y anon en todas las RPCs internas/autenticadas
-- creadas en este ciclo, dejando solo `authenticated` (y `service_role`).
-- Nota: public.get_email_for_login(text) SE MANTIENE habilitada para anon
-- porque se invoca antes del login para resolver username/cédula -> email.

REVOKE EXECUTE ON FUNCTION public.admin_change_pedido_estado(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_change_pedido_estado(uuid, text, text, text, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.admin_change_comision_estado(uuid, text, text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_change_comision_estado(uuid, text, text, text, text, boolean) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.get_comision_detalle(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_comision_detalle(uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.preview_move_red_binaria(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_move_red_binaria(uuid, uuid, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.move_red_binaria_node(uuid, uuid, text, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.move_red_binaria_node(uuid, uuid, text, boolean, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.armar_pack_inicial(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.armar_pack_inicial(uuid, jsonb, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.log_admin_audit(text, text, uuid, jsonb, jsonb, text) FROM PUBLIC, anon;

REVOKE EXECUTE ON FUNCTION public.admin_kpis() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_kpis() TO authenticated;

REVOKE EXECUTE ON FUNCTION public.liberar_comisiones_retenidas(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.liberar_comisiones_retenidas(uuid, date) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.liberar_retenidas_por_activacion() FROM PUBLIC, anon;

REVOKE EXECUTE ON FUNCTION public.distribuidor_activo_en_mes_de(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.distribuidor_activo_en_mes_de(uuid, timestamptz) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.distribuidor_activo_mes(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.distribuidor_activo_mes(uuid, date) TO authenticated;
