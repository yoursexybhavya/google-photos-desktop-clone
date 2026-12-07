import React, { useEffect, useState } from 'react';
import type {
  AiProvidersSnapshot,
  CostEstimate,
  TierBProviderId,
  TierCProviderId,
  TierEnrichmentResult,
} from '../../../shared/platform-bridge';
import { Icon } from '../../icons';

export function AiSettingsView({ onChanged }: { onChanged?: () => void }): React.ReactElement {
  const [snap, setSnap] = useState<AiProvidersSnapshot | null>(null);
  const [selectedTierB, setSelectedTierB] = useState<TierBProviderId>('codex');
  const [selectedTierC, setSelectedTierC] = useState<TierCProviderId>('gemini');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [estimate, setEstimate] = useState<CostEstimate | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!window.gphotos) return;
    const s = await window.gphotos.probeAiProviders();
    setSnap(s);
  };

  useEffect(() => {
    void refresh();
  }, []);

  const handleRunTierB = async () => {
    if (!window.gphotos) return;
    setBusy(true);
    setRunStatus(null);
    try {
      const res: TierEnrichmentResult = await window.gphotos.runTierBEnrichment(selectedTierB, 30);
      setRunStatus(
        res.ok
          ? `Tier B (${res.provider}): enriched ${res.updated}/${res.processed} photos${res.suggestedAlbums.length ? ` · Suggested albums: ${res.suggestedAlbums.join(', ')}` : ''}`
          : res.error ?? 'Tier B run did not complete'
      );
      await refresh();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const handleSaveKey = async () => {
    if (!window.gphotos || !apiKeyInput.trim()) return;
    await window.gphotos.setPaidApiKey(selectedTierC, apiKeyInput.trim());
    setApiKeyInput('');
    setRunStatus(`Saved ${selectedTierC} key securely in macOS Keychain`);
    await refresh();
  };

  const handleEstimateTierC = async () => {
    if (!window.gphotos) return;
    const est = await window.gphotos.estimateAiCost(selectedTierC, 30);
    setEstimate(est);
  };

  const handleConfirmTierC = async () => {
    if (!window.gphotos) return;
    setBusy(true);
    try {
      const res = await window.gphotos.runTierCEnrichment(selectedTierC, true, 30);
      setEstimate(null);
      setRunStatus(
        res.ok
          ? `Tier C (${res.provider}): enriched ${res.updated}/${res.processed} photos`
          : res.error ?? 'Tier C API call failed'
      );
      await refresh();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 760 }}>
      {snap && (
        <>
          <section className="ai-section">
            <div className="sec-h">Tier A — Always-On On-Device (Zero API Key)</div>
            <div style={{ fontSize: 13, color: 'var(--ink-2)', lineHeight: 1.7 }}>
              Apple Vision OCR &amp; Classify: <b>{snap.tierA.visionAvailable ? 'Ready' : 'Unavailable'}</b> ·{' '}
              MobileCLIP-S2 Vision: <b>{snap.tierA.mobileClipVisionReady ? 'CoreML Ready' : 'Missing'}</b> ·{' '}
              Text Encoder: <b>{snap.tierA.mobileClipTextReady ? 'CoreML Ready' : 'Missing'}</b> ·{' '}
              Indexed Items: <b className="tnum">{snap.tierA.annotatedCount}</b>
            </div>
          </section>

          <section className="ai-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="sec-h">Tier B — Local AI Subscriptions &amp; Ollama ($0 API Cost)</div>
              <button type="button" onClick={() => void refresh()} className="btn btn-sm btn-ghost">
                <Icon name="refresh" size={14} />
                Re-check Auth
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {snap.tierB.map((p) => (
                <label key={p.id} className="provider-row">
                  <span className="pr-label">
                    <input
                      type="radio"
                      name="tierB"
                      checked={selectedTierB === p.id}
                      onChange={() => setSelectedTierB(p.id)}
                    />
                    <strong>{p.label}</strong>
                  </span>
                  <span className={`pr-auth ${p.authenticated ? '' : 'no'}`}>
                    {p.authenticated ? 'Authenticated' : 'Not logged in'} ({p.detail}, {p.latencyMs}ms)
                  </span>
                </label>
              ))}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRunTierB()}
              className="btn btn-primary"
              style={{ alignSelf: 'flex-start' }}
            >
              {busy ? 'Running Batch…' : 'Enrich 30 Photos via 6×5 Contact Sheet'}
            </button>
          </section>

          <section className="ai-section">
            <div className="sec-h">Tier C — Optional API Key (macOS Keychain + Cost Gate)</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select
                value={selectedTierC}
                onChange={(e) => {
                  setSelectedTierC(e.target.value as TierCProviderId);
                  setEstimate(null);
                }}
                className="input"
                style={{ width: 'auto', padding: '6px 28px 6px 10px' }}
              >
                {snap.tierC.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label} ({p.hasKey ? 'Key in Keychain' : 'No key'})
                  </option>
                ))}
              </select>
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="Paste API key (stored in Keychain, never SQLite)"
                className="input"
                style={{ flex: 1, minWidth: 220 }}
              />
              <button type="button" onClick={() => void handleSaveKey()} className="btn btn-sm">
                Save to Keychain
              </button>
              <button type="button" onClick={() => void window.gphotos?.deletePaidApiKey(selectedTierC).then(refresh)} className="btn btn-sm btn-ghost">
                Remove Key
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleEstimateTierC()}
              className="btn btn-sm"
              style={{ alignSelf: 'flex-start' }}
            >
              Estimate Cost for Next 30 Photos
            </button>

            {estimate && (
              <div className="note">
                <div>
                  Provider: <b>{estimate.provider}</b> ({estimate.model}) · {estimate.sheetCount} sheet(s) · ~{estimate.estimatedInputTokens} in / {estimate.estimatedOutputTokens} out tokens · Estimated Cost: <b>${estimate.estimatedUsd}</b>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button type="button" disabled={busy} onClick={() => void handleConfirmTierC()} className="btn btn-primary btn-sm">
                    Confirm &amp; Run Tier C
                  </button>
                  <button type="button" onClick={() => setEstimate(null)} className="btn btn-sm btn-ghost">
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      {runStatus && <div className="note accent">{runStatus}</div>}
    </div>
  );
}
