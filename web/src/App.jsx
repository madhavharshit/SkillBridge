import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Answer, StepPassage, DraftControls } from './Evidence.jsx';
import { askPayload, draftPath } from './evidence.js';
import TrainingHistory from './TrainingHistory.jsx';
import { answers, buildArLink, buildTrainingPayload, createClientSaveId } from './training.js';
import QuizEditor, { ArConfigEditor } from './QuizEditor.jsx';
import AssessmentRunner from './AssessmentRunner.jsx';
import CertificatePanel, { CertificateModal, TrainingDashboardSummary } from './Certificates.jsx';
import {
  Activity, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUpRight, Award, BookOpen, BrainCircuit,
  Check, CheckCircle2, CircleHelp, ClipboardCheck, Clock3,
  FileText, Gauge, LayoutDashboard, Menu, Play, Plus, Search, ShieldAlert,
  ShieldCheck, Smartphone, Upload, Video, X, XCircle, Wrench
} from 'lucide-react';

import { request } from './client.js';
import { VideoEvidence, ReviewerNotes } from './VideoEvidence.jsx';
import { Access, Account } from './Access.jsx';
import { UserRound } from 'lucide-react';
const AR_URL = import.meta.env.VITE_AR_URL || 'http://localhost:8080/ar/';
const shortNav = { knowledge: 'Sources', ask: 'Ask', review: 'Review', discovery: 'Video', training: 'Training' };
const NAV = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'knowledge', label: 'Knowledge sources', icon: Upload },
  { id: 'ask', label: 'Knowledge assistant', icon: CircleHelp },
  { id: 'review', label: 'SOP review', icon: ClipboardCheck },
  { id: 'discovery', label: 'Video analysis', icon: Video },
  { id: 'training', label: 'Training library', icon: BookOpen },
  { id: 'account', label: 'Account', icon: UserRound },
];
const PAGE = {
  account: ['Account & organization', 'ACCESS'],
  overview: ['Operations overview', 'KNOWLEDGE CONTINUITY'],
  knowledge: ['Knowledge sources', 'CAPTURE & INDEX'],
  ask: ['Knowledge assistant', 'RETRIEVE & VERIFY'],
  review: ['SOP review studio', 'EXPERT QUALITY GATE'],
  discovery: ['Video analysis workspace', 'ANALYZE & SYNTHESIZE'],
  training: ['Published procedures', 'APPROVED TRAINING'],
  trainingdetail: ['Guided training', 'LEARN & PRACTICE'],
};

const splitLines = (value) => value.split('\n').map((item) => item.trim()).filter(Boolean);
const displayValue = (value) => {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (value && typeof value === 'object') return [value.description, value.instruction, value.text, value.name, value.type].filter(Boolean).join(' — ');
  return '';
};
const procedureEditor = (procedure) => ({
  ...procedure,
  toolsText: (procedure.tools || []).map(displayValue).filter(Boolean).join('\n'),
  warningsText: (procedure.warnings || []).map(displayValue).filter(Boolean).join('\n'),
  steps: (procedure.steps || []).map((step) => ({ ...step })),
  ar_config: procedure.ar_config ? { ...procedure.ar_config } : {
    target_name: 'Training Station Target',
    target_file: 'DrillMachine.mind',
    placement_hint: 'Point the camera at the printed station marker.',
    fallback_note: 'If camera tracking is unavailable, switch to step-card view or return to the training screen.',
  },
});
const clock = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export default function App() {
  return <Access Workspace={Workspace}/>;
}

