(() => {
  const dialog=document.getElementById('safetyChatDialog');
  if(!dialog)return;
  const $=id=>document.getElementById(id);
  let alertId=null,mode='customer',pollTimer=null,loading=false,lastMessageCount=-1,currentUserId=null,chatClosed=false;

  function route(){
    const base=mode==='admin'?'/admin/safety-alerts/':'/safety/alerts/';
    return base+encodeURIComponent(alertId)+'/messages';
  }
  function render(messages){
    const box=$('safetyChatMessages');
    const shouldScroll=box.scrollHeight-box.scrollTop-box.clientHeight<90;
    box.innerHTML=messages.length?messages.map(message=>{
      const mine=message.sender_id===currentUserId;
      const sender=mine?'You':mode==='admin'?'Customer':'DRIVE Admin';
      return '<div class="chat-message '+(mine?'safety-chat-own':'')+'"><strong>'+driveEscape(sender)+'</strong><p>'+driveEscape(message.body)+'</p><small>'+driveDate(message.created_at)+'</small></div>';
    }).join(''):'<div class="empty-state">'+(mode==='admin'?'No messages yet. Start the conversation with this customer.':'No messages yet. Tell the DRIVE safety team what happened.')+'</div>';
    if(shouldScroll||messages.length!==lastMessageCount)box.scrollTop=box.scrollHeight;
    lastMessageCount=messages.length;
  }
  async function refresh(){
    if(!alertId||loading)return;
    loading=true;
    try{
      const result=await driveRequest(route());
      render(result.messages||[]);
      const status=result.alert?.status||'open';
      const closed=['resolved','false_alarm'].includes(status);chatClosed=closed;
      $('safetyChatStatus').textContent='SOS status: '+String(status).replaceAll('_',' ')+' · '+(closed?'Read-only conversation':'Live chat with DRIVE safety support');
      $('safetyChatText').disabled=closed;
      $('safetyChatSend').disabled=closed;
      $('safetyChatText').placeholder=closed?'This SOS conversation is closed.':'Write a message…';
      if(closed&&pollTimer){clearInterval(pollTimer);pollTimer=null;}
    }catch(error){
      $('safetyChatMessages').innerHTML='<div class="empty-state">'+driveEscape(error.message||'Could not load the SOS conversation.')+'</div>';
      $('safetyChatStatus').textContent='Unable to load conversation';
    }finally{loading=false;}
  }
  async function open(id,as='customer'){
    if(!id)return;
    alertId=id;mode=as==='admin'?'admin':'customer';lastMessageCount=-1;chatClosed=false;
    $('safetyChatTitle').textContent=mode==='admin'?'Chat with customer':'Chat with DRIVE admin';
    $('safetyChatStatus').textContent='Connecting to DRIVE safety support…';
    $('safetyChatMessages').innerHTML='<div class="empty-state">Loading SOS conversation…</div>';
    $('safetyChatText').value='';$('safetyChatText').disabled=false;$('safetyChatSend').disabled=false;
    if(!dialog.open)dialog.showModal();
    try{const user=await driveRequest('/users/me');currentUserId=user.id||null;}catch{currentUserId=null;}
    await refresh();
    if(pollTimer)clearInterval(pollTimer);
    if(!chatClosed)pollTimer=setInterval(refresh,2500);
  }
  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-safety-chat-alert]');
    if(button){event.preventDefault();open(button.dataset.safetyChatAlert,button.dataset.safetyChatMode||'customer');}
  });
  $('safetyChatForm')?.addEventListener('submit',async event=>{
    event.preventDefault();
    const body=$('safetyChatText').value.trim();
    if(!body||!alertId)return;
    const button=$('safetyChatSend');button.disabled=true;
    try{
      await driveRequest(route(),{method:'POST',body:JSON.stringify({body})});
      $('safetyChatText').value='';await refresh();
    }catch(error){driveToast(error.message||'Message could not be sent.');}
    finally{button.disabled=false;}
  });
  $('closeSafetyChat')?.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('click',event=>{if(event.target===dialog)dialog.close();});
  dialog.addEventListener('close',()=>{if(pollTimer){clearInterval(pollTimer);pollTimer=null;}alertId=null;loading=false;chatClosed=false;});
  window.DriveSafetyChat={open};
})();
