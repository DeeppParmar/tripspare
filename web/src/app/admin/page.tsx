'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, ShieldCheck, Users } from 'lucide-react';
import Link from 'next/link';
import React, { useState } from 'react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuth, type UserRole } from '@/lib/auth';
import { formatMoney } from '@/lib/format';

interface DestinationMetric {
  destination: string;
  country: string;
  property_count: number;
  total_room_nights: number;
  available_room_nights: number;
  occupancy_pct: number;
  adr_cents: number;
  confirmed_revenue_cents: number;
  demand_index: number;
}

interface AdminOverview {
  analyticsEngine: string;
  kpis: {
    totalProperties: number;
    confirmedBookings: number;
    activeHolds: number;
    grossRevenueCents: number;
    refundsTotalCents: number;
    inventoryInvariantViolations: number;
  };
  destinations: DestinationMetric[];
}

interface AdminUser {
  id: string;
  email: string;
  full_name: string;
  role: UserRole;
  is_active: boolean;
}

interface StaffAssignment {
  property_id: string;
  user_id: string;
  staff_role: string;
  property_name: string;
  destination: string;
  full_name: string;
  email: string;
}

interface AuditLog {
  id: string;
  actor_role: string | null;
  action: string;
  entity_type: string;
  entity_id: string;
  created_at: string;
}

