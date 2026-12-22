import React, { useEffect, useState } from 'react';
import type {
  AiModelSettings,
  AiProvidersSnapshot,
  AskPhotosProviderChoice,
  CostEstimate,
  FaceSensitivityMode,
  TierBProviderId,
  TierCProviderId,
  TierEnrichmentResult,
} from '../../../shared/platform-bridge';
import { OfflineAiInstallerCard } from '../../components/OfflineAiInstallerCard';
import { Icon } from '../../icons';

export function AiSettingsView({ onChanged }: { onChanged?: () => void }): React.ReactElement {
  const [snap, setSnap] = useState<AiProvidersSnapshot | null>(null);
  const [settings, setSettings] = useState<AiModelSettings | null>(null);
  const [selectedTierB, setSelectedTierB] = useState<TierBProviderId>('ollama');
  const [selectedTierC, setSelectedTierC] = useState<TierCProviderId>('gemini');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [estimate, setEstimate] = useState<CostEstimate | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = async () => {
    if (!window.gphotos) return;
    const s = await window.gphotos.probeAiProviders();
    setSnap(s);
    if (s.settings) setSettings(s.settings);
  };

  useEffect(() => {
    void refresh();
  }, []);

  const handleUpdateSettings = async (patch: Partial<AiModelSettings>, note?: string) => {
    if (!window.gphotos) return;
    const updated = await window.gphotos.updateAiSettings(patch);
    setSettings(updated);
    if (note) setRunStatus(note);
  };

  const handleRecluster = async () => {
    if (!window.gphotos) return;
    setBusy(true);
    setRunStatus(null);
    try {
      const res = await window.gphotos.reclusterFaces();
      setRunStatus(
        `Regrouped ${res.facesAssigned.toLocaleString()} faces into ${res.clustersCount.toLocaleString()} people groups using "${settings?.faceSensitivity ?? 'balanced'}" sensitivity.`
      );
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const handleRunTierB = async () => {
    if (!window.gphotos) return;
    setBusy(true);
    setRunStatus(null);
    try {
      const chosenModel = selectedTierB === 'ollama' ? settings?.selectedOllamaModel ?? undefined : undefined;
      const res: TierEnrichmentResult = await window.gphotos.runTierBEnrichment(selectedTierB, 30, chosenModel);
      setRunStatus(
        res.ok
          ? `${res.provider}: tagged ${res.updated}/${res.processed} photos${res.suggestedAlbums.length ? ` · Suggested albums: ${res.suggestedAlbums.join(', ')}` : ''}`
          : res.error ?? 'Local AI batch did not complete'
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
    setRunStatus(`Saved ${selectedTierC} key securely in macOS Keychain.`);
    await refresh();
  };

  const activeTierCModel =
    selectedTierC === 'gemini'
      ? settings?.selectedGeminiModel ?? 'gemini-2.5-flash'
      : selectedTierC === 'openai'
        ? settings?.selectedOpenaiModel ?? 'gpt-4o-mini'
        : settings?.selectedAnthropicModel ?? 'claude-3-5-haiku-latest';

  const handleEstimateTierC = async () => {
    if (!window.gphotos) return;
    const est = await window.gphotos.estimateAiCost(selectedTierC, 30, activeTierCModel);
    setEstimate(est);
  };

  const handleConfirmTierC = async () => {
    if (!window.gphotos) return;
    setBusy(true);
    try {
      const res = await window.gphotos.runTierCEnrichment(selectedTierC, true, 30, activeTierCModel);
      setEstimate(null);
      setRunStatus(
        res.ok
          ? `${res.provider}: tagged ${res.updated}/${res.processed} photos`
          : res.error ?? 'Cloud API call failed'
      );
      await refresh();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const ollamaProvider = snap?.tierB.find((p) => p.id === 'ollama');
  const ollamaModels = ollamaProvider?.models ?? [];
  const tierCOptions = snap?.modelOptions?.[selectedTierC] ?? [activeTierCModel];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxWidth: 820 }}>
      <OfflineAiInstallerCard onReady={() => void refresh()} />

      {snap && (
        <>
          <section className="ai-section" data-testid="ai-tier-a-card">
            <div className="sec-h">Built-in On-Device Intelligence (Always Free · Zero Internet)</div>
            <div style={{ display: 'grid', gap: 6, fontSize: 12.8, color: 'var(--ink-2)', lineHeight: 1.55 }}>
              <div>
                • <b>People &amp; Faces:</b> Apple Neural Engine face recognition &amp; 5-point landmark matching
              </div>
              <div>
                • <b>Pets &amp; Animals:</b> On-device pet detection &amp; visual similarity grouping
              </div>
              <div>
                • <b>Text Inside Photos (Documents &amp; Receipts):</b>{' '}
                {snap.tierA.visionAvailable ? 'Ready on this Mac' : 'Unavailable'}
              </div>
              <div>
                • <b>Smart Photo Search:</b>{' '}
                {snap.tierA.mobileClipVisionReady && snap.tierA.mobileClipTextReady ? 'On-Device Models Ready' : 'Not loaded'} ·{' '}
                <b className="tnum">{snap.tierA.annotatedCount.toLocaleString()}</b> indexed photos
              </div>
            </div>

            {settings && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                <span className="muted" style={{ fontSize: 12.5 }}>Face Grouping Strictness:</span>
                <select
                  data-testid="face-sensitivity-select"
                  className="input"
                  style={{ width: 'auto', padding: '5px 28px 5px 10px' }}
                  value={settings.faceSensitivity}
                  onChange={(e) =>
                    void handleUpdateSettings(
                      { faceSensitivity: e.target.value as FaceSensitivityMode },
                      `Saved face grouping strictness (${e.target.value}). Click Regroup Faces to apply.`
                    )
                  }
                >
                  <option value="strict">Strict (fewer false merges)</option>
                  <option value="balanced">Balanced (recommended)</option>
                  <option value="inclusive">Inclusive (age &amp; side angles)</option>
                </select>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRecluster()}
                  className="btn btn-sm"
                >
                  <Icon name="people" size={14} />
                  Regroup Faces Now
                </button>
              </div>
            )}
          </section>

          <section className="ai-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div className="sec-h">Connected Local AI Runtimes ($0 API Cost)</div>
              <button type="button" onClick={() => void refresh()} className="btn btn-sm btn-ghost">
                <Icon name="refresh" size={14} />
                Refresh Status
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
                    {p.authenticated ? 'Ready' : 'Not connected'} ({p.detail}, {p.latencyMs}ms)
                  </span>
                </label>
              ))}
            </div>

            {settings && (
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center' }}>
                {ollamaModels.length > 0 && (
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                    <span className="muted">Offline Model:</span>
                    <select
                      data-testid="ollama-model-select"
                      className="input"
                      style={{ width: 'auto', padding: '5px 28px 5px 10px' }}
                      value={settings.selectedOllamaModel ?? ollamaModels.find((m) => !/guard|embed/i.test(m)) ?? ollamaModels[0]}
                      onChange={(e) =>
                        void handleUpdateSettings(
                          { selectedOllamaModel: e.target.value },
                          `Default offline AI model set to ${e.target.value}.`
                        )
                      }
                    >
                      {ollamaModels.map((m) => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </label>
                )}

                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                  <span className="muted">Ask Photos Default:</span>
                  <select
                    data-testid="default-ask-provider-select"
                    className="input"
                    style={{ width: 'auto', padding: '5px 28px 5px 10px' }}
                    value={settings.defaultAskProvider}
                    onChange={(e) =>
                      void handleUpdateSettings(
                        { defaultAskProvider: e.target.value as AskPhotosProviderChoice },
                        `Default Ask Photos engine set to ${e.target.value}.`
                      )
                    }
                  >
                    <option value="auto">Auto (Local AI → Smart Match)</option>
                    <option value="offline">On-Device Smart Match (100% Offline)</option>
                    <option value="ollama">Local Private AI (Ollama)</option>
                    <option value="codex">Codex CLI</option>
                    <option value="claude">Claude Code CLI</option>
                    <option value="antigravity">Antigravity CLI (agy)</option>
                    <option value="gemini">Gemini API</option>
                    <option value="openai">OpenAI API</option>
                    <option value="anthropic">Anthropic API</option>
                  </select>
                </label>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRunTierB()}
              className="btn btn-primary"
              style={{ alignSelf: 'flex-start' }}
            >
              {busy ? 'Analyzing Batch…' : 'Tag 30 Photos with Selected Local AI'}
            </button>

            {busy && (
              <div className="task-progress-banner" role="status" style={{ marginTop: 8 }}>
                <div className="task-progress-head">
                  <span style={{ fontWeight: 600 }}>Analyzing photos with AI runtime…</span>
                  <button type="button" onClick={() => void window.gphotos?.stopAskPhotos?.()} className="btn btn-xs btn-danger">
                    Stop
                  </button>
                </div>
                <div className="psc-bar">
                  <div className="psc-fill is-active is-indeterminate" />
                </div>
              </div>
            )}
          </section>

          <section className="ai-section">
            <div className="sec-h">Optional Cloud API Keys (Stored Safely in macOS Keychain)</div>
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
                    {p.label} ({p.hasKey ? 'Key Saved' : 'No Key'})
                  </option>
                ))}
              </select>
              {settings && (
                <select
                  data-testid="tier-c-model-select"
                  value={activeTierCModel}
                  onChange={(e) => {
                    const val = e.target.value;
                    const patch =
                      selectedTierC === 'gemini'
                        ? { selectedGeminiModel: val }
                        : selectedTierC === 'openai'
                          ? { selectedOpenaiModel: val }
                          : { selectedAnthropicModel: val };
                    void handleUpdateSettings(patch, `Default ${selectedTierC} model set to ${val}.`);
                    setEstimate(null);
                  }}
                  className="input"
                  style={{ width: 'auto', padding: '6px 28px 6px 10px' }}
                >
                  {tierCOptions.map((m) => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </select>
              )}
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="Paste API key (saved in macOS Keychain)"
                className="input"
                style={{ flex: 1, minWidth: 220 }}
              />
              <button type="button" onClick={() => void handleSaveKey()} className="btn btn-sm">
                Save Key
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
              Preview Cost for 30 Photos ({activeTierCModel})
            </button>

            {estimate && (
              <div className="note">
                <div>
                  Provider: <b>{estimate.provider}</b> ({estimate.model}) · {estimate.sheetCount} sheet(s) · ~{estimate.estimatedInputTokens} in / {estimate.estimatedOutputTokens} out tokens · Estimated Cost: <b>${estimate.estimatedUsd}</b>
                </div>
                <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                  <button type="button" disabled={busy} onClick={() => void handleConfirmTierC()} className="btn btn-primary btn-sm">
                    Confirm &amp; Run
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
