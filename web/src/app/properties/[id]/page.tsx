'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, Clock, CreditCard, MapPin, Shield } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import React, { Suspense, useEffect, useState } from 'react';
import { ItineraryPass, type ItineraryData } from '@/components/ItineraryPass';
import { PropertyMap } from '@/components/PropertyMap';
import { ApiError, apiFetch } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { addDaysIso, formatCountdown, formatMoney, formatPolicyLabel } from '@/lib/format';

interface RatePlanQuote {
  id: string;
  name: string;
  mealPlan: string;
  refundable: boolean;
  quote: {
    nights: number;
    subtotal_cents: number;
    total_discount_cents: number;
    tax_cents: number;
    total_cents: number;
    effective_nightly_cents: number;
    nightly_breakdown: Array<{
      stay_date: string;
      is_weekend: boolean;
      season_label: string | null;
      night_total_cents: number;
    }>;
  };
}

interface RoomOption {
  id: string;
  name: string;
  bedConfig: string;
  maxGuests: number;
  baseRateCents: number;
  availableUnits: number;
  areaSqm: number;
  amenities: string[];
  ratePlans: RatePlanQuote[];
}

interface PropertyDetailResponse {
  property: {
    id: string;
    name: string;
    destination: string;
    country: string;
    address: string;
    latitude: number;
    longitude: number;
    starRating: number;
    reviewScore: number;
    reviewCount: number;
    description: string;
    amenities: string[];
    checkInTime: string;
    checkOutTime: string;
    cancellationPolicy: string;
    timezone: string;
  };
  stay: { checkIn: string; checkOut: string; nights: number; guests: number; units: number };
  rooms: RoomOption[];
}

