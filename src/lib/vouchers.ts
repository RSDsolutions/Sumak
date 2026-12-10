import { callEdgeFunction, supabase } from './supabase';

export type VoucherBucket =
  | 'pedidos-vouchers'
  | 'pedidos-envios'
  | 'comisiones-vouchers'
  | 'documentos-afiliacion';

const KNOWN_BUCKETS: VoucherBucket[] = [
  'pedidos-vouchers',
  'pedidos-envios',
  'comisiones-vouchers',
  'documentos-afiliacion',
];

/**
 * Resuelve el bucket y el path real a partir de un valor guardado en BD.
 * Los pedidos iniciales copiados desde afiliaciones guardan el prefijo
 * `documentos-afiliacion:<path>` para que puedan firmarse sin duplicar archivos.
 */
export function parseVoucherPath(
  rawPath: string,
  defaultBucket: VoucherBucket = 'pedidos-vouchers',
): { bucket: VoucherBucket; path: string; isExternalUrl: boolean } {
  const trimmed = rawPath.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    return { bucket: defaultBucket, path: trimmed, isExternalUrl: true };
  }

  for (const b of KNOWN_BUCKETS) {
    const prefix = `${b}:`;
    if (trimmed.startsWith(prefix)) {
      return {
        bucket: b,
        path: trimmed.slice(prefix.length).replace(/^\/+/, ''),
        isExternalUrl: false,
      };
    }
  }

  return {
    bucket: defaultBucket,
    path: trimmed.replace(/^\/+/, ''),
    isExternalUrl: false,
  };
}

/**
 * Solicita una URL firmada temporal (1 hora) vía Edge Function `sign-voucher-url`
 * (para admin/operaciones). Maneja transparentemente el prefijo `documentos-afiliacion:`
 * y URLs externas. Si `useStaffSigner` es false (distribuidor), usa Storage RLS directo.
 */
export async function signVoucherPath(
  rawPath: string | null | undefined,
  defaultBucket: VoucherBucket = 'pedidos-vouchers',
  useStaffSigner = true,
): Promise<string | null> {
  if (!rawPath || !rawPath.trim()) return null;
  const parsed = parseVoucherPath(rawPath, defaultBucket);
  if (parsed.isExternalUrl) return parsed.path;
  if (!parsed.path) return null;

  if (useStaffSigner) {
    try {
      const res = await callEdgeFunction<{ signedUrl?: string; url?: string }>('sign-voucher-url', {
        bucket: parsed.bucket,
        path: parsed.path,
      });
      return res?.signedUrl ?? res?.url ?? null;
    } catch {
      // Fallback a Storage RLS si por alguna razón el usuario no es staff
    }
  }

  const { data } = await supabase.storage.from(parsed.bucket).createSignedUrl(parsed.path, 3600);
  return data?.signedUrl ?? null;
}

export function isPdfVoucherPath(rawPath: string | null | undefined): boolean {
  if (!rawPath) return false;
  return rawPath.toLowerCase().split('?')[0].endsWith('.pdf');
}
