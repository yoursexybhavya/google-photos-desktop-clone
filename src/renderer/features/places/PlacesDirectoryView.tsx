import React, { useEffect, useState } from 'react';
import type { PlaceDirectoryEntry, PlacesTimelineItem } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { Icon } from '../../icons';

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
            className="back-link"
            onClick={() => setSelectedCity(null)}
          >
            <Icon name="chevronLeft" size={15} />
            All Places
          </button>
          <strong style={{ fontSize: 16 }}>
            {selectedCity.city}, {selectedCity.country}
          </strong>
          <span className="muted tnum" style={{ fontSize: 12 }}>{cityItems.length} items</span>
        </div>

        <div className="city-tiles">
          {cityItems.map((item) => (
            <div
              key={item.id}
              onClick={() => setLightboxId(item.id)}
              className="city-tile"
            >
              <img src={item.thumbUrl} alt="" loading="lazy" />
              {item.geoSource?.startsWith('estimated_') && (
                <span data-testid="estimated-badge" className="city-est">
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
      <div className="empty-state">
        No geotagged places indexed yet.
      </div>
    );
  }

  return (
    <div data-testid="places-directory" className="places-dir">
      {Array.from(byCountry.entries()).map(([country, cities]) => (
        <section key={country} className="country-block">
          <h3>{country}</h3>
          <div className="city-grid">
            {cities.map((c) => (
              <button
                key={`${c.country}-${c.region}-${c.city}`}
                type="button"
                data-testid={`place-city-${c.city}`}
                onClick={() => setSelectedCity({ country: c.country, city: c.city })}
                className="city-card"
              >
                <div className="city-cover">
                  <img src={c.coverThumbUrl} alt={c.city} />
                </div>
                <div className="city-meta">
                  <div className="cm-city truncate">{c.city}</div>
                  <div className="cm-sub">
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