export default function AdminGovernancePage() {
  const { user, loading } = useAuth();
  const qc = useQueryClient();

  const [assignPropertyId, setAssignPropertyId] = useState('');
  const [assignUserId, setAssignUserId] = useState('');
  const [assignRole, setAssignRole] = useState<'manager' | 'owner'>('manager');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const isAdmin = user?.role === 'platform_admin';

  const { data: overview } = useQuery({
    queryKey: ['admin-overview', user?.id],
    queryFn: () => apiFetch<AdminOverview>('/admin/overview'),
    enabled: Boolean(isAdmin),
  });

  const { data: usersData } = useQuery({
    queryKey: ['admin-users', user?.id],
    queryFn: () => apiFetch<{ users: AdminUser[] }>('/admin/users'),
    enabled: Boolean(isAdmin),
  });

  const { data: staffData } = useQuery({
    queryKey: ['admin-staff', user?.id],
    queryFn: () =>
      apiFetch<{
        assignments: StaffAssignment[];
        properties: Array<{ id: string; name: string; destination: string }>;
      }>('/admin/staff-assignments'),
    enabled: Boolean(isAdmin),
  });

  const { data: auditData } = useQuery({
    queryKey: ['admin-audit', user?.id],
    queryFn: () => apiFetch<{ logs: AuditLog[] }>('/admin/audit-logs'),
    enabled: Boolean(isAdmin),
  });

  if (loading) return <div className="p-8 text-[14px] text-[#5e554a]">Loading governance console...</div>;

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-8 text-center">
        <h1 className="text-[22px] font-medium text-[#1f1b16]">Platform administrator access required</h1>
        <p className="mt-2 text-[14px] text-[#5e554a]">
          Sign in with a Platform Administrator account (such as Daniel Vance) to view destination analytics and RBAC assignments.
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

  const refreshAll = async () => {
    await qc.invalidateQueries({ queryKey: ['admin-overview'] });
    await qc.invalidateQueries({ queryKey: ['admin-users'] });
    await qc.invalidateQueries({ queryKey: ['admin-staff'] });
    await qc.invalidateQueries({ queryKey: ['admin-audit'] });
  };

  const handleSweep = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<{ sweptExpiredHolds: number }>('/admin/sweep-holds', { method: 'POST' });
      setNotice({ kind: 'ok', text: `Hold sweep complete: ${res.sweptExpiredHolds} expired hold(s) released.` });
      await refreshAll();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Sweep failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleAssignStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assignPropertyId || !assignUserId) return;
    setBusy(true);
    try {
      await apiFetch('/admin/staff-assignments', {
        method: 'POST',
        body: JSON.stringify({ propertyId: assignPropertyId, userId: assignUserId, staffRole: assignRole }),
      });
      setNotice({ kind: 'ok', text: 'Updated property staff assignment.' });
      await refreshAll();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Assignment failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleRoleChange = async (userId: string, role: UserRole) => {
    setBusy(true);
    try {
      await apiFetch(`/admin/users/${userId}/role`, {
        method: 'PATCH',
        body: JSON.stringify({ role }),
      });
      setNotice({ kind: 'ok', text: 'Updated user role.' });
      await refreshAll();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Role update failed' });
    } finally {
      setBusy(false);
    }
  };

  const kpis = overview?.kpis;
  const destinations = overview?.destinations ?? [];
  const users = usersData?.users ?? [];
  const managers = users.filter((u) => u.role === 'property_manager');

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-medium tracking-tight text-[#1f1b16]">Platform governance</h1>
          <p className="mt-1 text-[14px] text-[#5e554a]">
            Destination demand analytics, role governance, property staff scoping, and database invariant monitoring.
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleSweep()}
          className="h-9 rounded-lg bg-[#0f5c6e] px-4 text-[13px] font-medium text-white hover:bg-[#0c4a59]"
        >
          Run expired hold sweep
        </button>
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

      {kpis && (
        <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5">
            <div className="text-[12px] text-[#7b7266]">Active properties</div>
            <div className="mt-2 font-mono text-[30px] font-medium leading-none text-[#1f1b16] tabular-nums">
              {kpis.totalProperties}
            </div>
            <div className="mt-2 text-[12px] text-[#5e554a]">Across {destinations.length} destinations</div>
          </div>
          <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5">
            <div className="text-[12px] text-[#7b7266]">Confirmed bookings</div>
            <div className="mt-2 font-mono text-[30px] font-medium leading-none text-[#1f1b16] tabular-nums">
              {kpis.confirmedBookings}
            </div>
            <div className="mt-2 text-[12px] text-[#5e554a]">{kpis.activeHolds} active hold(s)</div>
          </div>
          <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5">
            <div className="text-[12px] text-[#7b7266]">Net captured revenue</div>
            <div className="mt-2 font-mono text-[30px] font-medium leading-none text-[#1f1b16] tabular-nums">
              {formatMoney(kpis.grossRevenueCents - kpis.refundsTotalCents)}
            </div>
            <div className="mt-2 text-[12px] text-[#5e554a]">
              {formatMoney(kpis.refundsTotalCents)} refunded
            </div>
          </div>
          <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5">
            <div className="text-[12px] text-[#7b7266]">Inventory invariant violations</div>
            <div
              className={`mt-2 font-mono text-[30px] font-medium leading-none tabular-nums ${
                kpis.inventoryInvariantViolations === 0 ? 'text-[#15803d]' : 'text-[#b91c1c]'
              }`}
            >
              {kpis.inventoryInvariantViolations}
            </div>
            <div className="mt-2 text-[12px] text-[#5e554a]">reserved + held &le; total_units</div>
          </div>
        </section>
      )}

      <section className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 lg:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2 text-[16px] font-medium text-[#1f1b16]">
              <BarChart3 className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
              <span>Destination demand index</span>
            </div>
            <span className="font-mono text-[11px] text-[#7b7266]">
              Engine: {overview?.analyticsEngine ?? 'loading'}
            </span>
          </div>
          <div className="h-72 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={destinations} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="rgba(31,27,22,0.08)" vertical={false} />
                <XAxis dataKey="destination" tick={{ fill: '#5e554a', fontSize: 12 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: '#7b7266', fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#fdfbf7',
                    border: '1px solid rgba(31,27,22,0.12)',
                    borderRadius: '10px',
                    fontSize: '12px',
                  }}
                />
                <Bar dataKey="demand_index" name="Demand index" fill="#0f5c6e" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 lg:col-span-5">
          <h2 className="text-[16px] font-medium text-[#1f1b16]">Destination summary</h2>
          <div className="mt-4 space-y-3">
            {destinations.map((d) => (
              <div key={d.destination} className="rounded-xl bg-[#f7f4ee] p-3.5 text-[13px]">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-[#1f1b16]">
                    {d.destination}, {d.country}
                  </span>
                  <span className="font-mono text-[#0f5c6e] tabular-nums">ADR {formatMoney(d.adr_cents)}</span>
                </div>
                <div className="mt-1 flex justify-between text-[12px] text-[#5e554a] font-mono tabular-nums">
                  <span>{d.property_count} properties</span>
                  <span>{d.occupancy_pct}% occupancy</span>
                  <span>{d.available_room_nights} open nights</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 lg:col-span-6 space-y-4">
          <h2 className="flex items-center gap-2 text-[16px] font-medium text-[#1f1b16]">
            <ShieldCheck className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
            <span>Property manager scope assignments</span>
          </h2>

          <form onSubmit={(e) => void handleAssignStaff(e)} className="grid gap-2 sm:grid-cols-4">
            <select
              required
              value={assignPropertyId}
              onChange={(e) => setAssignPropertyId(e.target.value)}
              className="h-9 rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 text-[12px] sm:col-span-2"
            >
              <option value="">Select property...</option>
              {(staffData?.properties ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              required
              value={assignUserId}
              onChange={(e) => setAssignUserId(e.target.value)}
              className="h-9 rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 text-[12px]"
            >
              <option value="">Manager...</option>
              {managers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.full_name}
                </option>
              ))}
            </select>
            <button
              type="submit"
              disabled={busy}
              className="h-9 rounded-lg bg-[#0f5c6e] px-3 text-[12px] font-medium text-white"
            >
              Assign
            </button>
          </form>

          <div className="divide-y divide-[#1f1b16]/[0.06] text-[13px]">
            {(staffData?.assignments ?? []).map((a) => (
              <div key={`${a.property_id}-${a.user_id}`} className="flex items-center justify-between py-2.5">
                <div>
                  <div className="font-medium text-[#1f1b16]">{a.property_name}</div>
                  <div className="text-[12px] text-[#5e554a]">
                    {a.full_name} ({a.email}) · {a.staff_role}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    await apiFetch(
                      `/admin/staff-assignments?propertyId=${encodeURIComponent(
                        a.property_id
                      )}&userId=${encodeURIComponent(a.user_id)}`,
                      { method: 'DELETE' }
                    );
                    await refreshAll();
                  }}
                  className="text-[12px] text-[#b91c1c] hover:underline"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 lg:col-span-6 space-y-4">
          <h2 className="flex items-center gap-2 text-[16px] font-medium text-[#1f1b16]">
            <Users className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
            <span>User role hierarchy</span>
          </h2>
          <div className="divide-y divide-[#1f1b16]/[0.06] text-[13px]">
            {users.map((u) => (
              <div key={u.id} className="flex items-center justify-between gap-3 py-2.5">
                <div>
                  <div className="font-medium text-[#1f1b16]">{u.full_name}</div>
                  <div className="font-mono text-[11px] text-[#7b7266]">{u.email}</div>
                </div>
                <select
                  value={u.role}
                  disabled={busy || u.id === user.id}
                  onChange={(e) => void handleRoleChange(u.id, e.target.value as UserRole)}
                  className="h-8 rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 text-[12px]"
                >
                  <option value="traveler">Traveler</option>
                  <option value="property_manager">Property manager</option>
                  <option value="support_agent">Support agent</option>
                  <option value="platform_admin">Platform admin</option>
                </select>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6">
        <h2 className="text-[16px] font-medium text-[#1f1b16]">Recent security &amp; operational audit log</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="border-b border-[#1f1b16]/[0.08] text-[#7b7266]">
              <tr>
                <th className="py-2 pr-4 font-medium">Action</th>
                <th className="py-2 pr-4 font-medium">Actor role</th>
                <th className="py-2 pr-4 font-medium">Entity</th>
                <th className="py-2 font-medium">Timestamp</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1f1b16]/[0.06] font-mono">
              {(auditData?.logs ?? []).slice(0, 12).map((l) => (
                <tr key={l.id}>
                  <td className="py-2 pr-4 text-[#1f1b16]">{l.action}</td>
                  <td className="py-2 pr-4 text-[#5e554a]">{l.actor_role ?? 'system'}</td>
                  <td className="py-2 pr-4 text-[#5e554a]">
                    {l.entity_type}:{l.entity_id}
                  </td>
                  <td className="py-2 text-[#7b7266]">{String(l.created_at).slice(0, 19).replace('T', ' ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
