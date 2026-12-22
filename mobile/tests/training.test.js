import assert from 'node:assert/strict';
import test from 'node:test';
import {
  asText,
  buildMobileArUrl,
  buildMobileProgressPayload,
  correctAnswer,
  parseQrAction,
} from '../training.js';

const baseProc = {
  id: 14,
  title: 'Hydraulic Press Pre-Check',
  updated_at: '2026-12-23T00:00:00Z',
  warnings: ['Keep hands clear of die area'],
  steps: [{ instruction: 'Check pressure gauge' }, { instruction: 'Verify guard sensor' }],
  ar_config: {
    target_name: 'Press Station 2',
    target_file: 'DrillMachine.mind',
    placement_hint: 'Left frame marker',
    fallback_note: 'Use step card if glare interferes',
  },
};

test('mobile progress payload requires server-passed attempt for custom procedure quiz', () => {
  const customProc = { ...baseProc, assessment: { mode: 'procedure', pass_score: 80, question_count: 2 } };
  const user = { username: 'operator1' };
  const incomplete = buildMobileProgressPayload({
    procedure: customProc,
    user,
    reviewed: [0, 1],
    stepIndex: 1,
    quizAnswers: { q1: 'a', q2: 'b' },
    attempt: { attempt_id: 5, score: 50, passed: false },
    clientSaveId: 'mob-1',
  });
  assert.equal(incomplete.completed, false);
  assert.equal(incomplete.client_save_id, 'mob-1');

  const complete = buildMobileProgressPayload({
    procedure: customProc,
    user,
    reviewed: [0, 1],
    stepIndex: 1,
    quizAnswers: { q1: 'a', q2: 'a' },
    attempt: { attempt_id: 6, score: 100, passed: true },
    clientSaveId: 'mob-2',
  });
  assert.equal(complete.completed, true);
  assert.equal(complete.quiz_score, 100);
});

test('mobile legacy quiz compatibility still works for SOPs without custom assessments', () => {
  const payload = buildMobileProgressPayload({
    procedure: baseProc,
    user: { username: 'operator1' },
    reviewed: [0, 1],
    stepIndex: 1,
    legacyChoice: correctAnswer,
    legacySubmitted: true,
    clientSaveId: 'mob-legacy',
  });
  assert.equal(payload.answer, 'escalate');
  assert.equal(payload.completed, true);
  assert.equal(payload.quiz_score, 100);
});

test('mobile AR URL uses fragment in production and query in dev with step metadata', () => {
  const prod = buildMobileArUrl('https://training.example.org/ar/', baseProc, 1, false);
  assert.ok(prod.startsWith('https://training.example.org/ar/#'));
  const params = new URLSearchParams(prod.split('#')[1]);
  assert.equal(params.get('stepNum'), '2');
  assert.equal(params.get('totalSteps'), '2');
  assert.equal(params.get('targetName'), 'Press Station 2');

  const dev = buildMobileArUrl('http://localhost:8080/ar/', baseProc, 0, true);
  assert.ok(dev.startsWith('http://localhost:8080/ar/?'));
});

test('parseQrAction recognizes SOP deep links, web URLs and plain text safely', () => {
  assert.deepEqual(parseQrAction('skillbridge://sop/42'), { type: 'procedure', procedureId: 42 });
  assert.deepEqual(parseQrAction('https://training.example.org/sop/7'), { type: 'procedure', procedureId: 7 });
  assert.deepEqual(parseQrAction('https://training.example.org/training?sop=19'), { type: 'procedure', procedureId: 19 });
  assert.deepEqual(parseQrAction('https://training.example.org/ar/#title=Test'), { type: 'url', url: 'https://training.example.org/ar/#title=Test' });
  assert.deepEqual(parseQrAction('STATION-B12'), { type: 'text', text: 'STATION-B12' });
  assert.equal(asText({ instruction: 'Check seal' }), 'Check seal');
});
