export const correctAnswer = 'Stop and ask the trainer';

export const answers = { guess: 'Guess the next step', escalate: correctAnswer, skip: 'Skip the instruction' };

export const LEGACY_QUESTION_ID = 'legacy_escalation';

export function createClientSaveId() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return 'save-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function progressPayload(procedure, name, reviewed, answer, submitted, step = 0) {
  const reviewedCount = reviewed.length;
  const total = procedure.steps?.length || 0;
  const passed = submitted && answer === correctAnswer;
  return {
    procedure_id: procedure.id,
    expected_updated_at: procedure.updated_at,
    trainee_name: name.trim(),
    reviewed_indices: reviewed,
    step_index: step,
    answer: submitted ? Object.keys(answers).find((key) => answers[key] === answer) ?? null : null,
    completed_steps: reviewedCount,
    total_steps: total,
    quiz_score: passed ? 100 : 0,
    completed: total > 0 && reviewedCount === total && passed,
  };
}

export function buildTrainingPayload({
  procedure,
  trainee,
  reviewed,
  stepIndex = 0,
  assessment,
  quizAnswers = {},
  attempt = null,
  legacyAnswer = '',
  legacySubmitted = false,
  clientSaveId = null,
}) {
  const total = procedure.steps?.length || 0;
  const reviewedCount = reviewed.length;
  const isCustom = assessment?.mode === 'procedure';
  const base = {
    procedure_id: procedure.id,
    expected_updated_at: procedure.updated_at,
    trainee_name: trainee.trim(),
    reviewed_indices: reviewed,
    step_index: stepIndex,
    completed_steps: reviewedCount,
    total_steps: total,
    ...(clientSaveId ? { client_save_id: clientSaveId } : {}),
  };

  if (isCustom) {
    const score = attempt ? attempt.score : 0;
    const passed = Boolean(attempt?.passed);
    return {
      ...base,
      attempt_id: attempt?.attempt_id ?? null,
      quiz_answers: Object.keys(quizAnswers || {}).length ? quizAnswers : null,
      quiz_score: attempt ? score : null,
      completed: total > 0 && reviewedCount === total && passed,
    };
  }

  const key = legacySubmitted ? Object.keys(answers).find((k) => answers[k] === legacyAnswer) ?? null : null;
  const passed = attempt ? Boolean(attempt.passed) : Boolean(legacySubmitted && key === 'escalate');
  const score = attempt ? attempt.score : (passed ? 100 : 0);
  return {
    ...base,
    answer: key,
    attempt_id: attempt?.attempt_id ?? null,
    quiz_answers: key ? { [LEGACY_QUESTION_ID]: key } : null,
    quiz_score: score,
    completed: total > 0 && reviewedCount === total && passed,
  };
}

export function buildArLink(baseUrl, procedure, stepIndex, totalSteps, instructionText, warningText) {
  const cleanBase = (baseUrl || '/ar/').replace(/\/$/, '') + '/';
  const useFragment = cleanBase.startsWith('/') || cleanBase.startsWith('https://');
  const ar = procedure?.ar_config || {};
  const params = new URLSearchParams();
  params.set('title', procedure?.title || 'Approved training');
  params.set('step', instructionText || 'Follow the approved procedure.');
  params.set('warning', warningText || 'Follow site safety requirements.');
  if (totalSteps > 0) {
    params.set('stepNum', String(stepIndex + 1));
    params.set('totalSteps', String(totalSteps));
  }
  if (ar.target_name) params.set('targetName', ar.target_name);
  if (ar.target_file) params.set('targetSrc', ar.target_file);
  if (ar.placement_hint) params.set('hint', ar.placement_hint);
  if (ar.fallback_note) params.set('fallback', ar.fallback_note);
  return `${cleanBase}${useFragment ? '#' : '?'}${params.toString()}`;
}

export function recordTime(value) {
  if (!value) return NaN;
  // SQLite can return UTC times without a timezone suffix.
  return Date.parse(/(Z|[+-]\d\d:\d\d)$/i.test(value) ? value : value + 'Z');
}

export function filterRecords(records, procedures, query, status) {
  const byId = new Map(procedures.map((procedure) => [procedure.id, procedure]));
  const search = query.trim().toLowerCase();
  return records
    .filter((record) => status === 'all' || record.completed === (status === 'completed'))
    .map((record) => {
      const procedure = byId.get(record.procedure_id);
      const changedByRevision = Boolean(
        record.procedure_revision && procedure?.updated_at && record.procedure_revision !== procedure.updated_at
      );
      const changedByTime = recordTime(procedure?.updated_at) > recordTime(record.created_at);
      return {
        ...record,
        title: procedure?.title,
        changed: record.procedure_revision ? changedByRevision : changedByTime,
      };
    })
    .filter((record) => [
      record.trainee_name,
      record.title,
      `SOP ${record.procedure_id}`,
      `#${record.id}`,
      record.certificate_code || '',
    ].some((value) => value?.toLowerCase().includes(search)));
}

export function filterCertificates(certificates, query = '', status = 'all') {
  const search = query.trim().toLowerCase();
  return (certificates || [])
    .filter((item) => status === 'all' || item.effective_status === status)
    .filter((item) => !search || [
      item.certificate_code,
      item.trainee_username,
      item.procedure_title,
      `SOP ${item.procedure_id}`,
      item.organization_name,
    ].some((value) => String(value || '').toLowerCase().includes(search)));
}
