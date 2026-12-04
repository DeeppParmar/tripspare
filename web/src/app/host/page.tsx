'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, Calendar, Plus, RefreshCw, Sliders } from 'lucide-react';
import Link from 'next/link';
import React, { useEffect, useState } from 'react';
import { StatusPill } from '@/components/StatusPill';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { addDaysIso, formatMoney } from '@/lib/format';

interface InventoryDay {
  stayDate: string;
  totalUnits: number;
  reservedUnits: number;
  heldUnits: number;
  availableUnits: number;
  pmsAllotment: number | null;
}

interface HostRatePlan {
  id: string;
  name: string;
  refundable: boolean;
  discount_bps: number;
  weekend_multiplier_bps: number;
  extra_guest_fee_cents: number;
}

interface HostRoom {
  id: string;
  name: string;
  bed_config: string;
  max_guests: number;
  base_rate_cents: number;
  total_units: number;
  ratePlans: HostRatePlan[];
  inventoryNext14Days: InventoryDay[];
}

interface HostProperty {
  id: string;
  name: string;
  destination: string;
  country: string;
  cancellation_policy: string;
  pms_external_id: string;
  rooms: HostRoom[];
}

interface HostReservation {
  id: string;
  confirmation_code: string;
  property_id: string;
  property_name: string;
  room_name: string;
  guest_name: string;
  check_in: string;
  check_out: string;
  total_cents: number;
  status: string;
}

