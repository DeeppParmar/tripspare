'use client';

import { Search } from 'lucide-react';
import React, { useState } from 'react';
import { StatusPill } from '@/components/StatusPill';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { formatMoney } from '@/lib/format';

interface LookupResult {
  id: string;
  confirmation_code: string;
  property_name: string;
  destination: string;
  room_name: string;
  check_in: string;
  check_out: string;
  nights: number;
  total_cents: number;
  currency: string;
  status: string;
  guest_name: string;
  guest_email: string;
  payment_status: string;
}

export default function LookupPage() {
  const { user } = useAuth();
  const [code, setCode] = useState('TRP-KY0842');
  const [email, setEmail] = useState('traveler@tripsphere.local');
  const [result, setResult] = useState<LookupResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isStaff = user?.role === 'support_agent' || user?.role === 'platform_admin';

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const qs = new URLSearchParams({ code: code.trim() });
      if (email.trim()) qs.set('email', email.trim());
      const data = await apiFetch<LookupResult>(`/reservations/lookup?${qs.toString()}`);
      setResult(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Booking lookup failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6">
        <h1 className="text-[24px] font-medium tracking-tight text-[#1f1b16]">Find a reservation</h1>
        <p className="mt-1 text-[14px] text-[#5e554a]">
          {isStaff
            ? 'Support & Admin lookup is audit-logged automatically.'
            : 'Enter your confirmation code and booking email to verify status safely.'}
        </p>

        <form onSubmit={(e) => void handleLookup(e)} className="mt-5 grid gap-3 sm:grid-cols-3">
          <div>
            <label className="block text-[12px] font-medium text-[#5e554a]">Confirmation code</label>
            <input
              type="text"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="TRP-KY0842"
              className="mt-1 h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 font-mono text-[13px] uppercase"
            />
          </div>
          <div>
            <label className="block text-[12px] font-medium text-[#5e554a]">
              Guest email {isStaff ? '(optional)' : ''}
            </label>
            <input
              type="email"
              required={!isStaff}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[13px]"
            />
          </div>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={busy}
              className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-[#0f5c6e] px-4 text-[13px] font-medium text-white hover:bg-[#0c4a59]"
            >
              <Search className="h-4 w-4" strokeWidth={1.5} />
              <span>{busy ? 'Checking...' : 'Look up'}</span>
            </button>
          </div>
        </form>

        {error && (
          <div className="mt-4 rounded-xl border border-[#b91c1c]/20 bg-[#b91c1c]/10 px-4 py-3 text-[13px] text-[#b91c1c]">
            {error}
          </div>
        )}
      </section>

      {result && (
        <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="flex items-center gap-2.5">
                <span className="font-mono text-[16px] font-medium text-[#0f5c6e]">{result.confirmation_code}</span>
                <StatusPill status={result.status} />
              </div>
              <h2 className="mt-1.5 text-[20px] font-medium text-[#1f1b16]">{result.property_name}</h2>
              <p className="text-[13px] text-[#5e554a]">
                {result.room_name} · {result.destination}
              </p>
              <p className="mt-2 font-mono text-[13px] text-[#7b7266] tabular-nums">
                {result.check_in} → {result.check_out} ({result.nights} nights)
              </p>
            </div>
            <div className="text-right">
              <div className="font-mono text-[22px] font-medium text-[#1f1b16] tabular-nums">
                {formatMoney(result.total_cents, result.currency)}
              </div>
              <div className="mt-1 text-[12px] text-[#5e554a]">Guest: {result.guest_name}</div>
              <div className="text-[12px] text-[#7b7266]">Payment: {result.payment_status}</div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
