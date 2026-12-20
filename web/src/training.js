export const correctAnswer = 'Stop and ask the trainer';

export const answers = { guess: 'Guess the next step', escalate: correctAnswer, skip: 'Skip the instruction' };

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
      return {
        ...record, title: procedure?.title,
        changed: recordTime(procedure?.updated_at) > recordTime(record.created_at),
      };
    })
    .filter((record) => [record.trainee_name, record.title, `SOP ${record.procedure_id}`, `#${record.id}`]
      .some((value) => value?.toLowerCase().includes(search)));
}
