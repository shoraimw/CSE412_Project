(() => {
  const $=id=>document.getElementById(id);

  async function finish(){
    const query=new URLSearchParams(location.search);
    if(query.get('error_description')||query.get('error')){
      throw new Error(query.get('error_description')||query.get('error'));
    }
    if(!window.supabase?.createClient)throw new Error('Google sign-in library could not be loaded.');

    const config=await driveRequest('/auth/config');
    // Handle the PKCE callback explicitly so the authorization code is exchanged
    // before DRIVE sends either token to its backend.
    const client=window.supabase.createClient(config.url,config.anonKey,{
      auth:{persistSession:true,autoRefreshToken:false,detectSessionInUrl:false,flowType:'pkce'}
    });

    let session=null;
    const code=query.get('code');
    if(code){
      const {data,error}=await client.auth.exchangeCodeForSession(code);
      if(error)throw new Error(error.message||'Google authorization code could not be exchanged. Please try again.');
      session=data.session;
    }else{
      const {data,error}=await client.auth.getSession();
      if(error)throw new Error(error.message||'Google sign-in session could not be read.');
      session=data.session;
    }

    const accessToken=session?.access_token;
    const refreshToken=session?.refresh_token;
    if(typeof accessToken!=='string'||accessToken.length<20||
       typeof refreshToken!=='string'||refreshToken.length<20){
      throw new Error('Google sign-in did not return a complete Supabase session. Return to login and try again.');
    }

    const payload=await driveRequest('/auth/oauth-session',{
      method:'POST',
      body:JSON.stringify({accessToken,refreshToken})
    });
    if(typeof payload.accessToken!=='string'||typeof payload.refreshToken!=='string'){
      throw new Error('DRIVE could not create your application session. Please try again.');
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
