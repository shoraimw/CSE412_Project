(() => {
  const $=id=>document.getElementById(id);
  const SUPABASE_STORAGE_KEY='drive-supabase-auth';
  const VERIFIER_SUFFIX='-code-verifier';

  async function finish(){
    const query=new URLSearchParams(location.search);
    const oauthError=query.get('error_description')||query.get('error');
    if(oauthError)throw new Error(oauthError);

    const code=query.get('code');
    if(!code)throw new Error('Google did not return an authorization code. Return to login and start a new sign-in.');

    if(!window.supabase?.createClient)throw new Error('Google sign-in library could not be loaded.');

    const config=await driveRequest('/auth/config');
    if(!config?.url||!config?.anonKey)throw new Error('Supabase Auth configuration is missing.');

    // PKCE verifiers are browser-origin scoped. Refuse to exchange a code if
    // sign-in began on localhost/another Vercel alias or if browser storage vanished.
    const storage=window.localStorage;
    const startedOrigin=storage.getItem('drive-oauth-origin');
    if(startedOrigin && startedOrigin!==location.origin){
      throw new Error('Google sign-in started on '+startedOrigin+' but returned to '+location.origin+'. Start again from the DRIVE login page on this same website.');
    }
    const startedAt=Number(storage.getItem('drive-oauth-started-at')||0);
    if(startedAt && Date.now()-startedAt>4.5*60*1000){
      throw new Error('This Google sign-in took too long and its security code may have expired. Return to login and start again.');
    }
    let storageKey=storage.getItem('drive-oauth-storage-key')||SUPABASE_STORAGE_KEY;
    let verifierKey=storageKey+VERIFIER_SUFFIX;
    if(!storage.getItem(verifierKey)){
      // Compatibility with a verifier created by an older cached DRIVE login script.
      const candidates=Object.keys(storage).filter(key=>key.endsWith(VERIFIER_SUFFIX));
      if(candidates.length===1){
        verifierKey=candidates[0];
        storageKey=verifierKey.slice(0,-VERIFIER_SUFFIX.length);
      }
    }
    if(!storage.getItem(verifierKey)){
      throw new Error('The browser cannot find the Google sign-in security verifier. The login and callback must use the same browser tab and exact DRIVE website address. Open drive-ewu.vercel.app/login.html and start a fresh Google sign-in.');
    }

    // Use the same explicit localStorage and storage key as the login page.
    // Disable automatic URL detection and exchange this one-time code once.
    const client=window.supabase.createClient(config.url,config.anonKey,{
      auth:{
        storage,
        persistSession:true,
        autoRefreshToken:false,
        detectSessionInUrl:false,
        flowType:'pkce',
        storageKey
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
    storage.removeItem('drive-oauth-origin');
    storage.removeItem('drive-oauth-storage-key');
    storage.removeItem('drive-oauth-started-at');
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
