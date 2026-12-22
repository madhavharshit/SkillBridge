import test from 'node:test';
import assert from 'node:assert/strict';
import { timecode, moment, timelineRows, noteText } from '../src/video.js';

const rows = [
  { chunk_id: 7, timestamp_start: 0, audio_text: 'ラベルを確認' },
  { run_id: 8, frame_id: 12, timestamp_start: 5.25, visual: { visible_text: ['AX-32'], uncertainties: ['glare'] } },
  { run_id: 8, window_id: 15, timestamp_start: 6, status: 'unresolved_important' },
  { timestamp_start: 10, legacy: true, sequence: { visible_changes: ['rotated'] } },
];

test('notes link to the captured segment or current run rather than a client timestamp', () => {
  assert.deepEqual(moment(rows[0]), { kind: 'transcript', evidence_id: 7 });
  assert.deepEqual(moment(rows[1]), { kind: 'frame', run_id: 8, evidence_id: 12 });
  assert.deepEqual(moment(rows[2]), { kind: 'window', run_id: 8, evidence_id: 15 });
  assert.equal(moment(rows[3]), null);
  assert.equal(moment({ frame_id: 12 }), null);
  assert.equal('status' in noteText({ decision: 'test', status: 'reviewed' }), false);
});

test('search supports transcript, visible text, timestamps, legacy observations and gaps', () => {
  assert.deepEqual(timelineRows(rows, 'Transcript', '確認'), [rows[0]]);
  assert.deepEqual(timelineRows(rows, 'Frames', 'ax-32'), [rows[1]]);
  assert.deepEqual(timelineRows(rows, 'Check', ''), rows.slice(1, 3));
  assert.deepEqual(timelineRows(rows, 'All', '00:05.25'), [rows[1]]);
  assert.deepEqual(timelineRows(rows, 'Windows', 'rotated'), []);
  assert.deepEqual(timelineRows(rows, 'All', 'rotated'), [rows[3]]);
  assert.equal(timecode(59.999), '01:00');
  assert.equal(timecode(7200.1), '120:00.10');
});
