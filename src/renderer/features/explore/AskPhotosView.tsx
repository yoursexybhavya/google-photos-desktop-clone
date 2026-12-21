import React, { useState } from 'react';
import type { AskPhotosProviderChoice, AskPhotosResult } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';
import { Icon } from '../../icons';

export function AskPhotosView({ onMutatedSummary }: { onMutatedSummary?: () => void } = {}): React.ReactElement {
  const [question, setQuestion] = useState('');
  const [provider, setProvider] = useState<AskPhotosProviderChoice>('auto');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<AskPhotosResult | null>(null);
  const [lightboxId, setLightboxId] = useState<string | null>(null);

  const submitQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!window.gphotos || !question.trim()) return;
    setLoading(true);
    try {
      const res = await window.gphotos.askPhotos(question.trim(), provider);
      setResult(res);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <form onSubmit={submitQuestion} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input
          type="text"
          data-testid="ask-photos-input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder='Ask about your library (e.g. "receipts from Mumbai", "temple trip photos")'
          className="input"
          style={{ flex: 1, minWidth: 260 }}
        />
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value as AskPhotosProviderChoice)}
          className="input"
          style={{ width: 'auto', padding: '8px 28px 8px 12px' }}
        >
          <option value="auto">Auto (Ollama / Configured Default)</option>
          <option value="offline">100% Offline RAG</option>
          <option value="ollama">Ollama Local LLM</option>
          <option value="codex">Codex CLI</option>
          <option value="claude">Claude Code CLI</option>
          <option value="gemini">Gemini API (Saved Key)</option>
          <option value="openai">OpenAI API (Saved Key)</option>
          <option value="anthropic">Anthropic API (Saved Key)</option>
        </select>
        <button
          type="submit"
          data-testid="ask-photos-submit"
          disabled={loading}
          className="btn btn-primary"
        >
          {loading ? (
            <>
              <span className="loading-spin" /> Searching…
            </>
          ) : (
            <>
              <Icon name="send" size={15} />
              Ask Photos
            </>
          )}
        </button>
      </form>

      {result && (
        <div className="ask-bubble">
          <span className="ask-avatar">AI</span>
          <div className="ask-body">
            <span className="ask-mode">
              <Icon name="sparkles" size={11} />
              Mode: {result.mode}{result.modelUsed ? ` · ${result.modelUsed}` : ''}
            </span>
            {result.fallbackNote && (
              <div className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>{result.fallbackNote}</div>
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