function Workspace({ user, onUser }) {
  const learner = user.role === 'trainee';
  const home = learner ? 'training' : 'overview';
  const [tab, setTab] = useState(home);
  const [approved, setApproved] = useState([]);
  const [videoId, setVideoId] = useState('');
  const [sources, setSources] = useState([]);
  const [procedures, setProcedures] = useState([]);
  const [progress, setProgress] = useState([]);
  const [certificates, setCertificates] = useState([]);
  const [dashboard, setDashboard] = useState(null);
  const [earnedCertificate, setEarnedCertificate] = useState(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [errorKind, setErrorKind] = useState('connectivity');
  const [selected, setSelected] = useState(null);
  const [edit, setEdit] = useState(null);
  const [language, setLanguage] = useState('en');
  const [askSource, setAskSource] = useState('');
  const [sourceType, setSourceType] = useState('all');
  const [procedureFilter, setProcedureFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [transcriptDiagnostic, setTranscriptDiagnostic] = useState(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const [sourceRows, procedureRows, progressRows, library, certRows, dash] = await Promise.all([
        learner ? [] : request('/api/sources'), learner ? [] : request('/api/procedures'),
        request('/api/training/progress'), request('/api/training/procedures'),
        request('/api/training/certificates'), request('/api/training/dashboard'),
      ]);
      setSources(sourceRows);
      setApproved(library);
      setProcedures(procedureRows);
      setProgress(progressRows);
      setCertificates(certRows);
      setDashboard(dash);
      setError('');
      setErrorKind('connectivity');
    } catch (err) {
      setError(`Could not load SkillBridge data. ${err.message} Start the API and database, then retry.`);
      setErrorKind('connectivity');
    } finally { setLoading(false); }
  };
  useEffect(() => { refresh(); }, []);

  const act = async (callback, { drafting = false } = {}) => {
    setBusy(true); setNotice(''); setError('');
    try { await callback(); await refresh(); }
    catch (err) {
      setError(err.message || 'The request could not be completed.');
      if (!err.status) setErrorKind('connectivity');
      else if (drafting && err.status === 422) setErrorKind('evidence');
      else setErrorKind(err.status >= 500 ? 'service' : 'request');
    }
    finally { setBusy(false); }
  };
  const chooseProcedure = (procedure) => {
    setSelected(procedure);
    setEdit(procedureEditor(procedure));
  };
  const createDraft = (sourceId, options = {}) => act(async () => {
    const result = await request(draftPath(sourceId, language, options.pages), { method: 'POST' });
    options.onCreated?.(result);
    if (options.open !== false) { chooseProcedure(result); setTab('review'); }
    const limited = (result.warnings || []).some((warning) => displayValue(warning).startsWith('LIMITED DRAFT:'));
    setNotice(result.generation?.reused_existing_draft
      ? `Existing source-level draft version ${result.generation.version} reused. Review it against the latest evidence before approval.`
      : limited ? 'Limited draft created. Review its evidence gaps and every step before approval.' : 'Draft created. Check each step against its source before approval.');
  }, { drafting: true });
  const upload = (kind, file, transcriptionLanguage) => act(async () => {
    const formData = new FormData();
    formData.append('file', file);
    if (kind === 'video') formData.append('language', transcriptionLanguage);
    const result = await request(kind === 'document' ? '/api/documents/upload' : '/api/videos/upload', {
      method: 'POST', body: formData,
    });
    if (kind === 'video') setVideoId(String(result.source.id));
    if (kind === 'video') setTranscriptDiagnostic({ ...result.transcription, segments: result.transcript || [], filename: result.source?.filename });
    setNotice(`${result.message} ${result.chunks_created} searchable chunks created.`);
  });
  const ask = (event) => {
    event?.preventDefault();
    setAnswer(null);
    return act(async () => {
      const result = await request('/api/ask', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(askPayload(question, sourceType, askSource, language)),
      });
      setAnswer({ ...result, language });
    });
  };
  const saveProcedure = () => act(async () => {
    if (!edit || !selected) return;
    const result = await request(`/api/procedures/${selected.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        expected_updated_at: selected.updated_at,
        title: edit.title, description: edit.description,
        tools: splitLines(edit.toolsText), warnings: splitLines(edit.warningsText),
        steps: edit.steps.map(({ instruction, timestamp, source_ref, evidence_type }) => ({ instruction, timestamp: timestamp || null, source_ref: source_ref || null, evidence_type: evidence_type || 'verification_required' })),
        ar_config: edit.ar_config,
      }),
    });
    chooseProcedure(result); setNotice('Changes saved. The procedure still requires expert approval.');
  });
  const review = (action) => act(async () => {
    const result = await request(`/api/procedures/${selected.id}/review`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, expected_updated_at: selected.updated_at }),
    });
    chooseProcedure(result);
    setNotice(action === 'approve' ? 'Procedure approved and published to training.' : 'Procedure rejected. Revise it before requesting another review.');
  });

  const saveProgress = async (payload) => {
    let savedRecord = null;
    await act(async () => {
      const saved = await request('/api/training/progress', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      savedRecord = saved;
      if (saved.certificate) setEarnedCertificate(saved.certificate);
      setNotice(`Record #${saved.id} saved for ${saved.trainee_name}. ${saved.completed_steps}/${saved.total_steps} steps · Quiz ${saved.quiz_score}% · ${saved.completed ? 'Completed' : 'In progress'}${saved.certificate ? ` · Certificate ${saved.certificate.certificate_code}` : ''}`);
    });
    return savedRecord;
  };

  const currentTraining = approved.find((item) => item.id === selected?.id && item.updated_at === selected.updated_at);
  const drafts = procedures.filter((procedure) => procedure.status === 'draft');
  const filteredProcedures = useMemo(() => procedures.filter((procedure) => {
    const matchesStatus = procedureFilter === 'all' || procedure.status === procedureFilter;
    const matchesSearch = `${procedure.title} ${procedure.description}`.toLowerCase().includes(search.toLowerCase());
    return matchesStatus && matchesSearch;
  }), [procedures, procedureFilter, search]);
  const page = PAGE[tab] || PAGE.overview;

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="#overview" onClick={(event) => { event.preventDefault(); setTab(home); }} aria-label="SkillBridge AR home">
        <span className="brand-mark"><span/><span/><span/></span>
        <span className="brand-copy"><strong>SkillBridge</strong><small>INDUSTRIAL KNOWLEDGE</small></span>
      </a>
      <div className="side-caption">WORKSPACE</div>
      <nav className="side-nav" aria-label="Main navigation">
        {NAV.filter(({ id }) => !learner || ['training', 'account'].includes(id)).map(({ id, label, icon: Icon }) => <button key={id} aria-label={label} className={`nav-link ${tab === id || (tab === 'trainingdetail' && id === 'training') ? 'active' : ''}`} onClick={() => setTab(id)}>
          <Icon size={17} strokeWidth={1.8}/><span className="nav-full">{label}</span><span className="nav-short">{shortNav[id] || label}</span>{id === 'review' && drafts.length > 0 && <em>{drafts.length}</em>}
        </button>)}
      </nav>
      <div className="sidebar-bottom">
        <div className="review-seal"><ShieldCheck size={16}/></div>
        <div><strong>Expert-led learning</strong><span>Every SOP needs review</span></div>
      </div>
      <div className="side-version">SKILLBRIDGE AR <span>•</span> WORKSPACE</div>
    </aside>

    <main className="workspace">
      <header className="topbar">
        <div className="mobile-brand"><span className="brand-mark"><span/><span/><span/></span><strong>SkillBridge</strong></div>
        <div className="crumb"><span>WORKSPACE</span><b>/</b><span>{page[1]}</span></div>
        <div className="top-actions">
          <label className="language-select"><span>Language</span><select value={language} disabled={busy} onChange={(event) => { setLanguage(event.target.value); setAnswer(null); }} aria-label="Answer and draft language"><option value="en">EN</option><option value="ja">日本語</option></select></label>
          <span className="connection"><i className={error && errorKind === 'connectivity' ? 'offline' : ''}/>{error && errorKind === 'connectivity' ? 'Offline' : 'Connected'}</span>
          <button className="icon-button" onClick={refresh} aria-label="Refresh data" title="Refresh data"><Activity size={17}/></button>
        </div>
      </header>
      <div className="page-wrap">
        <div className="page-heading">
          <div><div className="overline">{page[1]}</div><h1>{page[0]}</h1></div>
          {tab === 'overview' && <button className="button button-primary" onClick={() => setTab('knowledge')}><Plus size={16}/> Add source</button>}
          {tab === 'trainingdetail' && <button className="button button-quiet" onClick={() => setTab('training')}><ArrowLeft size={16}/> Library</button>}
        </div>

        {error && <div className={`message message-error message-${errorKind}`} role="alert"><XCircle size={17}/><span>{errorKind === 'evidence' && <strong>Evidence check: </strong>}{error}</span><button onClick={refresh}>Refresh data</button></div>}
        {notice && <div className="message message-success" role="status"><CheckCircle2 size={17}/><span>{notice}</span><button aria-label="Dismiss message" onClick={() => setNotice('')}><X size={16}/></button></div>}

        {tab === 'overview' && <Overview sources={sources} procedures={procedures} approved={approved} progress={progress} certificates={certificates} dashboard={dashboard} user={user} onRefresh={refresh} loading={loading} onNavigate={setTab} onChoose={chooseProcedure}/>}
        {tab === 'knowledge' && <Knowledge sources={sources} busy={busy} loading={loading} onUpload={upload} onDraft={createDraft} transcript={transcriptDiagnostic} onInspect={id => { setVideoId(String(id)); setTab('discovery'); }}/>}
        {tab === 'ask' && <Assistant question={question} setQuestion={setQuestion} answer={answer} sourceType={sourceType} setSourceType={setSourceType} language={language} setLanguage={setLanguage} busy={busy} sources={sources} sourceId={askSource} setSourceId={setAskSource} clear={() => setAnswer(null)} onAsk={ask}/>}
        {tab === 'review' && <Review language={language} video={sources.some(s => s.id === selected?.source_id && s.source_type === 'video')} procedures={filteredProcedures} selected={selected} edit={edit} setEdit={setEdit} search={search} setSearch={setSearch} status={procedureFilter} setStatus={setProcedureFilter} busy={busy} onChoose={chooseProcedure} onSave={saveProcedure} onReview={review}/>}
        {tab === 'discovery' && <VideoAnalysisWorkspace key={videoId} sourceId={videoId} setSourceId={setVideoId} sources={sources.filter((source) => source.source_type === 'video')} onDraft={createDraft} externalBusy={busy} onOpenProcedure={(procedure) => { chooseProcedure(procedure); setTab('review'); }}/>}
        {tab === 'account' && <Account user={user} onUser={onUser}/>}
        {tab === 'training' && learner && <TrainingDashboardSummary dashboard={dashboard} loading={loading}/>}
        {tab === 'training' && learner && <CertificatePanel certificates={certificates} loading={loading} onRefresh={refresh} user={user}/>}
        {tab === 'training' && learner && <TrainingHistory records={progress} procedures={approved} loading={loading} onRefresh={refresh}/>}
        {tab === 'training' && <TrainingLibrary procedures={approved} loading={loading} search={search} setSearch={setSearch} onOpen={(procedure) => { chooseProcedure(procedure); setTab('trainingdetail'); }}/>}
        {tab === 'trainingdetail' && (currentTraining
          ? <TrainingDetail trainee={user.username} key={`${selected.id}-${selected.updated_at}`} procedure={currentTraining} busy={busy} onSave={saveProgress} onOpenCertificate={setEarnedCertificate}/>
          : <EmptyState title="Procedure changed or withdrawn" text="Reopen the latest approved instructions in the training library."
              action={<button className="button button-outline" onClick={() => setTab('training')}>Training library</button>}/>)}
        <CertificateModal cert={earnedCertificate} onClose={() => setEarnedCertificate(null)} isAdmin={user.role === 'admin'} onRevoked={(updated) => { setEarnedCertificate(updated); refresh(); }}/>
        <footer className="footer"><span>SKILLBRIDGE AR <i>•</i> KNOWLEDGE CONTINUITY</span><span>Training instructions require local expert verification.</span></footer>
      </div>
    </main>
  </div>;
}

