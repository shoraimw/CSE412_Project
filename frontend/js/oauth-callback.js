(() => {
  const $=id=>document.getElementById(id);
  const SUPABASE_STORAGE_KEY='drive-supabase-auth';

  async function finish(){
    const query=new URLSearchParams(location.search);
    const oauthError=query.get('error_description')||query.get('error');
    if(oauthError)throw new Error(oauthError);

    const code=query.get('code');
    if(!code)throw new Error('Google did not return an authorization code. Return to login and start a new sign-in.');

    if(!window.supabase?.createClient)throw new Error('Google sign-in library could not be loaded.');

    const config=await driveRequest('/auth/config');
    if(!config?.url||!config?.anonKey)throw new Error('Supabase Auth configuration is missing.');

    // The login page and callback must share this exact storage key so the
    // PKCE verifier created before leaving for Google can be read here.
    // Disable automatic URL detection and exchange the one-time code exactly once.
    const client=window.supabase.createClient(config.url,config.anonKey,{
      auth:{
        persistSession:true,
        autoRefreshToken:false,
        detectSessionInUrl:false,
        flowType:'pkce',
        storageKey:SUPABASE_STORAGE_KEY
      }
    });

    let exchange;
    try{
      exchange=await client.auth.exchangeCodeForSession(code);
    }catch(error){
      throw new Error('Supabase could not exchange the Google authorization code: '+(error?.message||'Unknown PKCE error')+'. Start a completely new Google sign-in.');
    }
    if(exchange?.error){
      throw new Error('Supabase rejected the Google authorization code: '+exchange.error.message+'. Start a completely new Google sign-in in this same browser.');
    }

    const session=exchange?.data?.session;
    const accessToken=session?.access_token;
    const refreshToken=session?.refresh_token;
    if(typeof accessToken!=='string'||accessToken.length<20||
       typeof refreshToken!=='string'||refreshToken.length<20){
      throw new Error('Supabase accepted the authorization code but returned an incomplete session. Please start a new Google sign-in.');
    }

    // The code is single-use. Remove it from the address bar after exchange.
    history.replaceState({},document.title,location.pathname);

    const payload=await driveRequest('/auth/oauth-session',{
      method:'POST',
      body:JSON.stringify({accessToken,refreshToken})
    });
    if(typeof payload.accessToken!=='string'||payload.accessToken.length<20||
       typeof payload.refreshToken!=='string'||payload.refreshToken.length<20){
      throw new Error('DRIVE could not create a complete application session. Please try again.');
    }

    driveStoreSession(payload);
    await client.auth.signOut({scope:'local'}).catch(()=>{});
    $('oauthStatus').textContent='Your account is verified. Opening your DRIVE workspace…';
    $('oauthMessage').textContent='Sign-in successful.';
    $('oauthMessage').className='message success';
    location.replace(driveRoleHome(payload.user?.role));
  }

  finish().catch(error=>{
    $('oauthStatus').textContent='Google sign-in could not be completed.';
    $('oauthMessage').textContent=error.message||'Please return to login and try again.';
    $('oauthMessage').className='message error';
    $('oauthBack').hidden=false;
  });
})();
