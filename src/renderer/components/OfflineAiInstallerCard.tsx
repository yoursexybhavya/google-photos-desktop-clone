import React, { useEffect, useState } from 'react';
import type { OfflineAiInstallProgress, OfflineAiStatus } from '../../shared/platform-bridge';
import { Icon } from '../icons';

interface OfflineAiInstallerCardProps {
  compact?: boolean;
  onReady?: (modelId: string) => void;
}

export function OfflineAiInstallerCard({ compact = false, onReady }: OfflineAiInstallerCardProps): React.ReactElement {
  const [status, setStatus] = useState<OfflineAiStatus | null>(null);
  const [selectedModel, setSelectedModel] = useState<string>('qwen2.5:3b');
  const [progress, setProgress] = useState<OfflineAiInstallProgress | null>(null);
  const [installing, setInstalling] = useState(false);

  const loadStatus = async () => {
    if (!window.gphotos?.getOfflineAiStatus) return;
    const s = await window.gphotos.getOfflineAiStatus();
    setStatus(s);
    setSelectedModel((prev) => {
      const stillValid = s.models.some((m) => m.id === prev);
      return stillValid ? prev : s.recommendedModelId;
    });
  };

  useEffect(() => {
    void loadStatus();
    return window.gphotos?.onOfflineAiInstallProgress?.((p) => {
      setProgress(p);
      if (p.stage === 'ready') {
        setInstalling(false);
        void loadStatus();
        onReady?.(p.model);
      } else if (p.stage === 'error') {
        setInstalling(false);
      }
    });
  }, []);

  const handleInstall = async () => {
    if (!window.gphotos?.installOfflineAiModel || installing) return;
    setInstalling(true);
    setProgress({
      stage: 'checking',
      percent: 4,
      model: selectedModel,
      message: 'Checking local AI runtime…',
    });
    try {
      const res = await window.gphotos.installOfflineAiModel(selectedModel);
      if (res.ok) {
        await loadStatus();
        onReady?.(res.model);
      } else if (res.error) {
        setProgress({
          stage: 'error',
          percent: 0,
          model: selectedModel,
          message: res.error,
        });
      }
    } finally {
      setInstalling(false);
    }
  };

  if (!status) {
    return (
      <div className="ai-installer-card" data-testid="offline-ai-installer">
        <div className="muted" style={{ fontSize: 12.5 }}>Checking your Mac hardware for offline AI fit…</div>
      </div>
    );
  }

  const chosenObj = status.models.find((m) => m.id === selectedModel) ?? status.models[0];
  const anyInstalled = status.installedModels.length > 0;

  return (
    <section className={`ai-installer-card${compact ? ' is-compact' : ''}`} data-testid="offline-ai-installer">
      <div className="aic-head">
        <div>
          <div className="sec-h" style={{ marginBottom: 2 }}>
            Private Offline AI Setup
          </div>
          <div className="muted" style={{ fontSize: 12.5, lineHeight: 1.45 }}>
            No pre-downloaded bloat in the installer. Pick a compact offline model tuned for your{' '}
            {status.isAppleSilicon ? 'Apple Silicon' : 'Mac'} ({status.totalRamGb} GB RAM
            {status.freeDiskGb > 0 ? ` · ${status.freeDiskGb} GB free` : ''}).
          </div>
        </div>
        <span className={`pill-badge ${anyInstalled ? 'is-good' : ''}`}>
          {anyInstalled ? `Ready (${status.installedModels.length})` : 'Optional · 0 Cloud Cost'}
        </span>
      </div>

      <div className="aic-model-list" role="radiogroup" aria-label="Offline AI models">
        {status.models.map((m) => {
          const active = selectedModel === m.id;
          return (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={active}
              data-testid={`offline-model-option-${m.id}`}
              className={`aic-model-option${active ? ' is-selected' : ''}`}
              onClick={() => setSelectedModel(m.id)}
              disabled={installing}
            >
              <div className="aic-m-top">
                <span className="aic-m-title">{m.label}</span>
                <span className="aic-m-tags">
                  {m.recommended && <span className="aic-tag is-rec">Recommended</span>}
                  {m.installed && <span className="aic-tag is-done">Installed</span>}
                  <span className="aic-tag tnum">{m.downloadLabel}</span>
                </span>
              </div>
              <div className="aic-m-sub">{m.summary}</div>
              <div className="aic-m-meta muted tnum">
                Model: <code>{m.id}</code> · {m.minRamGb}+ GB RAM
              </div>
            </button>
          );
        })}
      </div>

      {progress && (
        <div className={`aic-progress-wrap${progress.stage === 'error' ? ' is-error' : ''}`} role="status">
          <div className="aic-progress-row">
            <span style={{ fontSize: 12.5 }}>{progress.message}</span>
            {progress.stage !== 'error' && (
              <span className="tnum muted" style={{ fontSize: 12 }}>
                {progress.percent}%
              </span>
            )}
          </div>
          {progress.stage !== 'error' && (
            <div className="aic-progress-track">
              <div className="aic-progress-bar" style={{ transform: `scaleX(${Math.max(0.03, progress.percent / 100)})` }} />
            </div>
          )}
        </div>
      )}

      <div className="aic-actions">
        <button
          type="button"
          data-testid="install-offline-ai-btn"
          className="btn btn-primary btn-sm"
          disabled={installing || !chosenObj}
          onClick={() => void handleInstall()}
        >
          <Icon name={installing ? 'refresh' : 'download'} size={14} />
          {installing
            ? `Installing ${chosenObj?.id ?? ''}…`
            : chosenObj?.installed
              ? `Activate ${chosenObj.label} (${chosenObj.id})`
              : status.engineInstalled
                ? `Download ${chosenObj?.label} (${chosenObj?.downloadLabel})`
                : `Install Runtime + ${chosenObj?.label} (${chosenObj?.downloadLabel})`}
        </button>
        {!status.engineInstalled && (
          <span className="muted" style={{ fontSize: 12 }}>
            Automatically sets up local Ollama runtime inside FOTOSK — no Terminal needed.
          </span>
        )}
      </div>
    </section>
  );
}
