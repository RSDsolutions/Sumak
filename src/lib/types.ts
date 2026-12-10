export type PaqueteKey = 'basico' | 'emprendedor' | 'lider';
export type EstadoAfiliacion = 'pendiente' | 'aprobada' | 'rechazada';
export type EstadoPedido = 'pendiente' | 'procesando' | 'enviado' | 'entregado' | 'cancelado';
export type EstadoComision = 'pendiente' | 'pagado' | 'cancelado' | 'retenida';
export type RolUsuario = 'distribuidor' | 'admin' | 'operaciones';
export type EstadoDistribuidor = 'activo' | 'suspendido';
export type PosicionBinaria = 'izquierda' | 'derecha';
export type TipoComision = 'afiliacion' | 'binaria' | 'nivel';
export type TipoPrecio = 'pvp' | 'distribuidor';

export interface Profile {
  id: string;
  codigo_distribuidor: string | null;
  /** Nombre de usuario unico (login + identificador publico). Mig 022. */
  username: string | null;
  /** Nullable desde mig 023 (bulk seed) — usar displayName() para mostrar. */
  nombre_completo: string | null;
  /** Nullable desde mig 023 (bulk seed) — usuario completa al primer login. */
  cedula: string | null;
  email: string;
  telefono: string | null;
  direccion: string | null;
  ciudad: string | null;
  codigo_patrocinador: string | null;
  patrocinador_id: string | null;
  paquete: PaqueteKey | null;
  puntos: number;
  estado: EstadoDistribuidor;
  rol: RolUsuario;
  avatar_url: string | null;
  fecha_registro: string;
  fecha_aprobacion: string | null;
  /** Flag para el tour guiado de bienvenida/onboarding de distribuidores. */
  has_completed_onboarding?: boolean | null;
}

export interface Afiliacion {
  id: string;
  /** Username elegido al solicitar la afiliacion. Mig 022. */
  username: string | null;
  nombre_completo: string;
  cedula: string;
  email: string;
  telefono: string;
  direccion: string;
  ciudad: string;
  codigo_patrocinador: string | null;
  paquete_seleccionado: PaqueteKey;
  estado: EstadoAfiliacion;
  doc_cedula_frente: string | null;
  doc_cedula_reverso: string | null;
  doc_planilla: string | null;
  doc_voucher: string | null;
  notas_admin: string | null;
  created_at: string;
  updated_at: string;
}

export interface NodoBinario {
  id: string;
  distribuidor_id: string;
  padre_id: string | null;
  posicion: PosicionBinaria | null;
  nivel: number;
  created_at: string;
  // joined
  profile?: Profile;
  children?: NodoBinario[];
}

export interface Pedido {
  id: string;
  distribuidor_id: string;
  estado: EstadoPedido;
  tipo_precio: TipoPrecio;
  total: number;
  puntos_generados: number;
  notas: string | null;
  voucher_url: string | null;
  voucher_numero: string | null;
  banco_destino: string | null;
  pago_expira_en: string | null;
  idempotency_key: string | null;
  /** Voucher (guía / foto) cargado por admin/operaciones al marcar enviado. */
  envio_voucher_url: string | null;
  /** Número de guía / tracking. */
  envio_numero: string | null;
  /** Profile.id de quien registró el envío. */
  enviado_por: string | null;
  /** Número secuencial de pedido (humano-amigable: NV-000123). */
  numero_pedido: number | null;
  /** Timestamp cuando el distribuidor confirmó la recepción. */
  recibido_at: string | null;
  /** Descripción de problema reportado por el distribuidor (no-null = abierta). */
  incidencia: string | null;
  /** Cuando se reportó la incidencia. */
  incidencia_at: string | null;
  /** True si este pedido corresponde al pack inicial obligatorio de afiliación. */
  es_pedido_inicial?: boolean;
  /** True cuando el distribuidor ya eligió los productos de su pack inicial. */
  pack_armado?: boolean;
  created_at: string;
  updated_at: string;
  // joined
  profile?: Profile;
  items?: PedidoItem[];
}

export interface PedidoItem {
  id: string;
  pedido_id: string;
  producto_codigo: string;
  producto_nombre: string;
  cantidad: number;
  precio_unitario: number;
  subtotal: number;
}

