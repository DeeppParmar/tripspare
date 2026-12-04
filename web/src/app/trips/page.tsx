'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, Calendar, Check, Clock, FileText, XCircle } from 'lucide-react';
import Link from 'next/link';
import React, { useEffect, useState } from 'react';
import { ItineraryPass, type ItineraryData } from '@/components/ItineraryPass';
import { ConfirmDialog, StatusPill } from '@/components/StatusPill';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatCountdown, formatMoney, formatPolicyLabel } from '@/lib/format';

interface ReservationRow {
  id: string;
  confirmation_code: string;
  property_name: string;
  destination: string;
  country: string;
  room_name: string;
  check_in: string;
  check_out: string;
  nights: number;
  total_cents: number;
  currency: string;
  status: string;
  payment_status: string;
  cancellation_policy: string;
  refund_amount_cents: number;
  refund_status?: string;
}

interface HoldRow {
  id: string;
  property_id: string;
  property_name: string;
  room_name: string;
  check_in: string;
  check_out: string;
  quoted_total_cents: number;
  status: string;
  expires_at: string;
}

interface NotificationRow {
  id: string;
  title: string;
  message: string;
  channel: string;
  is_read: boolean;
  created_at: string;
}

export default function MyTripsPage() {
  const { user, loading } = useAuth();
  const qc = useQueryClient();
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeItinerary, setActiveItinerary] = useState<ItineraryData | null>(null);
  const [cancelTarget, setCancelTarget] = useState<ReservationRow | null>(null);
  const [cancelReason, setCancelReason] = useState('Travel plans changed');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const { data: resData, isLoading: loadingRes } = useQuery({
    queryKey: ['my-reservations', user?.id],
    queryFn: () => apiFetch<{ items: ReservationRow[] }>('/reservations'),
    enabled: Boolean(user),
  });

  const { data: holdsData } = useQuery({
    queryKey: ['my-holds', user?.id],
    queryFn: () => apiFetch<{ holds: HoldRow[] }>('/holds/mine'),
    enabled: user?.role === 'traveler',
  });

  const { data: notifData } = useQuery({
    queryKey: ['my-notifications', user?.id],
    queryFn: () => apiFetch<{ items: NotificationRow[] }>('/notifications/mine'),
    enabled: Boolean(user),
  });

  if (loading) {
    return <div className="p-8 text-[14px] text-[#5e554a]">Loading your trips...</div>;
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-8 text-center">
        <h1 className="text-[22px] font-medium text-[#1f1b16]">Sign in to view your trips</h1>
        <p className="mt-2 text-[14px] text-[#5e554a]">
          View active holds, download booking vouchers, or cancel eligible stays.
        </p>
        <div className="mt-5 flex justify-center gap-3">
          <Link
            href="/login"
            className="inline-flex h-10 items-center rounded-lg bg-[#0f5c6e] px-5 text-[14px] font-medium text-white"
          >
            Sign in
          </Link>
          <Link
            href="/lookup"
            className="inline-flex h-10 items-center rounded-lg border border-[#1f1b16]/[0.12] bg-[#f7f4ee] px-5 text-[14px] font-medium text-[#1f1b16]"
          >
            Lookup by code
          </Link>
        </div>
      </div>
    );
  }

  const openItinerary = async (id: string) => {
    try {
      const data = await apiFetch<ItineraryData>(`/reservations/${id}/itinerary`);
      setActiveItinerary(data);
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Unable to load itinerary');
    }
  };

  const handleReleaseHold = async (holdId: string) => {
    setBusy(true);
    try {
      await apiFetch(`/holds/${holdId}`, { method: 'DELETE' });
      setFeedback('Hold released and rooms returned to availability.');
      await qc.invalidateQueries({ queryKey: ['my-holds'] });
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to release hold');
    } finally {
      setBusy(false);
    }
  };

  const confirmCancel = async () => {
    if (!cancelTarget) return;
    setBusy(true);
    try {
      const result = await apiFetch<{
        confirmationCode: string;
        policyQuote: { refund_amount_cents: number; cancellation_fee_cents: number };
      }>(`/reservations/${cancelTarget.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: cancelReason }),
      });
      setFeedback(
        `Cancelled ${result.confirmationCode}. Refund: ${formatMoney(
          result.policyQuote.refund_amount_cents
        )} (fee ${formatMoney(result.policyQuote.cancellation_fee_cents)}).`
      );
      setCancelTarget(null);
      await qc.invalidateQueries({ queryKey: ['my-reservations'] });
      await qc.invalidateQueries({ queryKey: ['my-notifications'] });
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Cancellation failed');
    } finally {
      setBusy(false);
    }
  };

  const activeHolds = (holdsData?.holds ?? []).filter((h) => h.status === 'ACTIVE');
  const reservations = resData?.items ?? [];
  const notifications = notifData?.items ?? [];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-medium tracking-tight text-[#1f1b16]">My trips &amp; itineraries</h1>
          <p className="mt-1 text-[14px] text-[#5e554a]">
            Manage room holds, view confirmation vouchers, and review cancellation refunds.
          </p>
        </div>
        <Link
          href="/"
          className="inline-flex h-9 items-center rounded-lg bg-[#0f5c6e] px-4 text-[13px] font-medium text-white hover:bg-[#0c4a59]"
        >
          Search more stays
        </Link>
      </div>

      {feedback && (
        <div className="rounded-xl border border-[#0f5c6e]/20 bg-[#0f5c6e]/10 px-4 py-3 text-[13px] text-[#0f5c6e]">
          {feedback}
        </div>
      )}

      {activeHolds.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-[16px] font-medium text-[#1f1b16]">Active room holds</h2>
          <div className="grid gap-3 md:grid-cols-2">
            {activeHolds.map((h) => (
              <div
                key={h.id}
                className="flex items-center justify-between rounded-2xl border border-[#15803d]/25 bg-[#fdfbf7] p-4"
              >
                <div>
                  <div className="text-[15px] font-medium text-[#1f1b16]">{h.property_name}</div>
                  <div className="text-[13px] text-[#5e554a]">
                    {h.room_name} · <span className="font-mono">{h.check_in}</span> to{' '}
                    <span className="font-mono">{h.check_out}</span>
                  </div>
                  <div className="mt-1 inline-flex items-center gap-1.5 font-mono text-[12px] text-[#15803d] tabular-nums">
                    <Clock className="h-3.5 w-3.5" strokeWidth={1.5} />
                    Expires in {formatCountdown(h.expires_at, nowMs)}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <span className="font-mono text-[15px] font-medium tabular-nums">
                    {formatMoney(h.quoted_total_cents)}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleReleaseHold(h.id)}
                    className="rounded-lg border border-[#1f1b16]/[0.12] bg-[#f7f4ee] px-3 py-1 text-[12px] text-[#5e554a] hover:bg-[#efe9df]"
                  >
                    Release hold
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {activeItinerary && (
        <section className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[16px] font-medium text-[#1f1b16]">Selected itinerary voucher</h2>
            <button
              type="button"
              onClick={() => setActiveItinerary(null)}
              className="text-[13px] text-[#5e554a] hover:text-[#1f1b16]"
            >
              Close voucher
            </button>
          </div>
          <ItineraryPass data={activeItinerary} />
        </section>
      )}

      <div className="grid gap-8 lg:grid-cols-12">
        <section className="space-y-3 lg:col-span-8">
          <h2 className="text-[18px] font-medium text-[#1f1b16]">Reservations</h2>
          {loadingRes ? (
            <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 text-[14px] text-[#5e554a]">
              Loading reservations...
            </div>
          ) : reservations.length === 0 ? (
            <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 text-[14px] text-[#5e554a]">
              No reservations yet. Search a destination to book your first stay.
            </div>
          ) : (
            reservations.map((r) => (
              <div
                key={r.id}
                className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono text-[14px] font-medium text-[#0f5c6e]">{r.confirmation_code}</span>
                      <StatusPill status={r.status} />
                    </div>
                    <h3 className="mt-1.5 text-[18px] font-medium text-[#1f1b16]">{r.property_name}</h3>
                    <p className="text-[13px] text-[#5e554a]">
                      {r.room_name} · {r.destination}, {r.country}
                    </p>
                    <div className="mt-2 flex items-center gap-2 font-mono text-[12px] text-[#7b7266] tabular-nums">
                      <Calendar className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>
                        {r.check_in} → {r.check_out} ({r.nights} nights)
                      </span>
                    </div>
                  </div>

                  <div className="text-right">
                    <div className="font-mono text-[20px] font-medium text-[#1f1b16] tabular-nums">
                      {formatMoney(r.total_cents, r.currency)}
                    </div>
                    <div className="mt-1 text-[12px] text-[#7b7266]">
                      Payment: {r.payment_status || 'PENDING'}
                    </div>
                    {r.refund_amount_cents > 0 && (
                      <div className="mt-1 text-[12px] font-medium text-[#15803d]">
                        Refunded {formatMoney(r.refund_amount_cents, r.currency)}
                      </div>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#1f1b16]/[0.08] pt-4">
                  <span className="text-[12px] text-[#7b7266]">{formatPolicyLabel(r.cancellation_policy)}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void openItinerary(r.id)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#1f1b16]/[0.12] bg-[#f7f4ee] px-3 text-[12px] font-medium text-[#1f1b16] hover:bg-[#efe9df]"
                    >
                      <FileText className="h-3.5 w-3.5" strokeWidth={1.5} />
                      <span>Itinerary &amp; receipt</span>
                    </button>
                    {['CONFIRMED', 'PENDING_PAYMENT'].includes(r.status) && user.role === 'traveler' && (
                      <button
                        type="button"
                        onClick={() => setCancelTarget(r)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#b91c1c]/25 bg-[#fdfbf7] px-3 text-[12px] font-medium text-[#b91c1c] hover:bg-[#b91c1c]/10"
                      >
                        <XCircle className="h-3.5 w-3.5" strokeWidth={1.5} />
                        <span>Cancel booking</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))
          )}
        </section>

        <aside className="space-y-3 lg:col-span-4">
          <h2 className="flex items-center gap-2 text-[18px] font-medium text-[#1f1b16]">
            <Bell className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
            <span>Notifications</span>
          </h2>
          <div className="space-y-2 rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-4">
            {notifications.length === 0 ? (
              <p className="text-[13px] text-[#7b7266]">No notifications yet.</p>
            ) : (
              notifications.slice(0, 8).map((n) => (
                <div
                  key={n.id}
                  className="rounded-xl border border-[#1f1b16]/[0.07] bg-[#f7f4ee] p-3 text-[13px]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-[#1f1b16]">{n.title}</span>
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={async () => {
                          await apiFetch(`/notifications/${n.id}/read`, { method: 'POST' });
                          void qc.invalidateQueries({ queryKey: ['my-notifications'] });
                        }}
                        title="Mark read"
                        className="text-[#0f5c6e] hover:text-[#0c4a59]"
                      >
                        <Check className="h-4 w-4" strokeWidth={1.5} />
                      </button>
                    )}
                  </div>
                  <p className="mt-1 text-[12px] text-[#5e554a]">{n.message}</p>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        title={`Cancel ${cancelTarget?.confirmation_code}?`}
        description={
          cancelTarget
            ? `Policy: ${formatPolicyLabel(
                cancelTarget.cancellation_policy
              )}. Rooms will be released back to inventory immediately and any eligible refund will be processed. Reason: ${cancelReason}`
            : ''
        }
        confirmLabel="Confirm cancellation"
        destructive
        busy={busy}
        onCancel={() => setCancelTarget(null)}
        onConfirm={() => void confirmCancel()}
      />
    </div>
  );
}
