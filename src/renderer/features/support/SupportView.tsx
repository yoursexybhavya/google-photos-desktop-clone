import React, { useEffect, useState } from 'react';
import { FALLBACK_SUPPORT_CONFIG } from '../../../shared/support-config';
import type { SupportConfig } from '../../../shared/platform-bridge';
import { Icon } from '../../icons';
import coffeeStudioUrl from '../../../../resources/bmc-coffee-studio.jpg';

const TIER_PERKS: Record<string, { badge?: string; perk: string }> = {
  'coffee-1': { perk: 'Fuels a late-night bug fix & CoreML pass' },
  'coffee-3': { badge: 'Popular', perk: 'Supports Apple notarization & release builds' },
  'coffee-5': { perk: 'Sponsors external drive & RAW format testing' },
};

const QUICK_NOTES = [
  'Love offline CoreML face & search speed!',
  'Thanks for making external drive libraries seamless.',
  'Keeping photo memories 100% local & private.',
];

export function SupportView(): React.ReactElement {
  const [config, setConfig] = useState<SupportConfig>(FALLBACK_SUPPORT_CONFIG);
  const [selectedTierId, setSelectedTierId] = useState('coffee-1');
  const [selectedNote, setSelectedNote] = useState<string>(QUICK_NOTES[0]);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    void window.gphotos?.getSupportConfig().then((cfg) => {
      if (cfg && cfg.bmcUrl) setConfig(cfg);
    });
  }, []);

  const selectedTier = config.tiers.find((t) => t.id === selectedTierId) ?? config.tiers[0];

  const handleOpenBmc = async () => {
    setStatusMsg(null);
    const res = await window.gphotos?.openExternalUrl(config.bmcUrl);
    if (res && !res.ok) {
      setStatusMsg(res.reason || 'Could not open Buy Me a Coffee.');
    }
  };

  const handleOpenRepo = async () => {
    await window.gphotos?.openExternalUrl('https://github.com/yoursexybhavya/google-photos-desktop-clone');
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(config.bmcUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setStatusMsg(`Copy manually: ${config.bmcUrl}`);
    }
  };

  return (
    <div className="support-view" data-testid="support-view">
      <div className="support-layout">
        <section className="support-hero-card">
          <div className="support-visual-banner">
            <img src={coffeeStudioUrl} alt="FOTOSK Darkroom Espresso & Mac Studio" />
            <div className="support-banner-scrim">
              <span className="support-banner-badge">
                <Icon name="coffee" size={13} />
                {config.creatorName} · FOTOSK Creator
              </span>
              <span className="support-banner-badge">100% Local &amp; Open Source</span>
            </div>
          </div>

          <div className="support-header-row">
            <div className="support-icon-badge">
              <Icon name="coffee" size={22} />
            </div>
            <div>
              <h2>Support FOTOSK &amp; {config.creatorName}</h2>
              <p className="muted">
                FOTOSK stays free, open source, and 100% offline with zero subscriptions. Every coffee directly supports Apple Silicon CoreML research, macOS Developer signing, and external drive reliability.
              </p>
            </div>
          </div>

          <div className="support-tiers-row" role="radiogroup" aria-label="Choose coffee tier">
            {config.tiers.map((tier) => {
              const active = tier.id === selectedTier.id;
              const extra = TIER_PERKS[tier.id] ?? { perk: 'Supports ongoing FOTOSK development' };
              return (
                <button
                  key={tier.id}
                  type="button"
                  data-testid={`support-tier-${tier.id}`}
                  className={`support-tier-btn${active ? ' is-active' : ''}`}
                  onClick={() => setSelectedTierId(tier.id)}
                >
                  <div className="tier-top-row">
                    <span className="tier-title">{tier.label}</span>
                    {extra.badge && <span className="tier-badge">{extra.badge}</span>}
                  </div>
                  <span className="tier-price tnum">
                    ~${tier.approxUsd} · ₹{tier.approxInr}
                  </span>
                  <span className="tier-perk">{extra.perk}</span>
                </button>
              );
            })}
          </div>

          <div className="support-note-chips">
            <span className="muted" style={{ fontSize: 12 }}>Supporter note idea:</span>
            {QUICK_NOTES.map((n) => (
              <button
                key={n}
                type="button"
                className={`chip${selectedNote === n ? ' is-active' : ''}`}
                onClick={() => setSelectedNote(n)}
              >
                {n}
              </button>
            ))}
          </div>

          <div className="support-actions-row">
            <button
              type="button"
              data-testid="support-open-bmc-btn"
              className="btn btn-primary"
              onClick={() => void handleOpenBmc()}
            >
              <Icon name="coffee" size={16} />
              Buy {selectedTier.label} on Buy Me a Coffee
            </button>

            <button
              type="button"
              data-testid="support-copy-link-btn"
              className="btn"
              onClick={() => void handleCopyLink()}
            >
              <Icon name="copy" size={14} />
              {copiedUrl ? 'Copied Support URL' : 'Copy Support URL'}
            </button>

            <button type="button" className="btn" onClick={() => void handleOpenRepo()}>
              <Icon name="star" size={14} />
              Star on GitHub
            </button>
          </div>

          {statusMsg && <div className="note error">{statusMsg}</div>}
        </section>

        <aside className="support-side-col">
          <div className="support-side-card">
            <h3>What Your Coffee Powers</h3>
            <div className="support-perk-list">
              <div className="support-perk-item">
                <Icon name="sparkles" size={16} />
                <div>
                  <strong>On-Device CoreML AI</strong>
                  <span>Faster ArcFace face clustering, MobileCLIP-S2 semantic indexing &amp; offline Ask Photos RAG.</span>
                </div>
              </div>
              <div className="support-perk-item">
                <Icon name="drives" size={16} />
                <div>
                  <strong>External Drives &amp; iPhone Sync</strong>
                  <span>Zero-copy NTFS/APFS reconnect speed &amp; real-time USB phone import stability.</span>
                </div>
              </div>
              <div className="support-perk-item">
                <Icon name="check" size={16} />
                <div>
                  <strong>macOS Code Signing &amp; Updates</strong>
                  <span>Apple Developer notarization &amp; automatic in-app update hosting without paywalls.</span>
                </div>
              </div>
            </div>
          </div>

          <div className="support-side-card">
            <h3>Direct Links</h3>
            <div className="support-url-box tnum">
              <span className="muted">Buy Me a Coffee</span>
              <code data-testid="support-bmc-url">{config.bmcUrl}</code>
            </div>
            {config.upiId && (
              <div className="support-url-box tnum">
                <span className="muted">Direct 0% Fee UPI ID</span>
                <code>{config.upiId}</code>
              </div>
            )}
            <div className="muted" style={{ fontSize: 12, lineHeight: 1.45 }}>
              Prefer contributing code or reporting an issue? Use <b>Bug Reports</b> in the sidebar or open a PR on GitHub.
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
