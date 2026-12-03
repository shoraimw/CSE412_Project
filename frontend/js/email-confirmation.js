(() => {
  const $=id=>document.getElementById(id);
  async function finishEmailConfirmation(){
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
      if(error||!data.session)throw new Error(error?.message||'The email confirmation code could not be verified. Please request a new link.');
      session=data.session;
    }else{
      const accessToken=value('access_token');
      const refreshToken=value('refresh_token');
      if(accessToken&&refreshToken){
        const {data,error}=await client.auth.setSession({access_token:accessToken,refresh_token:refreshToken});
        if(error||!data.session)throw new Error(error?.message||'The email confirmation session could not be verified.');
        session=data.session;
      }else{
        const tokenHash=value('token_hash');
        const type=value('type');
        if(tokenHash&&['signup','email','magiclink','invite'].includes(type)){
          const {data,error}=await client.auth.verifyOtp({token_hash:tokenHash,type});
          if(error||!data.session)throw new Error(error?.message||'The email confirmation link is invalid or expired.');
          session=data.session;
        }else{
          throw new Error('No valid email confirmation details were found. Please request a new confirmation email.');
        }
      }
    }
    if(!session?.access_token||!session?.refresh_token)throw new Error('Supabase did not return a complete email confirmation session.');
    if(session.user?.app_metadata?.provider!=='email'){
      await client.auth.signOut({scope:'local'}).catch(()=>{});
      throw new Error('Google and other social sign-in methods are disabled. Please use your DRIVE email and password.');
    }
    const payload=await driveRequest('/auth/email-session',{
      method:'POST',
      body:JSON.stringify({accessToken:session.access_token,refreshToken:session.refresh_token})
    });
    driveStoreSession(payload);
    await client.auth.signOut({scope:'local'}).catch(()=>{});
    $('emailStatus').textContent='Your email is verified. Opening your DRIVE workspace…';
    $('emailMessage').textContent='Email confirmation successful.';
    $('emailMessage').className='message success';
    location.replace(driveRoleHome(payload.user?.role));
  }
  finishEmailConfirmation().catch(error=>{
    $('emailStatus').textContent='Email confirmation could not be completed.';
    $('emailMessage').textContent=error.message;
    $('emailMessage').className='message error';
    $('emailBack').hidden=false;
  });
})();