// api.js — a small client for PocketBase's REST API, so the page needs no SDK or build step.
// API reference: https://pocketbase.io/docs/api-records/
//
// The login token is kept in localStorage (key "pb_auth"). Any 401 answer means the token
// expired or was revoked: we forget it and reload, which shows the login screen.

const KEY = 'pb_auth';
let auth = JSON.parse(localStorage.getItem(KEY) || 'null');

export const isSignedIn = () => Boolean(auth?.token);

export function signOut() {
  auth = null;
  localStorage.removeItem(KEY);
}

async function req(method, path, body) {
  const res = await fetch('/api/' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: auth.token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && auth) { signOut(); location.reload(); }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    // PocketBase puts per-field problems in data.data, e.g. { start: { message: "Invalid format" } }.
    const fields = Object.entries(data?.data || {}).map(([k, v]) => `${k}: ${v.message}`).join('; ');
    throw new Error([data?.message || res.statusText, fields].filter(Boolean).join(' — '));
  }
  return data;
}

function saveAuth(data) {
  auth = { token: data.token, record: data.record };
  localStorage.setItem(KEY, JSON.stringify(auth));
}

export async function signIn(email, password) {
  saveAuth(await req('POST', 'collections/users/auth-with-password', { identity: email, password }));
}

/** Swap the token for a fresh one so an active user stays signed in. */
export async function refreshAuth() {
  saveAuth(await req('POST', 'collections/users/auth-refresh'));
}

/** All records of a collection matching a PocketBase filter, fetched page by page. */
export async function list(collection, filter = '', sort = '') {
  const out = [];
  for (let page = 1; ; page++) {
    const q = new URLSearchParams({ page, perPage: 500, skipTotal: 1, filter, sort });
    const { items } = await req('GET', `collections/${collection}/records?${q}`);
    out.push(...items);
    if (items.length < 500) return out;
  }
}

export const create = (collection, data) => req('POST', `collections/${collection}/records`, data);
export const update = (collection, id, data) => req('PATCH', `collections/${collection}/records/${id}`, data);
export const remove = (collection, id) => req('DELETE', `collections/${collection}/records/${id}`);
