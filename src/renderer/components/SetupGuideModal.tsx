import React, { useState } from 'react';
import { Icon } from '../icons';
import { OfflineAiInstallerCard } from './OfflineAiInstallerCard';

interface SetupGuideModalProps {
  initialStep?: 1 | 2 | 3;
  onClose: () => void;
  onGoToDrives: () => void;
}

export function SetupGuideModal({
  initialStep = 1,
  onClose,
  onGoToDrives,
}: SetupGuideModalProps): React.ReactElement {
  const [step, setStep] = useState<1 | 2 | 3>(initialStep);
  const [addingFolder, setAddingFolder] = useState(false);
  const [addedNote, setAddedNote] = useState<string | null>(null);

  const handleFinish = async () => {
    try {
      await window.gphotos?.setOnboardingCompleted(true);
    } finally {
      onClose();
    }
  };

  const handlePickAndAdd = async () => {
    if (!window.gphotos || addingFolder) return;
    setAddingFolder(true);
    setAddedNote(null);
    try {
      const folder = await window.gphotos.pickFolder();
      if (!folder) return;
      const summary = await window.gphotos.addWatchRoot(folder);
      setAddedNote(`Indexed ${summary.totalScanned.toLocaleString()} items cleanly without modifying originals.`);
    } finally {
      setAddingFolder(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="FOTOSK Setup Guide"
      data-testid="setup-guide-modal"
      onClick={() => void handleFinish()}
    >
      <div
        className="modal setup-modal"
        style={{ maxWidth: 680 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-head">
          <div>
            <h2>FOTOSK First-Run Setup</h2>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              Step {step} of 3 · Everything stays local and private on your Mac
            </div>
          </div>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void handleFinish()}>
            Skip
          </button>
        </div>

        <div className="setup-step-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={step === 1}
            className={`pill${step === 1 ? ' is-active' : ''}`}
            onClick={() => setStep(1)}
          >
            1 · Connect Photos &amp; Drives
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={step === 2}
            className={`pill${step === 2 ? ' is-active' : ''}`}
            onClick={() => setStep(2)}
          >
            2 · Private Offline AI
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={step === 3}
            className={`pill${step === 3 ? ' is-active' : ''}`}
            onClick={() => setStep(3)}
          >
            3 · Shortcuts &amp; Tips
          </button>
        </div>

        {step === 1 && (
          <div className="setup-step-body">
            <div className="setup-callout">
              <strong>Strict Read-Only Promise</strong>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.8, lineHeight: 1.5 }}>
                FOTOSK never moves, renames, or alters files inside your Mac folders or external hard drives. Thumbnails and face groups are cached safely on your Mac SSD so you can still browse when drives are unplugged.
              </p>
            </div>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={addingFolder}
                onClick={() => void handlePickAndAdd()}
              >
                <Icon name="folder" size={15} />
                {addingFolder ? 'Scanning Folder…' : 'Add Photo Folder Now'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  void handleFinish();
                  onGoToDrives();
                }}
              >
                <Icon name="drives" size={15} />
                Open Drives &amp; iPhone Import
              </button>
            </div>
            {addedNote && <div className="note good" style={{ marginTop: 10 }}>{addedNote}</div>}
          </div>
        )}

        {step === 2 && (
          <div className="setup-step-body">
            <OfflineAiInstallerCard />
          </div>
        )}

        {step === 3 && (
          <div className="setup-step-body">
            <div className="setup-tips-grid">
              <div className="setup-tip-row">
                <span className="kbd">/</span>
                <div>
                  <strong>Instant Search</strong>
                  <div className="muted">Find people, cities, camera models, screenshots, or words inside receipts.</div>
                </div>
              </div>
              <div className="setup-tip-row">
                <span className="kbd">Space</span>
                <div>
                  <strong>Quick Full-Resolution Preview</strong>
                  <div className="muted">Open photos &amp; videos, edit colors cleanly, or copy/save the original file.</div>
                </div>
              </div>
              <div className="setup-tip-row">
                <span className="kbd">Globe</span>
                <div>
                  <strong>HD Satellite Map &amp; Places</strong>
                  <div className="muted">Explore trips on a crisp 3D globe or check exact GPS coordinates.</div>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="setup-footer">
          {step > 1 ? (
            <button type="button" className="btn btn-sm" onClick={() => setStep((s) => (s === 3 ? 2 : 1))}>
              Back
            </button>
          ) : (
            <span />
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            {step < 3 ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setStep((s) => (s === 1 ? 2 : 3))}>
                Next Step
              </button>
            ) : (
              <button
                type="button"
                data-testid="setup-finish-btn"
                className="btn btn-primary btn-sm"
                onClick={() => void handleFinish()}
              >
                Start Using FOTOSK
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
