import React, { useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { filterRecords, recordTime } from './training.js';
import './training.css';

const pageSize = 5;
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function SavedAt({ value }) {
  const date = new Date(recordTime(value));
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return <time dateTime={date.toISOString()}>{dateFormat.format(date)}</time>;
}

export default function TrainingHistory({ records, procedures, loading, onRefresh }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('all');
  const [page, setPage] = useState(0);
  const rows = filterRecords(records, procedures, query, status);
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
  const current = Math.min(page, lastPage);
  const first = current * pageSize;

  return <section className="surface training-history" aria-labelledby="history-title" aria-busy={loading}>
    <header className="section-heading">
      <div>
        <h2 id="history-title">Training records</h2>
        <p>Latest 100 saves across web and mobile. Each save is a separate record.</p>
      </div>
      <button className="text-action" disabled={loading} onClick={() => { setPage(0); onRefresh(); }}>
        <RefreshCw size={14}/> Refresh records
      </button>
    </header>
    {records.length > 0 && <div className="history-controls">
      <label className="search-field">
        <Search size={15}/>
        <input type="search" aria-label="Search training records" placeholder="Trainee, SOP or record number"
          value={query} onChange={(event) => { setQuery(event.target.value); setPage(0); }}/>
      </label>
      <select aria-label="Training status" value={status}
        onChange={(event) => { setStatus(event.target.value); setPage(0); }}>
        <option value="all">All records</option>
        <option value="completed">Completed</option>
        <option value="partial">In progress</option>
      </select>
    </div>}
    {rows.length ? <>
      <table aria-label="Saved training progress">
        <thead><tr>
          <th scope="col">Trainee</th><th scope="col">Procedure</th><th scope="col">Steps</th>
          <th scope="col">Quiz score</th><th scope="col">Status</th><th scope="col">Saved (local time)</th>
        </tr></thead>
        <tbody>{rows.slice(first, first + pageSize).map((record) => (
          <tr key={record.id}>
            <td data-label="Trainee"><strong>{record.trainee_name || 'Unnamed'}</strong><small>Record #{record.id}</small></td>
            <td data-label="Procedure">
              {record.changed ? 'Earlier revision' : record.title || 'Title unavailable'}
              <small>SOP {record.procedure_id}{record.changed && ` · Now titled “${record.title}”`}</small>
            </td>
            <td data-label="Steps">{record.completed_steps} / {record.total_steps}</td>
            <td data-label="Quiz score">{record.quiz_score}%</td>
            <td data-label="Status"><span className={`status ${record.completed ? 'status-approved' : 'status-draft'}`}>
              {record.completed ? 'Completed' : 'In progress'}
            </span>{record.certificate_code && <small>{record.certificate_code}</small>}</td>
            <td data-label="Saved"><SavedAt value={record.created_at}/></td>
          </tr>
        ))}</tbody>
      </table>
      <div className="history-footer">
        <span aria-live="polite">{first + 1}–{Math.min(first + pageSize, rows.length)} of {rows.length} saves</span>
        {lastPage > 0 && <>
          <button className="text-action" disabled={!current} onClick={() => setPage(current - 1)}>Newer</button>
          <button className="text-action" disabled={current === lastPage} onClick={() => setPage(current + 1)}>Older</button>
        </>}
      </div>
    </> : <p role="status" className="history-empty">{loading ? 'Loading records…' : records.length
      ? 'No saves match these filters.' : 'When a learner saves progress, their record will appear here.'}</p>}
  </section>;
}
