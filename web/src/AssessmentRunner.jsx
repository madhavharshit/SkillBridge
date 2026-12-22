import React, { useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, Gauge, RotateCcw, ShieldAlert } from 'lucide-react';
import { send } from './client.js';
import { answers as legacyAnswers, correctAnswer as legacyCorrect } from './training.js';

export default function AssessmentRunner({
  procedure,
  quizAnswers,
  setQuizAnswers,
  attempt,
  setAttempt,
  legacyChoice,
  setLegacyChoice,
  legacySubmitted,
  setLegacySubmitted,
  onJumpStep,
  disabled = false,
}) {
  const assessment = procedure?.assessment;
  const isCustom = assessment?.mode === 'procedure';
  const [checking, setChecking] = useState(false);
  const [practiceMissedOnly, setPracticeMissedOnly] = useState(false);
  const [error, setError] = useState('');

  const questions = assessment?.questions || [];
  const missedIds = useMemo(
    () => new Set((attempt?.missed_concepts || []).map((item) => item.question_id)),
    [attempt]
  );
  const visibleQuestions = practiceMissedOnly && missedIds.size > 0
    ? questions.filter((q) => missedIds.has(q.id))
    : questions;

  const resultByQuestion = useMemo(() => {
    const map = new Map();
    for (const row of attempt?.results || []) map.set(row.question_id, row);
    return map;
  }, [attempt]);

  const allAnswered = isCustom
    ? questions.length > 0 && questions.every((q) => Boolean(quizAnswers[q.id]))
    : Boolean(legacyChoice);

  const submitToServer = async () => {
    setChecking(true);
    setError('');
    try {
      const submittedAnswers = isCustom
        ? quizAnswers
        : { legacy_escalation: Object.keys(legacyAnswers).find((k) => legacyAnswers[k] === legacyChoice) || '' };
      const graded = await send(`/api/training/procedures/${procedure.id}/quiz/submit`, {
        expected_updated_at: procedure.updated_at,
        answers: submittedAnswers,
      });
      setAttempt(graded);
      if (!isCustom) setLegacySubmitted(true);
      if (graded.passed) setPracticeMissedOnly(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setChecking(false);
    }
  };

  if (!isCustom) {
    return <section className="surface aside-section quiz-section" aria-label="Knowledge check">
      <div className="aside-title"><Gauge size={16}/><h3>Knowledge check</h3></div>
      <p>If an instruction is unclear or the observed condition differs, what should you do?</p>
      {Object.values(legacyAnswers).map((option) => (
        <label className={`quiz-choice ${legacyChoice === option ? 'selected' : ''}`} key={option}>
          <input type="radio" name="quiz" value={option} checked={legacyChoice === option} disabled={disabled || checking}
            onChange={() => { setLegacyChoice(option); setLegacySubmitted(false); setAttempt(null); }}/>
          {option}
        </label>
      ))}
      {error && <p role="alert" className="quiz-editor-error">{error}</p>}
      {legacySubmitted && (
        <div className={`quiz-feedback ${legacyChoice === legacyCorrect ? 'correct' : 'incorrect'}`} role="status">
          {legacyChoice === legacyCorrect
            ? 'Correct. Follow the site escalation process.'
            : 'Review the procedure and consult an expert when uncertain.'}
        </div>
      )}
      {!legacySubmitted && (
        <button type="button" className="text-action" disabled={!legacyChoice || disabled || checking} onClick={submitToServer}>
          {checking ? 'Checking…' : <>Check answer <ArrowRight size={14}/></>}
        </button>
      )}
    </section>;
  }

  return <section className="surface aside-section quiz-section custom-quiz" aria-label="Procedure knowledge assessment">
    <div className="aside-title">
      <Gauge size={16}/>
      <h3>Knowledge assessment · pass ≥ {assessment.pass_score}%</h3>
    </div>
    <p>Graded on the server for this approved revision ({questions.length} {questions.length === 1 ? 'question' : 'questions'}).</p>

    {attempt && <div className={`quiz-score-banner ${attempt.passed ? 'passed' : 'needs-work'}`} role="status" aria-live="polite">
      <div className="quiz-score-top">
        <strong>{attempt.passed ? <><CheckCircle2 size={15}/> Passed · {attempt.score}%</> : <><ShieldAlert size={15}/> Score {attempt.score}% (need {attempt.pass_score}%)</>}</strong>
        <span>{attempt.correct_count}/{attempt.total_questions} correct</span>
      </div>
      <p>{attempt.practice_recommendation}</p>
    </div>}

    {attempt && attempt.missed_concepts?.length > 0 && <div className="practice-card">
      <div className="practice-card-head">
        <strong>Personalized practice · {attempt.missed_concepts.length} concept{attempt.missed_concepts.length === 1 ? '' : 's'} to review</strong>
        <button type="button" className="text-action" onClick={() => setPracticeMissedOnly((v) => !v)}>
          <RotateCcw size={13}/>{practiceMissedOnly ? 'Show full quiz' : 'Practice missed only'}
        </button>
      </div>
      <ul>
        {attempt.missed_concepts.map((item) => <li key={item.question_id}>
          <div>
            <strong>{item.concept}</strong>
            <small>{item.remediation_tip}</small>
          </div>
          {typeof item.step_index === 'number' && onJumpStep && (
            <button type="button" className="text-action" onClick={() => onJumpStep(item.step_index)}>
              Review Step {item.step_index + 1} <ArrowRight size={12}/>
            </button>
          )}
        </li>)}
      </ul>
    </div>}

    <div className="runner-questions">
      {visibleQuestions.map((q, idx) => {
        const result = resultByQuestion.get(q.id);
        return <fieldset className="runner-q" key={q.id} disabled={disabled || checking}>
          <legend>
            <span>Q{questions.findIndex((item) => item.id === q.id) + 1}{q.concept ? ` · ${q.concept}` : ''}</span>
            <p>{q.prompt}</p>
          </legend>
          {q.options.map((opt) => (
            <label className={`quiz-choice ${quizAnswers[q.id] === opt.id ? 'selected' : ''}`} key={opt.id}>
              <input type="radio" name={`q-${q.id}`} value={opt.id} checked={quizAnswers[q.id] === opt.id}
                onChange={() => {
                  setQuizAnswers((prev) => ({ ...prev, [q.id]: opt.id }));
                  setAttempt(null);
                }}/>
              <span>{opt.text}</span>
            </label>
          ))}
          {result && <div className={`quiz-feedback ${result.correct ? 'correct' : 'incorrect'}`}>
            <strong>{result.correct ? 'Correct' : 'Needs review'}</strong> — {result.explanation}
            {!result.correct && typeof result.step_index === 'number' && onJumpStep && (
              <button type="button" className="text-action inline-jump" onClick={() => onJumpStep(result.step_index)}>
                Go to Step {result.step_index + 1}
              </button>
            )}
          </div>}
        </fieldset>;
      })}
    </div>

    {error && <p role="alert" className="quiz-editor-error">{error}</p>}

    <div className="runner-actions">
      <button type="button" className="button button-outline button-small"
        disabled={disabled || checking || !allAnswered} onClick={submitToServer}>
        {checking ? <><span className="spinner"/> Grading…</> : <>{attempt ? 'Re-submit full check' : 'Submit answers'} <ArrowRight size={14}/></>}
      </button>
      {practiceMissedOnly && <small className="panel-note">Official completion requires submitting all {questions.length} questions.</small>}
    </div>
  </section>;
}
