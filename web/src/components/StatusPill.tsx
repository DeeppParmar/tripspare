'use client';

import React from 'react';
import { formatStatusLabel } from '@/lib/format';

export function StatusPill({ status }: { status: string }) {
  const s = status.toUpperCase();
  let cls = 'border-[#1f1b16]/[0.12] bg-[#efe9df] text-[#5e554a]';
  if (['CONFIRMED', 'SUCCEEDED', 'ACTIVE', 'CHECKED_IN', 'COMPLETED'].includes(s)) {
    cls = 'border-[#15803d]/20 bg-[#15803d]/10 text-[#15803d]';
  } else if (['PENDING_PAYMENT', 'REQUIRES_PAYMENT', 'PROCESSING', 'PENDING'].includes(s)) {
    cls = 'border-[#b45309]/25 bg-[#b45309]/10 text-[#92400e]';
  } else if (['PAYMENT_FAILED', 'FAILED', 'CANCELLED', 'EXPIRED'].includes(s)) {
    cls = 'border-[#b91c1c]/20 bg-[#b91c1c]/10 text-[#b91c1c]';
  }

  return (
    <span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[12px] font-medium ${cls}`}>
      {formatStatusLabel(s)}
    </span>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  destructive,
  busy,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  destructive?: boolean;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1f1b16]/40 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-[#1f1b16]/[0.1] bg-[#fdfbf7] p-6 shadow-lg">
        <h3 className="text-[18px] font-medium text-[#1f1b16]">{title}</h3>
        <p className="mt-2 text-[14px] leading-relaxed text-[#5e554a]">{description}</p>
        <div className="mt-6 flex items-center justify-end gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="h-9 rounded-lg border border-[#1f1b16]/[0.12] bg-[#efe9df] px-4 text-[13px] font-medium text-[#1f1b16] hover:bg-[#e5ddd0]"
          >
            Keep as is
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className={`h-9 rounded-lg px-4 text-[13px] font-medium text-white ${
              destructive ? 'bg-[#b91c1c] hover:bg-[#991b1b]' : 'bg-[#0f5c6e] hover:bg-[#0c4a59]'
            } disabled:opacity-60`}
          >
            {busy ? 'Working...' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
