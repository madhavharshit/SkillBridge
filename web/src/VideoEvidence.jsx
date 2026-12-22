import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookmarkPlus, Clock3, Search } from 'lucide-react';
import { API, request, send } from './client.js';
import { moment, noteFields, noteText, timecode, timelineRows } from './video.js';
import './video.css';

function NoteDetails({ row }) {
  return <dl>{Object.entries(noteFields).map(([key, label]) => row[key] &&
    <div key={key}><dt>{label}</dt><dd>{row[key]}</dd></div>)}</dl>;
}

function NoteList({ notes, seek, edit, review, disabled }) {
  return notes.map(note => {
    const origin = note.history[0];
    return <article className="moment-note" key={note.id}>
      <div className="moment-actions">
        {!seek && <strong>{timecode(note.timestamp_seconds)}</strong>}
        {seek && <button className="moment-time" onClick={() => seek(note.timestamp_seconds)}>
          {timecode(note.timestamp_seconds)}
        </button>}
        <strong>{note.status === 'expert_reviewed' ? 'Reviewed note' : 'Needs review'}</strong>
        <small>{origin.username} · {origin.kind} {origin.evidence_id} {origin.run_id && '· run ' + origin.run_id}</small>
      </div>
      <NoteDetails row={note}/>
      <details><summary>History · {note.version}</summary>
        {note.history.map((event, index) => <div key={index}>
          <p>{event.username} · {event.operation} · {new Date(event.at).toLocaleString()}</p>
          {event.previous && <details><summary>Previous text</summary><NoteDetails row={event.previous}/></details>}
        </div>)}
      </details>
      {edit && <div className="moment-actions">
        <button className="text-action" disabled={disabled} onClick={() => edit(note)}>Edit note</button>
        {note.status !== 'expert_reviewed' && <button className="text-action" disabled={disabled}
          onClick={() => review(note)}>Mark reviewed</button>}
      </div>}
    </article>;
  });
}

export function ReviewerNotes({ sourceId }) {
  const [notes, setNotes] = useState(null);
  const [error, setError] = useState('');
  const load = () => {
    setError('');
    request('/api/sources/' + sourceId + '/decision-notes').then(setNotes).catch(err => setError(err.message));
  };
  return <details className="reviewer-notes" onToggle={e => e.currentTarget.open && load()}>
    <summary>Decision notes from this recording</summary>
    <p>Staff context only. Verify each decision against the recording before editing the procedure.</p>
    {error ? <p role="alert">{error}</p> : !notes ? 'Loading…' : notes.length ?
      <NoteList notes={notes}/> : 'No decision notes saved.'}
  </details>;
}

function NoteForm({ target, cancel, save, saving, error }) {
  const [values, setValues] = useState(noteText(target.note));
  const first = useRef(null);
  useEffect(() => { first.current?.focus(); }, []);
  return <form className="moment-form" onSubmit={e => { e.preventDefault(); save(values); }}>
    <strong>{target.note ? 'Edit decision' : 'Capture a decision'} · {timecode(target.time)}</strong>
    <p>Record what guided your judgment. Only staff can see these notes. Editing returns a note to review.</p>
    {Object.entries(noteFields).map(([key, label]) => {
      const required = ['observed_cue', 'decision'].includes(key);
      return <label key={key} className="form-control">
        <span>{label}{required && ' *'}</span>
        <textarea ref={key === 'observed_cue' ? first : null} rows={2} maxLength={1500}
          value={values[key]} required={required} disabled={saving}
          onChange={e => setValues({ ...values, [key]: e.target.value })}/>
      </label>;
    })}
    {error && <p role="alert">{error}</p>}
    <div className="moment-actions">
      <button disabled={saving || !values.observed_cue.trim() || !values.decision.trim()}
        className="button button-primary">{saving ? 'Saving…' : 'Save decision'}</button>
      <button type="button" className="text-action" disabled={saving} onClick={cancel}>Cancel</button>
    </div>
  </form>;
}

