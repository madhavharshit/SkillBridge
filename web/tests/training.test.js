import assert from 'node:assert/strict';
import test from 'node:test';
import { correctAnswer, progressPayload, filterRecords } from '../src/training.js';

const procedure = { id: 9, title: 'Card inspection', updated_at: '2026-01-01T00:00:00.123456Z', steps: [{}, {}] };

test('only a checked, correct answer and every reviewed step complete training', () => {
  const progress = (count, answer, checked) => progressPayload(procedure, '  Pilot B  ', [...Array(count).keys()], answer, checked, 1);
  for (const [count, answer, checked, score] of [
    [2, correctAnswer, false, 0], [2, '', false, 0], [2, 'Guess', true, 0], [1, correctAnswer, true, 100],
  ]) {
    const payload = progress(count, answer, checked);
    assert.equal(payload.completed, false);
    assert.equal(payload.quiz_score, score);
  }
  assert.deepEqual(progress(2, correctAnswer, true), {
    trainee_name: 'Pilot B', procedure_id: 9, expected_updated_at: procedure.updated_at,
    reviewed_indices: [0, 1], step_index: 1, answer: "escalate",
    completed_steps: 2, total_steps: 2, quiz_score: 100, completed: true,
  });
});

test('a zero-step procedure never completes', () => {
  const result = progressPayload({ ...procedure, steps: [] }, 'operator', [], correctAnswer, true);
  assert.equal(result.trainee_name, 'operator');
  assert.equal(result.completed, false);
});

test('a save made before the current revision is distinguished from current training', () => {
  const records = [
    { procedure_id: 9, created_at: '2026-01-01T05:31:00+05:30' },
    { procedure_id: 9, created_at: '2025-12-31T23:59:59' },
  ];
  const rows = filterRecords(records, [procedure], '', 'all');
  assert.deepEqual(rows.map((row) => row.changed), [false, true]);
});

test('record filters preserve newest-first order and include historical saves without a title', () => {
  const records = [
    { id: 3, procedure_id: 9, trainee_name: 'Team A', completed: false },
    { id: 2, procedure_id: 9, trainee_name: 'Team B', completed: true },
    { id: 1, procedure_id: 8, trainee_name: 'Team A', completed: true },
  ];
  const ids = (q, status = 'all') => filterRecords(records, [procedure], q, status).map(({ id }) => id);
  assert.deepEqual(ids(' TEAM a '), [3, 1]);
  assert.deepEqual(ids('card', 'completed'), [2]);
  assert.deepEqual(ids('SOP 9', 'partial'), [3]);
  assert.deepEqual(ids('#1'), [1]);
  assert.deepEqual(ids('missing'), []);
  assert.deepEqual(ids(''), [3, 2, 1]);
});
