import React, { useState } from 'react';
import { Award, CheckCircle2, Printer, RefreshCw, Search, ShieldAlert, X, XCircle } from 'lucide-react';
import { request, send } from './client.js';
import { filterCertificates, recordTime } from './training.js';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function FormattedDate({ value }) {
  const ts = recordTime(value);
  if (Number.isNaN(ts)) return '—';
  const date = new Date(ts);
  return <time dateTime={date.toISOString()}>{dateFormat.format(date)}</time>;
}

const statusClass = (status) =>
  status === 'active' ? 'status-approved' : status === 'revoked' ? 'status-rejected' : 'status-draft';

export function TrainingDashboardSummary({ dashboard, loading }) {
  if (loading || !dashboard) return null;
  const isOrg = dashboard.scope === 'organization';
  return <section className="surface training-dashboard-summary" aria-label="Training compliance summary">
    <div className="section-heading">
      <div>
        <h2>{isOrg ? 'Organization training dashboard' : 'Your training summary'}</h2>
        <p>{isOrg
          ? 'Revision-aware completion metrics, active certificates and recurring knowledge gaps.'
          : 'Your current completion status across approved procedures and active certificates.'}</p>
      </div>
    </div>
    <div className="summary-kpis">
      <div className="kpi-tile"><span>Active certificates</span><strong>{dashboard.active_certificates}</strong><small>Current approved revisions</small></div>
      <div className="kpi-tile"><span>Completion rate</span><strong>{dashboard.completion_rate}%</strong><small>{dashboard.completed_saves}/{dashboard.total_saves} recent saves</small></div>
      <div className="kpi-tile"><span>Average score</span><strong>{dashboard.average_quiz_score}%</strong><small>Server-verified checks</small></div>
      <div className={`kpi-tile ${dashboard.retraining_needed > 0 ? 'warn' : ''}`}>
        <span>Retraining needed</span><strong>{dashboard.retraining_needed}</strong><small>Superseded SOP revisions</small>
      </div>
    </div>
    {dashboard.top_missed_concepts?.length > 0 && <div className="missed-strip">
      <strong>{isOrg ? 'Most missed assessment concepts' : 'Concepts to practice'}</strong>
      <div className="concept-pills">
        {dashboard.top_missed_concepts.map((item) => (
          <span className="concept-pill" key={item.concept}>{item.concept} <em>{item.count}</em></span>
        ))}
      </div>
    </div>}
    {isOrg && dashboard.procedures?.length > 0 && <div className="table-wrap">
      <table className="data-table compact-table" aria-label="Per-procedure training status">
        <thead><tr>
          <th>Procedure</th><th>Assessment</th><th>Active certs</th><th>Retraining</th><th>Saves</th>
        </tr></thead>
        <tbody>
          {dashboard.procedures.map((proc) => <tr key={proc.procedure_id}>
            <td><strong>{proc.title}</strong> <span className="muted-cell">SOP {proc.procedure_id}</span></td>
            <td>{proc.has_custom_quiz ? `Custom (≥${proc.pass_score}%)` : 'Default escalation (100%)'}</td>
            <td>{proc.active_certificates}</td>
            <td className={proc.needs_retraining_count > 0 ? 'warn-text' : ''}>{proc.needs_retraining_count}</td>
            <td>{proc.total_saves}</td>
          </tr>)}
        </tbody>
      </table>
    </div>}
  </section>;
}