function EvidenceRow({ row, seek, capture, active, disabled }) {
  const { visual, candidate, comparison } = row;
  const summary = row.summary || row.sequence;
  const anchor = moment(row);
  return <article className={'moment-row' + (active ? ' at-playhead' : '')}>
    <div className="moment-actions">
      <button className="moment-time" onClick={() => seek(row.timestamp_start)}>
        {timecode(row.timestamp_start)}{row.timestamp_end > row.timestamp_start && ' – ' + timecode(row.timestamp_end)}
      </button>
      <strong>{row.window_id ? 'Window ' + row.window_id : row.frame_id ? 'Frame ' + row.frame_id :
        row.legacy ? 'Legacy sequence · no run link' : 'Transcript'}</strong>
      {anchor && <button disabled={disabled} className="text-action" onClick={() => capture(row)}>
        <BookmarkPlus size={14}/> Add note</button>}
    </div>
    {row.frame_url && <a href={API + row.frame_url} target="_blank" rel="noreferrer">
      <img loading="lazy" alt={'Frame at ' + timecode(row.timestamp_start)} src={API + row.frame_url}/></a>}
    {row.status && <p>{row.status.replaceAll('_', ' ')} · {row.selection_reason}</p>}
    {candidate && <small>{candidate.selected_for_detail ? 'Detailed sample' : 'Screening only'} · score {Number(candidate.score).toFixed(2)}
      {' · Unverified selection · '}{candidate.selection_reason || candidate.reasons.join(', ')}</small>}
    {row.frame_status === 'failed' && <p className="moment-caution">Frame analysis failed. Resume to retry.</p>}
    {visual && <><p><b>{visual.analysis_mode === 'uniform_sample' ? 'Local screen' : 'AI observation · unverified'}</b> {visual.description}</p>
      {Object.entries({ objects: 'Objects', observable_actions: 'Visible actions', visible_text: 'Visible text' })
        .map(([key, title]) => visual[key]?.length > 0 && <p key={key}><b>{title}</b> {visual[key].join(' · ')}</p>)}</>}
    {!!summary?.sample_changes?.length && <details className="sample-differences">
      <summary>Compare sampled images · {summary.sample_changes.length} pairs</summary>
      <p>Share of pixels that changed by more than 18 levels in any color channel at 160 × 90. Lighting or camera movement can also cause a difference.</p>
      {summary.sample_changes.map(change => <div key={change.to_frame}>
        {[[change.from_frame, change.start], [change.to_frame, change.end]].map(([id, time]) =>
          <button type="button" key={id} onClick={() => seek(time)}>
            <img src={API + '/api/sources/' + row.source_id + '/frames/' + id} alt={'Frame ' + id} loading="lazy"/>
            {timecode(time)}
          </button>)}
        <strong>{change.changed_percent}%</strong>
      </div>)}
    </details>}
    {summary?.sequence_summary && <p><b>AI sequence · unverified</b> {summary.sequence_summary}</p>}
    {summary?.visible_changes?.length > 0 && <p><b>Visible changes</b> {summary.visible_changes.join(' · ')}</p>}
    {[...(visual?.uncertainties || []), ...(summary?.uncertainties || []), ...(summary?.suggested_but_unproven || [])]
      .map((text, i) => <p className="moment-caution" key={i}>Uncertain · {text}</p>)}
    {row.audio_text && <p>{row.frame_id && <b>Transcript · </b>}{row.audio_text}</p>}
    {row.transcript_segments?.map((segment, i) => <p key={i}><b>Transcript · </b>{segment.text}</p>)}
    {comparison?.explanation && <details><summary>Compare sources · {comparison.references?.length || 0}</summary>
      <p>{comparison.explanation}</p>
      {comparison.references?.map((ref, i) => <p key={i}><b>{ref.reference}</b> {ref.excerpt}</p>)}
    </details>}
  </article>;
}

