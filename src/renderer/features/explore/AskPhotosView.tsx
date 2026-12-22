import React, { useEffect, useState } from 'react';
import type {
  AiProvidersSnapshot,
  AskPhotosProviderChoice,
  AskPhotosResult,
  TierCProviderId,
} from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { OfflineAiInstallerCard } from '../../components/OfflineAiInstallerCard';
import { Icon } from '../../icons';

const API_CONSOLE_URLS: Record<TierCProviderId, { name: string; url: string }> = {
  gemini: { name: 'Google AI Studio', url: 'https://aistudio.google.com/apikey' },
  openai: { name: 'OpenAI API Keys', url: 'https://platform.openai.com/api-keys' },
  anthropic: { name: 'Anthropic Console', url: 'https://console.anthropic.com/settings/keys' },
};

function formatModeLabel(mode: AskPhotosResult['mode'], modelUsed?: string | null): string {
  switch (mode) {
    case 'offline_rag':
      return 'On-Device Smart Match';
    case 'ollama':
      return modelUsed ? `Local AI · ${modelUsed}` : 'Local Private AI';
    case 'gemini':
      return modelUsed ? `Gemini · ${modelUsed}` : 'Gemini API';
    case 'openai':
      return modelUsed ? `OpenAI · ${modelUsed}` : 'OpenAI API';
    case 'anthropic':
      return modelUsed ? `Claude API · ${modelUsed}` : 'Anthropic API';
    case 'codex':
      return 'Codex CLI';
    case 'claude':
      return 'Claude Code CLI';
    case 'antigravity':
      return 'Antigravity CLI (agy)';
    default:
      return String(mode);
  }
}

interface AskPersistentState {
  question: string;
  provider: AskPhotosProviderChoice;
  loading: boolean;
  result: AskPhotosResult | null;
}
const persistentAsk: AskPersistentState = {
  question: '',
  provider: 'auto',
  loading: false,
  result: null,
};
const askListeners = new Set<() => void>();
function notifyAskListeners(): void {
  askListeners.forEach((fn) => fn());
}

