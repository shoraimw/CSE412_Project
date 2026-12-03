(() => {
  const $=id=>document.getElementById(id);
  async function finish(){
    const query=new URLSearchParams(location.search);
    const hash=new URLSearchParams(location.hash.replace(/^#/,'')); 
    const value=key=>query.get(key)||hash.get(key);
    const authError=value('error_description')||value('error');
    if(authError)throw new Error(authError);
    if(!window.supabase?.createClient)throw new Error('Supabase Auth could not be loaded. Refresh and try again.');
    const config=await driveRequest('/auth/config');
    const client=window.supabase.createClient(config.url,config.anonKey,{
      auth:{persistSession:true,autoRefreshToken:false,detectSessionInUrl:false,flowType:'pkce'}
    });
    let session=null;
    const code=value('code');
    if(code){
      const {data,error}=await client.auth.exchangeCodeForSession(code);
      if(error||!data.session)throw new Error(error?.message||'The secure sign-in code could not be exchanged. Please try again.');
      session=data.session;
    }else{
      const accessToken=value('access_token');
      const refreshToken=value('refresh_token');
      if(accessToken&&refreshToken){
        const {data,error}=await client.auth.setSession({access_token:accessToken,refresh_token:refreshToken});
        if(error||!data.session)throw new Error(error?.message||'The confirmation session could not be verified.');
        session=data.session;
      }else{
        const tokenHash=value('token_hash');
        const type=value('type');
        if(tokenHash&&['signup','email','magiclink','invite'].includes(type)){
          const {data,error}=await client.auth.verifyOtp({token_hash:tokenHash,type});
          if(error||!data.session)throw new Error(error?.message||'The email confirmation link is invalid or expired.');
          session=data.session;
        }else{
          const {data,error}=await client.auth.getSession();
          if(error||!data.session)throw new Error(error?.message||'No valid authentication session was returned. Please try again.');
          session=data.session;
        }
      }
    }
    if(!session?.access_token||!session?.refresh_token)throw new Error('Supabase did not return a complete sign-in session.');
    const payload=await driveRequest('/auth/oauth-session',{
      method:'POST',
      body:JSON.stringify({accessToken:session.access_token,refreshToken:session.refresh_token})
    });
    driveStoreSession(payload);
    await client.auth.signOut({scope:'local'}).catch(()=>{});
    $('oauthStatus').textContent='Your account is verified. Opening your DRIVE workspace…';
    $('oauthMessage').textContent='Authentication successful.';
    $('oauthMessage').className='message success';
    location.replace(driveRoleHome(payload.user?.role));
  }
  finish().catch(error=>{
    $('oauthStatus').textContent='Sign-in could not be completed.';
    $('oauthMessage').textContent=error.message;
    $('oauthMessage').className='message error';
    $('oauthBack').hidden=false;
  });
})();