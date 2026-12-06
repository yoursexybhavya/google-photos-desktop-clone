import React, { useEffect, useState } from 'react';
import type { PlaceDirectoryEntry, PlacesTimelineItem } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';

interface PlacesDirectoryViewProps {
  includeEstimated: boolean;
}

export function PlacesDirectoryView({ includeEstimated }: PlacesDirectoryViewProps): React.ReactElement {
  const [entries, setEntries] = useState<PlaceDirectoryEntry[]>([]);
  const [selectedCity, setSelectedCity] = useState<{ country: string; city: string } | null>(null);
  const [cityItems, setCityItems] = useState<PlacesTimelineItem[]>([]);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  useEffect(() => {
    void window.gphotos?.getPlacesDirectory(includeEstimated).then(setEntries);
  }, [includeEstimated]);

  useEffect(() => {
    if (!selectedCity || !window.gphotos) return;
    void window.gphotos
      .getCityItems(selectedCity.country, selectedCity.city, includeEstimated)
      .then(setCityItems);
  }, [selectedCity, includeEstimated]);

  if (selectedCity) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <button
            type="button"
            onClick={() => setSelectedCity(null)}
            style={{
              padding: '6px 10px',
              borderRadius: 8,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              color: 'var(--ink)',
              cursor: 'pointer',
              fontSize: 12,
            }}
          >
            ← All Places
          </button>
          <strong style={{ fontSize: 16 }}>
            {selectedCity.city}, {selectedCity.country}
          </strong>
          <span style={{ fontSize: 12, color: 'var(--ink-3)' }}>{cityItems.length} items</span>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8 }}>
          {cityItems.map((item) => (
            <div
              key={item.id}
              onClick={() => setLightboxId(item.id)}
              style={{
                position: 'relative',
                aspectRatio: '1 / 1',
                borderRadius: 6,
                overflow: 'hidden',
                background: 'var(--surface)',
                cursor: 'pointer',
              }}
            >
              <img src={item.thumbUrl} alt="" loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              {item.geoSource?.startsWith('estimated_') && (
                <span
                  style={{
                    position: 'absolute',
                    bottom: 6,
                    left: 6,
                    padding: '2px 6px',
                    borderRadius: 99,
                    background: 'rgba(12,12,15,0.82)',
                    color: '#fbbf24',
                    fontSize: 10,
                  }}
                >
                  Estimated
                </span>
              )}
            </div>
          ))}
        </div>

        {lightboxId && (
          <LightboxModal
            mediaId={lightboxId}
            onClose={() => setLightboxId(null)}
            onNavigate={(delta) => {
              const idx = cityItems.findIndex((i) => i.id === lightboxId);
              if (idx >= 0 && cityItems[idx + delta]) setLightboxId(cityItems[idx + delta].id);
            }}
            onMutated={() => undefined}
          />
        )}
      </div>
    );
  }

  const byCountry = new Map<string, PlaceDirectoryEntry[]>();
  for (const e of entries) {
    const list = byCountry.get(e.country) ?? [];
    list.push(e);
    byCountry.set(e.country, list);
  }

  if (entries.length === 0) {
    return (
      <div style={{ padding: 20, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--surface)', fontSize: 13, color: 'var(--ink-3)' }}>
        No geotagged places indexed yet.
      </div>
    );
  }

  return (
    <div data-testid="places-directory" style={{ display: 'flex', flexDirection: 'column', gap: 18, overflowY: 'auto' }}>
      {Array.from(byCountry.entries()).map(([country, cities]) => (
        <section key={country} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>{country}</h3>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 12 }}>
            {cities.map((c) => (
              <button
                key={`${c.country}-${c.region}-${c.city}`}
                type="button"
                data-testid={`place-city-${c.city}`}
                onClick={() => setSelectedCity({ country: c.country, city: c.city })}
                style={{
                  padding: 0,
                  border: '1px solid var(--border)',
                  borderRadius: 10,
                  overflow: 'hidden',
                  background: 'var(--surface)',
                  color: 'var(--ink)',
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <div style={{ width: '100%', aspectRatio: '4 / 3', background: 'var(--hover)' }}>
                  <img src={c.coverThumbUrl} alt={c.city} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                </div>
                <div style={{ padding: '8px 10px' }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{c.city}</div>
                  <div style={{ fontSize: 11, color: 'var(--ink-3)' }}>
                    {c.region ? `${c.region} · ` : ''}{c.count} items
                  </div>
                </div>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
