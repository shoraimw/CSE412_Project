(() => {
  const $=id=>document.getElementById(id);

  async function finish(){
    const query=new URLSearchParams(location.search);
    if(query.get('error_description')||query.get('error')){
      throw new Error(query.get('error_description')||query.get('error'));
    }
    if(!query.get('code'))throw new Error('Google did not return an authorization code. Return to login and start again.');
    if(!window.supabase?.createClient)throw new Error('Google sign-in library could not be loaded.');

    const config=await driveRequest('/auth/config');
    // Let Supabase process the PKCE callback during client initialization.
    // Do not manually exchange the code while the client is recovering storage.
    const client=window.supabase.createClient(config.url,config.anonKey,{
      auth:{
        persistSession:true,
        autoRefreshToken:false,
        detectSessionInUrl:true,
        flowType:'pkce'
      }
    });

    const initialization=await client.auth.initialize();
    if(initialization?.error){
      throw new Error(
        'Supabase could not exchange the Google sign-in code: '+
        (initialization.error.message||'PKCE verification failed')+
        '. Start a fresh Google sign-in in this same browser.'
      );
    }

    const {data,error}=await client.auth.getSession();
    if(error)throw new Error('Supabase session could not be read: '+error.message);
    const session=data?.session;
    const accessToken=session?.access_token;
    const refreshToken=session?.refresh_token;

    if(typeof accessToken!=='string'||accessToken.length<20||
       typeof refreshToken!=='string'||refreshToken.length<20){
      throw new Error(
        'Supabase completed the callback but did not provide both session tokens. '+
        'Please start a fresh Google sign-in in this same browser tab. Do not reuse or refresh an old callback URL.'
      );
    }

    // Remove the single-use authorization code from the visible URL/history.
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
