'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Headphones, Mail, RotateCcw, XCircle } from 'lucide-react';
import Link from 'next/link';
import React, { useState } from 'react';
import { StatusPill } from '@/components/StatusPill';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/format';

interface SupportCaseBooking {
  id: string;
  confirmation_code: string;
  status: string;
  check_in: string;
  check_out: string;
  total_cents: number;
  currency: string;
  property_name: string;
  destination: string;
  guest_name: string;
  guest_email: string;
  payment_status: string;
  failure_reason?: string | null;
  refund_amount_cents?: number | null;
  refund_status?: string | null;
}

interface ActiveHoldItem {
  id: string;
  property_name: string;
  room_name: string;
  traveler_email: string;
  check_in: string;
  check_out: string;
  expires_at: string;
}

interface EmailOutboxItem {
  id: string;
  recipient_email: string;
  event_type: string;
  title: string;
  message: string;
  delivery_status: string;
}

export default function SupportDeskPage() {
  const { user, loading } = useAuth();
  const qc = useQueryClient();

  const [statusFilter, setStatusFilter] = useState('ALL');
  const [selectedResId, setSelectedResId] = useState('');
  const [refundDollars, setRefundDollars] = useState('50');
  const [refundReason, setRefundReason] = useState('Goodwill service adjustment');
  const [overrideFullRefund, setOverrideFullRefund] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const allowed = user && (user.role === 'support_agent' || user.role === 'platform_admin');

  const { data, isLoading } = useQuery({
    queryKey: ['support-cases', user?.id],
    queryFn: () =>
      apiFetch<{
        bookings: SupportCaseBooking[];
        activeHolds: ActiveHoldItem[];
        emailOutbox: EmailOutboxItem[];
      }>('/support/cases'),
    enabled: Boolean(allowed),
  });

  if (loading) return <div className="p-8 text-[14px] text-[#5e554a]">Loading support desk...</div>;

  if (!allowed) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-8 text-center">
        <h1 className="text-[22px] font-medium text-[#1f1b16]">Support agent access required</h1>
        <p className="mt-2 text-[14px] text-[#5e554a]">
          Sign in with a Support Agent account (such as Priya Nair) to handle cancellations, refunds, and stuck holds.
        </p>
        <Link
          href="/login"
          className="mt-5 inline-flex h-10 items-center rounded-lg bg-[#0f5c6e] px-5 text-[14px] font-medium text-white"
        >
          Switch account
        </Link>
      </div>
    );
  }

  const refreshCases = async () => {
    await qc.invalidateQueries({ queryKey: ['support-cases'] });
  };

  const handleReleaseHold = async (holdId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/support/holds/${holdId}/release`, { method: 'POST' });
      setNotice({ kind: 'ok', text: `Released active hold ${holdId} back to property inventory.` });
      await refreshCases();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Hold release failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleSupportCancel = async (reservationId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{
        confirmationCode: string;
        policyQuote: { refund_amount_cents: number };
      }>(`/reservations/${reservationId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          reason: refundReason || 'Support-assisted cancellation',
          supportOverrideFullRefund: overrideFullRefund,
        }),
      });
      setNotice({
        kind: 'ok',
        text: `Support cancelled ${res.confirmationCode}. Refund processed: ${formatMoney(
          res.policyQuote.refund_amount_cents
        )}.`,
      });
      await refreshCases();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Cancellation failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleIssueRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedResId) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ amountCents: number }>('/support/refunds', {
        method: 'POST',
        body: JSON.stringify({
          reservationId: selectedResId,
          amountCents: Math.round(Number(refundDollars) * 100),
          reason: refundReason,
        }),
      });
      setNotice({ kind: 'ok', text: `Issued refund of ${formatMoney(res.amountCents)}.` });
      await refreshCases();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Refund failed' });
    } finally {
      setBusy(false);
    }
  };

  const bookings = (data?.bookings ?? []).filter((b) => statusFilter === 'ALL' || b.status === statusFilter);
  const activeHolds = data?.activeHolds ?? [];
  const outbox = data?.emailOutbox ?? [];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-medium tracking-tight text-[#1f1b16]">Booking support desk</h1>
          <p className="mt-1 text-[14px] text-[#5e554a]">
            Resolve failed payments, issue verified refunds, release stuck holds, and monitor traveler email alerts.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-1">
          {['ALL', 'PAYMENT_FAILED', 'PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED'].map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`rounded-lg px-3 py-1.5 text-[12px] font-medium transition-colors ${
                statusFilter === st ? 'bg-[#0f5c6e] text-white' : 'text-[#5e554a] hover:bg-[#efe9df]'
              }`}
            >
              {st === 'ALL' ? 'All cases' : st.replace('_', ' ')}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div
          className={`rounded-xl border px-4 py-3 text-[13px] ${
            notice.kind === 'ok'
              ? 'border-[#15803d]/25 bg-[#15803d]/10 text-[#15803d]'
              : 'border-[#b91c1c]/25 bg-[#b91c1c]/10 text-[#b91c1c]'
          }`}
        >
          {notice.text}
        </div>
      )}

      <div className="grid gap-8 lg:grid-cols-12">
        <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 lg:col-span-8">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-[17px] font-medium text-[#1f1b16]">
              <Headphones className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
              <span>Reservation cases</span>
            </h2>
            <label className="inline-flex items-center gap-2 text-[12px] text-[#5e554a]">
              <input
                type="checkbox"
                checked={overrideFullRefund}
                onChange={(e) => setOverrideFullRefund(e.target.checked)}
              />
              <span>Allow full refund policy override on cancel</span>
            </label>
          </div>

          {isLoading ? (
            <p className="mt-4 text-[13px] text-[#5e554a]">Loading cases...</p>
          ) : (
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[#1f1b16]/[0.08] text-[#7b7266]">
                  <tr>
                    <th className="py-2 pr-3 font-medium">Reference</th>
                    <th className="py-2 pr-3 font-medium">Traveler &amp; Stay</th>
                    <th className="py-2 pr-3 font-medium">Total</th>
                    <th className="py-2 pr-3 font-medium">Status</th>
                    <th className="py-2 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1f1b16]/[0.06]">
                  {bookings.map((b) => (
                    <tr key={b.id}>
                      <td className="py-3 pr-3 align-top">
                        <div className="font-mono font-medium text-[#0f5c6e]">{b.confirmation_code}</div>
                        <div className="font-mono text-[11px] text-[#7b7266]">{b.check_in}</div>
                      </td>
                      <td className="py-3 pr-3 align-top">
                        <div className="font-medium text-[#1f1b16]">{b.guest_name}</div>
                        <div className="text-[12px] text-[#5e554a]">{b.property_name}</div>
                        {b.failure_reason && (
                          <div className="mt-1 text-[11px] text-[#b91c1c]">{b.failure_reason}</div>
                        )}
                      </td>
                      <td className="py-3 pr-3 align-top font-mono tabular-nums">
                        <div>{formatMoney(b.total_cents, b.currency)}</div>
                        {b.refund_amount_cents ? (
                          <div className="text-[11px] text-[#15803d]">
                            Refunded {formatMoney(b.refund_amount_cents, b.currency)}
                          </div>
                        ) : null}
                      </td>
                      <td className="py-3 pr-3 align-top">
                        <StatusPill status={b.status} />
                      </td>
                      <td className="py-3 align-top text-right space-x-1.5">
                        {b.payment_status === 'SUCCEEDED' && (
                          <button
                            type="button"
                            onClick={() => setSelectedResId(b.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#1f1b16]/[0.12] bg-[#f7f4ee] px-2.5 text-[11px] font-medium text-[#1f1b16]"
                          >
                            <RotateCcw className="h-3 w-3" strokeWidth={1.5} />
                            Refund
                          </button>
                        )}
                        {['CONFIRMED', 'PENDING_PAYMENT'].includes(b.status) && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleSupportCancel(b.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-[#b91c1c]/25 px-2.5 text-[11px] font-medium text-[#b91c1c] hover:bg-[#b91c1c]/10"
                          >
                            <XCircle className="h-3 w-3" strokeWidth={1.5} />
                            Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <aside className="space-y-6 lg:col-span-4">
          <form
            onSubmit={(e) => void handleIssueRefund(e)}
            className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5 space-y-3"
          >
            <h2 className="text-[16px] font-medium text-[#1f1b16]">Issue refund</h2>
            <div>
              <label className="block text-[12px] text-[#5e554a]">Paid reservation</label>
              <select
                required
                value={selectedResId}
                onChange={(e) => setSelectedResId(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 text-[13px]"
              >
                <option value="">Select booking...</option>
                {(data?.bookings ?? [])
                  .filter((b) => b.payment_status === 'SUCCEEDED')
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.confirmation_code} — {b.guest_name} ({formatMoney(b.total_cents)})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label className="block text-[12px] text-[#5e554a]">Refund amount ($)</label>
              <input
                type="number"
                min={1}
                step="0.01"
                required
                value={refundDollars}
                onChange={(e) => setRefundDollars(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 font-mono text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] text-[#5e554a]">Support reason</label>
              <input
                type="text"
                required
                value={refundReason}
                onChange={(e) => setRefundReason(e.target.value)}
                className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[13px]"
              />
            </div>
            <button
              type="submit"
              disabled={busy || !selectedResId}
              className="h-9 w-full rounded-lg bg-[#0f5c6e] text-[13px] font-medium text-white hover:bg-[#0c4a59] disabled:opacity-50"
            >
              Process refund
            </button>
          </form>

          <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5 space-y-3">
            <h2 className="flex items-center gap-2 text-[15px] font-medium text-[#1f1b16]">
              <Clock className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
              <span>Active holds ({activeHolds.length})</span>
            </h2>
            {activeHolds.length === 0 ? (
              <p className="text-[12px] text-[#7b7266]">No active holds currently locking inventory.</p>
            ) : (
              activeHolds.map((h) => (
                <div key={h.id} className="rounded-xl bg-[#f7f4ee] p-3 text-[12px]">
                  <div className="font-medium text-[#1f1b16]">{h.property_name}</div>
                  <div className="text-[#5e554a]">
                    {h.room_name} · {h.traveler_email}
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <span className="font-mono text-[#7b7266]">
                      {h.check_in} → {h.check_out}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReleaseHold(h.id)}
                      className="rounded-md border border-[#1f1b16]/[0.14] bg-[#fdfbf7] px-2.5 py-1 text-[11px] font-medium"
                    >
                      Release
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5 space-y-2.5">
            <h2 className="flex items-center gap-2 text-[15px] font-medium text-[#1f1b16]">
              <Mail className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
              <span>Email outbox log</span>
            </h2>
            {outbox.slice(0, 5).map((m) => (
              <div key={m.id} className="rounded-xl bg-[#f7f4ee] p-3 text-[12px]">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#1f1b16]">{m.title}</span>
                  <StatusPill status={m.delivery_status} />
                </div>
                <div className="mt-0.5 text-[#7b7266]">{m.recipient_email}</div>
              </div>
            ))}
          </div>
        </aside>
      </div>
    </div>
  );
}
