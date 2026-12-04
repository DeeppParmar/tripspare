export function formatMoney(cents: number, currency = 'USD'): string {
  const amount = (Number.isFinite(cents) ? cents : 0) / 100;
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatPolicyLabel(policy: string): string {
  switch (policy) {
    case 'FLEXIBLE_24H':
      return 'Free cancel up to 24h before check-in';
    case 'MODERATE_72H':
      return 'Free cancel up to 72h before check-in';
    case 'STRICT_NON_REFUNDABLE':
      return 'Non-refundable';
    default:
      return policy;
  }
}

export function formatRoleLabel(role: string): string {
  switch (role) {
    case 'traveler':
      return 'Traveler';
    case 'property_manager':
      return 'Property manager';
    case 'support_agent':
      return 'Support agent';
    case 'platform_admin':
      return 'Platform admin';
    default:
      return role;
  }
}

export function formatStatusLabel(status: string): string {
  return status
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

export function addDaysIso(offsetDays: number): string {
  const now = new Date();
  const dt = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays));
  return dt.toISOString().slice(0, 10);
}

export function formatCountdown(expiresAtIso: string, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((new Date(expiresAtIso).getTime() - nowMs) / 1000));
  const mm = String(Math.floor(diffSec / 60)).padStart(2, '0');
  const ss = String(diffSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}