export function AskPhotosView({ onMutatedSummary }: { onMutatedSummary?: () => void } = {}): React.ReactElement {
  const [, setTick] = useState(0);
  const question = persistentAsk.question;
  const provider = persistentAsk.provider;
  const loading = persistentAsk.loading;
  const result = persistentAsk.result;
  const setQuestion = (v: string) => {
    persistentAsk.question = v;
    notifyAskListeners();
  };
  const setProvider = (v: AskPhotosProviderChoice) => {
    persistentAsk.provider = v;
    notifyAskListeners();
  };
  const setResult = (r: AskPhotosResult | null) => {
    persistentAsk.result = r;
    notifyAskListeners();
  };
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  const [snap, setSnap] = useState<AiProvidersSnapshot | null>(null);
  const [inlineKeyInput, setInlineKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [showOfflineInstaller, setShowOfflineInstaller] = useState(false);

  useEffect(() => {
    const fn = () => setTick((t) => t + 1);
    askListeners.add(fn);
    return () => {
      askListeners.delete(fn);
    };
  }, []);

  const refreshProviders = async () => {
    if (!window.gphotos?.probeAiProviders) return;
    const next = await window.gphotos.probeAiProviders();
    setSnap(next);
  };

  useEffect(() => {
    void refreshProviders();
  }, []);

  const submitWithProvider = async (q: string, chosen: AskPhotosProviderChoice) => {
    if (!window.gphotos || !q.trim()) return;
    persistentAsk.loading = true;
    notifyAskListeners();
    try {
      const res = await window.gphotos.askPhotos(q.trim(), chosen);
      persistentAsk.result = res;
    } finally {
      persistentAsk.loading = false;
      notifyAskListeners();
    }
  };

  const handleStopAsk = async () => {
    await window.gphotos?.stopAskPhotos?.();
    persistentAsk.loading = false;
    notifyAskListeners();
  };

  const submitQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitWithProvider(question, provider);
  };

  const ollama = snap?.tierB.find((p) => p.id === 'ollama');
  const ollamaReady = Boolean(ollama?.authenticated && ollama.models && ollama.models.length > 0);
  const keySaved = (id: TierCProviderId): boolean => Boolean(snap?.tierC.find((p) => p.id === id)?.hasKey);

  const selectedCloudMissingKey =
    (provider === 'gemini' || provider === 'openai' || provider === 'anthropic') && snap !== null && !keySaved(provider);

  const handleSaveInlineKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.gphotos || !inlineKeyInput.trim() || !(provider === 'gemini' || provider === 'openai' || provider === 'anthropic')) {
      return;
    }
    setSavingKey(true);
    try {
      await window.gphotos.setPaidApiKey(provider, inlineKeyInput.trim());
      setInlineKeyInput('');
      await refreshProviders();
      if (question.trim()) {
        await submitWithProvider(question, provider);
      }
    } finally {
      setSavingKey(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <form onSubmit={submitQuestion} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input
          type="text"
          data-testid="ask-photos-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder='Ask about your photos (e.g. "receipts from Mumbai", "sunset photos")'
          className="input"
          style={{ flex: 1, minWidth: 260 }}
        />
        <select
          data-testid="ask-photos-provider-select"
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value as AskPhotosProviderChoice);
            setShowOfflineInstaller(false);
          }}
          className="input"
          style={{ width: 'auto', padding: '8px 28px 8px 12px' }}
        >
          <option value="auto">
            {ollamaReady ? `Auto (Uses Local AI · ${ollama?.models?.[0]})` : 'Auto (On-Device Smart Match)'}
          </option>
          <option value="offline">On-Device Smart Match (100% Offline)</option>
          <option value="ollama">
            {ollamaReady ? `Local AI (${ollama?.models?.[0]})` : 'Local Private AI (Not set up yet)'}
          </option>
          <option value="gemini">
            Gemini API ({snap ? (keySaved('gemini') ? 'Key Saved' : 'Needs API Key') : 'Cloud'})
          </option>
          <option value="openai">
            OpenAI API ({snap ? (keySaved('openai') ? 'Key Saved' : 'Needs API Key') : 'Cloud'})
          </option>
          <option value="anthropic">
            Anthropic API ({snap ? (keySaved('anthropic') ? 'Key Saved' : 'Needs API Key') : 'Cloud'})
          </option>
          <option value="codex">Codex CLI</option>
          <option value="claude">Claude Code CLI</option>
          <option value="antigravity">
            Antigravity CLI ({snap?.tierB.find((p) => p.id === 'antigravity')?.authenticated ? 'agy Ready' : 'agy'})
          </option>
        </select>
        {loading ? (
          <button
            type="button"
            data-testid="ask-photos-stop"
            onClick={() => void handleStopAsk()}
            className="btn btn-danger"
          >
            Stop
          </button>
        ) : (
          <button
            type="submit"
            data-testid="ask-photos-submit"
            className="btn btn-primary"
          >
            <Icon name="send" size={15} />
            Ask Photos
          </button>
        )}
      </form>

      {loading && (
        <div className="task-progress-banner" data-testid="ask-photos-progress" role="status">
          <div className="task-progress-head">
            <span style={{ fontWeight: 600 }}>
              Analyzing your library &amp; running{' '}
              {provider === 'auto' ? 'Auto AI' : formatModeLabel(provider === 'offline' ? 'offline_rag' : provider)}…
            </span>
            <button type="button" onClick={() => void handleStopAsk()} className="btn btn-xs btn-danger">
              Stop
            </button>
          </div>
          <div className="psc-bar">
            <div className="psc-fill is-active is-indeterminate" />
          </div>
        </div>
      )}

      {selectedCloudMissingKey && (
        <form
          onSubmit={handleSaveInlineKey}
          className="ask-inline-setup"
          data-testid="ask-inline-key-setup"
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <strong style={{ fontSize: 13 }}>
                Add your {provider === 'gemini' ? 'Gemini' : provider === 'openai' ? 'OpenAI' : 'Anthropic'} API key
              </strong>
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                Stored privately in your macOS Keychain — never uploaded anywhere else.
              </div>
            </div>
            <button
              type="button"
              className="btn btn-xs btn-ghost"
              onClick={() => void window.gphotos?.openExternalUrl(API_CONSOLE_URLS[provider].url)}
            >
              Get key on {API_CONSOLE_URLS[provider].name} ↗
            </button>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <input
              type="password"
              data-testid="ask-inline-key-input"
              value={inlineKeyInput}
              onChange={(e) => setInlineKeyInput(e.target.value)}
              placeholder={`Paste your ${provider === 'gemini' ? 'Gemini' : provider === 'openai' ? 'OpenAI' : 'Anthropic'} API key`}
              className="input"
              style={{ flex: 1, minWidth: 220 }}
            />
            <button
              type="submit"
              data-testid="ask-inline-key-save"
              className="btn btn-primary btn-sm"
              disabled={savingKey || !inlineKeyInput.trim()}
            >
              {savingKey ? 'Saving…' : question.trim() ? 'Save Key & Ask' : 'Save Key'}
            </button>
          </div>
        </form>
      )}

      {provider === 'ollama' && snap && !ollamaReady && (
        <div className="ask-inline-setup" data-testid="ask-inline-offline-setup">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div>
              <strong style={{ fontSize: 13 }}>No offline AI model installed on this Mac yet</strong>
              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                Install a free private model inside FOTOSK so answers work completely offline.
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-accent-ghost"
              onClick={() => setShowOfflineInstaller((v) => !v)}
            >
              <Icon name="download" size={14} />
              {showOfflineInstaller ? 'Hide Installer' : 'Set Up Offline AI'}
            </button>
          </div>
          {showOfflineInstaller && (
            <div style={{ marginTop: 12 }}>
              <OfflineAiInstallerCard
                compact
                onReady={() => {
                  setShowOfflineInstaller(false);
                  void refreshProviders();
                }}
              />
            </div>
          )}
        </div>
      )}

      {result && (
        <div className="ask-bubble">
          <span className="ask-avatar">AI</span>
          <div className="ask-body">
            <span
              className="ask-mode"
              title={result.mode === 'offline_rag' ? 'Powered by on-device FTS5 text + MobileCLIP semantic search' : undefined}
            >
              <Icon name="sparkles" size={11} />
              {formatModeLabel(result.mode, result.modelUsed)}
            </span>
            {result.fallbackNote && (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>{result.fallbackNote}</div>
            )}
            <div className="ab-q">{result.question}</div>
            <div data-testid="ask-photos-answer" className="ab-a">{result.answer}</div>

            {result.citations.length > 0 && (
              <>
                <div className="muted" style={{ fontSize: 12, marginTop: 10 }}>
                  Showing all <b className="tnum">{result.citations.length.toLocaleString()}</b> matching photos (click any to view full resolution)
                </div>
                <div className="cite-grid" data-testid="ask-photos-grid">
                  {result.citations.map((hit) => (
                    <button
                      key={hit.id}
                      type="button"
                      onClick={() => setLightboxId(hit.id)}
                      className="cite-card"
                    >
                      <img className="cite-thumb" loading="lazy" src={hit.thumbUrl} alt={hit.snippet ?? hit.id} />
                      <div className="cite-cap">{hit.snippet ?? hit.matchKind}</div>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {lightboxId && result && (
        <LightboxModal
          mediaId={lightboxId}
          onClose={() => setLightboxId(null)}
          onNavigate={(delta) => {
            const idx = result.citations.findIndex((c) => c.id === lightboxId);
            if (idx >= 0) {
              const next = result.citations[idx + delta];
              if (next) setLightboxId(next.id);
            }
          }}
          onMutated={() => {
            onMutatedSummary?.();
            if (window.gphotos && result.question) {
              void window.gphotos.askPhotos(result.question, provider).then(setResult);
            }
          }}
        />
      )}
    </div>
  );
}
