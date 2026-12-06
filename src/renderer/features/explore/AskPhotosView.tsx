import React, { useState } from 'react';
import type { AskPhotosResult, TierBProviderId, TierCProviderId } from '../../../shared/platform-bridge';
import { LightboxModal } from '../lightbox/LightboxModal';

export function AskPhotosView(): React.ReactElement {
  const [question, setQuestion] = useState('');
  const [provider, setProvider] = useState<'auto' | 'offline' | TierBProviderId | TierCProviderId>('auto');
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
          style={{
            flex: 1,
            minWidth: 260,
            padding: '8px 12px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            fontSize: 13,
          }}
        />
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value as typeof provider)}
          style={{
            padding: '8px 10px',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            fontSize: 12,
          }}
        >
          <option value="auto">Auto (Offline RAG / Local CLI)</option>
          <option value="offline">100% Offline RAG</option>
          <option value="ollama">Ollama Local LLM</option>
          <option value="codex">Codex CLI</option>
          <option value="gemini">Gemini API (Keychain)</option>
        </select>
        <button
          type="submit"
          data-testid="ask-photos-submit"
          disabled={loading}
          style={{
            padding: '8px 16px',
            borderRadius: 8,
            border: 'none',
            background: 'var(--accent)',
            color: '#fff',
            fontWeight: 600,
            cursor: 'pointer',
            fontSize: 13,
          }}
        >
          {loading ? 'Searching…' : 'Ask Photos'}
        </button>
      </form>

      {result && (
        <div
          style={{
            padding: 16,
            borderRadius: 12,
            border: '1px solid var(--border)',
            background: 'var(--surface)',
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>{result.question}</span>
            <span
              style={{
                fontSize: 11,
                padding: '2px 8px',
                borderRadius: 999,
                background: 'var(--accent-tint)',
                color: 'var(--ink)',
              }}
            >
              Mode: {result.mode}
            </span>
          </div>
          <div data-testid="ask-photos-answer" style={{ fontSize: 13, lineHeight: 1.55, color: 'var(--ink)' }}>
            {result.answer}
          </div>

          {result.citations.length > 0 && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: 8 }}>
              {result.citations.map((hit) => (
                <button
                  key={hit.id}
                  type="button"
                  onClick={() => setLightboxId(hit.id)}
                  style={{
                    padding: 0,
                    border: '1px solid var(--border)',
                    borderRadius: 8,
                    overflow: 'hidden',
                    background: 'var(--paper)',
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <img
                    src={hit.thumbUrl}
                    alt={hit.snippet ?? hit.id}
                    style={{ width: '100%', height: 96, objectFit: 'cover', display: 'block' }}
                  />
                  <div style={{ padding: '4px 6px', fontSize: 11, color: 'var(--ink-2)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {hit.snippet ?? hit.matchKind}
                  </div>
                </button>
              ))}
            </div>
          )}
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
          onMutated={() => void 0}
        />
      )}
    </div>
  );
}
