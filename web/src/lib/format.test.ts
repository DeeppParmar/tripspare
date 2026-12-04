import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatCountdown, formatMoney, formatPolicyLabel, formatRoleLabel, formatStatusLabel } from './format.ts';

describe('TripSphere formatting helpers', () => {
  it('formats cents consistently in tabular USD', () => {
    assert.equal(formatMoney(28500), '$285.00');
    assert.equal(formatMoney(0), '$0.00');
    assert.equal(formatMoney(95760), '$957.60');
  });

  it('formats cancellation policies, roles, and statuses in plain language', () => {
    assert.equal(formatPolicyLabel('FLEXIBLE_24H'), 'Free cancel up to 24h before check-in');
    assert.equal(formatRoleLabel('property_manager'), 'Property manager');
    assert.equal(formatStatusLabel('PENDING_PAYMENT'), 'Pending Payment');
  });

  it('formats countdown timers safely without negative numbers', () => {
    const base = Date.UTC(2026, 11, 4, 12, 0, 0);
    assert.equal(formatCountdown(new Date(base + 125_000).toISOString(), base), '02:05');
    assert.equal(formatCountdown(new Date(base - 10_000).toISOString(), base), '00:00');
  });
});
