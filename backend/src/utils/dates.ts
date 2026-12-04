import { AppError } from './errors.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Validates YYYY-MM-DD strictly in UTC so calendar nights never shift across timezones. */
export function parseIsoDate(raw: string, fieldName = 'date'): Date {
  if (!ISO_DATE_RE.test(raw)) {
    throw new AppError(400, 'INVALID_DATE', `${fieldName} must be in YYYY-MM-DD format`);
  }
  const [y, m, d] = raw.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new AppError(400, 'INVALID_DATE', `${fieldName} is not a valid calendar date`);
  }
  return dt;
}

export function formatIsoDate(dt: Date): string {
  return dt.toISOString().slice(0, 10);
}

export function addUtcDays(dt: Date, days: number): Date {
  return new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate() + days));
}

/** Returns each stay night [checkIn, checkOut) as YYYY-MM-DD strings. */
export function enumerateStayNights(checkIn: string, checkOut: string): string[] {
  const start = parseIsoDate(checkIn, 'checkIn');
  const end = parseIsoDate(checkOut, 'checkOut');
  const diffDays = Math.round((end.getTime() - start.getTime()) / 86_400_000);
  if (diffDays <= 0) {
    throw new AppError(400, 'INVALID_DATE_RANGE', 'checkOut must be strictly after checkIn');
  }
  if (diffDays > 60) {
    throw new AppError(400, 'MAX_STAY_EXCEEDED', 'Maximum stay length is 60 nights');
  }
  const nights: string[] = [];
  for (let i = 0; i < diffDays; i++) {
    nights.push(formatIsoDate(addUtcDays(start, i)));
  }
  return nights;
}

export function normalizeDateValue(val: unknown): string {
  if (val instanceof Date) return formatIsoDate(val);
  return String(val).slice(0, 10);
}
