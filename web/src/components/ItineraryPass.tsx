'use client';

import { Check, Copy, Printer } from 'lucide-react';
import React, { useState } from 'react';
import { formatMoney, formatPolicyLabel } from '@/lib/format';
import { StatusPill } from './StatusPill';

export interface ItineraryData {
  confirmationCode: string;
  status: string;
  property: {
    id: string;
    name: string;
    destination: string;
    country: string;
    address: string;
    checkInTime: string;
    checkOutTime: string;
    timezone: string;
  };
  stay: {
    checkIn: string;
    checkOut: string;
    nights: number;
    units: number;
    guestsCount: number;
    roomName: string;
    bedConfig: string;
    ratePlanName: string;
    mealPlan: string;
  };
  guest: {
    fullName: string;
    email: string;
    phone?: string | null;
    specialRequests?: string | null;
  };
  billing: {
    currency: string;
    subtotalCents: number;
    discountCents: number;
    taxCents: number;
    totalCents: number;
    paymentStatus: string;
    cardLast4?: string | null;
    paidAt?: string | null;
    refundStatus?: string | null;
    refundAmountCents?: number | null;
    cancellationPolicy: string;
    cancellationFeeCents: number;
  };
}

export function ItineraryPass({ data }: { data: ItineraryData }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(data.confirmationCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="rounded-2xl border border-[#1f1b16]/[0.1] bg-[#fdfbf7] p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-dashed border-[#1f1b16]/15 pb-5">
        <div>
          <div className="text-[12px] text-[#7b7266]">Confirmation code</div>
          <div className="mt-1 flex items-center gap-2">
            <span className="font-mono text-[22px] font-medium tracking-tight text-[#1f1b16] tabular-nums">
              {data.confirmationCode}
            </span>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="no-print inline-flex h-7 items-center gap-1 rounded-md border border-[#1f1b16]/[0.1] bg-[#efe9df] px-2 text-[12px] text-[#5e554a] hover:text-[#1f1b16]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[#15803d]" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <StatusPill status={data.status} />
          <button
            type="button"
            onClick={() => window.print()}
            className="no-print inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#1f1b16]/[0.1] bg-[#fdfbf7] px-3 text-[13px] text-[#5e554a] hover:bg-[#efe9df]"
          >
            <Printer className="h-4 w-4" strokeWidth={1.5} />
            <span>Print voucher</span>
          </button>
        </div>
      </div>

      <div className="grid gap-6 py-5 md:grid-cols-2">
        <div>
          <h3 className="text-[18px] font-medium text-[#1f1b16]">{data.property.name}</h3>
          <p className="mt-1 text-[13px] text-[#5e554a]">
            {data.property.address} · {data.property.destination}, {data.property.country}
          </p>

          <div className="mt-4 grid grid-cols-2 gap-4 rounded-xl bg-[#efe9df]/60 p-4">
            <div>
              <div className="text-[12px] text-[#7b7266]">Check-in</div>
              <div className="mt-0.5 font-mono text-[14px] font-medium tabular-nums">{data.stay.checkIn}</div>
              <div className="text-[12px] text-[#5e554a]">From {data.property.checkInTime} ({data.property.timezone})</div>
            </div>
            <div>
              <div className="text-[12px] text-[#7b7266]">Check-out</div>
              <div className="mt-0.5 font-mono text-[14px] font-medium tabular-nums">{data.stay.checkOut}</div>
              <div className="text-[12px] text-[#5e554a]">Until {data.property.checkOutTime}</div>
            </div>
          </div>

          <div className="mt-4 space-y-1 text-[13px] text-[#5e554a]">
            <div>
              <span className="text-[#7b7266]">Room:</span> {data.stay.roomName} ({data.stay.bedConfig})
            </div>
            <div>
              <span className="text-[#7b7266]">Rate plan:</span> {data.stay.ratePlanName} · {data.stay.nights} nights ·{' '}
              {data.stay.units} room(s) · {data.stay.guestsCount} guest(s)
            </div>
            <div>
              <span className="text-[#7b7266]">Primary guest:</span> {data.guest.fullName} ({data.guest.email})
            </div>
            {data.guest.specialRequests && (
              <div>
                <span className="text-[#7b7266]">Requests:</span> {data.guest.specialRequests}
              </div>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-[#1f1b16]/[0.08] bg-[#f7f4ee] p-4">
          <div className="text-[13px] font-medium text-[#1f1b16]">Payment &amp; receipt summary</div>
          <dl className="mt-3 space-y-2 text-[13px]">
            <div className="flex justify-between">
              <dt className="text-[#5e554a]">Room subtotal</dt>
              <dd className="font-mono tabular-nums">{formatMoney(data.billing.subtotalCents, data.billing.currency)}</dd>
            </div>
            {data.billing.discountCents > 0 && (
              <div className="flex justify-between text-[#15803d]">
                <dt>Discounts applied</dt>
                <dd className="font-mono tabular-nums">-{formatMoney(data.billing.discountCents, data.billing.currency)}</dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt className="text-[#5e554a]">Taxes &amp; fees</dt>
              <dd className="font-mono tabular-nums">{formatMoney(data.billing.taxCents, data.billing.currency)}</dd>
            </div>
            <div className="flex justify-between border-t border-[#1f1b16]/[0.1] pt-2 text-[15px] font-medium text-[#1f1b16]">
              <dt>Total</dt>
              <dd className="font-mono tabular-nums">{formatMoney(data.billing.totalCents, data.billing.currency)}</dd>
            </div>
          </dl>

          <div className="mt-4 space-y-1.5 border-t border-[#1f1b16]/[0.08] pt-3 text-[12px] text-[#5e554a]">
            <div className="flex items-center justify-between">
              <span>Payment status</span>
              <StatusPill status={data.billing.paymentStatus || 'REQUIRES_PAYMENT'} />
            </div>
            {data.billing.cardLast4 && (
              <div className="flex justify-between">
                <span>Card</span>
                <span className="font-mono">•••• {data.billing.cardLast4}</span>
              </div>
            )}
            <div className="text-[#7b7266]">Policy: {formatPolicyLabel(data.billing.cancellationPolicy)}</div>
            {data.billing.refundAmountCents ? (
              <div className="mt-2 rounded-lg bg-[#15803d]/10 px-3 py-2 text-[#15803d]">
                Refunded {formatMoney(data.billing.refundAmountCents, data.billing.currency)} ({data.billing.refundStatus})
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
