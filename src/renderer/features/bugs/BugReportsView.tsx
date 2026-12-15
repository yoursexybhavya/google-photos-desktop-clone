import React, { useEffect, useState } from 'react';
import {
  ALLOWED_ATTACHMENT_MIMES,
  BUG_CATEGORIES,
  BUG_SEVERITIES,
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  validateAttachmentMeta,
  validateBugInput,
  validateEmailPrecheck,
} from '../../../shared/bug-validation';
import type {
  BugAttachmentSelection,
  BugEmailValidationResult,
  PublicBugItem,
} from '../../../shared/platform-bridge';
import { Icon } from '../../icons';

const CATEGORY_LABELS: Record<string, string> = {
  ui: 'UI & Layout',
  places: 'Places & Globe',
  people: 'People & Faces',
  drives: 'Drives & Import',
  performance: 'Performance',
  crash: 'Crash / Hang',
  other: 'Other',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BugReportsView(): React.ReactElement {
  const [tab, setTab] = useState<'browse' | 'report'>('browse');

  // Browse state
  const [bugs, setBugs] = useState<PublicBugItem[]>([]);
  const [loadingBugs, setLoadingBugs] = useState(true);
  const [bugsError, setBugsError] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState('');
  const [filterStatus, setFilterStatus] = useState<'all' | 'open' | 'investigating' | 'fixed'>('all');
  const [otpRequired, setOtpRequired] = useState(false);

  // Report state
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [emailCheck, setEmailCheck] = useState<BugEmailValidationResult | null>(null);
  const [checkingEmail, setCheckingEmail] = useState(false);
  const [otpToken, setOtpToken] = useState<{ expiresAt: number; sig: string } | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [verifiedEmailToken, setVerifiedEmailToken] = useState<{
    emailHash: string;
    expiresAt: number;
    sig: string;
  } | null>(null);

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('ui');
  const [severity, setSeverity] = useState('medium');
  const [description, setDescription] = useState('');
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [attachments, setAttachments] = useState<BugAttachmentSelection[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitNote, setSubmitNote] = useState<{ ok: boolean; text: string } | null>(null);

  const refreshBugs = async (q = filterQuery, st = filterStatus) => {
    setLoadingBugs(true);
    setBugsError(null);
    const res = await window.gphotos?.listPublicBugs(q, st);
    if (!res) {
      setBugsError('Desktop bridge unavailable.');
      setLoadingBugs(false);
      return;
    }
    setBugs(res.bugs || []);
    setOtpRequired(Boolean(res.otpRequired));
    if (res.error) setBugsError(res.error);
    setLoadingBugs(false);
  };

  useEffect(() => {
    void refreshBugs('', 'all');
  }, []);

  const handleCheckEmail = async () => {
    setVerifiedEmailToken(null);
    setOtpToken(null);
    const pre = validateEmailPrecheck(email);
    if (!pre.ok) {
      setEmailCheck({ ok: false, reason: pre.reason ?? 'Invalid email.' });
      return;
    }
    setCheckingEmail(true);
    const res = await window.gphotos?.validateBugEmail(email);
    setCheckingEmail(false);
    if (res) {
      setEmailCheck(res);
      if (res.otpRequired !== undefined) setOtpRequired(Boolean(res.otpRequired));
    }
  };

  const handleSendOtp = async () => {
    setCheckingEmail(true);
    const res = await window.gphotos?.requestBugOtp(email);
    setCheckingEmail(false);
    if (res?.ok && res.otpToken) {
      setOtpToken(res.otpToken);
      setSubmitNote({ ok: true, text: 'Verification code sent to your email.' });
    } else {
      setSubmitNote({ ok: false, text: res?.reason || 'Could not send verification code.' });
    }
  };

  const handleVerifyOtp = async () => {
    if (!otpToken) return;
    setCheckingEmail(true);
    const res = await window.gphotos?.verifyBugOtp(email, otpCode, otpToken);
    setCheckingEmail(false);
    if (res?.ok && res.verifiedEmailToken) {
      setVerifiedEmailToken(res.verifiedEmailToken);
      setSubmitNote({ ok: true, text: 'Email verified.' });
    } else {
      setSubmitNote({ ok: false, text: res?.reason || 'Incorrect code.' });
    }
  };

  const handlePickFiles = async () => {
    const res = await window.gphotos?.pickBugAttachments();
    if (!res) return;
    if (res.error) {
      setSubmitNote({ ok: false, text: res.error });
      return;
    }
    const merged = [...attachments, ...res.files].slice(0, MAX_ATTACHMENTS);
    const check = validateAttachmentMeta(merged);
    if (!check.ok) {
      setSubmitNote({ ok: false, text: check.reason || 'Attachment rejected.' });
      return;
    }
    setAttachments(merged);
    setSubmitNote(null);
  };

  const handleDropFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const added: BugAttachmentSelection[] = [];
    for (const file of Array.from(fileList)) {
      if (!ALLOWED_ATTACHMENT_MIMES.has(file.type)) {
        setSubmitNote({
          ok: false,
          text: `Unsupported file "${file.name}". Allowed: PNG, JPG, WEBP images and MP4, MOV, WEBM videos.`,
        });
        return;
      }
      const buf = await file.arrayBuffer();
      const base64Data = btoa(
        new Uint8Array(buf).reduce((acc, byte) => acc + String.fromCharCode(byte), '')
      );
      const previewDataUrl =
        file.type.startsWith('image/') && file.size <= 3 * 1024 * 1024
          ? `data:${file.type};base64,${base64Data}`
          : undefined;
      added.push({
        id: `${Date.now()}-${added.length}`,
        name: file.name,
        type: file.type,
        size: file.size,
        base64Data,
        previewDataUrl,
      });
    }
    const merged = [...attachments, ...added].slice(0, MAX_ATTACHMENTS);
    const check = validateAttachmentMeta(merged);
    if (!check.ok) {
      setSubmitNote({ ok: false, text: check.reason || 'Invalid attachment.' });
      return;
    }
    setAttachments(merged);
    setSubmitNote(null);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitNote(null);

    const check = validateBugInput({ title, description, category, severity, email });
    if (!check.ok) {
      setSubmitNote({ ok: false, text: check.reason || 'Please check the form fields.' });
      return;
    }
    if (otpRequired && !verifiedEmailToken) {
      setSubmitNote({ ok: false, text: 'Please verify your email with the 6-digit code first.' });
      return;
    }

    setSubmitting(true);
    const res = await window.gphotos?.submitBugReport({
      name,
      email,
      title,
      description,
      category,
      severity,
      includeDiagnostics,
      verifiedEmailToken,
      attachments,
    });
    setSubmitting(false);

    if (!res?.ok) {
      setSubmitNote({ ok: false, text: res?.reason || 'Failed to submit bug report.' });
      return;
    }

    setSubmitNote({
      ok: true,
      text: `Bug submitted (${res.bugId}). Thank you for helping improve FOTOSK.`,
    });
    setTitle('');
    setDescription('');
    setAttachments([]);
    if (res.bug) {
      setBugs((prev) => [res.bug!, ...prev]);
    } else {
      void refreshBugs();
    }
  };

  const totalBytes = attachments.reduce((s, a) => s + a.size, 0);

  return (
    <div className="bugs-view" data-testid="bug-reports-view">
      <div className="bugs-tabs-bar">
        <div className="seg-control">
          <button
            type="button"
            data-testid="bugs-tab-browse"
            className={`seg-btn${tab === 'browse' ? ' is-active' : ''}`}
            onClick={() => setTab('browse')}
          >
            Known Bugs ({bugs.length})
          </button>
          <button
            type="button"
            data-testid="bugs-tab-report"
            className={`seg-btn${tab === 'report' ? ' is-active' : ''}`}
            onClick={() => setTab('report')}
          >
            Report a Bug
          </button>
        </div>

        <button
          type="button"
          className="btn btn-sm"
          onClick={() => void refreshBugs()}
          disabled={loadingBugs}
        >
          <Icon name="refresh" size={14} />
          Refresh
        </button>
      </div>

      {tab === 'browse' ? (
        <section className="bugs-browse-section" data-testid="bugs-browse-panel">
          <div className="bugs-filter-row">
            <input
              type="search"
              data-testid="bugs-filter-input"
              className="input"
              placeholder="Search reported bugs by title, ID, category, version…"
              value={filterQuery}
              onChange={(e) => {
                setFilterQuery(e.target.value);
                void refreshBugs(e.target.value, filterStatus);
              }}
            />
            <div className="seg-control">
              {(['all', 'open', 'investigating', 'fixed'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  className={`seg-btn${filterStatus === st ? ' is-active' : ''}`}
                  onClick={() => {
                    setFilterStatus(st);
                    void refreshBugs(filterQuery, st);
                  }}
                >
                  {st[0].toUpperCase() + st.slice(1)}
                </button>
              ))}
            </div>
          </div>

          {bugsError && <div className="note error">{bugsError}</div>}

          {loadingBugs ? (
            <div className="empty-state">Loading reported bugs from FOTOSK server…</div>
          ) : bugs.length === 0 ? (
            <div className="empty-state">
              <div className="es-title">No matching bug reports yet</div>
              <p className="muted">Found something broken? Switch to Report a Bug to send logs, screenshots, or videos.</p>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setTab('report')}>
                Report a Bug
              </button>
            </div>
          ) : (
            <div className="bugs-list" data-testid="bugs-list">
              {bugs.map((b) => (
                <article key={b.bugId} className="card bug-row-card" data-testid={`bug-item-${b.bugId}`}>
                  <div className="bug-row-top">
                    <span className="bug-id tnum">{b.bugId}</span>
                    <div className="bug-badges">
                      <span className={`bug-pill status-${b.status}`}>{b.status}</span>
                      <span className="bug-pill">{CATEGORY_LABELS[b.category] ?? b.category}</span>
                      <span className={`bug-pill sev-${b.severity}`}>{b.severity}</span>
                    </div>
                  </div>
                  <h3>{b.title}</h3>
                  <p className="muted">{b.summary}</p>
                  <div className="bug-row-meta tnum">
                    <span>v{b.appVersion}</span>
                    <span>{b.platform}</span>
                    <span>{b.attachmentCount} media attached</span>
                    <span>{new Date(b.createdAt).toLocaleDateString()}</span>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      ) : (
        <form className="card bug-form-card" onSubmit={handleSubmit} data-testid="bug-report-form">
          <div className="bug-guard-banner">
            <Icon name="shield" size={16} />
            <span>
              Email ID protection active — disposable &amp; temporary mail domains are blocked and DNS-verified before uploads.
            </span>
          </div>

          <div className="bug-form-grid">
            <label className="field">
              <span>Your Name (optional)</span>
              <input
                type="text"
                className="input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Bhavya Jangid"
              />
            </label>

            <label className="field">
              <span>Email ID (required · temp mail blocked)</span>
              <div className="bug-email-row">
                <input
                  type="email"
                  required
                  data-testid="bug-email-input"
                  className="input"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    setEmailCheck(null);
                    setVerifiedEmailToken(null);
                  }}
                  onBlur={() => {
                    if (email.trim()) void handleCheckEmail();
                  }}
                  placeholder="you@domain.com"
                />
                <button
                  type="button"
                  data-testid="bug-email-verify-btn"
                  className="btn btn-sm"
                  onClick={() => void handleCheckEmail()}
                  disabled={checkingEmail || !email.trim()}
                >
                  {checkingEmail ? 'Checking…' : 'Check Email'}
                </button>
              </div>
              {emailCheck && (
                <div
                  data-testid="bug-email-feedback"
                  className={`bug-email-status ${emailCheck.ok ? 'is-ok' : 'is-err'}`}
                >
                  {emailCheck.ok
                    ? `Verified domain (${emailCheck.domain})`
                    : emailCheck.reason || 'Email rejected'}
                </div>
              )}
            </label>
          </div>

          {otpRequired && !verifiedEmailToken && (
            <div className="bug-otp-row">
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => void handleSendOtp()}
                disabled={checkingEmail || !email.trim()}
              >
                Send 6-Digit Code
              </button>
              {otpToken && (
                <>
                  <input
                    type="text"
                    className="input"
                    value={otpCode}
                    onChange={(e) => setOtpCode(e.target.value)}
                    placeholder="Enter 6-digit code"
                    style={{ maxWidth: 160 }}
                  />
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => void handleVerifyOtp()}>
                    Verify Code
                  </button>
                </>
              )}
            </div>
          )}

          <label className="field">
            <span>Bug Title</span>
            <input
              type="text"
              required
              data-testid="bug-title-input"
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Short summary of the issue"
            />
          </label>

          <div className="bug-form-grid">
            <label className="field">
              <span>Area / Feature</span>
              <select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
                {BUG_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {CATEGORY_LABELS[c] ?? c}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span>Severity</span>
              <select className="input" value={severity} onChange={(e) => setSeverity(e.target.value)}>
                {BUG_SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {s[0].toUpperCase() + s.slice(1)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="field">
            <span>Steps to Reproduce &amp; Expected Behavior</span>
            <textarea
              required
              rows={4}
              data-testid="bug-description-input"
              className="input"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What happened, which drive/view you were in, and what you expected…"
            />
          </label>

          <div
            className="bug-dropzone"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void handleDropFiles(e.dataTransfer.files);
            }}
          >
            <div>
              <b>Attach Photos or Videos (Optional)</b>
              <div className="muted tnum" style={{ fontSize: 12 }}>
                PNG, JPG, WEBP (up to 15 MB) · MP4, MOV, WEBM (up to 50 MB) · {attachments.length}/{MAX_ATTACHMENTS} files ({formatBytes(totalBytes)} / {formatBytes(MAX_TOTAL_ATTACHMENT_BYTES)})
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                data-testid="bug-attach-btn"
                className="btn btn-sm"
                onClick={() => void handlePickFiles()}
                disabled={attachments.length >= MAX_ATTACHMENTS}
              >
                Choose Photos / Videos
              </button>
            </div>
          </div>

          {attachments.length > 0 && (
            <div className="bug-attachments-grid" data-testid="bug-attachments-list">
              {attachments.map((att) => (
                <div key={att.id} className="bug-att-chip">
                  {att.previewDataUrl ? (
                    <img src={att.previewDataUrl} alt={att.name} className="bug-att-thumb" />
                  ) : (
                    <div className="bug-att-thumb is-video">
                      <Icon name="video" size={18} />
                    </div>
                  )}
                  <div className="bug-att-meta">
                    <span className="bug-att-name">{att.name}</span>
                    <span className="muted tnum">{formatBytes(att.size)}</span>
                  </div>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove ${att.name}`}
                    onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                  >
                    <Icon name="x" size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <label className="bug-check-row">
            <input
              type="checkbox"
              checked={includeDiagnostics}
              onChange={(e) => setIncludeDiagnostics(e.target.checked)}
            />
            <span>Include anonymous app diagnostics (version, OS, indexed item count — never private paths)</span>
          </label>

          {submitNote && (
            <div
              data-testid="bug-submit-status"
              className={`note ${submitNote.ok ? 'good' : 'error'}`}
            >
              {submitNote.text}
            </div>
          )}

          <div className="bug-submit-actions">
            <button
              type="submit"
              data-testid="bug-submit-btn"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? 'Verifying & Uploading…' : 'Submit Bug Report'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