function PageIntro({ title, text, action }) { return <div className="section-intro"><div><h2>{title}</h2><p>{text}</p></div>{action}</div>; }
function SectionHeading({ title, detail, action }) { return <div className="section-heading"><div><h2>{title}</h2>{detail && <p>{detail}</p>}</div>{action}</div>; }
function EmptyState({ icon: Icon = FileText, title, text, action }) { return <div className="empty-state"><span className="empty-icon"><Icon size={19}/></span><strong>{title}</strong><p>{text}</p>{action}</div>; }
function Status({ value }) { return <span className={`status status-${value}`}>{value}</span>; }

function Overview({ sources, procedures, approved, progress, certificates, dashboard, user, onRefresh, loading, onNavigate, onChoose }) {
  const recentProcedures = procedures.slice(0, 5);
  return <>
    <section className="command-banner">
      <div className="command-copy"><span className="banner-label"><span/> KNOWLEDGE OPERATIONS</span><h2>Keep expertise moving.</h2><p>Capture practical know-how, verify it with experienced people, and carry approved guidance onto the floor.</p>
        <div className="banner-actions"><button className="button button-light" onClick={() => onNavigate('knowledge')}><Upload size={15}/> Capture knowledge</button><button className="banner-link" onClick={() => onNavigate('ask')}>Ask a question <ArrowUpRight size={15}/></button></div>
      </div>
      <div className="flow-visual" aria-label="Expert knowledge flows through review into guided training">
        <div className="flow-line"><i/><i/><i/></div>
        <div className="flow-nodes"><div className="flow-node"><span className="flow-icon"><FileText size={17}/></span><b>Capture</b><small>Source knowledge</small></div><div className="flow-node"><span className="flow-icon flow-review"><ShieldCheck size={17}/></span><b>Review</b><small>Expert verified</small></div><div className="flow-node"><span className="flow-icon flow-learn"><Smartphone size={17}/></span><b>Transfer</b><small>Guided practice</small></div></div>
        <div className="flow-foot"><span><i/> Human approval at every release</span><span>01 <b>/</b> 03</span></div>
      </div>
    </section>
    <div className="metric-grid">
      <Metric label="Knowledge sources" value={sources.length} note="Indexed manuals & recordings" icon={FileText}/>
      <Metric label="Procedures" value={procedures.length} note={`${approved.length} approved for learners`} icon={ClipboardCheck}/>
      <Metric label="Recent training records" value={progress.length} note="Up to 100 saves · web and mobile" icon={Activity}/>
      <Metric label="Awaiting review" value={procedures.filter((item) => item.status === 'draft').length} note="Drafts need an expert decision" icon={ShieldAlert} warm/>
    </div>
    <div className="overview-grid">
      <section className="surface"><SectionHeading title="Knowledge sources" detail="Recently added to the library" action={<button className="text-action" onClick={() => onNavigate('knowledge')}>View sources <ArrowRight size={14}/></button>}/>
        {loading ? <SkeletonRows/> : sources.length ? <div className="data-list">{sources.slice(0, 5).map((source) => <div className="data-row" key={source.id}><span className="file-type">{source.source_type === 'video' ? <Video size={16}/> : <FileText size={16}/>}</span><div className="row-content"><strong>{source.filename}</strong><small>{source.source_type === 'video' ? 'VIDEO TRANSCRIPT' : 'PDF DOCUMENT'} <i>·</i> SOURCE {source.id}</small></div><span className="indexed-mark"><Check size={13}/> Indexed</span></div>)}</div> : <EmptyState title="No source material yet" text="Upload a PDF or expert recording to begin capturing knowledge." action={<button className="button button-outline" onClick={() => onNavigate('knowledge')}>Add a source <ArrowRight size={14}/></button>}/>}</section>
      <section className="surface"><SectionHeading title="Procedure activity" detail="Latest drafts and approved SOPs" action={<button className="text-action" onClick={() => onNavigate('review')}>Review queue <ArrowRight size={14}/></button>}/>
        {loading ? <SkeletonRows/> : recentProcedures.length ? <div className="data-list">{recentProcedures.map((procedure) => <button className="data-row procedure-row" key={procedure.id} onClick={() => { onChoose(procedure); onNavigate(procedure.status === 'approved' ? 'training' : 'review'); }}><span className="procedure-mark">{procedure.status === 'approved' ? <BookOpen size={16}/> : <ClipboardCheck size={16}/>}</span><span className="row-content"><strong>{procedure.title}</strong><small>{procedure.steps?.length || 0} steps <i>·</i> SOP {procedure.id}</small></span><Status value={procedure.status}/></button>)}</div> : <EmptyState icon={ClipboardCheck} title="No procedures in the workflow" text="Generate a draft from an indexed source, then review it here." action={<button className="button button-outline" onClick={() => onNavigate('knowledge')}>Browse sources <ArrowRight size={14}/></button>}/>}</section>
    </div>
    <TrainingDashboardSummary dashboard={dashboard} loading={loading}/>
    <CertificatePanel certificates={certificates} loading={loading} onRefresh={onRefresh} user={user}/>
    <TrainingHistory records={progress} procedures={procedures} loading={loading} onRefresh={onRefresh}/>
  </>;
}
function Metric({ label, value, note, icon: Icon, warm }) { return <div className="metric"><div className={`metric-symbol ${warm ? 'warm' : ''}`}><Icon size={17}/></div><span className="metric-label">{label}</span><strong>{value}</strong><small>{note}</small></div>; }
function SkeletonRows() { return <div className="skeleton-list" aria-label="Loading records"><i/><i/><i/></div>; }