export function CertificateModal({ cert, onClose, isAdmin, onRevoked }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!cert) return null;

  const revoke = async (event) => {
    event.preventDefault();
    if (!reason.trim() || !window.confirm(`Revoke certificate ${cert.certificate_code}? This action is permanent and recorded.`)) return;
    setBusy(true); setError('');
    try {
      const updated = await send(`/api/training/certificates/${encodeURIComponent(cert.certificate_code)}/revoke`, { reason: reason.trim() });
      onRevoked?.(updated);
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  return <div className="cert-backdrop" role="dialog" aria-modal="true" aria-labelledby="cert-dialog-title">
    <div className="cert-sheet">
      <div className="cert-sheet-bar no-print">
        <span className="overline">TRAINING COMPLETION RECORD</span>
        <div>
          <button type="button" className="button button-outline button-small" onClick={() => window.print()}>
            <Printer size={14}/> Print record
          </button>
          <button type="button" className="icon-button" aria-label="Close certificate" onClick={onClose}><X size={16}/></button>
        </div>
      </div>
      <div className="cert-frame">
        <div className="cert-header">
          <div>
            <span className="cert-brand">SKILLBRIDGE AR · COMPLETION RECORD</span>
            <h2 id="cert-dialog-title">{cert.procedure_title}</h2>
            <p>{cert.organization_name || 'Organization workspace'} · SOP {cert.procedure_id}</p>
          </div>
          <span className={`status ${statusClass(cert.effective_status)}`}>{cert.effective_status}</span>
        </div>
        <dl className="cert-facts">
          <div><dt>Record code</dt><dd><code>{cert.certificate_code}</code></dd></div>
          <div><dt>Trainee</dt><dd>{cert.trainee_username}</dd></div>
          <div><dt>Verified score</dt><dd>{cert.score}% (pass ≥ {cert.pass_score}%)</dd></div>
          <div><dt>Issued (local time)</dt><dd><FormattedDate value={cert.issued_at}/></dd></div>
          <div><dt>Approved SOP revision</dt><dd><FormattedDate value={cert.procedure_revision}/></dd></div>
          <div><dt>Revision status</dt><dd>{cert.revision_current ? 'Matches current approved revision' : 'Superseded — retraining required for latest SOP'}</dd></div>
        </dl>
        {cert.effective_status === 'revoked' && <div className="cert-revoked-box" role="alert">
          <XCircle size={15}/> <span>Revoked by {cert.revoked_by || 'administrator'}: {cert.revoked_reason}</span>
        </div>}
        <p className="cert-disclaimer"><ShieldAlert size={14}/> {cert.disclaimer}</p>
      </div>

      {isAdmin && cert.effective_status !== 'revoked' && <form className="cert-revoke-form no-print" onSubmit={revoke}>
        <label className="form-control"><span>REVOKE CERTIFICATE (ADMIN ONLY)</span>
          <input value={reason} onChange={(e) => setReason(e.target.value)} minLength={3} maxLength={500}
            placeholder="Reason for revoking this completion record" disabled={busy}/>
        </label>
        {error && <p role="alert" className="quiz-editor-error">{error}</p>}
        <button type="submit" className="button button-danger-outline button-small" disabled={busy || reason.trim().length < 3}>
          <XCircle size={14}/>{busy ? 'Revoking…' : 'Revoke record'}
        </button>
      </form>}
    </div>
  </div>;
}

export default function CertificatePanel({ certificates, loading, onRefresh, user }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyError, setVerifyError] = useState('');
  const [activeCert, setActiveCert] = useState(null);
  const rows = filterCertificates(certificates, query, status);
  const isStaff = user?.role === 'admin' || user?.role === 'expert';

  const lookup = async (event) => {
    event.preventDefault();
    if (!verifyCode.trim()) return;
    setVerifyError('');
    try {
      const found = await request(`/api/training/certificates/${encodeURIComponent(verifyCode.trim())}`);
      setActiveCert(found);
    } catch (err) {
      setVerifyError(err.message);
    }
  };

  return <section className="surface certificate-panel" aria-labelledby="cert-panel-title">
    <header className="section-heading">
      <div>
        <h2 id="cert-panel-title"><Award size={15}/> {isStaff ? 'Organization certificates' : 'My training certificates'}</h2>
        <p>Issued only after server-verified completion of the active approved revision. Access is restricted to your organization.</p>
      </div>
      <button type="button" className="text-action" disabled={loading} onClick={onRefresh}>
        <RefreshCw size={14}/> Refresh
      </button>
    </header>

    {isStaff && <form className="cert-verify-bar" onSubmit={lookup}>
      <label className="search-field">
        <Search size={15}/>
        <input value={verifyCode} onChange={(e) => { setVerifyCode(e.target.value); setVerifyError(''); }}
          placeholder="Verify certificate code (e.g. SB-CERT-2026-…)" aria-label="Verify certificate code"/>
      </label>
      <button type="submit" className="button button-outline button-small" disabled={!verifyCode.trim()}>
        <CheckCircle2 size={14}/> Verify code
      </button>
      {verifyError && <span role="alert" className="quiz-editor-error">{verifyError}</span>}
    </form>}

    {certificates.length > 0 && <div className="history-controls">
      <label className="search-field">
        <Search size={15}/>
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Search trainee, procedure or code" aria-label="Search certificates"/>
      </label>
      <select aria-label="Certificate status" value={status} onChange={(e) => setStatus(e.target.value)}>
        <option value="all">All statuses</option>
        <option value="active">Active</option>
        <option value="superseded">Superseded</option>
        <option value="revoked">Revoked</option>
      </select>
    </div>}

    {rows.length > 0 ? <div className="cert-grid">
      {rows.map((cert) => <article className="cert-card" key={cert.certificate_code}>
        <div className="cert-card-top">
          <code>{cert.certificate_code}</code>
          <span className={`status ${statusClass(cert.effective_status)}`}>{cert.effective_status}</span>
        </div>
        <strong>{cert.procedure_title}</strong>
        <small>{cert.trainee_username} · SOP {cert.procedure_id} · Score {cert.score}%</small>
        <small>Issued <FormattedDate value={cert.issued_at}/>{!cert.revision_current && cert.effective_status !== 'revoked' ? ' · New SOP revision available' : ''}</small>
        <button type="button" className="text-action" onClick={() => setActiveCert(cert)}>View / print record</button>
      </article>)}
    </div> : <p role="status" className="history-empty">
      {loading ? 'Loading certificates…' : certificates.length
        ? 'No certificates match these filters.'
        : 'Completed approved procedures with verified passing scores will generate completion records here.'}
    </p>}

    <CertificateModal cert={activeCert} onClose={() => setActiveCert(null)} isAdmin={user?.role === 'admin'}
      onRevoked={(updated) => { setActiveCert(updated); onRefresh?.(); }}/>
  </section>;
}
