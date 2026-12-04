'use client';

import { MapPin } from 'lucide-react';
import React from 'react';
import { formatMoney } from '@/lib/format';

export interface MapProperty {
  id: string;
  name: string;
  destination: string;
  latitude: number;
  longitude: number;
  minNightlyCents: number;
  availableUnits: number;
  distanceKm?: number | null;
}

export function PropertyMap({
  properties,
  selectedId,
  onSelect,
}: {
  properties: MapProperty[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
}) {
  if (properties.length === 0) {
    return (
      <div className="flex h-72 items-center justify-center rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] text-[13px] text-[#7b7266]">
        No coordinates to display for current filters
      </div>
    );
  }

  const lats = properties.map((p) => p.latitude);
  const lngs = properties.map((p) => p.longitude);
  const minLat = Math.min(...lats);
  const maxLat = Math.max(...lats);
  const minLng = Math.min(...lngs);
  const maxLng = Math.max(...lngs);

  const latSpan = Math.max(0.02, maxLat - minLat);
  const lngSpan = Math.max(0.02, maxLng - minLng);

  const project = (lat: number, lng: number) => {
    const x = 14 + ((lng - minLng) / lngSpan) * 72;
    const y = 82 - ((lat - minLat) / latSpan) * 64;
    return { x, y };
  };

  return (
    <div className="rounded-2xl border border-[#1f1b16]/[0.09] bg-[#fdfbf7] p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-medium text-[#1f1b16]">
          <MapPin className="h-4 w-4 text-[#0f5c6e]" strokeWidth={1.5} />
          <span>Destination map</span>
        </div>
        <span className="font-mono text-[11px] text-[#7b7266] tabular-nums">
          {properties.length} {properties.length === 1 ? 'property' : 'properties'}
        </span>
      </div>

      <div className="relative h-72 w-full overflow-hidden rounded-xl border border-[#1f1b16]/[0.08] bg-[#f4efe5]">
        {/* Subtle cartographic grid */}
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full text-[#1f1b16]/[0.06]"
          aria-hidden="true"
        >
          {[20, 40, 60, 80].map((pos) => (
            <React.Fragment key={pos}>
              <line x1={pos} y1="0" x2={pos} y2="100" stroke="currentColor" strokeWidth="0.3" />
              <line x1="0" y1={pos} x2="100" y2={pos} stroke="currentColor" strokeWidth="0.3" />
            </React.Fragment>
          ))}
        </svg>

        {properties.map((p) => {
          const { x, y } = project(p.latitude, p.longitude);
          const isSelected = p.id === selectedId;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onSelect?.(p.id)}
              style={{ left: `${x}%`, top: `${y}%` }}
              className={`group absolute -translate-x-1/2 -translate-y-1/2 rounded-lg border px-2.5 py-1 text-left transition-colors duration-150 ${
                isSelected
                  ? 'z-20 border-[#0f5c6e] bg-[#0f5c6e] text-white shadow-sm'
                  : 'z-10 border-[#1f1b16]/[0.14] bg-[#fdfbf7] text-[#1f1b16] hover:border-[#0f5c6e] hover:bg-[#efe9df]'
              }`}
            >
              <div className="font-mono text-[11px] font-medium tabular-nums">
                {formatMoney(p.minNightlyCents)}
              </div>
              <div
                className={`max-w-[120px] truncate text-[10px] ${
                  isSelected ? 'text-white/90' : 'text-[#5e554a]'
                }`}
              >
                {p.name}
              </div>
            </button>
          );
        })}
      </div>

      {selectedId && (
        <div className="mt-3 flex items-center justify-between text-[12px] text-[#5e554a]">
          {(() => {
            const active = properties.find((p) => p.id === selectedId);
            if (!active) return null;
            return (
              <>
                <span className="truncate font-medium text-[#1f1b16]">{active.name}</span>
                <span className="font-mono text-[11px] text-[#7b7266] tabular-nums">
                  {active.latitude.toFixed(4)}, {active.longitude.toFixed(4)}
                  {active.distanceKm != null ? ` · ${active.distanceKm} km from center` : ''}
                </span>
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}
