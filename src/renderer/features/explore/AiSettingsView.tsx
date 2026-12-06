import React, { useEffect, useState } from 'react';
import type {
  AiProvidersSnapshot,
  CostEstimate,
  TierBProviderId,
  TierCProviderId,
  TierEnrichmentResult,
} from '../../../shared/platform-bridge';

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {snap && (
        <>
          <section style={{ padding: 14, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--surface)' }}>
            <div style={{ fontWeight: 600, marginBottom: 6 }}>Tier A — Always-On On-Device (Zero API Key)</div>
            <div style={{ fontSize: 13, color: 'var(--ink-2)' }}>
              Apple Vision OCR &amp; Classify: <strong>{snap.tierA.visionAvailable ? 'Ready' : 'Unavailable'}</strong> ·
              MobileCLIP-S2 Vision: <strong>{snap.tierA.mobileClipVisionReady ? 'CoreML Ready' : 'Missing'}</strong> ·
              Text Encoder: <strong>{snap.tierA.mobileClipTextReady ? 'CoreML Ready' : 'Missing'}</strong> ·
              Indexed Items: <strong>{snap.tierA.annotatedCount}</strong>
            </div>
          </section>

          <section style={{ padding: 14, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--surface)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <div style={{ fontWeight: 600 }}>Tier B — Local AI Subscriptions &amp; Ollama (\$0 API Cost)</div>
              <button
                type="button"
                onClick={() => void refresh()}
                style={{ padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 12, cursor: 'pointer' }}
              >
                Re-check Auth
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
              {snap.tierB.map((p) => (
                <label
                  key={p.id}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '8px 10px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: 'var(--paper)',
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input
                      type="radio"
                      name="tierB"
                      checked={selectedTierB === p.id}
                      onChange={() => setSelectedTierB(p.id)}
                    />
                    <strong>{p.label}</strong>
                  </span>
                  <span style={{ fontSize: 12, color: p.authenticated ? 'var(--green)' : 'var(--ink-3)' }}>
                    {p.authenticated ? 'Authenticated' : 'Not logged in'} ({p.detail}, {p.latencyMs}ms)
                  </span>
                </label>
              ))}
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRunTierB()}
              style={{
                padding: '7px 14px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--accent)',
                color: '#fff',
                fontWeight: 600,
                cursor: 'pointer',
                fontSize: 12,
              }}
            >
              {busy ? 'Running Batch…' : 'Enrich 30 Photos via 6×5 Contact Sheet'}
            </button>
          </section>

          <section style={{ padding: 14, borderRadius: 12, border: '1px solid var(--border)', background: 'var(--surface)' }}>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>Tier C — Optional API Key (macOS Keychain + Cost Gate)</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }}>
              <select
                value={selectedTierC}
                onChange={(e) => {
                  setSelectedTierC(e.target.value as TierCProviderId);
                  setEstimate(null);
                }}
                style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 12 }}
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
                style={{ flex: 1, minWidth: 220, padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 12 }}
              />
              <button
                type="button"
                onClick={() => void handleSaveKey()}
                style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 12, cursor: 'pointer' }}
              >
                Save to Keychain
              </button>
              <button
                type="button"
                onClick={() => void window.gphotos?.deletePaidApiKey(selectedTierC).then(refresh)}
                style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--paper)', color: 'var(--ink-3)', fontSize: 12, cursor: 'pointer' }}
              >
                Remove Key
              </button>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleEstimateTierC()}
              style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--paper)', color: 'var(--ink)', fontSize: 12, cursor: 'pointer' }}
            >
              Estimate Cost for Next 30 Photos
            </button>

            {estimate && (
              <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: 'var(--paper)', border: '1px solid var(--border)', fontSize: 12 }}>
                <div>
                  Provider: <strong>{estimate.provider}</strong> ({estimate.model}) · {estimate.sheetCount} sheet(s) · ~{estimate.estimatedInputTokens} in / {estimate.estimatedOutputTokens} out tokens · Estimated Cost: <strong>\${estimate.estimatedUsd}</strong>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleConfirmTierC()}
                    style={{ padding: '6px 12px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: '#fff', fontWeight: 600, fontSize: 12, cursor: 'pointer' }}
                  >
                    Confirm &amp; Run Tier C
                  </button>
                  <button
                    type="button"
                    onClick={() => setEstimate(null)}
                    style={{ padding: '6px 12px', borderRadius: 6, border: '1px solid var(--border)', background: 'transparent', color: 'var(--ink-2)', fontSize: 12, cursor: 'pointer' }}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        </>
      )}

      {runStatus && (
        <div style={{ padding: 10, borderRadius: 8, background: 'var(--accent-tint)', fontSize: 12, color: 'var(--ink)' }}>
          {runStatus}
        </div>
      )}
    </div>
  );
}