function PropertyDetailContent() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const { user } = useAuth();

  const [checkIn, setCheckIn] = useState(searchParams.get('checkIn') || addDaysIso(7));
  const [checkOut, setCheckOut] = useState(searchParams.get('checkOut') || addDaysIso(10));
  const [guests, setGuests] = useState(Number(searchParams.get('guests') || 2));
  const [units, setUnits] = useState(1);
  const [promoCode, setPromoCode] = useState('');

  const [selectedRoomId, setSelectedRoomId] = useState<string>('');
  const [selectedPlanId, setSelectedPlanId] = useState<string>('');

  const [hold, setHold] = useState<{ id: string; expiresAt: string; quotedTotalCents: number } | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [guestName, setGuestName] = useState(user?.fullName || '');
  const [guestEmail, setGuestEmail] = useState(user?.email || '');
  const [specialRequests, setSpecialRequests] = useState('');

  const [pendingBooking, setPendingBooking] = useState<{
    reservationId: string;
    confirmationCode: string;
    totalCents: number;
  } | null>(null);
  const [cardNumber, setCardNumber] = useState('4242 4242 4242 4242');
  const [confirmedItinerary, setConfirmedItinerary] = useState<ItineraryData | null>(null);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  useEffect(() => {
    if (user) {
      if (!guestName) setGuestName(user.fullName);
      if (!guestEmail) setGuestEmail(user.email);
    }
  }, [user, guestName, guestEmail]);

  useEffect(() => {
    if (!hold) return;
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, [hold]);

  const qs = new URLSearchParams({
    checkIn,
    checkOut,
    guests: String(guests),
    units: String(units),
    ...(promoCode.trim() ? { promoCode: promoCode.trim() } : {}),
  });

  const { data, isLoading, error: loadError, refetch } = useQuery({
    queryKey: ['property-detail', params.id, qs.toString()],
    queryFn: () => apiFetch<PropertyDetailResponse>(`/properties/${params.id}?${qs.toString()}`),
  });

  const rooms = data?.rooms ?? [];
  const activeRoom = rooms.find((r) => r.id === selectedRoomId) ?? rooms[0];
  const activePlan =
    activeRoom?.ratePlans.find((pl) => pl.id === selectedPlanId) ?? activeRoom?.ratePlans[0];

  const handleCreateHold = async () => {
    if (!data || !activeRoom || !activePlan) return;
    setBusy(true);
    setMessage(null);
    try {
      const created = await apiFetch<{ id: string; expiresAt: string; quotedTotalCents: number }>('/holds', {
        method: 'POST',
        idempotencyKey: `hold-${activeRoom.id}-${checkIn}-${checkOut}-${Date.now()}`,
        body: JSON.stringify({
          propertyId: data.property.id,
          roomTypeId: activeRoom.id,
          ratePlanId: activePlan.id,
          checkIn,
          checkOut,
          units,
          guestsCount: guests,
          promoCode: promoCode.trim() || undefined,
        }),
      });
      setHold(created);
      setPendingBooking(null);
      setConfirmedItinerary(null);
      void refetch();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not hold room' });
    } finally {
      setBusy(false);
    }
  };

  const handleCreateReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!hold) return;
    setBusy(true);
    setMessage(null);
    try {
      const created = await apiFetch<{
        reservationId: string;
        confirmationCode: string;
        totalCents: number;
      }>('/reservations', {
        method: 'POST',
        idempotencyKey: `res-${hold.id}`,
        body: JSON.stringify({
          holdId: hold.id,
          guest: { fullName: guestName, email: guestEmail },
          specialRequests: specialRequests || undefined,
        }),
      });
      setPendingBooking(created);
      setHold(null);
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Could not create reservation' });
      setHold(null);
      void refetch();
    } finally {
      setBusy(false);
    }
  };

  const handleSandboxPay = async (forceFail = false) => {
    if (!pendingBooking) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiFetch<{ status: string; reservationId: string }>(
        `/reservations/${pendingBooking.reservationId}/pay`,
        {
          method: 'POST',
          idempotencyKey: `pay-${pendingBooking.reservationId}-${forceFail ? 'fail' : cardNumber.slice(-4)}`,
          body: JSON.stringify({ cardNumber, forceFail }),
        }
      );
      if (res.status === 'PAYMENT_FAILED') {
        setMessage({
          kind: 'error',
          text: 'Sandbox payment was declined. Rooms were released immediately and no booking was confirmed.',
        });
        setPendingBooking(null);
        void refetch();
        return;
      }
      const itinerary = await apiFetch<ItineraryData>(`/reservations/${pendingBooking.reservationId}/itinerary`);
      setConfirmedItinerary(itinerary);
      setPendingBooking(null);
      void refetch();
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof ApiError ? err.message : 'Payment error' });
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <div className="rounded-2xl border border-[#b91c1c]/20 bg-[#b91c1c]/10 p-6 text-[14px] text-[#b91c1c]">
        {(loadError as Error).message} —{' '}
        <button
          type="button"
          onClick={() => {
            setCheckIn(addDaysIso(7));
            setCheckOut(addDaysIso(10));
          }}
          className="underline font-medium"
        >
          Reset dates
        </button>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-8 text-[14px] text-[#5e554a]">
        Loading property details and live room inventory...
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <Link href="/" className="inline-flex items-center gap-1.5 text-[13px] text-[#5e554a] hover:text-[#1f1b16]">
          <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
          <span>Back to search results</span>
        </Link>
      </div>

      <section className="grid gap-6 lg:grid-cols-12">
        <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6 lg:col-span-7">
          <div className="flex items-center gap-2 text-[13px] text-[#7b7266]">
            <MapPin className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
            <span>
              {data.property.address} · {data.property.destination}, {data.property.country}
            </span>
          </div>
          <h1 className="mt-2 text-[28px] font-medium tracking-tight text-[#1f1b16]">{data.property.name}</h1>
          <p className="mt-2 text-[15px] leading-relaxed text-[#5e554a]">{data.property.description}</p>

          <div className="mt-5 flex flex-wrap gap-2">
            {data.property.amenities.map((am) => (
              <span
                key={am}
                className="rounded-md border border-[#1f1b16]/[0.1] bg-[#f7f4ee] px-2.5 py-1 text-[12px] capitalize text-[#5e554a]"
              >
                {am.replace('_', ' ')}
              </span>
            ))}
          </div>

          <div className="mt-5 flex flex-wrap items-center gap-4 border-t border-[#1f1b16]/[0.08] pt-4 text-[13px] text-[#5e554a]">
            <span className="inline-flex items-center gap-1.5">
              <Shield className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
              {formatPolicyLabel(data.property.cancellationPolicy)}
            </span>
            <span className="font-mono text-[12px] text-[#7b7266]">
              Check-in {data.property.checkInTime} · Check-out {data.property.checkOutTime}
            </span>
          </div>
        </div>

        <div className="lg:col-span-5">
          <PropertyMap
            properties={[
              {
                id: data.property.id,
                name: data.property.name,
                destination: data.property.destination,
                latitude: data.property.latitude,
                longitude: data.property.longitude,
                minNightlyCents: rooms[0]?.baseRateCents ?? 20000,
                availableUnits: rooms.reduce((s, r) => s + r.availableUnits, 0),
              },
            ]}
            selectedId={data.property.id}
          />
        </div>
      </section>

      {confirmedItinerary ? (
        <section className="space-y-4">
          <div className="flex items-center gap-2 text-[15px] font-medium text-[#15803d]">
            <CheckCircle2 className="h-5 w-5" strokeWidth={1.75} />
            <span>Reservation confirmed. Your itinerary voucher is ready below.</span>
          </div>
          <ItineraryPass data={confirmedItinerary} />
          <div>
            <Link
              href="/trips"
              className="inline-flex h-10 items-center rounded-lg bg-[#0f5c6e] px-4 text-[14px] font-medium text-white hover:bg-[#0c4a59]"
            >
              View in My trips
            </Link>
          </div>
        </section>
      ) : null}

      <section className="grid gap-8 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-5">
            <h2 className="text-[16px] font-medium text-[#1f1b16]">Stay dates &amp; promo</h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-5">
              <div>
                <label className="block text-[12px] text-[#5e554a]">Check-in</label>
                <input
                  type="date"
                  value={checkIn}
                  onChange={(e) => setCheckIn(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[12px]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#5e554a]">Check-out</label>
                <input
                  type="date"
                  value={checkOut}
                  onChange={(e) => setCheckOut(e.target.value)}
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2 font-mono text-[12px]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#5e554a]">Guests</label>
                <input
                  type="number"
                  min={1}
                  max={8}
                  value={guests}
                  onChange={(e) => setGuests(Math.max(1, Number(e.target.value)))}
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#5e554a]">Rooms</label>
                <input
                  type="number"
                  min={1}
                  max={3}
                  value={units}
                  onChange={(e) => setUnits(Math.max(1, Number(e.target.value)))}
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12px] text-[#5e554a]">Promo (TRIP10)</label>
                <input
                  type="text"
                  value={promoCode}
                  onChange={(e) => setPromoCode(e.target.value)}
                  placeholder="TRIP10"
                  className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-2.5 font-mono text-[12px] uppercase"
                />
              </div>
            </div>
          </div>

          <h2 className="text-[18px] font-medium text-[#1f1b16]">Compare room options</h2>
          {rooms.map((room) => {
            const isSelected = activeRoom?.id === room.id;
            const cantFit = guests > room.maxGuests * units;
            return (
              <div
                key={room.id}
                className={`rounded-2xl border bg-[#fdfbf7] p-5 transition-colors ${
                  isSelected ? 'border-[#0f5c6e]' : 'border-[#1f1b16]/[0.09]'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <h3 className="text-[17px] font-medium text-[#1f1b16]">{room.name}</h3>
                    <p className="mt-1 text-[13px] text-[#5e554a]">
                      {room.bedConfig} · Up to {room.maxGuests} guests · {room.areaSqm} m²
                    </p>
                  </div>
                  <div className="text-right">
                    <span
                      className={`text-[12px] font-medium ${
                        room.availableUnits >= units ? 'text-[#15803d]' : 'text-[#b91c1c]'
                      }`}
                    >
                      {room.availableUnits} available
                    </span>
                    <div className="font-mono text-[18px] font-medium text-[#1f1b16] tabular-nums">
                      {formatMoney(room.baseRateCents)}
                      <span className="text-[12px] font-normal text-[#7b7266]"> base/night</span>
                    </div>
                  </div>
                </div>

                <div className="mt-4 space-y-2">
                  {room.ratePlans.map((pl) => {
                    const planChosen = isSelected && activePlan?.id === pl.id;
                    return (
                      <button
                        key={pl.id}
                        type="button"
                        disabled={room.availableUnits < units || cantFit}
                        onClick={() => {
                          setSelectedRoomId(room.id);
                          setSelectedPlanId(pl.id);
                        }}
                        className={`flex w-full items-center justify-between rounded-xl border p-3.5 text-left transition-colors ${
                          planChosen
                            ? 'border-[#0f5c6e] bg-[#0f5c6e]/[0.06]'
                            : 'border-[#1f1b16]/[0.09] bg-[#f7f4ee] hover:bg-[#efe9df]'
                        } disabled:opacity-50`}
                      >
                        <div>
                          <div className="text-[14px] font-medium text-[#1f1b16]">{pl.name}</div>
                          <div className="text-[12px] text-[#5e554a]">
                            {pl.mealPlan.replace('_', ' ')} · {pl.refundable ? 'Refundable' : 'Non-refundable'}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className="font-mono text-[16px] font-medium text-[#1f1b16] tabular-nums">
                            {formatMoney(pl.quote.total_cents)}
                          </div>
                          <div className="text-[11px] text-[#7b7266]">
                            {pl.quote.nights} nights incl. tax
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>

        <aside className="lg:col-span-5">
          <div className="sticky top-24 rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6">
            <h2 className="text-[18px] font-medium text-[#1f1b16]">Reservation summary</h2>

            {message && (
              <div
                className={`mt-4 rounded-xl border px-4 py-3 text-[13px] ${
                  message.kind === 'error'
                    ? 'border-[#b91c1c]/20 bg-[#b91c1c]/10 text-[#b91c1c]'
                    : 'border-[#0f5c6e]/20 bg-[#0f5c6e]/10 text-[#0f5c6e]'
                }`}
              >
                {message.text}
              </div>
            )}

            {activeRoom && activePlan && (
              <div className="mt-4 space-y-2 border-b border-[#1f1b16]/[0.08] pb-4 text-[13px]">
                <div className="font-medium text-[#1f1b16]">
                  {activeRoom.name} · {activePlan.name}
                </div>
                <div className="flex justify-between text-[#5e554a]">
                  <span>
                    {activePlan.quote.nights} nights × {units} room(s)
                  </span>
                  <span className="font-mono tabular-nums">{formatMoney(activePlan.quote.subtotal_cents)}</span>
                </div>
                {activePlan.quote.total_discount_cents > 0 && (
                  <div className="flex justify-between text-[#15803d]">
                    <span>Stay &amp; promo discounts</span>
                    <span className="font-mono tabular-nums">
                      -{formatMoney(activePlan.quote.total_discount_cents)}
                    </span>
                  </div>
                )}
                <div className="flex justify-between text-[#5e554a]">
                  <span>Taxes &amp; hospitality fees</span>
                  <span className="font-mono tabular-nums">{formatMoney(activePlan.quote.tax_cents)}</span>
                </div>
                <div className="flex justify-between pt-2 text-[16px] font-medium text-[#1f1b16]">
                  <span>Total</span>
                  <span className="font-mono tabular-nums">{formatMoney(activePlan.quote.total_cents)}</span>
                </div>
              </div>
            )}

            {!user ? (
              <div className="mt-5 rounded-xl bg-[#efe9df] p-4 text-[13px] text-[#5e554a]">
                Sign in as a traveler to lock an inventory hold and complete sandbox checkout.
                <div className="mt-3">
                  <Link
                    href="/login"
                    className="inline-flex h-9 items-center rounded-lg bg-[#0f5c6e] px-4 text-[13px] font-medium text-white"
                  >
                    Sign in to book
                  </Link>
                </div>
              </div>
            ) : user.role !== 'traveler' ? (
              <div className="mt-5 rounded-xl bg-[#efe9df] p-4 text-[13px] text-[#5e554a]">
                You are signed in as <span className="font-medium text-[#1f1b16]">{user.role}</span>. Switch to a
                Traveler account to place bookings.
              </div>
            ) : !hold && !pendingBooking ? (
              <div className="mt-5">
                <button
                  type="button"
                  disabled={busy || !activeRoom || !activePlan || activeRoom.availableUnits < units}
                  onClick={() => void handleCreateHold()}
                  className="flex h-10 w-full items-center justify-center rounded-lg bg-[#0f5c6e] px-4 text-[14px] font-medium text-white transition-colors hover:bg-[#0c4a59] disabled:opacity-50"
                >
                  {busy ? 'Locking inventory...' : 'Hold room for 15 minutes'}
                </button>
                <p className="mt-2 text-[12px] text-[#7b7266]">
                  No payment is taken yet. Holds release automatically if not booked within 15 minutes.
                </p>
              </div>
            ) : hold ? (
              <form onSubmit={(e) => void handleCreateReservation(e)} className="mt-5 space-y-4">
                <div className="flex items-center justify-between rounded-xl border border-[#15803d]/25 bg-[#15803d]/10 px-3.5 py-2.5 text-[13px] text-[#15803d]">
                  <span className="inline-flex items-center gap-2 font-medium">
                    <Clock className="h-4 w-4" strokeWidth={1.5} />
                    Room held
                  </span>
                  <span className="font-mono font-medium tabular-nums">{formatCountdown(hold.expiresAt, nowMs)}</span>
                </div>

                <div>
                  <label className="block text-[12px] font-medium text-[#5e554a]">Primary guest name</label>
                  <input
                    type="text"
                    required
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#5e554a]">Guest email</label>
                  <input
                    type="email"
                    required
                    value={guestEmail}
                    onChange={(e) => setGuestEmail(e.target.value)}
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#5e554a]">Special requests (optional)</label>
                  <input
                    type="text"
                    value={specialRequests}
                    onChange={(e) => setSpecialRequests(e.target.value)}
                    placeholder="Late arrival or quiet room"
                    className="mt-1 h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[13px]"
                  />
                </div>

                <button
                  type="submit"
                  disabled={busy}
                  className="flex h-10 w-full items-center justify-center rounded-lg bg-[#0f5c6e] px-4 text-[14px] font-medium text-white hover:bg-[#0c4a59] disabled:opacity-60"
                >
                  {busy ? 'Creating booking...' : 'Continue to sandbox payment'}
                </button>
              </form>
            ) : pendingBooking ? (
              <div className="mt-5 space-y-4">
                <div className="rounded-xl bg-[#efe9df] p-3.5 text-[13px]">
                  <div className="text-[#5e554a]">Pending booking reference</div>
                  <div className="mt-0.5 font-mono text-[16px] font-medium text-[#1f1b16]">
                    {pendingBooking.confirmationCode}
                  </div>
                </div>

                <div>
                  <label className="block text-[12px] font-medium text-[#5e554a]">
                    Sandbox card number (use •••• 0002 to test decline)
                  </label>
                  <div className="relative mt-1">
                    <CreditCard
                      className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#7b7266]"
                      strokeWidth={1.5}
                    />
                    <input
                      type="text"
                      value={cardNumber}
                      onChange={(e) => setCardNumber(e.target.value)}
                      className="h-9 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] pl-9 pr-3 font-mono text-[13px]"
                    />
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSandboxPay(false)}
                    className="flex h-10 flex-1 items-center justify-center rounded-lg bg-[#0f5c6e] px-4 text-[13px] font-medium text-white hover:bg-[#0c4a59] disabled:opacity-60"
                  >
                    {busy ? 'Processing...' : `Pay ${formatMoney(pendingBooking.totalCents)}`}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSandboxPay(true)}
                    className="h-10 rounded-lg border border-[#b91c1c]/30 bg-[#fdfbf7] px-3 text-[12px] font-medium text-[#b91c1c] hover:bg-[#b91c1c]/10"
                  >
                    Simulate decline
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        </aside>
      </section>
    </div>
  );
}

export default function PropertyDetailPage() {
  return (
    <Suspense
      fallback={
        <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-8 text-[14px] text-[#5e554a]">
          Loading property details...
        </div>
      }
    >
      <PropertyDetailContent />
    </Suspense>
  );
}
