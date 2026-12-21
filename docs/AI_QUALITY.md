# Checking answers and reviewing SOP evidence

Sign in as an administrator or expert. Use the [practice PDF](demo/demo-work-instruction.pdf) in a test organization to try these checks.

## Ask in English or Japanese

1. In **Knowledge assistant**, choose a source type and optionally one uploaded file. Select the response language independently of the question language.
2. Ask “When does a practice card go in the READY tray?” or “カードをREADYトレイに入れる条件は何ですか？” Check that the answer preserves both the matching code and readability requirements.
3. Expand **Cited passages** to compare the answer with the original text. Other passages retrieved can help you spot conflicting revisions. Only the cited passages were selected to support the answer.
4. With just the practice PDF selected, ask “What temperature should I use?” The PDF gives no temperature. Expect an insufficient evidence message and no cited answer.

Retrieval combines multilingual vector similarity with text matching, giving priority to exact equipment identifiers. A second call to the same local model checks a proposed answer. The model can make the same mistake twice. Compare conditions, units, negations and identifiers with the applicable revision before relying on an answer.

## Draft and review

For a short manual choose **Draft SOP**. For a longer manual use **Select pages** and enter an inclusive range for one task. The server rejects selections above its 16,000-character input budget, including reference overhead, so you can narrow the scope. Check for prerequisite steps and warnings on adjacent pages. A range warning stays with the draft.

Video drafting uses the transcript. You can view the visual timeline separately. Check speech recognition and timestamps against the recording. A limited draft may omit important actions.

In **SOP review**, expand **Inspect source text** under each step. For translations, the original passage stays in its source language. Check the instruction, sequence, tools and safety notes. Resolve missing or contradictory information before approval. Only approved procedures enter the training library.

## API and troubleshooting

- `POST /api/ask` accepts `question`, `response_language` (`en` or `ja`), optional `source_type` (`document` or `video`) and optional `source_id`. The response retains all retrieved `sources`. The `citations` list contains their supporting integer `chunk_id` values. Only `answered` sets `grounded` to true.
- For `empty`, check indexing and filters. For `insufficient` or `conflict`, inspect the passages and confirm the applicable source. For `invalid` or `unavailable`, check the local model and retry.
- `GET /api/sources/{source_id}/passages?reference=...` looks up an exact source reference within the signed-in staff member's organization. URL-encode the reference.
- `POST /api/procedures/draft/{source_id}` accepts `language` and, for PDFs, an optional pair of `first_page` and `last_page`. Read the error detail for invalid ranges or evidence refusals (422) and model failures (502).
- The backend requests a local structured generation context of 16,384 tokens by default. Set `TEXT_CONTEXT_TOKENS` in the backend environment to adjust it for the model and available memory. Input size checks are estimates. Shorter task-specific selections are easier to verify.
