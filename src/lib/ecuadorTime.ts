/**
 * Utilidades de tiempo para zona horaria oficial de Ecuador (America/Guayaquil, UTC-5).
 * Ecuador no usa horario de verano (DST), por lo que UTC-5 es constante todo el año.
 *
 * Todas las reglas de activación mensual ($100 en el mes) y filtros "Mes actual"
 * deben usar estos límites para coincidir 1:1 con public.ec_month_bounds() en Postgres.
 */

export const EC_TIMEZONE = 'America/Guayaquil';
const EC_OFFSET_MS = -5 * 60 * 60 * 1000;

const MESES_ES = [
  'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre',
];

const MESES_CORTOS_ES = [
  'Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun',
  'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic',
];

/** Convierte una Date/ISO a fecha desplazada en reloj Ecuador (leer con getUTC*). */
function toEcClockDate(input: Date | string = new Date()): Date {
  const d = typeof input === 'string' ? new Date(input) : input;
  return new Date(d.getTime() + EC_OFFSET_MS);
}

/** Retorna 'YYYY-MM' del mes actual en Ecuador (America/Guayaquil). */
export function getCurrentEcMonth(now: Date = new Date()): string {
  const ec = toEcClockDate(now);
  const y = ec.getUTCFullYear();
  const m = String(ec.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/** Retorna 'YYYY-MM' del mes anterior al indicado (o al mes actual EC). */
export function getPreviousEcMonth(ym: string = getCurrentEcMonth()): string {
  const [yStr, mStr] = ym.split('-');
  let y = Number(yStr);
  let m = Number(mStr) - 1;
  if (m < 1) {
    m = 12;
    y -= 1;
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

/** Extrae el mes 'YYYY-MM' en zona horaria Ecuador para cualquier timestamp ISO. */
export function getEcMonthKey(iso: string | Date): string {
  const ec = toEcClockDate(iso);
  const y = ec.getUTCFullYear();
  const m = String(ec.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

/**
 * Retorna los límites exactos en ISO UTC [startIso, endIso) de un mes 'YYYY-MM' de Ecuador.
 * Ej: '2026-10' => start: '2026-10-01T05:00:00.000Z', end: '2026-11-01T05:00:00.000Z'.
 * Usar con `.gte('created_at', startIso).lt('created_at', endIso)`.
 */
export function getEcMonthBoundsIso(ym: string = getCurrentEcMonth()): {
  startIso: string;
  endIso: string;
} {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr);
  const m = Number(mStr); // 1-12
  // 00:00:00 Ecuador = 05:00:00 UTC del día 1
  const startUtc = new Date(Date.UTC(y, m - 1, 1, 5, 0, 0, 0));
  const endUtc = new Date(Date.UTC(y, m, 1, 5, 0, 0, 0));
  return {
    startIso: startUtc.toISOString(),
    endIso: endUtc.toISOString(),
  };
}

/** True si el timestamp ISO pertenece a un mes Ecuador ya cerrado (< mes actual EC). */
export function isPastEcMonth(iso: string | Date, now: Date = new Date()): boolean {
  return getEcMonthKey(iso) < getCurrentEcMonth(now);
}

/** True si el timestamp ISO pertenece al mes actual en Ecuador. */
export function isCurrentEcMonth(iso: string | Date, now: Date = new Date()): boolean {
  return getEcMonthKey(iso) === getCurrentEcMonth(now);
}

/** Etiqueta legible de un 'YYYY-MM', ej: "Diciembre 2026" o "Dic 2026". */
export function formatEcMonthLabel(ym: string, short = false): string {
  const [yStr, mStr] = ym.split('-');
  const idx = Number(mStr) - 1;
  const names = short ? MESES_CORTOS_ES : MESES_ES;
  if (idx < 0 || idx > 11 || !yStr) return ym;
  return `${names[idx]} ${yStr}`;
}

/** Extrae meses únicos 'YYYY-MM' presentes en un arreglo de timestamps ISO, ordenados desc. */
export function extractAvailableEcMonths(isos: Array<string | null | undefined>): string[] {
  const set = new Set<string>([getCurrentEcMonth()]);
  for (const iso of isos) {
    if (!iso) continue;
    set.add(getEcMonthKey(iso));
  }
  return Array.from(set).sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
}

/** Formatea fecha+hora en zona horaria Ecuador (dd/mm/yyyy HH:mm). */
export function formatEcDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('es-EC', {
    timeZone: EC_TIMEZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** Formatea fecha corta en zona horaria Ecuador (dd MMM yyyy). */
export function formatEcDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('es-EC', {
    timeZone: EC_TIMEZONE,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/** Convierte una fecha 'YYYY-MM-DD' de input date al inicio/fin del día en Ecuador (ISO UTC). */
export function ecDateInputToStartIso(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 5, 0, 0, 0)).toISOString();
}

export function ecDateInputToEndIso(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1, 5, 0, 0, 0)).toISOString();
}
