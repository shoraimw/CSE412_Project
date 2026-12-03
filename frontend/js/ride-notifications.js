(() => {
  let audioContext=null,popupTimer=null;
  const soundKey='drive_notification_sound';
  const soundEnabled=()=>{try{return localStorage.getItem(soundKey)!=='off';}catch{return true;}};
  function unlockAudio(){
    try{
      const AudioContextClass=window.AudioContext||window.webkitAudioContext;
      if(!AudioContextClass)return;
      if(!audioContext)audioContext=new AudioContextClass();
      if(audioContext.state==='suspended')audioContext.resume().catch(()=>{});
    }catch{}
  }
  document.addEventListener('pointerdown',unlockAudio,{once:true,passive:true});
  document.addEventListener('keydown',unlockAudio,{once:true});
  function playSound(kind='notice'){
    if(!soundEnabled())return;
    try{
      const AudioContextClass=window.AudioContext||window.webkitAudioContext;
      if(!AudioContextClass)return;
      if(!audioContext)audioContext=new AudioContextClass();
      const schedule=()=>{
        const tones={
          new_request:[988,784,988,1318],
          driver_assigned:[659,880,1047],
          driver_arrived:[880,1175,1397],
          trip_started:[523,659,784],
          completed:[784,988,1175],
          trip_shared:[659,784,988],
          notice:[740,988]
        }[kind]||[740,988];
        tones.forEach((frequency,index)=>{
          const oscillator=audioContext.createOscillator(),gain=audioContext.createGain();
          const at=audioContext.currentTime+index*.14;
          oscillator.type='sine';oscillator.frequency.setValueAtTime(frequency,at);
          gain.gain.setValueAtTime(.0001,at);gain.gain.exponentialRampToValueAtTime(.11,at+.025);
          gain.gain.exponentialRampToValueAtTime(.0001,at+.13);
          oscillator.connect(gain);gain.connect(audioContext.destination);
          oscillator.start(at);oscillator.stop(at+.14);
        });
      };
      if(audioContext.state==='suspended')audioContext.resume().then(schedule).catch(()=>{});
      else schedule();
    }catch{}
  }
  function showPopup(title,message,kind='notice',icon='🔔'){
    let popup=document.getElementById('driveEventPopup');
    if(!popup){
      popup=document.createElement('div');popup.id='driveEventPopup';popup.className='drive-event-popup';
      popup.setAttribute('role','status');popup.setAttribute('aria-live','polite');
      document.body.appendChild(popup);
    }
    popup.innerHTML='';
    const badge=document.createElement('span');badge.className='drive-event-icon';badge.textContent=icon;
    const copy=document.createElement('div');copy.className='drive-event-copy';
    const heading=document.createElement('strong');heading.textContent=title;
    const body=document.createElement('p');body.textContent=message;
    copy.append(heading,body);
    const close=document.createElement('button');close.type='button';close.className='drive-event-close';close.setAttribute('aria-label','Dismiss notification');close.textContent='×';
    close.addEventListener('click',()=>{popup.hidden=true;});
    popup.append(badge,copy,close);popup.hidden=false;
    if(popupTimer)clearTimeout(popupTimer);
    popupTimer=setTimeout(()=>{if(popup.isConnected)popup.hidden=true;},6500);
    playSound(kind);
  }
  const messages={
    new_request:{title:'New ride request',message:'A new passenger request is waiting in your Driver workspace.',icon:'🚘'},
    driver_assigned:{title:'Driver confirmed',message:'A driver accepted your request and is heading to your pickup point.',icon:'🚗'},
    driver_arrived:{title:'Driver arrived',message:'Your driver has reached the pickup point.',icon:'📍'},
    trip_started:{title:'Trip started',message:'Your journey is now in progress. You can follow the map below.',icon:'🛣️'},
    trip_shared:{title:'Trip link created',message:'Your private trip link is ready. Share it only with people you trust.',icon:'🔗'},
    notice:{title:'DRIVE update',message:'You have a new trip update.',icon:'🔔'}
  };
  window.driveNotifyRide=function(rideId,eventType,audience='passenger',details={}){
    if(!rideId||!eventType)return;
    const role=audience==='driver'?'driver':'passenger';
    const key='drive_event_'+role+'_'+eventType+'_'+rideId;
    try{if(localStorage.getItem(key))return;localStorage.setItem(key,'1');}catch{}
    const base=messages[eventType]||messages.notice;
    showPopup(details.title||base.title,details.message||base.message,eventType,details.icon||base.icon);
  };
  window.driveArrivalNotice=function(rideId,audience='passenger'){
    if(!rideId)return;
    const role=audience==='driver'?'driver':'passenger';
    const key='drive_arrival_notice_'+role+'_'+rideId;
    try{if(localStorage.getItem(key))return;localStorage.setItem(key,'1');}catch{}
    let dialog=document.getElementById('driveArrivalDialog');
    if(!dialog){
      dialog=document.createElement('dialog');dialog.id='driveArrivalDialog';dialog.className='drive-arrival-dialog';
      document.body.appendChild(dialog);
    }
    const message=role==='driver'?'Your trip has been completed successfully. Thank you for driving with DRIVE.':'Your journey has been completed successfully. Thank you for riding with DRIVE.';
    dialog.innerHTML='<div class="arrival-check">✓</div><p class="eyebrow">DRIVE · TRIP COMPLETE</p><h2>Destination reached!</h2><p>'+message+'</p><button type="button" class="button button-dark" id="arrivalClose">Got it</button>';
    if(typeof dialog.showModal==='function')dialog.showModal();
    else dialog.setAttribute('open','');
    dialog.querySelector('#arrivalClose').addEventListener('click',()=>{dialog.close?.();window.dispatchEvent(new CustomEvent('drive:arrival-dismissed',{detail:{rideId}}));});
    playSound('completed');
  };
  const toggle=document.createElement('button');
  toggle.type='button';toggle.id='driveSoundToggle';toggle.className='drive-sound-toggle';
  function renderToggle(){const enabled=soundEnabled();toggle.textContent=enabled?'♪ Sound on':'♪ Sound off';toggle.setAttribute('aria-pressed',String(enabled));toggle.setAttribute('aria-label',enabled?'Turn notification sounds off':'Turn notification sounds on');}
  toggle.addEventListener('click',()=>{
    try{localStorage.setItem(soundKey,soundEnabled()?'off':'on');}catch{}
    unlockAudio();renderToggle();
    if(soundEnabled())playSound('notice');
  });
  toggle.title='Turn notification sounds on or off';
  renderToggle();document.body.appendChild(toggle);
  window.dispatchEvent(new Event('drive:sound-toggle-ready'));
})();