export const API = import.meta.env.VITE_API_URL ?? 'http://localhost:8000';
let memberId;
export function bindUser(user) { memberId = user?.id; }

export function send(path, data = {}, method = 'POST') {
  return request(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}

export async function request(path, options = {}) {
  const owner = memberId;
  const response = await fetch(`${API}${path}`, {
    ...options, credentials: 'include',
    headers: { 'X-SkillBridge': 'web', ...(owner && { 'X-Member': String(owner) }), ...options.headers },
  });
  if (response.status === 401 && owner && owner === memberId) {
    window.dispatchEvent(new Event('session-ended'));
  }
  const text = await response.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { detail: text }; }
  if (!response.ok) {
    const detail = Array.isArray(body.detail)
      ? body.detail.map(({ loc, msg }) => [loc?.at(-1), msg].filter(Boolean).join(' · ')).join(' ')
      : body.detail;
    const error = new Error(detail || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return body;
}
