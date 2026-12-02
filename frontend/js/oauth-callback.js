(() => {
  const $ = id => document.getElementById(id);
  const DEFAULT_STORAGE_KEY = 'drive-supabase-auth';
  const VERIFIER_SUFFIX = '-code-verifier';

  function readOAuthError() {
    const query = new URLSearchParams(location.search);
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    return query.get('error_description')
      || query.get('error')
      || hash.get('error_description')
      || hash.get('error');
  }

  function getStorage() {
    try {
      const storage = window.localStorage;
      // Accessing localStorage can throw in private or restricted browser contexts.
      storage.getItem('drive-oauth-origin');
      return storage;
    } catch {
      throw new Error('DRIVE cannot access this browser’s secure sign-in storage. Enable site storage and try again.');
    }
  }

  function findStorageKey(storage) {
    let storageKey = storage.getItem('drive-oauth-storage-key') || DEFAULT_STORAGE_KEY;
    let verifierKey = storageKey + VERIFIER_SUFFIX;

    if (!storage.getItem(verifierKey)) {
      const candidates = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key && key.endsWith(VERIFIER_SUFFIX) && storage.getItem(key)) candidates.push(key);
      }
      if (candidates.length === 1) {
        verifierKey = candidates[0];
        storageKey = verifierKey.slice(0, -VERIFIER_SUFFIX.length);
      }
    }

    if (!storage.getItem(verifierKey)) {
      throw new Error('The Google sign-in security verifier is missing. Return to drive-ewu.vercel.app/login.html and start a new sign-in in this same browser.');
    }

    return storageKey;
  }

  async function finish() {
    const oauthError = readOAuthError();
    if (oauthError) throw new Error(oauthError);

    const code = new URLSearchParams(location.search).get('code');
    if (!code) {
      throw new Error('Google did not return an authorization code. Return to login and start a new sign-in.');
    }

    const storage = getStorage();
    const startedOrigin = storage.getItem('drive-oauth-origin');
    if (startedOrigin && startedOrigin !== location.origin) {
      throw new Error('Google sign-in started on a different DRIVE website address. Open drive-ewu.vercel.app and start again in this same browser.');
    }

    const startedAt = Number(storage.getItem('drive-oauth-started-at') || 0);
    if (startedAt && Date.now() - startedAt > 4.5 * 60 * 1000) {
      throw new Error('This Google sign-in took too long and its security code may have expired. Return to login and start again.');
    }

    const storageKey = findStorageKey(storage);
    if (!window.supabase?.createClient) {
      throw new Error('The secure sign-in library could not be loaded. Refresh this page and try again.');
    }

    $('oauthStatus').textContent = 'Connecting your Google account to Supabase…';
    const config = await driveRequest('/auth/config');
    if (!config?.url || !config?.anonKey) {
      throw new Error('Supabase Auth configuration is missing. Please contact the DRIVE administrator.');
    }

    // Use the official Supabase SDK for the PKCE exchange. It reads the
    // verifier saved by signInWithOAuth and returns the complete session.
    const supabase = window.supabase.createClient(config.url, config.anonKey, {
      auth: {
        storage,
        storageKey,
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
        flowType: 'pkce'
      }
    });

    $('oauthStatus').textContent = 'Verifying your Google sign-in…';
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      const detail = error.message || 'The secure Google sign-in code could not be exchanged.';
      throw new Error(detail + ' Return to login and start a fresh sign-in.');
    }

    const session = data?.session;
    if (
      typeof session?.access_token !== 'string'
      || session.access_token.length < 20
      || typeof session?.refresh_token !== 'string'
      || session.refresh_token.length < 20
    ) {
      throw new Error('Supabase did not return a complete Google session. Return to login and start a fresh sign-in.');
    }

    // Remove the one-time authorization code from the address bar before
    // asking the DRIVE API to create its application session.
    history.replaceState({}, document.title, location.pathname);
    $('oauthStatus').textContent = 'Verifying your DRIVE account…';

    const payload = await driveRequest('/auth/oauth-session', {
      method: 'POST',
      body: JSON.stringify({
        accessToken: session.access_token,
        refreshToken: session.refresh_token
      })
    });

    if (
      typeof payload?.accessToken !== 'string'
      || payload.accessToken.length < 20
      || typeof payload?.refreshToken !== 'string'
      || payload.refreshToken.length < 20
    ) {
      throw new Error('DRIVE could not create a complete application session. Please try again.');
    }

    driveStoreSession(payload);
    storage.removeItem('drive-oauth-origin');
    storage.removeItem('drive-oauth-storage-key');
    storage.removeItem('drive-oauth-started-at');

    $('oauthStatus').textContent = 'Your account is verified. Opening your DRIVE workspace…';
    $('oauthMessage').textContent = 'Google sign-in successful.';
    $('oauthMessage').className = 'message success';
    location.replace(driveRoleHome(payload.user?.role));
  }

  finish().catch(error => {
    const message = error?.message || 'Please return to login and try again.';
    $('oauthStatus').textContent = 'Google sign-in could not be completed.';
    $('oauthMessage').textContent = message;
    $('oauthMessage').className = 'message error';
    $('oauthBack').hidden = false;
  });
})();