export default function HostOperationsPage() {
  const { user, loading } = useAuth();
  const qc = useQueryClient();

  const [selectedPropertyId, setSelectedPropertyId] = useState('');
  const [invRoomId, setInvRoomId] = useState('');
  const [invStart, setInvStart] = useState(() => addDaysIso(1));
  const [invEnd, setInvEnd] = useState(() => addDaysIso(8));
  const [invTotalUnits, setInvTotalUnits] = useState(5);

  const [editPlanId, setEditPlanId] = useState('');
  const [planBaseDollars, setPlanBaseDollars] = useState('220');
  const [planDiscountPct, setPlanDiscountPct] = useState('0');
  const [planWeekendPct, setPlanWeekendPct] = useState('15');
  const [planRefundable, setPlanRefundable] = useState(true);

  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomBed, setNewRoomBed] = useState('1 King Bed');
  const [newRoomGuests, setNewRoomGuests] = useState(2);
  const [newRoomRateDollars, setNewRoomRateDollars] = useState('240');
  const [newRoomUnits, setNewRoomUnits] = useState(3);

  const [simulatePmsOutage, setSimulatePmsOutage] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const allowed = user && (user.role === 'property_manager' || user.role === 'platform_admin');

  const { data: hostData, isLoading } = useQuery({
    queryKey: ['host-properties', user?.id],
    queryFn: () => apiFetch<{ properties: HostProperty[] }>('/host/properties'),
    enabled: Boolean(allowed),
  });

  const { data: resData } = useQuery({
    queryKey: ['host-reservations', user?.id],
    queryFn: () => apiFetch<{ items: HostReservation[] }>('/reservations?limit=30'),
    enabled: Boolean(allowed),
  });

  const properties = hostData?.properties ?? [];
  const activeProp = properties.find((p) => p.id === selectedPropertyId) ?? properties[0];

  useEffect(() => {
    if (activeProp) {
      if (!selectedPropertyId) setSelectedPropertyId(activeProp.id);
      const firstRoom = activeProp.rooms[0];
      if (firstRoom && !activeProp.rooms.some((r) => r.id === invRoomId)) {
        setInvRoomId(firstRoom.id);
        setInvTotalUnits(firstRoom.total_units);
        const firstPlan = firstRoom.ratePlans[0];
        if (firstPlan) {
          setEditPlanId(firstPlan.id);
          setPlanBaseDollars(String(Math.round(firstRoom.base_rate_cents / 100)));
          setPlanDiscountPct(String(firstPlan.discount_bps / 100));
          setPlanWeekendPct(String((firstPlan.weekend_multiplier_bps - 10000) / 100));
          setPlanRefundable(firstPlan.refundable);
        }
      }
    }
  }, [activeProp, selectedPropertyId, invRoomId]);

  if (loading) return <div className="p-8 text-[14px] text-[#5e554a]">Loading property workspace...</div>;

  if (!allowed) {
    return (
      <div className="mx-auto max-w-lg rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-8 text-center">
        <h1 className="text-[22px] font-medium text-[#1f1b16]">Property manager access required</h1>
        <p className="mt-2 text-[14px] text-[#5e554a]">
          Sign in with a Property Manager account (such as Kenji Sato) to manage room inventory and rate plans.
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

  const refreshHost = async () => {
    await qc.invalidateQueries({ queryKey: ['host-properties'] });
    await qc.invalidateQueries({ queryKey: ['host-reservations'] });
  };

  const handleUpdateInventory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!invRoomId) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ datesUpdated: number; totalUnits: number }>('/host/inventory', {
        method: 'PATCH',
        body: JSON.stringify({
          roomTypeId: invRoomId,
          startDate: invStart,
          endDate: invEnd,
          totalUnits: Number(invTotalUnits),
        }),
      });
      setNotice({ kind: 'ok', text: `Updated ${res.datesUpdated} dates to ${res.totalUnits} total units.` });
      await refreshHost();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Inventory update failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateRatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editPlanId) return;
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/host/rate-plans/${editPlanId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          baseRateCents: Math.round(Number(planBaseDollars) * 100),
          discountBps: Math.round(Number(planDiscountPct) * 100),
          weekendMultiplierBps: Math.round((100 + Number(planWeekendPct)) * 100),
          refundable: planRefundable,
        }),
      });
      setNotice({ kind: 'ok', text: 'Saved room base rate and rate plan rules.' });
      await refreshHost();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Rate update failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleAddRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeProp) return;
    setBusy(true);
    setNotice(null);
    try {
      await apiFetch(`/host/properties/${activeProp.id}/rooms`, {
        method: 'POST',
        body: JSON.stringify({
          name: newRoomName,
          bedConfig: newRoomBed,
          maxGuests: Number(newRoomGuests),
          baseRateCents: Math.round(Number(newRoomRateDollars) * 100),
          totalUnits: Number(newRoomUnits),
        }),
      });
      setNewRoomName('');
      setNotice({ kind: 'ok', text: 'Added room type and seeded 120 days of inventory.' });
      await refreshHost();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not create room type' });
    } finally {
      setBusy(false);
    }
  };

  const handlePmsReconcile = async () => {
    if (!activeProp) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ datesChecked: number; driftsDetected: number; pmsExternalId: string }>(
        `/host/properties/${activeProp.id}/pms-reconcile`,
        {
          method: 'POST',
          body: JSON.stringify({ simulateOutage: simulatePmsOutage }),
        }
      );
      setNotice({
        kind: 'ok',
        text: `PMS ${res.pmsExternalId} synced: ${res.datesChecked} date slots checked, ${res.driftsDetected} drift(s) reconciled.`,
      });
      await refreshHost();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'PMS sync failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleCheckin = async (reservationId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ status: string }>(`/host/reservations/${reservationId}/checkin`, {
        method: 'POST',
      });
      setNotice({ kind: 'ok', text: `Reservation transitioned to ${res.status}.` });
      await refreshHost();
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof ApiError ? err.message : 'Check-in action failed' });
    } finally {
      setBusy(false);
    }
  };

  const scopedBookings = (resData?.items ?? []).filter((r) => !activeProp || r.property_id === activeProp.id);

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-[28px] font-medium tracking-tight text-[#1f1b16]">Property operations</h1>
          <p className="mt-1 text-[14px] text-[#5e554a]">
            Scoped strictly to properties assigned to {user.fullName}. Manage allotments, rate plans, check-ins, and PMS sync.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {properties.length > 0 && (
            <select
              value={activeProp?.id ?? ''}
              onChange={(e) => setSelectedPropertyId(e.target.value)}
              className="h-10 rounded-lg border border-[#1f1b16]/[0.14] bg-[#fdfbf7] px-3 text-[14px] font-medium text-[#1f1b16]"
            >
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.destination})
                </option>
              ))}
            </select>
          )}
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

      {isLoading || !activeProp ? (
        <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-8 text-[14px] text-[#5e554a]">
          Loading assigned properties...
        </div>
      ) : (
        <>
          <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6">
            <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1f1b16]/[0.08] pb-4">
              <div className="flex items-center gap-2.5">
                <Building2 className="h-5 w-5 text-[#0f5c6e]" strokeWidth={1.5} />
                <div>
                  <h2 className="text-[18px] font-medium text-[#1f1b16]">{activeProp.name}</h2>
                  <div className="text-[12px] text-[#7b7266]">
                    PMS ID: <span className="font-mono">{activeProp.pms_external_id}</span> · {activeProp.cancellation_policy}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 text-[12px] text-[#5e554a]">
                  <input
                    type="checkbox"
                    checked={simulatePmsOutage}
                    onChange={(e) => setSimulatePmsOutage(e.target.checked)}
                    className="rounded border-[#1f1b16]/20"
                  />
                  <span>Simulate PMS outage</span>
                </label>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handlePmsReconcile()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[13px] font-medium text-[#1f1b16] hover:bg-[#efe9df]"
                >
                  <RefreshCw className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
                  <span>Sync with PMS</span>
                </button>
              </div>
            </div>

            <div className="mt-5 space-y-6">
              {activeProp.rooms.map((room) => (
                <div key={room.id} className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-[15px] font-medium text-[#1f1b16]">{room.name}</h3>
                      <p className="text-[12px] text-[#7b7266]">
                        {room.bed_config} · Base rate{' '}
                        <span className="font-mono text-[#1f1b16]">{formatMoney(room.base_rate_cents)}</span> · Default{' '}
                        {room.total_units} units
                      </p>
                    </div>
                  </div>

                  <div className="overflow-x-auto rounded-xl border border-[#1f1b16]/[0.08]">
                    <table className="w-full text-left text-[12px]">
                      <thead className="bg-[#efe9df] text-[#5e554a]">
                        <tr>
                          <th className="px-3 py-2 font-medium">Date</th>
                          {room.inventoryNext14Days.slice(0, 10).map((d) => (
                            <th key={d.stayDate} className="px-2.5 py-2 font-mono font-normal tabular-nums">
                              {d.stayDate.slice(5)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1f1b16]/[0.06] bg-[#fdfbf7] font-mono tabular-nums">
                        <tr>
                          <td className="px-3 py-2 font-sans font-medium text-[#1f1b16]">Available</td>
                          {room.inventoryNext14Days.slice(0, 10).map((d) => (
                            <td
                              key={d.stayDate}
                              className={`px-2.5 py-2 font-medium ${
                                d.availableUnits === 0 ? 'text-[#b91c1c]' : 'text-[#15803d]'
                              }`}
                            >
                              {d.availableUnits}
                            </td>
                          ))}
                        </tr>
                        <tr>
                          <td className="px-3 py-2 font-sans text-[#5e554a]">Reserved / Held</td>
                          {room.inventoryNext14Days.slice(0, 10).map((d) => (
                            <td key={d.stayDate} className="px-2.5 py-2 text-[#5e554a]">
                              {d.reservedUnits}/{d.heldUnits}
                            </td>
                          ))}
                        </tr>
                        <tr>
                          <td className="px-3 py-2 font-sans text-[#7b7266]">Total allotment</td>
                          {room.inventoryNext14Days.slice(0, 10).map((d) => (
                            <td key={d.stayDate} className="px-2.5 py-2 text-[#7b7266]">
                              {d.totalUnits}
                            </td>
                          ))}
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </section>

          <div className="grid gap-6 lg:grid-cols-3">
            <form
              onSubmit={(e) => void handleUpdateInventory(e)}
              className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-[15px] font-medium text-[#1f1b16]">
                <Calendar className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
                <span>Update room allotment</span>
              </div>
              <div>
                <label className="block text-[12px] text-[#5e554a]">Room type</label>
                <select
                  value={invRoomId}
                  onChange={(e) => setInvRoomId(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 text-[13px]"
                >
                  {activeProp.rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[12px] text-[#5e554a]">From date</label>
                  <input
                    type="date"
                    value={invStart}
                    onChange={(e) => setInvStart(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[12px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#5e554a]">Until date</label>
                  <input
                    type="date"
                    value={invEnd}
                    onChange={(e) => setInvEnd(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[12px]"
                  />
                </div>
              </div>
              <div>
                <label className="block text-[12px] text-[#5e554a]">Total units per night</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={invTotalUnits}
                  onChange={(e) => setInvTotalUnits(Number(e.target.value))}
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 font-mono text-[13px]"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="h-9 w-full rounded-lg bg-[#0f5c6e] text-[13px] font-medium text-white hover:bg-[#0c4a59]"
              >
                Save allotment
              </button>
            </form>

            <form
              onSubmit={(e) => void handleUpdateRatePlan(e)}
              className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-[15px] font-medium text-[#1f1b16]">
                <Sliders className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
                <span>Adjust rate plan</span>
              </div>
              <div>
                <label className="block text-[12px] text-[#5e554a]">Rate plan</label>
                <select
                  value={editPlanId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setEditPlanId(nextId);
                    for (const rm of activeProp.rooms) {
                      const found = rm.ratePlans.find((p) => p.id === nextId);
                      if (found) {
                        setPlanBaseDollars(String(Math.round(rm.base_rate_cents / 100)));
                        setPlanDiscountPct(String(found.discount_bps / 100));
                        setPlanWeekendPct(String((found.weekend_multiplier_bps - 10000) / 100));
                        setPlanRefundable(found.refundable);
                        break;
                      }
                    }
                  }}
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 text-[13px]"
                >
                  {activeProp.rooms.flatMap((r) =>
                    r.ratePlans.map((pl) => (
                      <option key={pl.id} value={pl.id}>
                        {r.name} — {pl.name}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[12px] text-[#5e554a]">Base ($)</label>
                  <input
                    type="number"
                    min={20}
                    value={planBaseDollars}
                    onChange={(e) => setPlanBaseDollars(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#5e554a]">Disc (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={50}
                    value={planDiscountPct}
                    onChange={(e) => setPlanDiscountPct(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#5e554a]">Wknd (%)</label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={planWeekendPct}
                    onChange={(e) => setPlanWeekendPct(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[13px]"
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-[13px] text-[#5e554a]">
                <input
                  type="checkbox"
                  checked={planRefundable}
                  onChange={(e) => setPlanRefundable(e.target.checked)}
                />
                <span>Refundable under property policy</span>
              </label>
              <button
                type="submit"
                disabled={busy}
                className="h-9 w-full rounded-lg bg-[#0f5c6e] text-[13px] font-medium text-white hover:bg-[#0c4a59]"
              >
                Update rates
              </button>
            </form>

            <form
              onSubmit={(e) => void handleAddRoom(e)}
              className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5 space-y-3"
            >
              <div className="flex items-center gap-2 text-[15px] font-medium text-[#1f1b16]">
                <Plus className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
                <span>Add room category</span>
              </div>
              <div>
                <label className="block text-[12px] text-[#5e554a]">Room name</label>
                <input
                  type="text"
                  required
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  placeholder="Garden Veranda Suite"
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 text-[13px]"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[12px] text-[#5e554a]">Bed config</label>
                  <input
                    type="text"
                    required
                    value={newRoomBed}
                    onChange={(e) => setNewRoomBed(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#5e554a]">Max guests</label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={newRoomGuests}
                    onChange={(e) => setNewRoomGuests(Number(e.target.value))}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[13px]"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[12px] text-[#5e554a]">Nightly rate ($)</label>
                  <input
                    type="number"
                    min={30}
                    value={newRoomRateDollars}
                    onChange={(e) => setNewRoomRateDollars(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] text-[#5e554a]">Units</label>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={newRoomUnits}
                    onChange={(e) => setNewRoomUnits(Number(e.target.value))}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[13px]"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="h-9 w-full rounded-lg border border-[#0f5c6e] bg-[#fdfbf7] text-[13px] font-medium text-[#0f5c6e] hover:bg-[#0f5c6e]/10"
              >
                Create room type
              </button>
            </form>
          </div>

          <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6">
            <h2 className="text-[18px] font-medium text-[#1f1b16]">Arrivals &amp; property reservations</h2>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[13px]">
                <thead className="border-b border-[#1f1b16]/[0.08] text-[#7b7266]">
                  <tr>
                    <th className="py-2 pr-4 font-medium">Code</th>
                    <th className="py-2 pr-4 font-medium">Guest</th>
                    <th className="py-2 pr-4 font-medium">Room</th>
                    <th className="py-2 pr-4 font-medium">Dates</th>
                    <th className="py-2 pr-4 font-medium">Total</th>
                    <th className="py-2 pr-4 font-medium">Status</th>
                    <th className="py-2 font-medium text-right">Front desk</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1f1b16]/[0.06]">
                  {scopedBookings.map((b) => (
                    <tr key={b.id}>
                      <td className="py-3 pr-4 font-mono text-[#0f5c6e]">{b.confirmation_code}</td>
                      <td className="py-3 pr-4">{b.guest_name}</td>
                      <td className="py-3 pr-4 text-[#5e554a]">{b.room_name}</td>
                      <td className="py-3 pr-4 font-mono text-[12px] text-[#5e554a] tabular-nums">
                        {b.check_in} → {b.check_out}
                      </td>
                      <td className="py-3 pr-4 font-mono tabular-nums">{formatMoney(b.total_cents)}</td>
                      <td className="py-3 pr-4">
                        <StatusPill status={b.status} />
                      </td>
                      <td className="py-3 text-right">
                        {b.status === 'CONFIRMED' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCheckin(b.id)}
                            className="h-7 rounded-md bg-[#0f5c6e] px-2.5 text-[12px] font-medium text-white"
                          >
                            Check in
                          </button>
                        )}
                        {b.status === 'CHECKED_IN' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCheckin(b.id)}
                            className="h-7 rounded-md border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 text-[12px] font-medium text-[#1f1b16]"
                          >
                            Complete stay
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
