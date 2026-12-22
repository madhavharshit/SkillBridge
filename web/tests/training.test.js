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

import { buildArLink, buildTrainingPayload, createClientSaveId, filterCertificates } from '../src/training.js';

test('buildTrainingPayload uses server-verified custom quiz attempt and includes clientSaveId', () => {
  const customProc = {
    ...procedure,
    assessment: { mode: 'procedure', quiz_id: 7, pass_score: 80, question_count: 2 },
  };
  const saveId = createClientSaveId();
  assert.ok(saveId.length >= 8);
  const partial = buildTrainingPayload({
    procedure: customProc,
    trainee: ' worker1 ',
    reviewed: [0, 1],
    stepIndex: 1,
    assessment: customProc.assessment,
    quizAnswers: { q1: 'a', q2: 'b' },
    attempt: { attempt_id: 12, score: 50, passed: false },
    clientSaveId: saveId,
  });
  assert.equal(partial.completed, false);
  assert.equal(partial.quiz_score, 50);
  assert.equal(partial.attempt_id, 12);
  assert.equal(partial.client_save_id, saveId);

  const done = buildTrainingPayload({
    procedure: customProc,
    trainee: 'worker1',
    reviewed: [0, 1],
    stepIndex: 1,
    assessment: customProc.assessment,
    quizAnswers: { q1: 'a', q2: 'c' },
    attempt: { attempt_id: 13, score: 100, passed: true },
    clientSaveId: saveId,
  });
  assert.equal(done.completed, true);
  assert.equal(done.quiz_score, 100);
});

test('buildArLink uses URL fragments for /ar/ and HTTPS and includes station target metadata', () => {
  const proc = {
    ...procedure,
    ar_config: {
      target_name: 'Drill Station A',
      target_file: 'DrillMachine.mind',
      placement_hint: 'Upper guard card',
    },
  };
  const prodLink = buildArLink('https://training.example.org/ar/', proc, 0, 2, 'Check guard', 'Wear goggles');
  assert.ok(prodLink.startsWith('https://training.example.org/ar/#'));
  const hashParams = new URLSearchParams(prodLink.split('#')[1]);
  assert.equal(hashParams.get('stepNum'), '1');
  assert.equal(hashParams.get('totalSteps'), '2');
  assert.equal(hashParams.get('targetName'), 'Drill Station A');
  assert.equal(hashParams.get('targetSrc'), 'DrillMachine.mind');

  const devLink = buildArLink('http://localhost:8080/', proc, 1, 2, 'Step two', 'Caution');
  assert.ok(devLink.startsWith('http://localhost:8080/?'));
});

test('filterCertificates filters by code, trainee, procedure and effective status', () => {
  const certs = [
    { certificate_code: 'SB-CERT-2026-AAAA1111', trainee_username: 'alice', procedure_id: 4, procedure_title: 'Lathe Setup', effective_status: 'active' },
    { certificate_code: 'SB-CERT-2026-BBBB2222', trainee_username: 'bob', procedure_id: 4, procedure_title: 'Lathe Setup', effective_status: 'superseded' },
    { certificate_code: 'SB-CERT-2026-CCCC3333', trainee_username: 'alice', procedure_id: 9, procedure_title: 'Card Check', effective_status: 'revoked' },
  ];
  assert.equal(filterCertificates(certs, '', 'active').length, 1);
  assert.equal(filterCertificates(certs, 'BBBB2222', 'all')[0].trainee_username, 'bob');
  assert.equal(filterCertificates(certs, 'alice', 'revoked').length, 1);
});
