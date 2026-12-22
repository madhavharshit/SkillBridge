import React, { useEffect, useState } from 'react';
import { BrainCircuit, Check, Gauge, Plus, ShieldCheck, Smartphone, X } from 'lucide-react';
import { request, send } from './client.js';

const blankQuestion = (index) => ({
  id: `q${index + 1}`,
  prompt: '',
  options: [
    { id: 'a', text: '' },
    { id: 'b', text: '' },
    { id: 'c', text: '' },
  ],
  correct_option_id: 'a',
  explanation: '',
  concept: '',
  step_index: null,
  source_ref: null,
});

export function ArConfigEditor({ value, onChange }) {
  const [targets, setTargets] = useState([{ file: 'DrillMachine.mind', label: 'Drill Machine (default)' }]);
  useEffect(() => {
    request('/api/ar/targets').then((res) => {
      if (Array.isArray(res.targets) && res.targets.length) setTargets(res.targets);
    }).catch(() => {});
  }, []);
  const cfg = value || {
    target_name: 'Training Station Target',
    target_file: 'DrillMachine.mind',
    placement_hint: 'Point the camera at the printed station marker.',
    fallback_note: 'If camera tracking is unavailable, switch to step-card view or return to the training screen.',
  };
  const set = (key, next) => onChange({ ...cfg, [key]: next });
  const hasFile = targets.some((t) => t.file === cfg.target_file);
  return <details className="ar-config-panel">
    <summary><Smartphone size={14}/> AR station target settings · <span>{cfg.target_name} ({cfg.target_file})</span></summary>
    <p className="panel-note">Configure the compiled MindAR marker and placement guidance shown when learners open AR. Save procedure changes to apply.</p>
    <div className="editor-columns">
      <label className="form-control"><span>STATION TARGET NAME</span>
        <input value={cfg.target_name || ''} maxLength={120} onChange={(e) => set('target_name', e.target.value)}
          placeholder="e.g. Drill Press Station A"/>
      </label>
      <label className="form-control"><span>COMPILED TARGET FILE (.mind)</span>
        <select value={cfg.target_file || 'DrillMachine.mind'} onChange={(e) => set('target_file', e.target.value)}>
          {targets.map((t) => <option key={t.file} value={t.file}>{t.label} · {t.file}</option>)}
          {!hasFile && cfg.target_file && <option value={cfg.target_file}>{cfg.target_file}</option>}
        </select>
      </label>
    </div>
    <label className="form-control"><span>MARKER PLACEMENT HINT</span>
      <input value={cfg.placement_hint || ''} maxLength={240} onChange={(e) => set('placement_hint', e.target.value)}
        placeholder="Where the printed target card is mounted on the station"/>
    </label>
    <label className="form-control"><span>CAMERA FALLBACK NOTE</span>
      <input value={cfg.fallback_note || ''} maxLength={240} onChange={(e) => set('fallback_note', e.target.value)}
        placeholder="Guidance when camera tracking is unavailable"/>
    </label>
  </details>;
}