function Knowledge({ sources, busy, loading, onUpload, onDraft, transcript, onInspect }) {
  return <>
    <PageIntro title="Bring the source material into one place." text="Index technical documents and expert demonstrations so teams can search, review, and turn them into controlled procedures."/>
    <div className="upload-grid"><UploadCard kind="document" title="PDF manuals" detail="Technical manuals, work instructions, and SOPs" formats="PDF · up to 30 MB" busy={busy} onUpload={onUpload}/><UploadCard kind="video" title="Expert video or audio" detail="Recorded demonstrations and spoken guidance" formats="MP4, MOV, M4V, WEBM, MKV, MP3, WAV, M4A · up to 200 MB" busy={busy} onUpload={onUpload}/></div>
    {transcript && <section className="surface transcript-inspection"><SectionHeading title={`Transcript inspection · ${transcript.filename || 'Video source'}`} detail={`${transcript.segment_count} segments · ${transcript.transcript_characters} characters · ${transcript.detected_language || 'language unknown'}${transcript.language_probability != null ? ` · ${(transcript.language_probability * 100).toFixed(0)}% language confidence` : ''}`}/><p className="transcript-caveat">Language confidence identifies the likely spoken language; it does not verify transcript accuracy or technical terminology.</p>{transcript.warning && <div className="review-callout"><ShieldAlert size={16}/><span>{transcript.warning} Re-upload the source with the correct language or review the transcript before drafting.</span></div>}<div className="transcript-segments">{transcript.segments.map((segment, index) => <p key={index}><span>{segment.source_ref}</span>{segment.text}</p>)}</div></section>}
    <section className="surface source-library"><SectionHeading title="Source library" detail={`${sources.length} indexed ${sources.length === 1 ? 'source' : 'sources'}`}/>
      {loading ? <SkeletonRows/> : sources.length ? <div className="table-wrap"><table className="data-table"><thead><tr><th>Source</th><th>Type</th><th>Identifier</th><th>Added</th><th/></tr></thead><tbody>{sources.map((source) => <tr key={source.id}><td><span className="table-file">{source.source_type === 'video' ? <Video size={16}/> : <FileText size={16}/>}<strong>{source.filename}</strong></span></td><td><span className="type-label">{source.source_type}</span></td><td className="muted-cell">SRC-{String(source.id).padStart(4, '0')}</td><td className="muted-cell">{source.created_at ? new Date(source.created_at).toLocaleDateString() : '—'}</td><td>{source.source_type === 'video' && <button className="text-action" onClick={() => onInspect(source.id)}>Inspect recording</button>}
      <DraftControls source={source} busy={busy} onDraft={onDraft}/></td></tr>)}</tbody></table></div> : <EmptyState title="Your source library is empty" text="Choose a PDF or recording above. Processing status will be shown after the API confirms indexing."/>}
    </section>
  </>;
}
function VideoAnalysisWorkspace({ sourceId, setSourceId, sources, onDraft, onOpenProcedure, externalBusy = false }) {
  const selected = sources.find(row => String(row.id) === sourceId);
  const audio = /\.(wav|mp3|m4a)$/i.test(selected?.filename || '');
  const [analysis, setAnalysis] = useState(null);
  const [timeline, setTimeline] = useState([]);
  const [drafts, setDrafts] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draftingFullSop, setDraftingFullSop] = useState(false);
  const [generatedVideoSop, setGeneratedVideoSop] = useState(null);

  const sequence = useRef(0);
  const load = async (id, poll = false) => {
    if (!id) return;
    const serial = ++sequence.current;
    try {
      const status = await request('/api/sources/' + id + '/video-analysis');
      if (serial !== sequence.current) return;
      setAnalysis(status);
      if (poll && ['running', 'pending'].includes(status.status) &&
          status.progress === analysis?.progress && status.run_id === analysis?.run_id) return;
      const events = await request('/api/sources/' + id + '/evidence-timeline');
      if (serial !== sequence.current) return;
      setTimeline(events);
      if (!poll) {
        const saved = await request('/api/sources/' + id + '/video-sop-drafts');
        if (serial === sequence.current) setDrafts(saved.video_sop_drafts || []);
      }
      if (serial === sequence.current) setError('');
    } catch (err) {
      if (serial === sequence.current) setError(err.message);
    }
  };
  useEffect(() => {
    load(sourceId);
    return () => { sequence.current++; };
  }, [sourceId]);
  const start = async (force = false) => {
    if (force && !window.confirm('Run visual analysis again? Earlier notes and procedures will be preserved.')) return;
    setBusy(true);
    setError('');
    try {
      await request('/api/sources/' + sourceId + '/video-analysis' + (force ? '?force=true' : ''), { method: 'POST' });
      await load(sourceId);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  const running = ['pending','running','extracting_frames','analysing_frames','aligning_evidence','indexing'].includes(analysis?.status);
  useEffect(() => {
    if (!running || busy || draftingFullSop) return;
    const timer = setTimeout(() => load(sourceId, true), 4000);
    return () => clearTimeout(timer);
  }, [sourceId, analysis, running, busy, draftingFullSop, error]);
  const metrics = analysis?.metrics || {};
  const budgetOnly = analysis?.status === 'partially_completed' && metrics.candidate_windows_not_detailed > 0 && !metrics.failed_detailed_frames;
  const fullDraft = generatedVideoSop || drafts[0] || null;
  const draftManifest = fullDraft?.generation?.evidence_manifest || fullDraft?.evidence_manifest || [];
  const draftWarnings = [...(fullDraft?.procedure?.warnings || fullDraft?.warnings || []), ...(fullDraft?.generation?.coverage_warnings || [])]
    .filter((warning, index, items) => items.findIndex((item) => displayValue(item) === displayValue(warning)) === index);
  const draftEvidenceCounts = fullDraft?.generation?.evidence_counts || {
    transcript_segments: draftManifest.filter((item) => ['transcript_chunk', 'window_transcript'].includes(item.kind)).length,
  };
  const generateFullVideoSop = async () => {
    if (!sourceId || draftingFullSop || externalBusy) return;
    setDraftingFullSop(true);
    setError('');
    try {
      await onDraft(Number(sourceId), { open: false, onCreated: setGeneratedVideoSop });
      await load(sourceId);
    } catch (err) {
      setError(err.message);
    } finally {
      setDraftingFullSop(false);
    }
  };

  return <>
    <PageIntro title="Review a recording and capture decisions." text="Inspect sampled moments and record the cues behind a decision. Only the timestamped transcript goes into the SOP generator."/>
    <section className="surface discovery-toolbar">
      <label className="form-control"><span>VIDEO SOURCE</span>
        <select value={sourceId} disabled={busy || draftingFullSop} onChange={event => setSourceId(event.target.value)}>
          <option value="">Select a recording</option>
          {sources.map(source => <option key={source.id} value={source.id}>{source.filename} · source {source.id}</option>)}
        </select>
      </label>
      {selected && !audio && <button className="button button-primary" disabled={busy || running || !analysis}
        onClick={() => start(analysis?.status === 'completed')}>
        <BrainCircuit size={15}/>{busy || running ? 'Analyzing…' : analysis?.status === 'completed' ? 'Run new analysis' :
          budgetOnly ? 'Check updated budget' : ['failed','partially_completed'].includes(analysis?.status) ? 'Resume analysis' : 'Analyze video'}
      </button>}
    </section>
    {error && <div className="message message-error" role="alert"><XCircle size={15}/>{error}
      <button onClick={() => load(sourceId)}>Retry</button></div>}
    {selected && <>
      {analysis && !audio && analysis.status !== 'not_started' && <div className="analysis-progress" role="status">
        <strong>{analysis.status === 'completed' ? 'Analysis complete' :
          analysis.status.replaceAll('_', ' ') + ' · ' + analysis.stage.replaceAll('_', ' ')} · {analysis.progress}%</strong>
        <div><i style={{ width: analysis.progress + '%' }}/></div>
        <small>Run {analysis.run_id || 'pending'} · {metrics.motion_scan_samples ?? 0} motion samples · {metrics.candidate_count ?? 0} candidates
          {' · '}{metrics.detailed_frames_completed ?? 0}/{metrics.detailed_frames_selected ?? 0} planned samples
          {metrics.uniform_detail_samples > 0 && ' (' + metrics.uniform_detail_samples + ' uniform)'}
          {' · '}{metrics.detailed_windows_covered ?? 0}/{metrics.detailed_windows_planned ?? metrics.windows_selected ?? 0} planned windows
          {' · '}{metrics.candidate_windows_screened_out ?? 0} screened out · {metrics.candidate_windows_not_detailed ?? 0} unresolved
        </small>
        {analysis.error && <p>{analysis.error}</p>}
        {budgetOnly && <p>Inspect gaps in the timeline. Ask the operator to increase the detail frame budget before checking again.</p>}
        {analysis.warnings?.map((warning, index) => <p key={index}>{warning}</p>)}
        <details><summary>Sampling details</summary>
          <p>{analysis.model} · {metrics.motion_scan_fps?.toFixed(2) || '—'} scan fps · {metrics.candidate_baseline_interval_seconds || '—'} s baseline
            {' · '}{metrics.contact_candidates ?? 0} screening images · {metrics.detail_frame_budget_ceiling ?? '—'} frame limit
            {' · '}{metrics.vision_requests_completed ?? 0} successful requests</p>
          <p>Completion measures the processing plan. Movement between samples can be missed.</p>
        </details>
      </div>}
      <VideoEvidence sourceId={sourceId} analysis={analysis} entries={timeline} audio={audio}/>
      <section className="surface video-sop-workspace">
        <SectionHeading title="Full-video SOP draft" detail={`Source ${sourceId} · transcript-only generation. ${analysis?.run_id ? `Analysis run ${analysis.run_id} is retained for inspection separately.` : 'Video analysis is optional and does not gate drafting.'}`}/>
        {fullDraft && <article className="expert-question video-sop-result"><div className="question-meta"><span>Full-video draft · version {fullDraft.generation?.version ?? fullDraft.version}</span><Status value={fullDraft.status || fullDraft.procedure?.status || 'draft'}/>{(fullDraft.generation?.run_id ?? fullDraft.run_id) != null && <span>Analysis provenance run {fullDraft.generation?.run_id ?? fullDraft.run_id}</span>}</div><strong>{fullDraft.title || fullDraft.procedure?.title}</strong><p>{fullDraft.description || fullDraft.procedure?.description}</p>{draftWarnings.map((warning, index) => <div className="review-callout" key={index}><ShieldAlert size={15}/><span>{displayValue(warning)}</span></div>)}<small>{Object.entries(draftEvidenceCounts).map(([key, value]) => `${key.replaceAll('_', ' ')}: ${value}`).join(' · ')}</small>{draftManifest.length > 0 && <details className="draft-evidence"><summary>Supporting transcript references ({draftManifest.length})</summary><ul>{draftManifest.map((item, index) => <li key={`${item.kind}-${item.id}-${index}`}><span>{item.kind.replaceAll('_', ' ')}</span><a href="#video-evidence">{item.source_ref}</a>{item.timestamp && <small>{item.timestamp}</small>}</li>)}</ul></details>}<button className="button button-outline button-small" disabled={externalBusy} onClick={() => onOpenProcedure(fullDraft.procedure || fullDraft)}><ClipboardCheck size={14}/> Open in SOP review</button></article>}
        {drafts.slice(1).map((item) => <article className="legacy-proposal" key={`video-sop-${item.version}`}><b>Version {item.version} · {item.procedure.status}</b><span>{item.procedure.title} {item.run_id && '· run ' + item.run_id}</span><button className="button button-outline button-small" onClick={() => onOpenProcedure(item.procedure)}>Open version</button></article>)}
        <div className="discovery-sop"><div><b>Generate Full Video SOP Draft</b><p>Uses only this video’s timestamped transcript. Visual analysis is displayed above for inspection and never changes the draft. Drafts remain unapproved; unchanged transcripts reuse their existing version.</p></div><button className="button button-primary" disabled={busy || externalBusy || draftingFullSop || !sourceId} onClick={generateFullVideoSop}>{draftingFullSop || externalBusy ? <><span className="spinner"/> Generating…</> : <><ClipboardCheck size={15}/> Generate Full Video SOP Draft</>}</button></div>
      </section>
    </>}
  </>;
}

function UploadCard({ kind, title, detail, formats, busy, onUpload }) {
  const [file, setFile] = useState(null);
  const [language, setLanguage] = useState('auto');
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef(null);
  const accept = kind === 'document' ? '.pdf,application/pdf' : '.mp4,.mov,.m4v,.webm,.mkv,.mp3,.wav,.m4a,video/*,audio/*';
  const validFile = (chosen) => {
    if (!chosen) return;
    const allowed = kind === 'document' ? chosen.name.toLowerCase().endsWith('.pdf') : /\.(mp4|mov|m4v|webm|mkv|mp3|wav|m4a)$/i.test(chosen.name);
    setFile(allowed ? chosen : null);
  };
  return <section className="upload-panel">
    <div className="upload-heading"><span className={`upload-glyph ${kind}`} >{kind === 'video' ? <Video size={19}/> : <FileText size={19}/>}</span><div><h3>{title}</h3><p>{detail}</p></div></div>
    <button className={`drop-zone ${dragging ? 'dragging' : ''}`} type="button" onClick={() => inputRef.current?.click()} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(event) => { event.preventDefault(); setDragging(false); validFile(event.dataTransfer.files?.[0]); }}>
      <span className="drop-icon"><ArrowDownToLine size={18}/></span><strong>{file ? file.name : 'Choose a file or drop it here'}</strong><small>{file ? `${(file.size / 1024 / 1024).toFixed(1)} MB · Ready to upload` : formats}</small>
      <input ref={inputRef} type="file" accept={accept} onChange={(event) => validFile(event.target.files?.[0])} aria-label={`Choose ${kind === 'video' ? 'video or audio' : 'PDF'} file`}/>
    </button>
    {kind === 'video' && <label className="form-control compact-control"><span>TRANSCRIPTION LANGUAGE</span><select value={language} onChange={(event) => setLanguage(event.target.value)}><option value="auto">Auto-detect</option><option value="en">English</option><option value="ja">Japanese · 日本語</option></select></label>}
    <div className="upload-footer"><span><ShieldCheck size={14}/> Processing confirmed by API</span><button className="button button-primary" disabled={!file || busy} onClick={() => onUpload(kind, file, language)}>{busy ? <><span className="spinner"/> Processing…</> : <><Upload size={15}/>{kind === 'video' ? 'Upload & transcribe' : 'Upload & index'}</>}</button></div>
  </section>;
}

