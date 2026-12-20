import React, { useEffect, useState } from 'react';
import { KeyRound, LogOut } from 'lucide-react';
import { bindUser, request, send } from './client.js';
import './access.css';

const roles = { admin: 'Administrator', expert: 'Expert', trainee: 'Trainee' };
const modes = { login: 'Sign in', join: 'Join a team', create: 'Create organization' };
const primary = 'button button-primary';
const outline = 'button button-outline';

function Field({ label, ...props }) {
  return <label>{label}<input required {...props}/></label>;
}

function Username() {
  return <Field label="Username" name="username" pattern="[a-z0-9][a-z0-9._\-]{1,59}"
    title="2–60 lowercase letters, numbers, dots, underscores or hyphens. Start with a letter or number."
    autoCapitalize="none" autoComplete="username"/>;
}

function Password({ current = false, name = 'password', label = 'Password' }) {
  return <Field label={label} name={name} type="password" minLength={12} maxLength={256}
    autoComplete={current ? 'current-password' : 'new-password'}/>;
}

function Role({ value, ...props }) {
  return <select aria-label="Role" name="role" defaultValue={value} {...props}>
    {Object.entries(roles).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
  </select>;
}

export function Access({ Workspace }) {
  const [signup, setSignup] = useState(false);
  const [user, setUser] = useState(null);
  const [mode, setMode] = useState('login');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  function change(next, message = '') {
    bindUser(next);
    setUser(next);
    setMode('login');
    setError(message);
  }
  useEffect(() => {
    let live = true;
    const expire = () => change(null, 'Your session ended. Please sign in again.');
    window.addEventListener('session-ended', expire);
    request('/api/auth/options').then((value) => { if (live) setSignup(value.organization_signup); })
      .catch(() => { if (live) setSignup(false); });
    request('/api/auth/me').then((value) => { if (live) change(value); })
      .catch((e) => { if (live && e.status !== 401) setError(e.message); })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; window.removeEventListener('session-ended', expire); };
  }, []);
  async function enter(event) {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true);
    setError('');
    try { change(await send(mode === 'login' ? '/api/auth/login' : '/api/auth/register', data)); }
    catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  if (user) return <Workspace key={user.id} user={user} onUser={change}/>;
  return <main className="entry access">
    <section>
      <div className="access-row"><span className="brand-mark"><span/><span/><span/></span><strong>SkillBridge AR</strong></div>
      <h1>{modes[mode]}</h1>
      <p>{mode === 'create' ? 'Start a private workspace as its first administrator. Choose a unique key for your team.'
        : mode === 'join' ? 'Use the key, username and single-use code from your administrator.'
        : 'Use your organization key and personal account.'}</p>
      <form key={mode} onSubmit={enter}>
        {mode === 'create' && <Field label="Organization name" name="name" maxLength={100}/>}
        <Field label="Organization key" name="organization" pattern="[a-z0-9][a-z0-9\-]{1,47}"
          autoCapitalize="none" autoComplete="off" placeholder="e.g. north-plant"
          title="2–48 lowercase letters, numbers or hyphens. Start with a letter or number."/>
        <Username/>
        {mode === 'join' && <Field label="Invitation code" name="invite" autoComplete="off"/>}
        <Password current={mode === 'login'}/>
        {mode !== 'login' && <small>Use at least 12 characters for your password.</small>}
        {error && <p role="alert">{error}</p>}
        <button className={primary} disabled={busy}><KeyRound size={16}/>{busy ? 'Please wait…' : modes[mode]}</button>
      </form>
      <div className="access-row">{Object.entries(modes).filter(([id]) => mode !== id && (id !== 'create' || signup)).map(([id, name]) =>
        <button className="text-action" disabled={busy} key={id} onClick={() => { setMode(id); setError(''); }}>{name}</button>)}</div>
    </section>
  </main>;
}

