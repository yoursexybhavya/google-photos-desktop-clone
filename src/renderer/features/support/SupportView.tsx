import React, { useEffect, useState } from 'react';
import { FALLBACK_SUPPORT_CONFIG } from '../../../shared/support-config';
import type { SupportConfig } from '../../../shared/platform-bridge';
import { Icon } from '../../icons';
import coffeeStudioUrl from '../../../../resources/bmc-coffee-studio.jpg';

export function SupportView(): React.ReactElement {
  const [config, setConfig] = useState<SupportConfig>(FALLBACK_SUPPORT_CONFIG);
  const [selectedTierId, setSelectedTierId] = useState('coffee-1');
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
      window.setTimeout(() => setCopiedUrl(false), 1600);
    } catch {
      setStatusMsg(`Copy manually: ${config.bmcUrl}`);
    }
  };

  return (
    <div className="support-view" data-testid="support-view">
      <section className="card support-hero-card">
        <div className="support-visual-banner">
          <img src={coffeeStudioUrl} alt="FOTOSK Darkroom Espresso & Mac Studio" />
        </div>
        <div className="support-header-row">
          <div className="support-icon-badge">
            <Icon name="coffee" size={22} />
          </div>
          <div>
            <h2>Support FOTOSK &amp; {config.creatorName}</h2>
            <p className="muted">
              FOTOSK is free and open source. Your support funds upcoming Windows builds, macOS notarization certificates, and drive testing.
            </p>
          </div>
        </div>

        <div className="support-tiers-row" role="radiogroup" aria-label="Choose coffee tier">
          {config.tiers.map((tier) => {
            const active = tier.id === selectedTier.id;
            return (
              <button
                key={tier.id}
                type="button"
                data-testid={`support-tier-${tier.id}`}
                className={`support-tier-btn${active ? ' is-active' : ''}`}
                onClick={() => setSelectedTierId(tier.id)}
              >
                <span className="tier-title">{tier.label}</span>
                <span className="tier-price tnum">
                  ~${tier.approxUsd} · ₹{tier.approxInr}
                </span>
              </button>
            );
          })}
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
            {copiedUrl ? 'Copied Link' : 'Copy Support URL'}
          </button>

          <button type="button" className="btn" onClick={() => void handleOpenRepo()}>
            Star on GitHub
          </button>
        </div>

        <div className="support-url-box tnum">
          <span className="muted">Creator Page</span>
          <code data-testid="support-bmc-url">{config.bmcUrl}</code>
        </div>

        {config.upiId && (
          <div className="support-url-box tnum">
            <span className="muted">Direct 0% Fee UPI ID</span>
            <code>{config.upiId}</code>
          </div>
        )}

        {statusMsg && <div className="note error">{statusMsg}</div>}
      </section>
    </div>
  );
}
