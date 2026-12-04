'use client';

import { useQuery } from '@tanstack/react-query';
import { Calendar, MapPin, Search, SlidersHorizontal, Star, Users } from 'lucide-react';
import Link from 'next/link';
import React, { useState } from 'react';
import { PropertyMap } from '@/components/PropertyMap';
import { apiFetch } from '@/lib/api';
import { addDaysIso, formatMoney, formatPolicyLabel } from '@/lib/format';

interface PropertyItem {
  id: string;
  slug: string;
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
  cancellationPolicy: string;
  minNightlyCents: number;
  availableUnits: number;
  totalUnits: number;
  rankScore: number;
  distanceKm: number | null;
}

const AMENITY_OPTIONS = ['wifi', 'breakfast', 'onsen', 'spa', 'pool', 'terrace', 'garden', 'workspace'];

export default function ExplorePage() {
  const [destination, setDestination] = useState('');
  const [checkIn, setCheckIn] = useState(() => addDaysIso(7));
  const [checkOut, setCheckOut] = useState(() => addDaysIso(10));
  const [guests, setGuests] = useState(2);
  const [maxPriceDollars, setMaxPriceDollars] = useState('');
  const [policy, setPolicy] = useState('');
  const [sortBy, setSortBy] = useState('recommended');
  const [selectedAmenities, setSelectedAmenities] = useState<string[]>([]);
  const [selectedMapId, setSelectedMapId] = useState<string | null>(null);

  const queryParams = new URLSearchParams({
    checkIn,
    checkOut,
    guests: String(guests),
    sortBy,
  });
  if (destination.trim()) queryParams.set('destination', destination.trim());
  if (maxPriceDollars && Number(maxPriceDollars) > 0) {
    queryParams.set('maxPriceCents', String(Math.round(Number(maxPriceDollars) * 100)));
  }
  if (policy) queryParams.set('policy', policy);
  if (selectedAmenities.length > 0) queryParams.set('amenities', selectedAmenities.join(','));

  const { data, isLoading, error } = useQuery({
    queryKey: ['properties-search', queryParams.toString()],
    queryFn: () =>
      apiFetch<{
        items: PropertyItem[];
        filters: { nights: number };
        rankingEngine: string;
      }>(`/properties?${queryParams.toString()}`),
  });

  const toggleAmenity = (am: string) => {
    setSelectedAmenities((prev) => (prev.includes(am) ? prev.filter((a) => a !== am) : [...prev, am]));
  };

  const items = data?.items ?? [];

  return (
    <div className="space-y-8">
      <section className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-6">
        <div className="max-w-2xl">
          <h1 className="text-[32px] font-medium leading-tight tracking-tight text-[#1f1b16]">
            Find calm, verified stays with real-time room inventory
          </h1>
          <p className="mt-2 text-[15px] text-[#5e554a]">
            Compare nightly rates, lock a 15-minute hold before paying, and keep your itinerary in one place.
          </p>
        </div>

        <div className="mt-6 grid gap-3 md:grid-cols-12">
          <div className="md:col-span-4">
            <label className="block text-[12px] font-medium text-[#5e554a]">Destination or hotel</label>
            <div className="relative mt-1">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#7b7266]" strokeWidth={1.5} />
              <input
                type="text"
                value={destination}
                onChange={(e) => setDestination(e.target.value)}
                placeholder="Kyoto, Lisbon, Amalfi Coast, Reykjavik"
                className="h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] pl-9 pr-3 text-[14px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
              />
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-[12px] font-medium text-[#5e554a]">Check-in</label>
            <div className="relative mt-1">
              <Calendar className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#7b7266]" strokeWidth={1.5} />
              <input
                type="date"
                value={checkIn}
                onChange={(e) => setCheckIn(e.target.value)}
                className="h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] pl-9 pr-2 font-mono text-[13px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
              />
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-[12px] font-medium text-[#5e554a]">Check-out</label>
            <div className="relative mt-1">
              <Calendar className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#7b7266]" strokeWidth={1.5} />
              <input
                type="date"
                value={checkOut}
                onChange={(e) => setCheckOut(e.target.value)}
                className="h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] pl-9 pr-2 font-mono text-[13px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
              />
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-[12px] font-medium text-[#5e554a]">Guests</label>
            <div className="relative mt-1">
              <Users className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#7b7266]" strokeWidth={1.5} />
              <select
                value={guests}
                onChange={(e) => setGuests(Number(e.target.value))}
                className="h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] pl-9 pr-3 text-[14px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
              >
                {[1, 2, 3, 4, 6].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? 'guest' : 'guests'}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="md:col-span-2">
            <label className="block text-[12px] font-medium text-[#5e554a]">Sort by</label>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              className="mt-1 h-10 w-full rounded-lg border border-[#1f1b16]/[0.14] bg-[#f7f4ee] px-3 text-[14px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
            >
              <option value="recommended">Recommended</option>
              <option value="price_asc">Price: low to high</option>
              <option value="price_desc">Price: high to low</option>
              <option value="rating">Guest rating</option>
            </select>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-[#1f1b16]/[0.08] pt-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-[12px] text-[#7b7266]">
              <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} />
              Amenities
            </span>
            {AMENITY_OPTIONS.map((am) => {
              const active = selectedAmenities.includes(am);
              return (
                <button
                  key={am}
                  type="button"
                  onClick={() => toggleAmenity(am)}
                  className={`rounded-lg border px-2.5 py-1 text-[12px] capitalize transition-colors ${
                    active
                      ? 'border-[#0f5c6e] bg-[#0f5c6e] text-white'
                      : 'border-[#1f1b16]/[0.1] bg-[#f7f4ee] text-[#5e554a] hover:bg-[#efe9df]'
                  }`}
                >
                  {am}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <input
              type="number"
              min="50"
              placeholder="Max nightly ($)"
              value={maxPriceDollars}
              onChange={(e) => setMaxPriceDollars(e.target.value)}
              className="h-8 w-36 rounded-lg border border-[#1f1b16]/[0.12] bg-[#f7f4ee] px-2.5 text-[13px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
            />
            <select
              value={policy}
              onChange={(e) => setPolicy(e.target.value)}
              className="h-8 rounded-lg border border-[#1f1b16]/[0.12] bg-[#f7f4ee] px-2.5 text-[13px] text-[#1f1b16] focus:border-[#0f5c6e] focus:outline-none"
            >
              <option value="">Any cancellation policy</option>
              <option value="FLEXIBLE_24H">Flexible (24h)</option>
              <option value="MODERATE_72H">Moderate (72h)</option>
              <option value="STRICT_NON_REFUNDABLE">Non-refundable</option>
            </select>
          </div>
        </div>
      </section>

      {error ? (
        <div className="rounded-xl border border-[#b91c1c]/20 bg-[#b91c1c]/10 p-4 text-[14px] text-[#b91c1c]">
          {(error as Error).message}
        </div>
      ) : null}

      <div className="grid gap-8 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <div className="flex items-center justify-between text-[13px] text-[#5e554a]">
            <span>
              {isLoading ? 'Checking availability...' : `${items.length} properties found`}
              {data?.filters?.nights ? ` · ${data.filters.nights} nights` : ''}
            </span>
            {destination && (
              <button
                type="button"
                onClick={() => setDestination('')}
                className="text-[#0f5c6e] hover:underline"
              >
                Show all destinations
              </button>
            )}
          </div>

          {!isLoading && items.length === 0 ? (
            <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-8 text-center">
              <p className="text-[15px] font-medium text-[#1f1b16]">No properties match your filters</p>
              <p className="mt-1 text-[13px] text-[#5e554a]">
                Try clearing a few amenities or increasing your nightly budget.
              </p>
            </div>
          ) : null}

          {items.map((p) => (
            <article
              key={p.id}
              onMouseEnter={() => setSelectedMapId(p.id)}
              className={`rounded-2xl border bg-[#fdfbf7] p-5 transition-colors duration-150 ${
                selectedMapId === p.id ? 'border-[#0f5c6e]' : 'border-[#1f1b16]/[0.09]'
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-lg">
                  <div className="flex items-center gap-2 text-[12px] text-[#7b7266]">
                    <MapPin className="h-3.5 w-3.5 text-[#0f5c6e]" strokeWidth={1.5} />
                    <span>
                      {p.destination}, {p.country}
                    </span>
                    {p.distanceKm != null && (
                      <span className="font-mono">· {p.distanceKm} km from center</span>
                    )}
                  </div>
                  <h2 className="mt-1 text-[20px] font-medium text-[#1f1b16]">{p.name}</h2>
                  <p className="mt-1.5 text-[14px] leading-relaxed text-[#5e554a]">{p.description}</p>
                </div>

                <div className="text-right">
                  <div className="inline-flex items-center gap-1 rounded-md bg-[#efe9df] px-2 py-0.5 font-mono text-[12px] text-[#1f1b16] tabular-nums">
                    <Star className="h-3.5 w-3.5 text-[#0f5c6e]" strokeWidth={1.5} />
                    <span>{p.reviewScore.toFixed(2)}</span>
                    <span className="text-[#7b7266]">({p.reviewCount})</span>
                  </div>
                  <div className="mt-3 text-[12px] text-[#7b7266]">From</div>
                  <div className="font-mono text-[22px] font-medium text-[#1f1b16] tabular-nums">
                    {formatMoney(p.minNightlyCents)}
                    <span className="text-[12px] font-normal text-[#7b7266]"> / night</span>
                  </div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#1f1b16]/[0.08] pt-4">
                <div className="flex flex-wrap items-center gap-2 text-[12px] text-[#5e554a]">
                  <span
                    className={`font-medium ${
                      p.availableUnits > 0 ? 'text-[#15803d]' : 'text-[#b91c1c]'
                    }`}
                  >
                    {p.availableUnits > 0 ? `${p.availableUnits} rooms left` : 'Sold out for dates'}
                  </span>
                  <span className="text-[#7b7266]">· {formatPolicyLabel(p.cancellationPolicy)}</span>
                </div>

                <Link
                  href={`/properties/${p.id}?checkIn=${checkIn}&checkOut=${checkOut}&guests=${guests}`}
                  className="inline-flex h-9 items-center rounded-lg bg-[#0f5c6e] px-4 text-[13px] font-medium text-white transition-colors hover:bg-[#0c4a59]"
                >
                  Select room
                </Link>
              </div>
            </article>
          ))}
        </div>

        <aside className="lg:col-span-5">
          <div className="sticky top-24 space-y-4">
            <PropertyMap
              properties={items}
              selectedId={selectedMapId}
              onSelect={(id) => setSelectedMapId(id)}
            />
            <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-4 text-[13px] text-[#5e554a]">
              <div className="font-medium text-[#1f1b16]">How TripSphere protects your booking</div>
              <ul className="mt-2 space-y-1.5 text-[13px]">
                <li>1. Selecting a room creates a 15-minute inventory lock so nobody else can book your dates.</li>
                <li>2. Sandbox card payments verify totals before confirming.</li>
                <li>3. Failed payments or expired holds release rooms automatically.</li>
              </ul>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
