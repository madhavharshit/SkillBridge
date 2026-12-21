import React, { useState } from 'react';
import { BookOpen, ChevronDown, Plus } from 'lucide-react';
import { groupEvidence } from './evidence.js';
import { request } from './client.js';
import './evidence.css';

const statusLabels = {
  empty: 'No matching passages',
  insufficient: 'Insufficient evidence',
  conflict: 'Conflicting instructions',
  unavailable: 'Local model unavailable',
  invalid: 'Answer could not be verified',
};

function References({ entries, title }) {
  if (!entries.length) return null;
  return <div className="reference-area">
    <h3>{title} · {entries.length}</h3>
    <div className="reference-list">{entries.map((source) =>
      <details className="reference-item" key={source.chunk_id}>
        <summary className="reference-head">
          <span className="reference-number">#{source.chunk_id}</span>
          <span className="row-content">
            <strong>{source.filename}</strong>
            <small>Source {source.source_id} · {source.reference}
              {source.timestamp_start != null && source.timestamp_end != null &&
                ' · ' + source.timestamp_start + '–' + source.timestamp_end + ' s'}
            </small>
          </span>
          <ChevronDown size={16}/>
        </summary>
        <p className="excerpt">{source.excerpt}</p>
      </details>
    )}</div>
  </div>;
}

export function Answer({ result }) {
  const { cited, related } = groupEvidence(result);
  const supported = result.grounded && cited.length > 0;
  return <section className="answer-workspace surface" aria-live="polite">
    <div className="answer-head">
      <div><span className="overline">RETRIEVAL RESULT</span>
        <h2>{supported ? 'Answer with citations' : statusLabels[result.status] || 'Check the source'}</h2>
      </div>
      <span className={'grounded-flag ' + (supported ? 'yes' : '')}><i/>
        {supported ? 'AI answer · verify before use' : 'No verified answer'}
      </span>
    </div>
    <div className="answer-body" lang={result.language}>{result.answer}</div>
    <References entries={cited} title="Cited passages"/>
    <References entries={related} title={supported ? 'Other passages retrieved' : 'Passages to inspect'}/>
  </section>;
}

export function StepPassage({ sourceId, reference }) {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!sourceId || !reference) return <small className="passage-note">No linked passage. Verify this step before approval.</small>;
  const load = async () => {
    if (rows || busy) return;
    setBusy(true);
    setError('');
    try {
      setRows(await request('/api/sources/' + sourceId + '/passages?' + new URLSearchParams({ reference })));
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  };
  return <details className="step-passage" onToggle={(e) => e.currentTarget.open && load()}>
    <summary><BookOpen size={14}/> Inspect source text</summary>
    {busy && <p role="status">Loading evidence…</p>}
    {error && <p role="alert">{error} <button className="text-action" onClick={load}>Retry</button></p>}
    {rows?.length === 0 && <p>No matching text in this source. Check the reference before approval.</p>}
    {rows?.map((row) => <p key={row.chunk_id}><strong>#{row.chunk_id} · {row.reference}</strong> {row.text}</p>)}
  </details>;
}

export function DraftControls({ source, busy, onDraft }) {
  const [range, setRange] = useState(false);
  const [first, setFirst] = useState('1');
  const [last, setLast] = useState('1');
  return <div className="draft-controls">
    {source.source_type === 'document' && <button type="button" className="text-action"
      aria-expanded={range} onClick={() => setRange(!range)} disabled={busy}>
      {range ? 'Use entire PDF' : 'Select pages'}
    </button>}
    {range && <div className="page-limits">
      <input type="number" aria-label="First page" min="1" value={first} onChange={e => setFirst(e.target.value)}/>
      <span>–</span>
      <input type="number" aria-label="Last page" min={first} value={last} onChange={e => setLast(e.target.value)}/>
    </div>}
    <button className="button button-outline button-small"
      disabled={busy || (range && !(Number.isInteger(+first) && Number.isInteger(+last) && +first > 0 && +last >= +first))}
      onClick={() => onDraft(source.id, { pages: range ? { first, last } : null })}>
      <Plus size={14}/>{range ? 'Draft from pages' : 'Draft SOP'}
    </button>
  </div>;
}