export default function QuizEditor({ procedure, language = 'en', externalBusy = false }) {
  const [state, setState] = useState(null);
  const [passScore, setPassScore] = useState(80);
  const [quizLang, setQuizLang] = useState(language);
  const [questions, setQuestions] = useState([]);
  const [draftCount, setDraftCount] = useState(3);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dirty, setDirty] = useState(false);

  const load = async () => {
    if (!procedure?.id) return;
    setError('');
    try {
      const data = await request(`/api/procedures/${procedure.id}/quiz`);
      setState(data);
      const editable = data.draft || data.active;
      if (editable) {
        setPassScore(editable.pass_score ?? 80);
        setQuizLang(editable.language || language);
        setQuestions((editable.questions || []).map((q) => ({
          ...q,
          options: (q.options || []).map((o) => ({ ...o })),
        })));
      } else {
        setPassScore(80);
        setQuizLang(language);
        setQuestions([]);
      }
      setDirty(false);
    } catch (err) {
      setError(err.message);
    }
  };

  useEffect(() => { load(); }, [procedure?.id, procedure?.updated_at]);

  const updateQ = (idx, patch) => {
    setDirty(true);
    setQuestions((rows) => rows.map((q, i) => (i === idx ? { ...q, ...patch } : q)));
  };
  const updateOption = (qIdx, optIdx, text) => {
    setDirty(true);
    setQuestions((rows) => rows.map((q, i) => (i === qIdx
      ? { ...q, options: q.options.map((o, oi) => (oi === optIdx ? { ...o, text } : o)) }
      : q)));
  };
  const addOption = (qIdx) => {
    setDirty(true);
    setQuestions((rows) => rows.map((q, i) => {
      if (i !== qIdx || q.options.length >= 5) return q;
      const nextId = String.fromCharCode('a'.charCodeAt(0) + q.options.length);
      return { ...q, options: [...q.options, { id: nextId, text: '' }] };
    }));
  };
  const removeOption = (qIdx, optIdx) => {
    setDirty(true);
    setQuestions((rows) => rows.map((q, i) => {
      if (i !== qIdx || q.options.length <= 2) return q;
      const next = q.options.filter((_, oi) => oi !== optIdx);
      const correct = next.some((o) => o.id === q.correct_option_id) ? q.correct_option_id : next[0].id;
      return { ...q, options: next, correct_option_id: correct };
    }));
  };

  const draftWithAi = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const saved = await send(`/api/procedures/${procedure.id}/quiz/draft`, {
        expected_updated_at: procedure.updated_at,
        language: quizLang,
        question_count: Number(draftCount),
      });
      setPassScore(saved.pass_score);
      setQuestions(saved.questions || []);
      setDirty(false);
      await load();
      setNotice('AI draft assessment generated. Verify every question, option and answer key before approving.');
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  const saveDraft = async () => {
    setBusy(true); setError(''); setNotice('');
    try {
      const payload = {
        expected_updated_at: procedure.updated_at,
        pass_score: Number(passScore),
        language: quizLang,
        questions: questions.map((q, i) => ({
          id: q.id || `q${i + 1}`,
          prompt: q.prompt,
          options: q.options,
          correct_option_id: q.correct_option_id,
          explanation: q.explanation || '',
          concept: q.concept || '',
          step_index: q.step_index === '' || q.step_index === null || q.step_index === undefined ? null : Number(q.step_index),
          source_ref: q.source_ref || null,
        })),
      };
      await send(`/api/procedures/${procedure.id}/quiz`, payload, 'PUT');
      setDirty(false);
      await load();
      setNotice('Draft assessment saved. Approve it to activate for this procedure revision.');
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  const approveQuiz = async () => {
    if (!state?.draft || dirty) return;
    if (!window.confirm('Approve this procedure-specific knowledge assessment? Answer keys remain hidden from learners and grading runs server-side.')) return;
    setBusy(true); setError(''); setNotice('');
    try {
      await send(`/api/procedures/${procedure.id}/quiz/approve`, {
        expected_updated_at: procedure.updated_at,
        quiz_id: state.draft.id,
      });
      await load();
      setNotice('Assessment approved for this revision.');
    } catch (err) {
      setError(err.message);
    } finally { setBusy(false); }
  };

  const steps = procedure?.steps || [];
  const disabled = busy || externalBusy;
  const validToSave = questions.length > 0 && questions.every((q) =>
    q.prompt?.trim().length >= 5 && q.options?.length >= 2 && q.options.every((o) => o.text?.trim())
  );

  return <section className="quiz-editor-panel" aria-label="Procedure knowledge assessment">
    <div className="quiz-editor-head">
      <div>
        <h3><Gauge size={15}/> Procedure knowledge assessment</h3>
        <p>Create or review revision-specific questions. Answer keys stay server-side; learners only receive questions and remediation feedback.</p>
      </div>
      <span className={`status ${state?.active ? 'status-approved' : state?.draft ? 'status-draft' : 'status-rejected'}`}>
        {state?.active ? `Approved v${state.active.version} · ≥${state.active.pass_score}%`
          : state?.draft ? `Draft v${state.draft.version}` : 'Default escalation check'}
      </span>
    </div>

    {state?.draft?.ai_generated && <div className="review-callout">
      <BrainCircuit size={15}/><span>AI-drafted questions are marked unreviewed until an expert checks each answer key and approves the assessment.</span>
    </div>}
    {error && <p role="alert" className="quiz-editor-error">{error}</p>}
    {notice && <p role="status" className="quiz-editor-notice">{notice}</p>}

    <div className="quiz-editor-bar">
      <label className="form-control compact-control"><span>PASS THRESHOLD (%)</span>
        <input type="number" min="50" max="100" value={passScore} disabled={disabled}
          onChange={(e) => { setPassScore(e.target.value); setDirty(true); }}/>
      </label>
      <label className="form-control compact-control"><span>QUIZ LANGUAGE</span>
        <select value={quizLang} disabled={disabled} onChange={(e) => { setQuizLang(e.target.value); setDirty(true); }}>
          <option value="en">English</option>
          <option value="ja">Japanese · 日本語</option>
        </select>
      </label>
      <label className="form-control compact-control"><span>AI DRAFT QUESTIONS</span>
        <select value={draftCount} disabled={disabled} onChange={(e) => setDraftCount(Number(e.target.value))}>
          {[2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} questions</option>)}
        </select>
      </label>
      <button type="button" className="button button-outline button-small" disabled={disabled || !steps.length} onClick={draftWithAi}>
        <BrainCircuit size={14}/>{busy ? 'Working…' : 'Draft with local AI'}
      </button>
      <button type="button" className="button button-outline button-small" disabled={disabled || questions.length >= 12}
        onClick={() => { setDirty(true); setQuestions((rows) => [...rows, blankQuestion(rows.length)]); }}>
        <Plus size={14}/> Add question
      </button>
    </div>

    {questions.length === 0 ? <p className="panel-note">
      No custom questions yet. Until a custom quiz is approved, learners complete the default safety-escalation check.
    </p> : <div className="quiz-question-list">
      {questions.map((q, qIdx) => <article className="quiz-q-card" key={`${q.id}-${qIdx}`}>
        <div className="quiz-q-top">
          <strong>Question {qIdx + 1}</strong>
          <button type="button" className="icon-button remove-step" aria-label={`Remove question ${qIdx + 1}`}
            disabled={disabled} onClick={() => { setDirty(true); setQuestions((rows) => rows.filter((_, i) => i !== qIdx)); }}>
            <X size={14}/>
          </button>
        </div>
        <label className="form-control"><span>QUESTION PROMPT</span>
          <textarea rows={2} value={q.prompt || ''} disabled={disabled} maxLength={600}
            onChange={(e) => updateQ(qIdx, { prompt: e.target.value })}
            placeholder="Ask a specific check grounded in this procedure's steps or safety warnings"/>
        </label>
        <div className="quiz-options-edit">
          <span>OPTIONS · select the single correct answer</span>
          {q.options.map((opt, optIdx) => <div className="quiz-opt-row" key={opt.id}>
            <input type="radio" name={`correct-${qIdx}`} checked={q.correct_option_id === opt.id}
              aria-label={`Mark option ${opt.id.toUpperCase()} correct for question ${qIdx + 1}`}
              disabled={disabled} onChange={() => updateQ(qIdx, { correct_option_id: opt.id })}/>
            <span className="opt-badge">{opt.id.toUpperCase()}</span>
            <input value={opt.text || ''} disabled={disabled} maxLength={400}
              onChange={(e) => updateOption(qIdx, optIdx, e.target.value)} placeholder={`Option ${opt.id.toUpperCase()}`}/>
            {q.options.length > 2 && <button type="button" className="icon-button remove-step" disabled={disabled}
              aria-label={`Remove option ${opt.id}`} onClick={() => removeOption(qIdx, optIdx)}><X size={13}/></button>}
          </div>)}
          {q.options.length < 5 && <button type="button" className="text-action" disabled={disabled} onClick={() => addOption(qIdx)}>
            <Plus size={13}/> Add option
          </button>}
        </div>
        <div className="editor-columns">
          <label className="form-control"><span>CONCEPT / SKILL TAG</span>
            <input value={q.concept || ''} disabled={disabled} maxLength={120}
              onChange={(e) => updateQ(qIdx, { concept: e.target.value })} placeholder="e.g. Lockout verification"/>
          </label>
          <label className="form-control"><span>LINKED PROCEDURE STEP</span>
            <select value={q.step_index ?? ''} disabled={disabled}
              onChange={(e) => {
                const idx = e.target.value === '' ? null : Number(e.target.value);
                updateQ(qIdx, { step_index: idx, source_ref: idx !== null ? steps[idx]?.source_ref || null : null });
              }}>
              <option value="">General / Safety note</option>
              {steps.map((s, si) => <option key={si} value={si}>Step {si + 1}: {(s.instruction || '').slice(0, 55)}</option>)}
            </select>
          </label>
        </div>
        <label className="form-control"><span>REMEDIATION EXPLANATION</span>
          <input value={q.explanation || ''} disabled={disabled} maxLength={600}
            onChange={(e) => updateQ(qIdx, { explanation: e.target.value })}
            placeholder="Shown to learners after grading so they know what to review"/>
        </label>
      </article>)}
    </div>}

    <div className="quiz-editor-actions">
      <button type="button" className="button button-outline button-small" disabled={disabled || !validToSave} onClick={saveDraft}>
        <Check size={14}/> Save draft quiz
      </button>
      <button type="button" className="button button-primary button-small"
        disabled={disabled || dirty || !state?.draft} onClick={approveQuiz}>
        <ShieldCheck size={14}/> Approve assessment
      </button>
      {dirty && <small className="panel-note">Save draft changes before approving.</small>}
    </div>
  </section>;
}
