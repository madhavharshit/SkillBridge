export function timecode(value) {
  const ticks = Math.round(Math.max(0, value || 0) * 100);
  const minutes = Math.floor(ticks / 6000);
  const seconds = String(Math.floor(ticks / 100) % 60).padStart(2, '0');
  return String(minutes).padStart(2, '0') + ':' + seconds +
    (ticks % 100 ? '.' + String(ticks % 100).padStart(2, '0') : '');
}

export function moment(entry) {
  if (entry.chunk_id) return { kind: 'transcript', evidence_id: entry.chunk_id };
  if (!entry.run_id) return null;
  if (entry.frame_id) return { kind: 'frame', evidence_id: entry.frame_id, run_id: entry.run_id };
  if (entry.window_id) return { kind: 'window', evidence_id: entry.window_id, run_id: entry.run_id };
  return null;
}

export function timelineRows(entries, filter, query) {
  const term = query.trim().toLowerCase();
  return entries.filter(entry => {
    const visual = entry.visual;
    const summary = entry.summary || entry.sequence;
    if (filter === 'Transcript' && !entry.chunk_id) return false;
    if (filter === 'Frames' && !entry.frame_id) return false;
    if (filter === 'Windows' && !entry.window_id) return false;
    if (filter === 'Check' && !(entry.frame_status === 'failed' ||
        ['partially_analyzed', 'unresolved_important'].includes(entry.status) ||
        visual?.uncertainties?.length || summary?.uncertainties?.length)) return false;
    return !term || [timecode(entry.timestamp_start), entry.audio_text, entry.selection_reason,
      visual?.description, visual?.objects, visual?.observable_actions, visual?.visible_text,
      visual?.uncertainties, summary?.sequence_summary, summary?.visible_changes, summary?.uncertainties,
      entry.transcript_segments?.map(row => row.text)].join(' ').toLowerCase().includes(term);
  });
}

export const noteFields = {
  observed_cue: 'Cue noticed', decision: 'Decision', context: 'Context',
  interpretation: 'Reasoning', action: 'Action taken', outcome: 'Observed result',
  exceptions: 'Exceptions', limits: 'Limits or uncertainties',
};

export function noteText(row = {}) {
  return Object.fromEntries(Object.keys(noteFields).map(key => [key, row[key] || '']));
}