function Team({ user, team, run, onUser }) {
  const [ticket, setTicket] = useState(null);
  function form(action) {
    return (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.currentTarget));
      run(() => action(data));
    };
  }
  async function invite(data) {
    setTicket(null);
    const { code } = await send('/api/organization/invites', data);
    setTicket({ ...data, code });
  }
  function update(member, change) {
    const data = { active: member.active, role: member.role, ...change };
    if (window.confirm('Change access for ' + member.username + ' to ' +
        (data.active ? roles[data.role] : 'disabled') + '? This signs them out.')) {
      run(() => send('/api/organization/members/' + member.id, data, 'PATCH'));
    }
  }
  return <>
    <section>
      <h2>Organization</h2>
      <form className="access-row" onSubmit={form(async (data) => onUser(await send('/api/organization', data, 'PATCH')))}>
        <Field label="Display name" name="name" defaultValue={user.name} maxLength={100}/>
        <button className={outline}>Save name</button>
      </form>
    </section>
    <section>
      <h2>Invite a member</h2>
      <p>Trainees learn from approved procedures. Experts also manage sources and review SOPs. Administrators can change team access.</p>
      <form className="access-row" onSubmit={form(invite)}>
        <Username/><Role value="trainee"/><button className={primary}>Create invitation</button>
      </form>
      {ticket && <div className="ticket" role="status">
        Share privately with {ticket.username} · {roles[ticket.role]} · key <strong>{user.organization}</strong>
        <code>{ticket.code}</code>Copy this code now. It works once within 24 hours.
        <button className="text-action" onClick={() => setTicket(null)}>Hide code</button>
      </div>}
      {team?.invites.map((item) => <div className="access-row team-line" key={item.id}>
        <span>{item.username} · {roles[item.role]}<br/>Expires {new Date(item.expires * 1000).toLocaleString()}</span>
        <button className={outline} onClick={() => run(async () => {
          await request('/api/organization/invites/' + item.id, { method: 'DELETE' });
          if (ticket?.username === item.username) setTicket(null);
        })}>Revoke</button>
      </div>)}
    </section>
    <section>
      <h2>Members</h2>
      {team?.members.map((member) => <div key={member.id} className="access-row team-line">
        <strong>{member.username} {member.active ? '' : '· disabled'}</strong>
        {member.id === user.id ? <span>You · Administrator</span> : <>
          <select aria-label={'Role for ' + member.username} value={member.role}
            onChange={(e) => update(member, { role: e.target.value })}>
            {Object.entries(roles).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          <button className={outline} onClick={() => update(member, { active: !member.active })}>
            {member.active ? 'Disable' : 'Enable'}
          </button>
        </>}
      </div>)}
    </section>
  </>;
}

export function Account({ user, onUser }) {
  const [team, setTeam] = useState(null);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function run(action) {
    setBusy(true);
    setError('');
    try {
      if (action) await action();
      if (user.role === 'admin') setTeam(await request('/api/organization'));
    } catch (e) { setError(e.message); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    run();
    if (user.role !== 'trainee') request('/api/reviews').then(setHistory).catch((e) => setError(e.message));
  }, []);
  async function exit(path, data) {
    setBusy(true);
    try { await send(path, data); onUser(null); }
    catch (e) { setError(e.message); setBusy(false); }
  }
  return <fieldset className="access account" disabled={busy}>
    <section className="access-row">
      <div><h2>{user.username} · {roles[user.role]}</h2><p>{user.name} · Organization key <strong>{user.organization}</strong></p></div>
      <button className={outline} onClick={() => exit('/api/auth/logout')}><LogOut size={16}/>Sign out</button>
    </section>
    {error && <p role="alert">{error}</p>}
    {user.role === 'admin' && <Team {...{ user, team, run, onUser }}/>}
    <section>
      <h2>Change password</h2><p>Use at least 12 characters. Saving signs you out on all devices.</p>
      <form className="access-row" onSubmit={(e) => {
        e.preventDefault();
        exit('/api/auth/password', Object.fromEntries(new FormData(e.currentTarget)));
      }}>
        <Password name="current" label="Current password" current/><Password label="New password"/>
        <button className={outline}>Change password</button>
      </form>
    </section>
    {user.role !== 'trainee' && <section>
      <h2>Review history</h2><p>Latest 100 edits and review decisions in this organization.</p>
      {!history.length && <p>No decisions recorded yet.</p>}
      {history.map((event) => <details key={event.id}>
        <summary>{event.reviewer} · {event.action} · SOP {event.procedure_id} · {event.procedure.title}</summary>
        <p>{event.created_at} · {event.procedure.status} {event.procedure.rejection_note}</p>
        <pre>{JSON.stringify(event.procedure, null, 2)}</pre>
      </details>)}
    </section>}
  </fieldset>;
}
