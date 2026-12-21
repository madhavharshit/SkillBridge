export function askPayload(question, type, source, language) {
  return {
    question: question.trim(),
    source_type: type === 'all' ? null : type,
    source_id: source ? Number(source) : null,
    response_language: language,
  };
}

export function draftPath(id, language, pages) {
  const params = new URLSearchParams({ language });
  if (pages) {
    params.set('first_page', pages.first);
    params.set('last_page', pages.last);
  }
  return '/api/procedures/draft/' + id + '?' + params;
}

export function groupEvidence(answer) {
  const ids = new Set(answer.grounded ? answer.citations : []);
  const cited = [], related = [];
  for (const item of answer.sources || []) {
    (ids.has(item.chunk_id) ? cited : related).push(item);
  }
  return { cited, related };
}
