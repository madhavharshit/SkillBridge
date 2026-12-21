import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askPayload, draftPath, groupEvidence } from '../src/evidence.js';

test('assistant scopes questions to the current source, category, and output language', () => {
  assert.deepEqual(askPayload(' 確認方法は？ ', 'video', '17', 'ja'),
    { question: '確認方法は？', source_type: 'video', source_id: 17, response_language: 'ja' });
  assert.equal(askPayload('Ask', 'all', '', 'en').source_id, null);
  assert.equal(askPayload('Ask', 'all', '', 'en').source_type, null);
});

test('only verified references are shown as cited, without removing the remaining evidence', () => {
  const sources = [{ chunk_id: 5 }, { chunk_id: 8 }];
  const answer = { grounded: true, sources, citations: [8] };
  assert.deepEqual(groupEvidence(answer), { cited: [sources[1]], related: [sources[0]] });
  assert.deepEqual(groupEvidence({ ...answer, grounded: false }), { cited: [], related: sources });
});

test('page scope is opt-in and the source-level route is preserved', () => {
  assert.equal(draftPath(5, 'en'), '/api/procedures/draft/5?language=en');
  assert.equal(draftPath(5, 'ja', { first: 3, last: 6 }), '/api/procedures/draft/5?language=ja&first_page=3&last_page=6');
});
