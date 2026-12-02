const DRIVE_API_BASE = window.__DRIVE_API_BASE__ || '/api';
const DRIVE_TOKEN_KEY = 'drive_access_token';
let driveRefreshPromise = null;

function driveSession() {
  try { return JSON.parse(localStorage.getItem('drive_user') || 'null'); }
  catch { return null; }
}
function driveStoreSession(payload) {
  if (payload.accessToken) localStorage.setItem(DRIVE_TOKEN_KEY, payload.accessToken);
  if (payload.refreshToken) localStorage.setItem('drive_refresh_token', payload.refreshToken);
  if (payload.user) localStorage.setItem('drive_user', JSON.stringify(payload.user));
}
function driveClearSession() {
  localStorage.removeItem(DRIVE_TOKEN_KEY);
  localStorage.removeItem('drive_refresh_token');
  localStorage.removeItem('drive_user');
}
async function driveRefreshSession() {
  const refreshToken = localStorage.getItem('drive_refresh_token');
  if (!refreshToken) throw new Error('Your session has expired. Please log in again.');
  if (!driveRefreshPromise) {
    driveRefreshPromise = (async () => {
      const response = await fetch(DRIVE_API_BASE + '/auth/refresh', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || !payload.accessToken) {
        driveClearSession();
        throw new Error('Your session has expired. Please log in again.');
      }
      driveStoreSession(payload);
      return payload.accessToken;
    })().finally(() => { driveRefreshPromise = null; });
  }
  return driveRefreshPromise;
}
async function driveRequest(path, options = {}) {
  const isMultipart = typeof FormData !== 'undefined' && options.body instanceof FormData;
  const makeHeaders = token => ({
    ...(options.body && !isMultipart ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers || {}),
    ...(token ? { Authorization: 'Bearer ' + token } : {})
  });
  let token = localStorage.getItem(DRIVE_TOKEN_KEY);
  // Restore a valid app session when the access token is missing but a refresh token remains.
  if (!token && localStorage.getItem('drive_refresh_token')) {
    try { token = await driveRefreshSession(); }
    catch { throw new Error('Your session has expired. Please log in again.'); }
  }
  let response = await fetch(DRIVE_API_BASE + path, { ...options, headers: makeHeaders(token) });
  if (response.status === 401 && token && !path.startsWith('/auth/')) {
    try {
      token = await driveRefreshSession();
      response = await fetch(DRIVE_API_BASE + path, { ...options, headers: makeHeaders(token) });
    } catch { throw new Error('Your session has expired. Please log in again.'); }
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 413) {
      throw new Error('This voice message is too large. Please try again with a recording of up to 3 minutes.');
    }
    if (response.status === 429) {
      const message = Array.isArray(payload.message) ? payload.message.join(', ') : payload.message;
      throw new Error(message || 'DRIVE AI is receiving requests too quickly. Please wait a moment and try again.');
    }
    if ([502, 503, 504].includes(response.status)) {
      throw new Error(path.startsWith('/assistant/voice')
        ? 'Voice processing is temporarily unavailable. Please try a shorter recording or type your message.'
        : 'DRIVE is temporarily unavailable. Please try again shortly.');
    }
    const message = Array.isArray(payload.message) ? payload.message.join(', ') : payload.message;
    if (message) throw new Error(message);
    throw new Error(response.status >= 500
      ? 'DRIVE server is temporarily unavailable. Please try again shortly.'
      : 'The request could not be completed (HTTP ' + response.status + ').');
  }
  return payload;
}
function driveRequireAuth(next = 'dashboard.html') {
  if (!localStorage.getItem(DRIVE_TOKEN_KEY) && !localStorage.getItem('drive_refresh_token')) {
    window.location.href = 'login.html?next=' + encodeURIComponent(next);
    return false;
  }
  return true;
}
function driveEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  })[char]);
}
function drivePreferredCurrency() {
  try {
    const selected = String(localStorage.getItem('drive_currency') || driveSession()?.preferred_currency || 'BDT').toUpperCase();
    return /^[A-Z]{3}$/.test(selected) ? selected : 'BDT';
  } catch { return 'BDT'; }
}
function driveStoreCurrencyRates(rates, fetchedAt) {
  try {
    const clean = Object.fromEntries(Object.entries(rates || {}).filter(([code, rate]) =>
      /^[A-Z]{3}$/.test(code) && Number.isFinite(Number(rate)) && Number(rate) > 0
    ).map(([code, rate]) => [code, Number(rate)]));
    clean.BDT = 1;
    localStorage.setItem('drive_currency_rates', JSON.stringify(clean));
    localStorage.setItem('drive_currency_rates_at', String(fetchedAt ? new Date(fetchedAt).getTime() : Date.now()));
  } catch {}
}
function driveBdtMoney(value) {
  return '৳' + Number(value || 0).toLocaleString('en-BD', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function driveMoney(value) {
  const amount = Number(value || 0);
  const base = '৳' + amount.toLocaleString('en-BD', { maximumFractionDigits: 0 });
  const currency = drivePreferredCurrency();
  if (currency === 'BDT') return base;
  try {
    const rates = JSON.parse(localStorage.getItem('drive_currency_rates') || '{}');
    const rate = Number(rates[currency]);
    if (!Number.isFinite(rate) || rate <= 0) return base;
    const converted = new Intl.NumberFormat('en-US', {
      style: 'currency', currency, maximumFractionDigits: 2
    }).format(amount * rate);
    return converted + ' · ' + base;
  } catch { return base; }
}
async function driveWarmCurrencyRates() {
  const currency = drivePreferredCurrency();
  if (currency === 'BDT') return;
  try {
    const cachedAt = Number(localStorage.getItem('drive_currency_rates_at') || 0);
    if (cachedAt && Date.now() - cachedAt < 3600000) return;
    const response = await fetch(DRIVE_API_BASE + '/payments/rates', { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return;
    const payload = await response.json();
    if (payload?.rates) driveStoreCurrencyRates(payload.rates, payload.fetchedAt);
  } catch {}
}
function driveDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('en-BD', { dateStyle:'medium', timeStyle:'short' });
}
function driveToast(message, duration = 3000) {
  let node = document.getElementById('driveToast');
  if (!node) {
    node = document.createElement('div');
    node.id = 'driveToast'; node.className = 'toast'; node.setAttribute('role','status');
    document.body.appendChild(node);
  }
  node.textContent = message; node.hidden = false;
  clearTimeout(node._timer);
  node._timer = setTimeout(() => { node.hidden = true; }, duration);
}
function driveRoleHome(role) {
  return ({ admin:'admin.html', driver:'driver.html', vehicle_owner:'owner.html', passenger:'dashboard.html' })[role] || 'dashboard.html';
}


// Keep the user's display currency available to every DRIVE page.
void driveWarmCurrencyRates();
