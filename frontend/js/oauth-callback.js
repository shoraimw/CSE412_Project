(() => {
  const $ = id => document.getElementById(id);

  async function finish() {
    const query = new URLSearchParams(location.search);
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const oauthError = query.get('error_description')
      || query.get('error')
      || hash.get('error_description')
      || hash.get('error');
    if (oauthError) throw new Error(oauthError);

    const code = query.get('code');
    if (!code) {
      throw new Error('Google did not return an authorization code. Return to login and start a new sign-in.');
    }

    if (!window.supabase?.createClient) {
      throw new Error('The secure sign-in library could not be loaded. Refresh this page and try again.');
    }

    $('oauthStatus').textContent = 'Connecting your Google account to Supabase…';
    const config = await driveRequest('/auth/config');
    if (!config?.url || !config?.anonKey) {
      throw new Error('Supabase Auth configuration is missing. Please contact the DRIVE administrator.');
    }

    // IMPORTANT: use exactly the same Supabase client defaults as login.js.
    // The default browser storage key is derived from the Supabase project URL.
    // Do not provide a custom storage object or storageKey here.
    const client = window.supabase.createClient(config.url, config.anonKey, {
      auth: {
        flowType: 'pkce',
        detectSessionInUrl: false,
        autoRefreshToken: false
      }
    });

    $('oauthStatus').textContent = 'Verifying your Google sign-in…';
    const { data, error } = await client.auth.exchangeCodeForSession(code);
    if (error) {
      const detail = error.message || 'The secure Google sign-in code could not be exchanged.';
      if (/code verifier.*not found|verifier.*not found/i.test(detail)) {
        throw new Error('The Google sign-in security verifier was not available in this browser. Start again from this same DRIVE address, in the same Chrome profile, with site storage enabled.');
      }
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
