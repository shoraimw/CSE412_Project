(() => {
  if (document.getElementById('driveAiWidget')) return;
  const session = typeof driveSession === 'function' ? driveSession() : null;
  if (session?.role === 'admin') return;

  const root = document.createElement('div');
  root.className = 'drive-ai-widget';
  root.id = 'driveAiWidget';
  root.innerHTML = [
    '<section class="drive-ai-panel" id="driveAiPanel" role="dialog" aria-label="DRIVE AI travel assistant" aria-modal="false" hidden>',
    '<div class="assistant-chat-card">',
    '<div class="assistant-chat-header"><div class="assistant-brand-mark"><span aria-hidden="true">✦</span><div><strong>DRIVE AI</strong><small>Your multilingual travel helper</small></div></div>',
    '<div class="assistant-chat-header-actions"><button class="button button-outline button-small drive-ai-new-chat" type="button" id="assistantNewChat">New</button><button class="drive-ai-close" type="button" id="assistantWidgetClose" aria-label="Close DRIVE AI">×</button></div></div>',
    '<div class="assistant-messages" id="assistantMessages" role="log" aria-live="polite" aria-relevant="additions">',
    '<article class="assistant-message assistant"><span class="assistant-speaker">DRIVE AI</span><p>হ্যালো! Passenger, Driver বা Vehicle Owner—সবাই নিজের জন্য ride book, shared ride match ও Explore করতে পারবেন। Type করুন অথবা microphone দিয়ে নিজের ভাষায় বলুন।</p></article></div>',
    '<section class="assistant-match-list" id="assistantMatchList" aria-live="polite" hidden></section>',
    '<section class="assistant-action-card" id="assistantActionCard" aria-live="polite" hidden></section>',
    '<div class="assistant-quick-prompts" aria-label="Suggested prompts"><button type="button" data-prompt="আমার জন্য একটা Car ride book করতে সাহায্য করো।">Book a ride</button><button type="button" data-prompt="আমার রুটে কাছাকাছি কোনো shared ride আছে কি না খুঁজে দেখো।">Share a ride</button><button type="button" data-prompt="ঢাকায় historical আর nature type ঘোরার জায়গা সাজেস্ট করো।">Explore</button><button type="button" data-prompt="ঢাকায় ৩-৪টা historical আর nature জায়গা নিয়ে একটা multi-stop trip plan করতে চাই। আগে জায়গাগুলো দেখাও, আমি বেছে নেব।">Multi-stop</button></div>',
    '<div class="assistant-voice-controls"><label for="assistantVoiceLanguage"><span>Voice language (optional)</span><select id="assistantVoiceLanguage" aria-label="Choose the language you will speak">',
    '<option value="auto">Auto-detect</option><option value="bn">বাংলা</option><option value="en">English</option><option value="ar">العربية</option><option value="zh">中文</option><option value="hi">हिन्दी</option><option value="ur">اردو</option><option value="ja">日本語</option><option value="ko">한국어</option><option value="fr">Français</option><option value="es">Español</option><option value="de">Deutsch</option><option value="ru">Русский</option><option value="th">ไทย</option><option value="ms">Bahasa Melayu</option><option value="id">Bahasa Indonesia</option><option value="tr">Türkçe</option><option value="pt">Português</option><option value="ne">नेपाली</option>',
    '</select></label><button class="button button-outline button-small" id="assistantUseLocation" type="button" title="Allow DRIVE AI to use your current GPS position as pickup">⌖ Use my location</button><span class="assistant-voice-hint">Auto-detects speech · GPS is requested only when needed</span><button class="button button-outline button-small" id="assistantVoiceStop" type="button" hidden>Stop voice mode</button></div>',
    '<form class="assistant-composer" id="assistantForm"><label class="sr-only" for="assistantInput">Message DRIVE AI</label><textarea id="assistantInput" rows="1" maxlength="3000" placeholder="Ask me anything…" required></textarea>',
    '<div class="assistant-composer-actions"><button id="assistantMic" type="button" aria-label="Record a voice message" title="Record a voice message">🎙</button><button class="button button-dark" id="assistantSend" type="submit" aria-label="Send message">↑</button></div></form>',
    '<p class="assistant-input-note" id="assistantStatus">You stay in control. No ride is requested until you confirm.</p></div></section>',
    '<button class="drive-ai-launcher" id="driveAiLauncher" type="button" aria-expanded="false" aria-controls="driveAiPanel" aria-label="Need help? Open DRIVE AI">',
    '<span class="drive-ai-robot" aria-hidden="true"><span class="antenna"></span><span class="head"><span class="mouth"></span></span><span class="body"></span></span>',
    '<span class="drive-ai-sign"><strong>Need help?</strong><small>Tap or drag me</small></span></button>'
  ].join('');
  document.body.appendChild(root);

  const panel = root.querySelector('#driveAiPanel');
  const launcher = root.querySelector('#driveAiLauncher');
  const close = root.querySelector('#assistantWidgetClose');
  // Position only the floating launcher. Chat inputs and scrolling retain normal touch behavior.
  const positionKey = 'drive-ai-launcher-position-v1';
  const edge = 12;
  let preferred = null, drag = null, suppressClick = false;
  try {
    const saved = JSON.parse(localStorage.getItem(positionKey) || 'null');
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y))
      preferred = {x: Math.max(0, Math.min(1, saved.x)), y: Math.max(0, Math.min(1, saved.y))};
  } catch {}
  launcher.title = 'Tap to chat, or drag to move. Use arrow keys when focused.';
  launcher.setAttribute('aria-description', 'Drag to move, or use the arrow keys while focused.');
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  function bounds() {
    const width = document.documentElement.clientWidth || window.innerWidth;
    const height = document.documentElement.clientHeight || window.innerHeight;
    const nav = document.querySelector('.mobile-nav');
    const navRect = nav?.getBoundingClientRect();
    const bottom = navRect && navRect.height > 0 && navRect.top > 0 && navRect.top < height
      ? navRect.top : height;
    return {width, height, minX: edge, minY: edge,
      maxX: Math.max(edge, width - launcher.offsetWidth - edge),
      maxY: Math.max(edge, bottom - launcher.offsetHeight - edge)};
  }
  function avoidSoundToggle(x,y) {
    const sound=document.getElementById('driveSoundToggle');
    if(!sound||sound.hidden)return{x,y};
    const soundBox=sound.getBoundingClientRect();
    const b=bounds(),width=launcher.offsetWidth,height=launcher.offsetHeight,gap=8;
    const overlaps=(left,top)=>left<soundBox.right+gap&&left+width>soundBox.left-gap&&top<soundBox.bottom+gap&&top+height>soundBox.top-gap;
    if(!overlaps(x,y))return{x,y};
    const candidates=[
      {x:b.maxX,y},{x:b.minX,y},
      {x:b.maxX,y:b.minY},{x:b.minX,y:b.minY},
      {x:b.maxX,y:b.maxY},{x:b.minX,y:b.maxY},
      {x,y:b.minY},{x,y:b.maxY}
    ].map(point=>({x:clamp(point.x,b.minX,b.maxX),y:clamp(point.y,b.minY,b.maxY)}));
    const safe=candidates.filter(point=>!overlaps(point.x,point.y));
    if(!safe.length)return{x:b.maxX,y:b.minY};
    safe.sort((left,right)=>Math.hypot(left.x-x,left.y-y)-Math.hypot(right.x-x,right.y-y));
    return safe[0];
  }
  function placePanel() {
    if (panel.hidden) return;
    const b = bounds();
    const box = launcher.getBoundingClientRect();
    const width = Math.min(410, Math.max(1,b.width-2*edge));
    const above = box.top - 2*edge;
    const below = b.height - box.bottom - 2*edge;
    const useAbove = above >= below;
    const available = Math.max(above, below);
    const separate = available >= 390;
    const height = Math.max(1, Math.min(640, separate ? available : b.height-2*edge));
    const x = clamp(box.right-width,edge,Math.max(edge,b.width-width-edge));
    const y = separate ? (useAbove?box.top-edge-height:box.bottom+edge) : edge;
    Object.assign(panel.style,{position:'fixed',left:x+'px',top:y+'px',right:'auto',bottom:'auto',
      width:width+'px',height:height+'px',minHeight:'0',transformOrigin:useAbove?'bottom right':'top right'});
  }
  function moveTo(x,y,remember=false) {
    const b = bounds();
    x=clamp(x,b.minX,b.maxX); y=clamp(y,b.minY,b.maxY);
    const safe=avoidSoundToggle(x,y);x=safe.x;y=safe.y;
    Object.assign(root.style,{left:x+'px',top:y+'px',right:'auto',bottom:'auto'});
    if(remember){
      preferred={x:b.maxX===b.minX?0:(x-b.minX)/(b.maxX-b.minX),
        y:b.maxY===b.minY?0:(y-b.minY)/(b.maxY-b.minY)};
      try { localStorage.setItem(positionKey,JSON.stringify(preferred)); } catch {}
    }
    placePanel();
  }
  function restorePosition(){
    if(drag)return;
    const b=bounds();
    moveTo(preferred?b.minX+preferred.x*(b.maxX-b.minX):b.maxX,
      preferred?b.minY+preferred.y*(b.maxY-b.minY):b.maxY);
  }
  launcher.addEventListener('pointerdown', event=>{
    if(!event.isPrimary||event.button!==0)return;
    suppressClick=false;
    const box=root.getBoundingClientRect();
    drag={id:event.pointerId,startX:event.clientX,startY:event.clientY,x:box.left,y:box.top,moved:false};
    try { launcher.setPointerCapture(event.pointerId); } catch {}
  });
  launcher.addEventListener('pointermove',event=>{
    if(!drag||drag.id!==event.pointerId)return;
    const dx=event.clientX-drag.startX,dy=event.clientY-drag.startY;
    if(!drag.moved&&Math.hypot(dx,dy)<7)return;
    drag.moved=true;
    root.classList.add('drive-ai-dragging');
    if(event.cancelable)event.preventDefault();
    moveTo(drag.x+dx,drag.y+dy);
  });
  function finishDrag(event){
    if(!drag||drag.id!==event.pointerId)return;
    if(drag.moved){
      suppressClick=true;
      const box=root.getBoundingClientRect();
      moveTo(box.left,box.top,true);
    }
    drag=null;
    root.classList.remove('drive-ai-dragging');
  }
  launcher.addEventListener('pointerup',finishDrag);
  launcher.addEventListener('pointercancel',finishDrag);
  launcher.addEventListener('lostpointercapture',finishDrag);
  launcher.addEventListener('keydown',event=>{
    const steps={ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]};
    const delta=steps[event.key];
    if(!delta)return;
    event.preventDefault();
    const box=root.getBoundingClientRect();
    moveTo(box.left+delta[0],box.top+delta[1],true);
  });
  window.addEventListener('resize',restorePosition);
  window.addEventListener('pageshow',restorePosition);
  window.addEventListener('drive:sound-toggle-ready',restorePosition);
  restorePosition();

  function setOpen(open) {
    if (!open) window.dispatchEvent(new Event('drive-ai-widget-close'));
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    launcher.setAttribute('aria-label', open ? 'Close DRIVE AI' : 'Need help? Open DRIVE AI');
    if (open) {
      placePanel();
      const input = root.querySelector('#assistantInput');
      if (input && !input.disabled) setTimeout(() => input.focus(), 80);
    }
  }
  launcher.addEventListener('click', event => {
    if (suppressClick && event.detail !== 0) { suppressClick=false; event.preventDefault(); return; }
    suppressClick=false;
    setOpen(panel.hidden);
  });
  close.addEventListener('click', () => setOpen(false));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) setOpen(false);
  });

  const assistantScript = document.createElement('script');
  assistantScript.src = 'js/assistant.js';
  assistantScript.defer = true;
  document.body.appendChild(assistantScript);
})();