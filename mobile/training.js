export const LEGACY_QUESTION_ID = 'legacy_escalation';
export const correctAnswer = 'Stop and ask the trainer / follow escalation process';
export const answers = {
  guess: 'Guess the next step',
  escalate: correctAnswer,
  skip: 'Skip the instruction',
};

export function asText(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return value.map(asText).filter(Boolean).join(', ');
  if (typeof value === 'object') {
    for (const key of ['description', 'instruction', 'text', 'message', 'title', 'name', 'label', 'value']) {
      if (value[key] !== undefined && value[key] !== null) {
        const result = asText(value[key]);
        if (result) return result;
      }
    }
  }
  return '';
}

export function createClientSaveId() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  return 'mob-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

export function buildMobileProgressPayload({
  procedure,
  user,
  reviewed,
  stepIndex,
  quizAnswers,
  attempt,
  legacyChoice,
  legacySubmitted,
  clientSaveId,
}) {
  const total = procedure?.steps?.length || 0;
  const isCustom = procedure?.assessment?.mode === 'procedure';
  const base = {
    procedure_id: procedure.id,
    expected_updated_at: procedure.updated_at,
    trainee_name: user.username,
    reviewed_indices: reviewed,
    step_index: stepIndex,
    completed_steps: reviewed.length,
    total_steps: total,
    ...(clientSaveId ? { client_save_id: clientSaveId } : {}),
  };

  if (isCustom) {
    const passed = Boolean(attempt?.passed);
    return {
      ...base,
      attempt_id: attempt?.attempt_id ?? null,
      quiz_answers: Object.keys(quizAnswers || {}).length ? quizAnswers : null,
      quiz_score: attempt ? attempt.score : null,
      completed: total > 0 && reviewed.length === total && passed,
    };
  }

  const key = legacySubmitted ? Object.keys(answers).find((k) => answers[k] === legacyChoice) ?? null : null;
  const passed = attempt ? Boolean(attempt.passed) : Boolean(legacySubmitted && key === 'escalate');
  const score = attempt ? attempt.score : (passed ? 100 : 0);
  return {
    ...base,
    answer: key,
    attempt_id: attempt?.attempt_id ?? null,
    quiz_answers: key ? { [LEGACY_QUESTION_ID]: key } : null,
    quiz_score: score,
    completed: total > 0 && reviewed.length === total && passed,
  };
}

export function buildMobileArUrl(arBase, procedure, stepIndex, isDev = false) {
  const cleanBase = (arBase || 'http://localhost:8080/ar/').replace(/\/$/, '') + '/';
  const steps = procedure?.steps || [];
  const instruction = asText(steps[stepIndex]?.instruction) || 'Follow the approved procedure';
  const warning = asText(procedure?.warnings?.[0]) || 'Follow site safety requirements';
  const ar = procedure?.ar_config || {};
  const params = new URLSearchParams();
  params.set('title', asText(procedure?.title) || 'Approved training');
  params.set('step', instruction);
  params.set('warning', warning);
  if (steps.length > 0) {
    params.set('stepNum', String(stepIndex + 1));
    params.set('totalSteps', String(steps.length));
  }
  if (ar.target_name) params.set('targetName', asText(ar.target_name));
  if (ar.target_file) params.set('targetSrc', asText(ar.target_file));
  if (ar.placement_hint) params.set('hint', asText(ar.placement_hint));
  if (ar.fallback_note) params.set('fallback', asText(ar.fallback_note));
  return `${cleanBase}${isDev ? '?' : '#'}${params.toString()}`;
}

export function parseQrAction(rawData) {
  const value = String(rawData || '').trim();
  const sopScheme = value.match(/^skillbridge:\/\/sop\/(\d+)$/i);
  if (sopScheme) return { type: 'procedure', procedureId: Number(sopScheme[1]) };
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const pathMatch = parsed.pathname.match(/\/sop\/(\d+)\/?$/i);
      const queryMatch = parsed.searchParams.get('sop');
      if (pathMatch) return { type: 'procedure', procedureId: Number(pathMatch[1]) };
      if (queryMatch && /^\d+$/.test(queryMatch)) return { type: 'procedure', procedureId: Number(queryMatch) };
      return { type: 'url', url: value };
    }
  } catch {
    // Plain text QR code
  }
  return { type: 'text', text: value };
}