function Assistant({ question, setQuestion, answer, sourceType, setSourceType, language, setLanguage, busy, sources, sourceId, setSourceId, clear, onAsk }) {
  const choices = sources.filter(item => sourceType === 'all' || item.source_type === sourceType);
  const change = (update) => (event) => { update(event.target.value); clear(); };
  return <>
    <PageIntro title="Search manuals and spoken instructions" text="Ask in English or Japanese. Choose a file to focus the answer, then open the cited text to check it."/>
    <form className="assistant-composer surface" onSubmit={onAsk}>
      <label className="form-control question-control"><span>YOUR QUESTION</span>
        <textarea rows="4" value={question} disabled={busy} onChange={change(setQuestion)} maxLength={1000}
          placeholder="Ask about an inspection, setup sequence, or documented precaution…"/>
        <small>{question.length}/1000</small>
      </label>
      <div className="composer-bottom">
        <div className="filters">
          <label className="form-control compact-control"><span>SOURCE TYPE</span>
            <select value={sourceType} disabled={busy} onChange={change(value => { setSourceType(value); setSourceId(''); })}>
              <option value="all">All sources</option><option value="document">PDF manuals</option><option value="video">Transcripts</option>
            </select>
          </label>
          <label className="form-control compact-control"><span>SOURCE FILE</span>
            <select value={sourceId} disabled={busy || !choices.length} onChange={change(setSourceId)}>
              <option value="">All matching files</option>
              {choices.map(s => <option key={s.id} value={s.id}>#{s.id} · {s.filename}</option>)}
            </select>
          </label>
          <label className="form-control compact-control"><span>RESPONSE LANGUAGE</span>
            <select value={language} disabled={busy} onChange={change(setLanguage)}>
              <option value="en">English</option><option value="ja">Japanese · 日本語</option>
            </select>
          </label>
        </div>
        <button className="button button-primary" disabled={busy || question.trim().length < 3 || !choices.length}>
          {busy ? <><span className="spinner"/> Checking evidence…</> : <><Search size={16}/> Search knowledge</>}
        </button>
      </div>
      {!choices.length && <p className="inline-hint">No matching sources. Change the filter or upload material.</p>}
    </form>
    {answer && <Answer result={answer}/>}
  </>;
}

function Review({ language, video, procedures, selected, edit, setEdit, search, setSearch, status, setStatus, busy, onChoose, onSave, onReview }) {
  const updateStep = (index, key, value) => setEdit((state) => ({ ...state, steps: state.steps.map((step, stepIndex) => stepIndex === index ? { ...step, [key]: value } : step) }));
  const dirty = selected && edit && JSON.stringify(procedureEditor(selected)) !== JSON.stringify(edit);
  const changeReview = (action) => {
    if (!selected || dirty) return;
    const prompt = action === 'approve' ? 'Approve this procedure and make it available in the training library?' : 'Reject this procedure? It will not be available to learners.';
    if (window.confirm(prompt)) onReview(action);
  };
  return <>
    <PageIntro title="A human review step protects the training library." text="Inspect draft instructions and their source mapping. Approval publishes the procedure; editing an approved procedure returns it to draft under the existing API rules."/>
    <div className="review-layout"><aside className="surface review-queue"><SectionHeading title="Procedure queue" detail={`${procedures.length} matching records`}/><div className="queue-controls"><label className="search-field"><Search size={15}/><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Find a procedure" aria-label="Search procedures"/></label><select aria-label="Filter by status" value={status} onChange={(event) => setStatus(event.target.value)}><option value="all">All statuses</option><option value="draft">Draft</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select></div>
      <div className="queue-list">{procedures.map((procedure) => <button className={`queue-record ${selected?.id === procedure.id ? 'selected' : ''}`} key={procedure.id} onClick={() => onChoose(procedure)}><span className="queue-record-top"><span>SOP {procedure.id}</span><Status value={procedure.status}/></span><strong>{procedure.title}</strong><small>{procedure.steps?.length || 0} procedure steps</small></button>)}{procedures.length === 0 && <EmptyState icon={ClipboardCheck} title="Nothing in this queue" text="Generate a draft from an indexed source or adjust the filters."/>}</div>
    </aside>
    <section className="surface review-editor">{selected && edit ? <>
      <div className="editor-top"><div><span className="overline">PROCEDURE {selected.id} · {selected.status.toUpperCase()}</span><h2>{selected.status === 'draft' ? 'Review draft' : 'Procedure details'}</h2></div><Status value={selected.status}/></div>
      <div className="review-callout"><ShieldCheck size={17}/><span>Compare each instruction with its cited source. Only approve information verified by a qualified expert.</span></div>
      {video && <ReviewerNotes key={selected.source_id} sourceId={selected.source_id}/>}
      <label className="form-control"><span>PROCEDURE TITLE</span><input value={edit.title} onChange={(event) => setEdit({ ...edit, title: event.target.value })}/></label>
      <label className="form-control"><span>DESCRIPTION</span><textarea rows="3" value={edit.description} onChange={(event) => setEdit({ ...edit, description: event.target.value })}/></label>
      <div className="editor-columns"><label className="form-control"><span>REQUIRED TOOLS <i>· one per line</i></span><textarea rows="4" value={edit.toolsText} onChange={(event) => setEdit({ ...edit, toolsText: event.target.value })} placeholder="Verify tools against the source"/></label><label className="form-control"><span>SAFETY NOTES <i>· one per line</i></span><textarea rows="4" value={edit.warningsText} onChange={(event) => setEdit({ ...edit, warningsText: event.target.value })} placeholder="Confirm warnings with an expert"/></label></div>
      <div className="steps-editor-heading"><div><h3>Procedure steps</h3><p>Source references stay attached to their step when you edit.</p></div><button className="button button-outline button-small" onClick={() => setEdit((state) => ({ ...state, steps: [...state.steps, { instruction: '', timestamp: null, source_ref: null }] }))}><Plus size={14}/> Add step</button></div>
      <div className="steps-editor">{edit.steps.map((step, index) => <div className="edit-step" key={`${selected.id}-${index}`}><span className="step-index">{String(index + 1).padStart(2, '0')}</span><div className="step-edit-fields"><label className="sr-only" htmlFor={`step-${index}`}>Step {index + 1} instruction</label><textarea id={`step-${index}`} rows="2" value={step.instruction || ''} onChange={(event) => updateStep(index, 'instruction', event.target.value)} placeholder="Enter the reviewed instruction"/><div className="step-source-fields"><label>Source reference<input value={step.source_ref || ''} onChange={(event) => updateStep(index, 'source_ref', event.target.value || null)} placeholder="Manual page or video reference"/></label><label>Timestamp<input value={step.timestamp || ''} onChange={(event) => updateStep(index, 'timestamp', event.target.value || null)} placeholder="e.g. 01:24"/></label></div><label className="evidence-kind">Evidence classification<select value={step.evidence_type || 'verification_required'} onChange={(event) => updateStep(index, 'evidence_type', event.target.value)}><option value="source_supported">Source supported</option><option value="visual_observation">Visual observation</option><option value="expert_confirmed">Expert confirmed</option><option value="approved_sop_reference">Approved SOP reference</option><option value="ai_inferred">AI inferred</option><option value="verification_required">Verification required</option></select></label>
        <StepPassage key={JSON.stringify([selected.source_id, step.source_ref])} sourceId={selected.source_id} reference={step.source_ref}/>
      </div><button className="icon-button remove-step" aria-label={`Remove step ${index + 1}`} onClick={() => setEdit((state) => ({ ...state, steps: state.steps.filter((_, stepIndex) => stepIndex !== index) }))}><X size={15}/></button></div>)}{edit.steps.length === 0 && <p className="no-steps">Add a step after checking the source material.</p>}</div>
      <ArConfigEditor value={edit.ar_config} onChange={(ar_config) => setEdit({ ...edit, ar_config })}/>
      {dirty && <p role="status" className="review-hint">Save your edits before approving or rejecting this procedure.</p>}
      <div className="editor-actions"><button className="button button-outline" onClick={onSave} disabled={busy || !dirty || !edit.title.trim()}>{busy ? <span className="spinner"/> : <Check size={15}/>} Save changes</button><span className="action-spacer"/>{selected.status !== 'approved' && <button className="button button-danger-outline" onClick={() => changeReview('reject')} disabled={busy || dirty}><XCircle size={15}/> Reject</button>}<button className="button button-primary" onClick={() => changeReview('approve')} disabled={busy || dirty || !edit.title.trim() || selected.status === 'approved' || !edit.steps.length || edit.steps.some((step) => !step.instruction?.trim())}><ShieldCheck size={16}/> Approve & publish</button></div>
      <QuizEditor key={`${selected.id}-${selected.updated_at}`} procedure={selected} language={language} externalBusy={busy}/>
    </> : <EmptyState icon={ClipboardCheck} title="Select a procedure to review" text="Drafts, approved procedures, and rejected items are listed here."/>}</section></div>
  </>;
}

function TrainingLibrary({ procedures, loading, search, setSearch, onOpen }) {
  const list = procedures.filter((item) => `${item.title} ${item.description}`.toLowerCase().includes(search.toLowerCase()));
  return <>
    <PageIntro title="Guidance that has passed expert review." text="Only approved procedures are available to learners. Open a procedure to work through its steps, complete the knowledge check, earn a completion record, and launch AR guidance."/>
    <div className="library-toolbar"><label className="search-field"><Search size={16}/><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search approved procedures" aria-label="Search approved procedures"/></label><span><ShieldCheck size={15}/> {procedures.length} approved</span></div>
    {loading ? <div className="surface"><SkeletonRows/></div> : list.length ? <div className="training-list">{list.map((procedure) => <article className="training-record" key={procedure.id}><div className="training-record-main"><div className="training-record-meta"><Status value="approved"/><span>SOP {procedure.id}</span>{procedure.completion?.completed_current_revision && <span className="meta-pill good"><Award size={12}/> Completed · {procedure.completion.latest_certificate_code}</span>}{procedure.completion?.needs_retraining && <span className="meta-pill warn"><ShieldAlert size={12}/> New revision — retraining needed</span>}</div><h2>{procedure.title}</h2><p>{procedure.description}</p><div className="procedure-facts"><span><ClipboardCheck size={14}/>{procedure.steps?.length || 0} steps</span><span><Wrench size={14}/>{procedure.tools?.length || 0} tools</span><span><ShieldAlert size={14}/>{procedure.warnings?.length || 0} safety notes</span><span><Gauge size={14}/>{procedure.assessment?.mode === 'procedure' ? `${procedure.assessment.question_count} quiz questions (≥${procedure.assessment.pass_score}%)` : 'Escalation check'}</span></div></div><button className="button button-outline" onClick={() => onOpen(procedure)}>{procedure.checkpoint ? "Resume training" : procedure.completion?.needs_retraining ? "Retrain now" : "Open training"} <ArrowRight size={15}/></button></article>)}</div> : <section className="surface"><EmptyState icon={BookOpen} title={procedures.length ? 'No matching procedures' : 'No approved procedures yet'} text={procedures.length ? 'Try a different title or description.' : 'Reviewed and approved procedures will appear here for learners.'}/></section>}
  </>;
}

function TrainingDetail({ procedure, trainee, busy, onSave, onOpenCertificate }) {
  const saved = procedure.checkpoint;
  const [index, setIndex] = useState(saved?.step ?? 0);
  const [checked, setChecked] = useState(saved?.reviewed ?? []);
  const [quizAnswers, setQuizAnswers] = useState(saved?.quiz_answers || {});
  const [attempt, setAttempt] = useState(null);
  const [legacyChoice, setLegacyChoice] = useState(answers[saved?.answer] || '');
  const [legacySubmitted, setLegacySubmitted] = useState(Boolean(saved?.answer));
  const [lastCert, setLastCert] = useState(null);
  const saveIdRef = useRef(createClientSaveId());

  const resetSaveId = () => { saveIdRef.current = createClientSaveId(); };
  const steps = procedure.steps || [];
  const current = steps[index];
  const percent = steps.length ? Math.round((checked.length / steps.length) * 100) : 0;
  const payload = buildTrainingPayload({
    procedure,
    trainee,
    reviewed: checked,
    stepIndex: index,
    assessment: procedure.assessment,
    quizAnswers,
    attempt,
    legacyAnswer: legacyChoice,
    legacySubmitted,
    clientSaveId: saveIdRef.current,
  });
  const arLink = buildArLink(
    AR_URL,
    procedure,
    index,
    steps.length,
    current?.instruction || 'Follow the approved procedure.',
    displayValue(procedure.warnings?.[0]) || 'Follow site safety requirements.',
  );

  const handleSave = async () => {
    const result = await onSave(payload);
    if (result) {
      if (result.certificate) setLastCert(result.certificate);
      resetSaveId();
    }
  };

  return <div className="training-detail"><div className="training-detail-title"><div><span className="status status-approved">APPROVED PROCEDURE</span><h2>{procedure.title}</h2><p>{procedure.description}</p></div><span className="detail-id">SOP {procedure.id}</span></div>
    {procedure.completion?.needs_retraining && <div className="review-callout"><ShieldAlert size={16}/><span>This procedure was updated after your previous completion. Complete all steps and the assessment to earn a current completion record.</span></div>}
    {lastCert && <div className="cert-earned-banner" role="status">
      <div><Award size={18}/><span><strong>Completion record issued:</strong> <code>{lastCert.certificate_code}</code> · Score {lastCert.score}%</span></div>
      <button type="button" className="button button-outline button-small" onClick={() => onOpenCertificate?.(lastCert)}>View / print certificate</button>
    </div>}
    <div className="training-detail-grid"><section className="surface instruction-panel"><div className="step-overview"><div><span className="overline">CURRENT INSTRUCTION</span><strong>Step {steps.length ? index + 1 : 0} <i>/</i> {steps.length}</strong></div><div className="progress-copy">{percent}% reviewed</div></div><div className="progress-track"><span style={{ width: `${percent}%` }}/></div>
      {current ? <div className="active-instruction"><span className="active-step-num">{String(index + 1).padStart(2, '0')}</span><div><span className="overline">INSTRUCTION · {(current.evidence_type || 'verification_required').replaceAll('_', ' ').toUpperCase()}</span><p>{current.instruction}</p>{(current.timestamp || current.source_ref) && <div className="instruction-source"><FileText size={14}/><span>{current.source_ref || 'Source reference'}{current.timestamp ? ` · ${current.timestamp}` : ''}</span></div>}</div></div> : <EmptyState title="No procedure steps" text="Return to the review studio to check this procedure."/>}
      <label className="training-check"><input type="checkbox" checked={checked.includes(index)} disabled={!current} onChange={(event) => { resetSaveId(); setChecked(event.target.checked ? [...checked, index] : checked.filter((value) => value !== index)); }}/><span className="fake-check"><Check size={13}/></span>I have reviewed this instruction</label>
      <div className="step-navigation"><button className="button button-outline" disabled={index === 0} onClick={() => setIndex(index - 1)}><ArrowLeft size={15}/> Previous</button><span>{checked.length} of {steps.length} steps reviewed</span><button className="button button-dark" disabled={index >= steps.length - 1} onClick={() => setIndex(index + 1)}>Next step <ArrowRight size={15}/></button></div>
      <a className="ar-launch" href={arLink} target="_blank" rel="noreferrer"><span className="ar-launch-icon"><Smartphone size={19}/></span><span><strong>Open AR guidance · {procedure.ar_config?.target_name || 'Station target'}</strong><small>{procedure.ar_config?.placement_hint || 'View the active step in the configured AR experience'}</small></span><ArrowUpRight size={17}/></a>
    </section>
    <aside className="training-aside"><section className="surface aside-section"><div className="aside-title"><Wrench size={16}/><h3>Required tools</h3></div>{procedure.tools?.length ? <ul className="plain-list">{procedure.tools.map((tool, item) => <li key={item}>{displayValue(tool)}</li>)}</ul> : <p className="aside-empty">No tools listed.</p>}</section>
      <section className="surface aside-section safety-section"><div className="aside-title"><ShieldAlert size={16}/><h3>Safety notes</h3></div>{procedure.warnings?.length ? <ul className="plain-list">{procedure.warnings.map((warning, item) => <li key={item}>{displayValue(warning)}</li>)}</ul> : <p className="aside-empty">No additional notes listed. Follow local safety requirements.</p>}<small>Stop and ask an expert if conditions differ from this approved procedure.</small></section>
      <AssessmentRunner
        procedure={procedure}
        quizAnswers={quizAnswers}
        setQuizAnswers={(next) => { resetSaveId(); setQuizAnswers(next); }}
        attempt={attempt}
        setAttempt={(next) => { resetSaveId(); setAttempt(next); }}
        legacyChoice={legacyChoice}
        setLegacyChoice={(next) => { resetSaveId(); setLegacyChoice(next); }}
        legacySubmitted={legacySubmitted}
        setLegacySubmitted={setLegacySubmitted}
        onJumpStep={(stepIdx) => setIndex(stepIdx)}
        disabled={busy}
      />
      <p className="save-hint">Saving as <strong>{trainee}</strong> · visible to your reviewers</p>
      <p className="save-hint" aria-live="polite">{payload.completed
        ? 'Ready to save as completed and issue your completion record.'
        : 'Saving will record partial progress for cross-device resume. Review every step and pass the knowledge check to complete training.'}</p>
      <button className="button button-primary save-progress" disabled={busy || !steps.length} onClick={handleSave}>
        {busy ? <><span className="spinner"/> Saving…</> : <><CheckCircle2 size={16}/> Save training progress</>}
      </button>
    </aside></div>
  </div>;
}
