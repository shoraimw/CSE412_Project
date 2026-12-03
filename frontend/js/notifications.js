(() => {
  if(!driveRequireAuth('notifications.html'))return;
  const $=id=>document.getElementById(id);
  let seenNotificationIds=new Set(),initialized=false,loading=false;
  async function load(){
    if(loading)return;
    loading=true;
    try{
      const result=await driveRequest('/notifications');
      const rows=Array.isArray(result.items)?result.items:[];
      if(initialized){
        const fresh=rows.filter(note=>note.id&&!seenNotificationIds.has(note.id)).reverse();
        const audience=driveSession()?.role==='driver'?'driver':'passenger';
        fresh.forEach(note=>window.driveNotifyRide?.(
          'notification-'+note.id,'notice',audience,
          {title:note.title||'DRIVE update',message:note.body||'You have a new account or trip update.',icon:'🔔'}
        ));
      }
      seenNotificationIds=new Set(rows.map(note=>note.id).filter(Boolean));
      initialized=true;
      $('notificationList').innerHTML=rows.length?rows.map(n=>'<article class="list-item"><div class="list-item-main"><strong>'+driveEscape(n.title)+'</strong><small>'+driveEscape(n.body)+' · '+driveDate(n.created_at)+'</small></div><div class="row-actions">'+(!n.read_at?'<span class="pill warning">New</span><button class="button-mini" data-read="'+driveEscape(n.id)+'">Mark read</button>':'<span class="pill">Read</span>')+'</div></article>').join(''):'<div class="empty-state">You are all caught up. New activity will appear here.</div>';
      $('notificationList').querySelectorAll('[data-read]').forEach(button=>button.addEventListener('click',async()=>{
        button.disabled=true;
        try{await driveRequest('/notifications/'+button.dataset.read+'/read',{method:'PATCH'});await load();}
        catch(error){driveToast(error.message);button.disabled=false;}
      }));
    }catch(error){
      if(!initialized)$('notificationList').innerHTML='<div class="empty-state">'+driveEscape(error.message)+'</div>';
    }finally{loading=false;}
  }
  $('markAllRead').addEventListener('click',async()=>{
    try{await driveRequest('/notifications/read-all',{method:'PATCH'});driveToast('All notifications marked as read.');await load();}
    catch(error){driveToast(error.message);}
  });
  $('logoutButton').addEventListener('click',()=>{driveClearSession();location.href='index.html';});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
  load();
  setInterval(()=>{if(!document.hidden)load();},10000);
})();