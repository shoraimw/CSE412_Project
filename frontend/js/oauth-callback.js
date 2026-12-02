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

    const config=await driveRequest('/auth/config');
    if(!config?.url||!config?.anonKey)throw new Error('Supabase Auth configuration is missing.');
    const storage=window.localStorage;
    const startedOrigin=storage.getItem('drive-oauth-origin');
    if(startedOrigin&&startedOrigin!==location.origin)throw new Error('Google sign-in started on a different DRIVE website address. Start again from drive-ewu.vercel.app/login.html.');
    const startedAt=Number(storage.getItem('drive-oauth-started-at')||0);
    if(startedAt&&Date.now()-startedAt>4.5*60*1000)throw new Error('This Google sign-in took too long and its security code may have expired. Return to login and start again.');

    let storageKey=storage.getItem('drive-oauth-storage-key')||SUPABASE_STORAGE_KEY;
    let verifierKey=storageKey+VERIFIER_SUFFIX;
    if(!storage.getItem(verifierKey)){
      const candidates=Object.keys(storage).filter(key=>key.endsWith(VERIFIER_SUFFIX));
      if(candidates.length===1){verifierKey=candidates[0];storageKey=verifierKey.slice(0,-VERIFIER_SUFFIX.length);}
    }
    const codeVerifier=storage.getItem(verifierKey);
    if(!codeVerifier)throw new Error('The browser cannot find the Google sign-in security verifier. Start a fresh sign-in from drive-ewu.vercel.app/login.html in this same browser.');

    $('oauthStatus').textContent='Exchanging your secure Google sign-in code…';
    let response,tokenData={};
    try{
      response=await fetch(config.url.replace(/\/+$/,'')+'/auth/v1/token?grant_type=pkce',{
        method:'POST',
        headers:{'Content-Type':'application/json','apikey':config.anonKey},
        body:JSON.stringify({auth_code:code,code_verifier:codeVerifier})
      });
      tokenData=await response.json().catch(()=>({}));
    }catch(error){
      throw new Error('Could not reach Supabase Auth to finish Google sign-in: '+(error?.message||'Network error')+'. Please try again.');
    }
    if(!response.ok){
      const detail=tokenData.msg||tokenData.message||tokenData.error_description||tokenData.error;
      throw new Error('Supabase PKCE exchange failed (HTTP '+response.status+'): '+(detail||'Please start a fresh Google sign-in.'));
    }
    const accessToken=tokenData.access_token;
    const refreshToken=tokenData.refresh_token;
    if(typeof accessToken!=='string'||accessToken.length<20||typeof refreshToken!=='string'||refreshToken.length<20){
      const returnedFields=Object.keys(tokenData).filter(key=>!['access_token','refresh_token','id_token'].includes(key));
      throw new Error('Supabase accepted the Google code but did not return both required session tokens. Response fields: '+(returnedFields.join(', ')||'none')+'. Please start a new sign-in.');
    }

    storage.removeItem(verifierKey);
    history.replaceState({},document.title,location.pathname);
    $('oauthStatus').textContent='Verifying your DRIVE account…';
    const payload=await driveRequest('/auth/oauth-session',{
      method:'POST',
      body:JSON.stringify({accessToken,refreshToken})
    });
    if(typeof payload.accessToken!=='string'||payload.accessToken.length<20||typeof payload.refreshToken!=='string'||payload.refreshToken.length<20){
      throw new Error('DRIVE could not create a complete application session. Please try again.');
    }
    driveStoreSession(payload);
    storage.removeItem('drive-oauth-origin');
    storage.removeItem('drive-oauth-storage-key');
    storage.removeItem('drive-oauth-started-at');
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