export function VideoEvidence({ sourceId, analysis, entries, audio }) {
  const player = useRef(null);
  const [current, setCurrent] = useState(0);
  const [playbackError, setPlaybackError] = useState(false);
  const [ready, setReady] = useState(false);
  const [filter, setFilter] = useState('All');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(40);
  const [notes, setNotes] = useState([]);
  const [target, setTarget] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const base = '/api/sources/' + sourceId;
  const notesPath = base + '/decision-notes';
  const reloadNotes = () => {
    setError('');
    return request(notesPath).then(setNotes).catch(err => setError(err.message));
  };
  useEffect(() => { reloadNotes(); }, [notesPath]);
  const rows = useMemo(() => timelineRows(entries, filter, query), [entries, filter, query]);
  const seek = seconds => {
    if (!ready || playbackError) return;
    player.current.currentTime = seconds;
    setCurrent(seconds);
  };
  const open = selection => {
    setMessage('');
    setError('');
    player.current.pause();
    seek(selection.time);
    setTarget(selection);
  };
  const persist = async (body, note) => {
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const result = await send(notesPath + (note ? '/' + note.id : ''), body, note ? 'PUT' : 'POST');
      setNotes(previous => [...previous.filter(n => n.id !== result.id), result]
        .sort((a, b) => a.timestamp_seconds - b.timestamp_seconds));
      setTarget(null);
      setMessage(body.operation === 'review' ? 'Decision reviewed.' : 'Decision saved for review.');
    } catch (err) { setError(err.message); }
    finally { setSaving(false); }
  };
  const save = text => target.note ?
    persist({ operation: 'edit', version: target.note.version, text }, target.note) :
    persist({ ...target.anchor, ...text });
  const Media = audio ? 'audio' : 'video';
  const segment = entries.find(row => row.chunk_id && row.timestamp_start <= current && current < row.timestamp_end);
  const sheets = analysis?.contact_sheets || [];
  return <section className="surface evidence-studio" id="video-evidence">
    <div className="recording-pane">
      <Media ref={player} controls playsInline preload="metadata" crossOrigin="use-credentials"
        src={API + base + '/recording'} aria-label="Original recording"
        onLoadedMetadata={() => setReady(true)} onError={() => setPlaybackError(true)}
        onTimeUpdate={e => setCurrent(e.currentTarget.currentTime)}/>
      {playbackError && <p role="alert">The recording is unavailable or this browser cannot play its format. You can still inspect saved evidence.</p>}
      <div className="moment-actions">
        <strong><Clock3 size={14}/> {timecode(current)}</strong>
        <button className="button button-outline button-small" disabled={!ready || playbackError || !!target || saving}
          onClick={() => {
            const time = player.current.currentTime;
            open({ time, anchor: { kind: 'recording', timestamp_seconds: time } });
          }}><BookmarkPlus size={15}/> Note at playhead</button>
      </div>
      {segment && <p className="moment-subtitle">{segment.audio_text}</p>}
      {target && <NoteForm target={target} save={save} cancel={() => { setTarget(null); setError(''); }}
        saving={saving} error={error}/>}
      {message && <p role="status">{message}</p>}
      {!target && error && <p role="alert">{error} <button className="text-action" onClick={reloadNotes}>Refresh notes</button></p>}
      <details open={!!notes.length} className="decision-list">
        <summary>Decision notes · {notes.length}</summary>
        <p>Staff knowledge only. Notes stay separate from generated procedures and training.</p>
        <NoteList notes={notes} seek={seek} disabled={!!target || saving}
          edit={note => open({ note, time: note.timestamp_seconds })}
          review={note => persist({ operation: 'review', version: note.version }, note)}/>
      </details>
      {!!sheets.length && <details><summary>Screening sheets · {sheets.length}</summary>
        {sheets.map(sheet => <img loading="lazy" key={sheet.number} src={API + sheet.url} alt={'Screening sheet ' + sheet.number}/>)}
      </details>}
    </div>
    <div className="moment-stream">
      <h2>Evidence timeline</h2>
      <p>Jump to a timestamp to check the original. AI observations describe sampled images only.</p>
      <div className="moment-filters">
        <label className="search-field"><Search size={15}/><input type="search" value={query} aria-label="Search timeline"
          placeholder="Search evidence or time" onChange={e => { setQuery(e.target.value); setLimit(40); }}/></label>
        <select aria-label="Timeline filter" value={filter} onChange={e => { setFilter(e.target.value); setLimit(40); }}>
          {['All', 'Transcript', 'Windows', 'Frames', 'Check'].map(value =>
            <option key={value} value={value}>{value === 'Check' ? 'Gaps & uncertainty' : value}</option>)}
        </select>
      </div>
      <div className="moment-results" tabIndex={0} aria-label="Timeline results">
        {rows.slice(0, limit).map(row => <EvidenceRow key={JSON.stringify([row.run_id, row.frame_id,
          row.window_id, row.chunk_id, row.timestamp_start, row.timestamp_end, row.legacy])}
          row={row} seek={seek} disabled={saving || !!target}
          active={current >= row.timestamp_start && current <= row.timestamp_end + 0.1}
          capture={entry => open({ time: entry.timestamp_start, anchor: moment(entry) })}/>)}
        {limit < rows.length && <button className="text-action" onClick={() => setLimit(limit + 40)}>
          Show more · {rows.length - limit} remaining</button>}
        {!rows.length && <p>{entries.length ? 'No matching moments.' :
          'No timeline evidence yet. You can record a decision at the playhead.'}</p>}
      </div>
    </div>
  </section>;
}