export interface Comision {
  id: string;
  beneficiario_id: string;
  origen_id: string | null;
  pedido_id: string | null;
  tipo: TipoComision;
  nivel_red: number | null;
  monto: number;
  estado: EstadoComision;
  descripcion: string | null;
  created_at: string;
  pagado_at: string | null;
  /** comprobante del pago — storage path en `comisiones-vouchers`. */
  voucher_url: string | null;
  /** número de transferencia / referencia que registró el admin/operaciones. */
  voucher_numero: string | null;
  /** profile.id del usuario que registró el pago. */
  pagado_por: string | null;
  // joined
  beneficiario?: Profile;
  origen?: Profile;
  pedido?: Pick<Pedido, 'id' | 'numero_pedido' | 'total' | 'puntos_generados' | 'estado' | 'es_pedido_inicial' | 'created_at'> | null;
}

export interface ComisionDetalleResponse {
  comision: {
    id: string;
    tipo: TipoComision;
    nivel_red: number | null;
    monto: number;
    estado: EstadoComision;
    descripcion: string | null;
    created_at: string;
    pagado_at: string | null;
    voucher_url: string | null;
    voucher_numero: string | null;
    pagado_por: string | null;
    pagado_por_nombre: string | null;
  };
  beneficiario: {
    id: string;
    nombre_completo: string | null;
    username: string | null;
    codigo_distribuidor: string | null;
    cedula: string | null;
    email: string;
    paquete: PaqueteKey | null;
    rol: RolUsuario;
    estado: EstadoDistribuidor;
  } | null;
  origen: {
    id: string;
    nombre_completo: string | null;
    username: string | null;
    codigo_distribuidor: string | null;
    cedula: string | null;
    email: string;
    paquete: PaqueteKey | null;
    estado: EstadoDistribuidor;
  } | null;
  pedido: {
    id: string;
    numero_pedido: number | null;
    total: number;
    puntos_generados: number;
    estado: EstadoPedido;
    tipo_precio: TipoPrecio;
    es_pedido_inicial: boolean;
    pack_armado: boolean;
    banco_destino: string | null;
    voucher_numero: string | null;
    voucher_url: string | null;
    notas: string | null;
    created_at: string;
    items: Array<{
      id: string;
      producto_codigo: string;
      producto_nombre: string;
      cantidad: number;
      precio_unitario: number;
      subtotal: number;
    }>;
  } | null;
  calculo: {
    porcentaje: number | null;
    base_total: number | null;
    base_puntos: number | null;
    tipo_compra: string;
    formula: string;
  };
  ruta_red: Array<{
    paso: number;
    profile_id: string;
    nombre: string;
    codigo: string | null;
    posicion: PosicionBinaria | null;
    nivel_arbol: number;
  }>;
  activacion: {
    activo_en_mes: boolean;
    es_admin: boolean;
    mes_ec: string;
    es_mes_actual: boolean;
    es_mes_cerrado: boolean;
    max_pedido_mes: number;
    faltante_para_100: number;
    pedido_activador: {
      id: string;
      numero_pedido: number | null;
      total: number;
      created_at: string;
      es_pedido_inicial: boolean;
    } | null;
  };
  historial_cambios: Array<{
    id: string;
    accion: string;
    actor_rol: string | null;
    actor_nombre: string | null;
    motivo: string | null;
    antes: Record<string, unknown> | null;
    despues: Record<string, unknown> | null;
    created_at: string;
  }>;
}

export interface PreviewMoveRedResponse {
  ok: boolean;
  error?: string;
  target?: {
    profile_id: string;
    nombre: string;
    codigo: string | null;
    nivel_actual: number;
    posicion_actual: PosicionBinaria | null;
  };
  padre_actual?: {
    profile_id: string;
    nombre: string;
    codigo: string | null;
    nivel: number;
  } | null;
  nuevo_padre?: {
    profile_id: string;
    nombre: string;
    codigo: string | null;
    nivel: number;
  };
  nueva_posicion?: PosicionBinaria | null;
  nuevo_nivel?: number;
  delta_nivel?: number;
  subarbol_descendientes?: number;
  subarbol_total_nodos?: number;
  comisiones_pendientes_origen?: number;
  comisiones_pendientes_benef?: number;
  uplines_antes?: Array<{ salto: number; profile_id: string; nombre: string; codigo: string | null }>;
  uplines_despues?: Array<{ salto: number; profile_id: string; nombre: string; codigo: string | null }>;
  advertencias?: string[];
}

export interface VolumenBinario {
  id: string;
  distribuidor_id: string;
  mes: string;
  volumen_izquierda: number;
  volumen_derecha: number;
  created_at: string;
}

export interface RangoHistoria {
  id: string;
  distribuidor_id: string;
  rango: string;
  tramo: '1' | '2';
  bono_monto: number | null;
  bono_pagado: boolean;
  fecha_alcanzado: string;
}
