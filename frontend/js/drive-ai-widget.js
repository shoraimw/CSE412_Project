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
    '<span class="drive-ai-sign"><strong>Need help?</strong><small>Just press me</small></span></button>'
  ].join('');
  document.body.appendChild(root);

  const panel = root.querySelector('#driveAiPanel');
  const launcher = root.querySelector('#driveAiLauncher');
  const close = root.querySelector('#assistantWidgetClose');
  function setOpen(open) {
    if (!open) window.dispatchEvent(new Event('drive-ai-widget-close'));
    panel.hidden = !open;
    launcher.setAttribute('aria-expanded', String(open));
    launcher.setAttribute('aria-label', open ? 'Close DRIVE AI' : 'Need help? Open DRIVE AI');
    if (open) {
      const input = root.querySelector('#assistantInput');
      if (input && !input.disabled) setTimeout(() => input.focus(), 80);
    }
  }
  launcher.addEventListener('click', () => setOpen(panel.hidden));
  close.addEventListener('click', () => setOpen(false));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !panel.hidden) setOpen(false);
  });

  const assistantScript = document.createElement('script');
  assistantScript.src = 'js/assistant.js';
  assistantScript.defer = true;
  document.body.appendChild(assistantScript);
})();