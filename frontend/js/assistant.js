(() => {
  const $ = id => document.getElementById(id);
  const session = driveSession();
  if (session?.role === 'admin') return;

  const hasActiveSession = () => Boolean(
    localStorage.getItem('drive_access_token') || localStorage.getItem('drive_refresh_token')
  );
  const messageList = $('assistantMessages');
  const form = $('assistantForm');
  const input = $('assistantInput');
  const sendButton = $('assistantSend');
  const status = $('assistantStatus');
  const actionCard = $('assistantActionCard');
  const matchList = $('assistantMatchList');
  const micButton = $('assistantMic');
  const voiceLanguage = $('assistantVoiceLanguage');
  const voiceStopButton = $('assistantVoiceStop');
  const useLocationButton = $('assistantUseLocation');
  let history = [];
  let pendingAction = null;
  let sending = false;
  let mediaRecorder = null;
  let mediaStream = null;
  let recordingChunks = [];
  let recordingTimeout = null;
  let recording = false;
  let voiceModeEnabled = false;
  let lastDetectedLanguage = 'auto';
  let currentLocation = null;
  let currentLocationAt = 0;
  let locationPreflightPending = false;
  const CURRENT_LOCATION_TTL_MS = 3 * 60 * 1000;

  const voiceLocales = {
    bn:'bn-BD', en:'en-US', ar:'ar-SA', zh:'zh-CN', hi:'hi-IN', ur:'ur-PK',
    ja:'ja-JP', ko:'ko-KR', fr:'fr-FR', es:'es-ES', de:'de-DE', ru:'ru-RU',
    th:'th-TH', ms:'ms-MY', id:'id-ID', tr:'tr-TR', it:'it-IT', pt:'pt-PT', ne:'ne-NP'
  };

  function isCurrentLocationIntent(value) {
    const text = String(value || '').trim();
    return /\b(?:detect|find|get|use|share|check)\s+(?:my\s+)?(?:current\s+)?(?:gps|location|position)\b|\bmy\s+(?:current\s+)?location\b|\bwhere\s+am\s+i\b|\bfrom\s+here\b|\bnear\s+me\b/i.test(text)
      || /(?:আমার\s*(?:বর্তমান\s*)?(?:লোকেশন|অবস্থান)|লোকেশন\s*ডিটেক্ট|এখান\s*থেকে|আমি\s*এখন\s*কোথায়|আমার\s*জিপিএস)/i.test(text)
      || /\b(?:amar|amr)\s+(?:current\s+)?(?:location|obosthan|gps)\b|\b(?:ekhane|ekhan)\s+theke\b|\bamar\s+location\s+detect\b/i.test(text)
      || /(?:موقعي الحالي|حدد موقعي|مكاني الحالي|من هنا|أين أنا|اين انا)/i.test(text)
      || /(?:मेरी लोकेशन|मेरा स्थान|मेरी वर्तमान स्थिति|यहीं से|मैं कहाँ हूँ|मैं कहां हूं)/i.test(text)
      || /(?:میری لوکیشن|میرا مقام|میری موجودہ جگہ|یہاں سے|میں کہاں ہوں)/i.test(text);
  }

  function freshCurrentLocation() {
    if (!currentLocation || Date.now() - currentLocationAt > CURRENT_LOCATION_TTL_MS) return null;
    return { ...currentLocation };
  }

  function browserLocationError(error) {
    if (error?.code === 1) return 'Location permission is blocked. In Chrome, open the site controls beside the address bar → Site settings → Location → Allow, then return and tap “Use my location”. You do not need to type your address.';
    if (error?.code === 2) return 'Your device could not determine its location. Turn on device location services and tap “Use my location” again.';
    if (error?.code === 3) return 'Location lookup timed out. Please tap “Use my location” once more.';
    if (!navigator.geolocation) return 'This browser does not support location access. Open DRIVE in a browser with geolocation enabled.';
    return error?.message || 'Could not get your current location. Tap “Use my location” and try again.';
  }

  function requestBrowserLocation() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) {
        reject(new Error('Geolocation is not supported by this browser.'));
        return;
      }
      navigator.geolocation.getCurrentPosition(
        position => {
          const coords = position.coords || {};
          const lat = Number(coords.latitude);
          const lng = Number(coords.longitude);
          const accuracy = Number(coords.accuracy);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)
            || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
            reject(new Error('The browser returned an invalid GPS location.'));
            return;
          }
          resolve({
            lat,
            lng,
            ...(Number.isFinite(accuracy) && accuracy >= 0 ? { accuracy } : {}),
          });
        },
        reject,
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 }
      );
    });
  }

  async function rememberCurrentLocation() {
    const location = await requestBrowserLocation();
    currentLocation = location;
    currentLocationAt = Date.now();
    if (useLocationButton) {
      useLocationButton.textContent = '⌖ Location ready';
      useLocationButton.classList.add('location-ready');
      useLocationButton.title = 'Refresh your current GPS pickup';
    }
    return freshCurrentLocation();
  }

  function speechLocale() {
    const selected = voiceLanguage?.value || 'auto';
    if (selected !== 'auto') return voiceLocales[selected] || selected;
    const raw = String(lastDetectedLanguage || '').split('-')[0].toLowerCase();
    const aliases = { bangla:'bn', bengali:'bn', english:'en', arabic:'ar', chinese:'zh', mandarin:'zh', hindi:'hi', urdu:'ur', japanese:'ja', korean:'ko', french:'fr', spanish:'es', german:'de', russian:'ru', thai:'th', malay:'ms', indonesian:'id', turkish:'tr', portuguese:'pt', nepali:'ne' };
    const detected = aliases[raw] || raw;
    return voiceLocales[detected] || navigator.language || 'en-US';
  }

  function speakMessage(content) {
    if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) return Promise.resolve();
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(String(content || ''));
    utterance.lang = speechLocale();
    const prefix = utterance.lang.toLowerCase().split('-')[0];
    const voices = window.speechSynthesis.getVoices();
    const voice = voices.find(item => item.lang.toLowerCase() === utterance.lang.toLowerCase())
      || voices.find(item => item.lang.toLowerCase().startsWith(prefix));
    if (voice) utterance.voice = voice;
    return new Promise(resolve => {
      utterance.onend = resolve;
      utterance.onerror = resolve;
      try { window.speechSynthesis.speak(utterance); }
      catch { resolve(); }
    });
  }

  function isGatewayBillingBlocked(message) {
    return /to use free ai gateway credit|add a credit card|vercel ai gateway account verification/i.test(String(message || ''));
  }

  function updateVoiceModeUI() {
    if (voiceStopButton) voiceStopButton.hidden = !voiceModeEnabled;
    if (micButton) micButton.title = voiceModeEnabled ? 'Record or stop the current voice message' : 'Start voice conversation';
  }

  function stopVoiceMode() {
    voiceModeEnabled = false;
    window.speechSynthesis?.cancel();
    if (recording) stopVoiceRecording();
    updateVoiceModeUI();
    status.textContent = 'Voice mode stopped. You can continue typing.';
  }

  function scheduleVoiceRestart() {
    if (!voiceModeEnabled || pendingAction) return;
    window.setTimeout(() => {
      if (voiceModeEnabled && !pendingAction && !sending && !recording) void startVoiceRecording();
    }, 500);
  }

  function appendMessage(role, content) {
    const article = document.createElement('article');
    article.className = 'assistant-message ' + role;
    const speaker = document.createElement('span');
    speaker.className = 'assistant-speaker';
    speaker.textContent = role === 'user' ? 'YOU' : 'DRIVE AI';
    const paragraph = document.createElement('p');
    const messageText = String(content || '');
    const gatewaySetupUrl = 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%3Fmodal%3Dadd-credit-card';
    if (role === 'assistant' && messageText.includes(gatewaySetupUrl)) {
      paragraph.textContent = messageText.replace(gatewaySetupUrl, '').trim();
      const billingLink = element('a', 'assistant-dashboard-link', 'Open Vercel AI Gateway billing settings →');
      billingLink.href = gatewaySetupUrl;
      billingLink.target = '_blank';
      billingLink.rel = 'noopener noreferrer';
      article.append(speaker, paragraph, billingLink);
    } else {
      paragraph.textContent = messageText;
      article.append(speaker, paragraph);
    }
    if (role === 'assistant' && 'speechSynthesis' in window) {
      const listen = element('button', 'assistant-speak-button', '🔊 Listen');
      listen.type = 'button';
      listen.addEventListener('click', () => speakMessage(content));
      article.appendChild(listen);
    }
    messageList.appendChild(article);
    messageList.scrollTop = messageList.scrollHeight;
  }

  function addHistory(role, content) {
    history.push({ role, content: String(content || '') });
    history = history.slice(-12);
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function actionRow(label, value) {
    const row = element('div', 'assistant-action-row');
    row.append(element('span', '', label), element('strong', '', value));
    return row;
  }

  function clearAction() {
    pendingAction = null;
    input.disabled = false;
    sendButton.disabled = false;
    if (micButton) micButton.disabled = false;
    actionCard.hidden = true;
    actionCard.replaceChildren();
  }

  function clearMatches() {
    matchList.hidden = true;
    matchList.replaceChildren();
  }

  async function prepareSharedJoin(search, match, button) {
    if (pendingAction) return;
    button.disabled = true;
    button.textContent = 'Checking…';
    status.textContent = 'Rechecking route compatibility and seat availability…';
    try {
      const result = await driveRequest('/assistant/prepare-shared-join', {
        method: 'POST',
        body: JSON.stringify({
          rideId: match.ride_id,
          pickupAddress: search.pickupAddress,
          destinationAddress: search.destinationAddress,
          vehicleType: search.vehicleType,
        })
      });
      appendMessage('assistant', result.message || 'Review this shared ride before joining.');
      renderAction(result.pendingAction);
      button.disabled = false;
      button.textContent = 'Review join';
      status.textContent = 'Review the shared ride details and confirm when ready.';
    } catch (error) {
      status.textContent = error.message || 'This shared ride is no longer available.';
      button.disabled = false;
      button.textContent = 'Review join';
    }
  }

  function renderMatches(search) {
    clearMatches();
    const matches = Array.isArray(search?.matches) ? search.matches : [];
    if (!matches.length) return;

    matchList.hidden = false;
    matchList.appendChild(element('h3', 'assistant-match-title', 'Compatible shared rides'));
    matchList.appendChild(element('p', 'assistant-match-subtitle', 'Pickup and destination are each within 3 km. Choose a match to review it; joining still requires your confirmation.'));

    matches.forEach(match => {
      const card = element('article', 'assistant-match-card');
      const title = element('div', 'assistant-match-card-title');
      title.append(
        element('strong', '', String(match.vehicle_type || 'Vehicle').toUpperCase()),
        element('span', '', (Number(match.seats_available) || 0) + ' seat(s) available')
      );
      const route = element('div', 'assistant-match-route');
      route.append(
        element('span', '', match.pickup_label || 'Pickup'),
        element('b', '', '→'),
        element('span', '', match.destination_label || 'Destination')
      );
      const meta = element('div', 'assistant-match-meta');
      meta.append(
        element('span', '', 'Pickup ' + Number(match.pickup_distance_km || 0).toFixed(2) + ' km away'),
        element('span', '', 'Destination ' + Number(match.destination_distance_km || 0).toFixed(2) + ' km away')
      );
      if (match.estimated_share !== undefined && match.estimated_share !== null) {
        meta.append(element('strong', '', 'Indicative share ' + driveMoney(match.estimated_share)));
      }
      const button = element('button', 'button button-outline button-small', 'Review join');
      button.type = 'button';
      button.addEventListener('click', () => void prepareSharedJoin(search, match, button));
      card.append(title, route, meta, button);
      matchList.appendChild(card);
    });
    matchList.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }



  function renderAction(action) {
    pendingAction = action;
    input.disabled = true;
    sendButton.disabled = true;
    if (micButton) micButton.disabled = true;
    actionCard.replaceChildren();
    actionCard.hidden = false;

    const heading = element('div', 'assistant-action-heading');
    const isMultiStop = action.actionType === 'create_multi_stop_ride';
    const isRideRequest = action.actionType === 'create_ride' || isMultiStop;
    heading.append(
      element('span', 'assistant-action-kicker', action.actionType === 'join_shared_ride'
        ? 'SHARED RIDE MATCH' : isMultiStop ? 'EXPLORE MULTI-STOP RIDE' : 'RIDE REQUEST PREVIEW'),
      element('h2', '', action.actionType === 'join_shared_ride'
        ? 'Review your shared ride' : isMultiStop ? 'Review your Explore trip' : 'Review your ride')
    );
    actionCard.appendChild(heading);

    const details = element('div', 'assistant-action-details');
    if (isRideRequest) {
      details.append(
        actionRow('Pickup', action.quote?.pickupLabel || action.ride?.pickupAddress || '—'),
        actionRow('Destination', action.quote?.destinationLabel || action.ride?.destinationAddress || '—'),
        actionRow('Vehicle', String(action.ride?.vehicleType || '—').toUpperCase()),
        actionRow('Ride type', action.ride?.isShared ? 'Shared ride request' : 'Private ride'),
        actionRow('Women Safety', action.ride?.womenSafetyPreference ? 'Enabled' : 'Not requested')
      );
      if (isMultiStop && Array.isArray(action.quote?.routeStops)) {
        const stopPanel = element('div', 'assistant-action-stops');
        stopPanel.appendChild(element('strong', '', 'Optimized stop order'));
        action.quote.routeStops.forEach((stop, index) => {
          const line = element('div', 'assistant-action-stop');
          line.append(
            element('span', '', String(index + 1)),
            element('div', '', stop.name
              + (stop.address && stop.address !== stop.name ? ' · ' + stop.address : '')
              + ' · ' + Number(stop.distanceFromPreviousKm || 0).toFixed(2) + ' km'
              + ' · ' + Math.round(Number(stop.estimatedTravelMinutes || 0)) + ' min from previous stop')
          );
          stopPanel.appendChild(line);
        });
        details.appendChild(stopPanel);
      }
    } else {
      details.append(
        actionRow('Pickup', action.quote?.pickupLabel || action.sharedRide?.pickupAddress || '—'),
        actionRow('Destination', action.quote?.destinationLabel || action.sharedRide?.destinationAddress || '—'),
        actionRow('Vehicle', String(action.sharedRide?.vehicleType || '—').toUpperCase()),
        actionRow('Matched ride', action.match?.pickup_label + ' → ' + action.match?.destination_label),
        actionRow('Pickup proximity', Number(action.match?.pickup_distance_km || 0).toFixed(2) + ' km'),
        actionRow('Destination proximity', Number(action.match?.destination_distance_km || 0).toFixed(2) + ' km')
      );
    }

    const quote = action.quote;
    if (quote?.estimatedFare !== undefined) {
      details.append(
        actionRow('Estimated fare', driveMoney(quote.estimatedFare)),
        actionRow('Distance', Number(quote.estimatedDistanceKm || 0).toFixed(2) + ' km'),
        actionRow('Estimated time', Math.round(Number(quote.estimatedDurationMinutes || 0)) + ' min')
      );
    }
    if (action.match?.estimated_share !== undefined) {
      details.append(actionRow('Indicative shared fare', driveMoney(action.match.estimated_share)));
    }
    actionCard.appendChild(details);

    const note = element('p', 'assistant-action-note',
      action.actionType === 'join_shared_ride'
        ? 'DRIVE will recheck route compatibility and seat availability when you confirm. The final shared fare is recalculated by the backend.'
        : isMultiStop
          ? 'Every selected stop is included in this ride request. DRIVE rechecks the optimized stop order and full-route fare when you confirm. Payment is handled after the trip is completed.'
          : 'Check the matched pickup and destination above. If either is not exact, choose Not now and provide a more specific address. DRIVE rechecks the fare and route when you confirm; if they change, you will review the updated quote again. No driver has accepted the request yet.');
    actionCard.appendChild(note);

    const actions = element('div', 'assistant-action-buttons');
    const cancel = element('button', 'button button-outline', 'Not now');
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      clearAction();
      appendMessage('assistant', 'ঠিক আছে — কোনো Ride Request পাঠানো হয়নি। অন্য কিছু করতে চাইলে বলুন।');
      status.textContent = 'No booking was sent.';
      scheduleVoiceRestart();
    });
    const confirm = element('button', 'button button-dark',
      action.actionType === 'join_shared_ride' ? 'Confirm shared ride'
        : isMultiStop ? 'Confirm multi-stop ride' : 'Confirm ride request');
    confirm.type = 'button';
    confirm.addEventListener('click', confirmAction);
    actions.append(cancel, confirm);
    actionCard.appendChild(actions);
    actionCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function confirmAction(event) {
    const button = event.currentTarget;
    if (!pendingAction || button.disabled) return;
    button.disabled = true;
    button.textContent = 'Confirming…';
    status.textContent = 'Checking the latest route, fare and availability…';
    try {
      const confirmationPayload = pendingAction.actionType === 'create_ride'
        || pendingAction.actionType === 'create_multi_stop_ride'
        ? { actionType: pendingAction.actionType, ride: pendingAction.ride, quote: pendingAction.quote }
        : { actionType: 'join_shared_ride', sharedRide: pendingAction.sharedRide };
      const result = await driveRequest('/assistant/confirm', {
        method: 'POST',
        body: JSON.stringify(confirmationPayload)
      });
      if (result.quoteChanged && result.pendingAction) {
        const updatedMessage = result.message || 'The fare or route has changed. Please review the updated details.';
        appendMessage('assistant', updatedMessage);
        renderAction(result.pendingAction);
        status.textContent = 'The updated fare and route need your confirmation before the request is sent.';
        if (voiceModeEnabled) await speakMessage(updatedMessage);
        return;
      }
      const actionType = pendingAction.actionType;
      clearAction();
      clearMatches();
      if (actionType === 'create_ride' || actionType === 'create_multi_stop_ride') {
        const ride = result.result || {};
        if (ride.womenSafety?.shareToken) {
          const shareUrl = new URL('shared-trip.html?token=' + encodeURIComponent(ride.womenSafety.shareToken), location.href).toString();
          try { sessionStorage.setItem('drive_pending_share_url', shareUrl); } catch {}
        }
        const confirmationReply = result.message || (actionType === 'create_multi_stop_ride'
          ? 'Your multi-stop Explore ride request has been created.'
          : 'Your ride request has been created. A nearby eligible driver can now accept it.');
        appendMessage('assistant', confirmationReply);
        status.textContent = actionType === 'create_multi_stop_ride'
          ? 'Multi-stop ride request created successfully.'
          : 'Ride request created successfully.';
        if (voiceModeEnabled) await speakMessage(confirmationReply);
      } else {
        const confirmationReply = (result.message || 'You joined the shared ride.') +
          (result.result?.passengerFare !== undefined ? ' Your current fare share is ' + driveMoney(result.result.passengerFare) + '.' : '');
        appendMessage('assistant', confirmationReply);
        status.textContent = 'Shared ride joined successfully.';
        if (voiceModeEnabled) await speakMessage(confirmationReply);
      }
      const link = element('a', 'assistant-dashboard-link', 'Open My Trips →');
      link.href = 'dashboard.html';
      messageList.appendChild(link);
      messageList.scrollTop = messageList.scrollHeight;
      scheduleVoiceRestart();
    } catch (error) {
      status.textContent = error.message || 'The action could not be confirmed.';
      status.className = 'assistant-input-note error';
      button.disabled = false;
      button.textContent = pendingAction?.actionType === 'join_shared_ride' ? 'Try again' : 'Try again';
    }
  }

  function showSignInPrompt() {
    appendMessage('assistant', 'Please log in or create a DRIVE account to use live ride booking, shared rides and personalised Explore assistance.');
    const link = element('a', 'assistant-dashboard-link', 'Log in / Create account →');
    link.href = 'login.html?next=index.html';
    messageList.appendChild(link);
    messageList.scrollTop = messageList.scrollHeight;
    status.textContent = 'Sign in to start using DRIVE AI.';
  }

  async function sendMessage(text) {
    const message = String(text || '').trim();
    if (!message || sending || pendingAction || locationPreflightPending) return;
    if (!hasActiveSession()) {
      showSignInPrompt();
      return;
    }
    let locationForRequest = freshCurrentLocation();
    if (isCurrentLocationIntent(message) && !locationForRequest) {
      locationPreflightPending = true;
      sendButton.disabled = true;
      input.disabled = true;
      status.className = 'assistant-input-note';
      status.textContent = 'Requesting your current GPS location…';
      try {
        locationForRequest = await rememberCurrentLocation();
      } catch (error) {
        appendMessage('user', message);
        addHistory('user', message);
        input.value = '';
        const reply = browserLocationError(error);
        appendMessage('assistant', reply);
        addHistory('assistant', reply);
        status.textContent = reply;
        status.className = 'assistant-input-note error';
        locationPreflightPending = false;
        sendButton.disabled = false;
        input.disabled = false;
        if (micButton) micButton.disabled = false;
        return;
      }
      locationPreflightPending = false;
      sendButton.disabled = false;
      input.disabled = false;
    }
    const historyBeforeRequest = history.slice();
    sending = true;
    clearMatches();
    sendButton.disabled = true;
    input.disabled = true;
    status.className = 'assistant-input-note';
    status.textContent = 'DRIVE AI is thinking…';
    appendMessage('user', message);
    addHistory('user', message);
    input.value = '';
    input.style.height = 'auto';

    const thinking = element('article', 'assistant-message assistant assistant-thinking');
    thinking.append(element('span', 'assistant-speaker', 'DRIVE AI'), element('p', '', 'Thinking…'));
    messageList.appendChild(thinking);
    messageList.scrollTop = messageList.scrollHeight;

    try {
      const result = await driveRequest('/assistant/chat', {
        method: 'POST',
        body: JSON.stringify({
          messages: history,
          ...(locationForRequest ? { currentLocation: locationForRequest } : {}),
        })
      });
      thinking.remove();
      const reply = result.message || 'How else can I help with your journey?';
      appendMessage('assistant', reply);
      addHistory('assistant', reply);
      if (voiceModeEnabled) await speakMessage(reply);
      if (result.suggestedMatches) renderMatches(result.suggestedMatches);
      if (result.pendingAction) renderAction(result.pendingAction);
      status.textContent = result.pendingAction
        ? 'Review the details and confirm when you are ready.'
        : 'You can keep chatting or ask me to plan your next journey.';
    } catch (error) {
      thinking.remove();
      history = historyBeforeRequest;
      const reply = error.message || 'DRIVE AI is temporarily unavailable. Please try again.';
      if (isGatewayBillingBlocked(reply)) {
        voiceModeEnabled = false;
        window.speechSynthesis?.cancel();
        updateVoiceModeUI();
      }
      appendMessage('assistant', reply);
      status.textContent = reply;
      status.className = 'assistant-input-note error';
    } finally {
      sending = false;
      sendButton.disabled = Boolean(pendingAction);
      input.disabled = Boolean(pendingAction);
      if (micButton) micButton.disabled = Boolean(pendingAction);
      if (!pendingAction) {
        if (voiceModeEnabled) scheduleVoiceRestart();
        else input.focus();
      }
    }
  }

  function stopVoiceRecording() {
    if (recordingTimeout) {
      clearTimeout(recordingTimeout);
      recordingTimeout = null;
    }
    if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  }

  async function sendVoiceBlob(blob) {
    if (!blob || blob.size < 1200) {
      status.textContent = 'I could not hear enough speech. Please try again.';
      status.className = 'assistant-input-note error';
      input.disabled = false;
      sendButton.disabled = false;
      if (micButton) micButton.disabled = false;
      if (voiceModeEnabled) scheduleVoiceRestart();
      return;
    }
    if (blob.size > 2.5 * 1024 * 1024) {
      status.textContent = 'That voice message is too large. Please record for up to 3 minutes and try again.';
      status.className = 'assistant-input-note error';
      input.disabled = false;
      sendButton.disabled = false;
      if (micButton) micButton.disabled = false;
      if (voiceModeEnabled) scheduleVoiceRestart();
      return;
    }

    sending = true;
    input.disabled = true;
    sendButton.disabled = true;
    if (micButton) micButton.disabled = true;
    status.className = 'assistant-input-note';
    status.textContent = 'Transcribing your voice and planning your journey…';
    const thinking = element('article', 'assistant-message assistant assistant-thinking');
    thinking.append(element('span', 'assistant-speaker', 'DRIVE AI'), element('p', '', 'Transcribing your voice…'));
    messageList.appendChild(thinking);
    messageList.scrollTop = messageList.scrollHeight;

    try {
      const audioBase64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',').pop());
        reader.onerror = () => reject(new Error('The voice recording could not be read.'));
        reader.readAsDataURL(blob);
      });
      let result = await driveRequest('/assistant/voice', {
        method: 'POST',
        body: JSON.stringify({
          messages: history.slice(-11),
          audioBase64,
          mediaType: blob.type || 'audio/webm',
          language: voiceLanguage?.value || 'auto',
          ...(freshCurrentLocation() ? { currentLocation: freshCurrentLocation() } : {}),
        })
      });
      thinking.remove();
      const transcript = String(result.transcript || '').trim();
      if (!transcript) throw new Error('I could not recognise that voice message. Please try again.');
      lastDetectedLanguage = result.detectedLanguage || voiceLanguage?.value || 'auto';
      appendMessage('user', transcript);
      addHistory('user', transcript);

      if (isCurrentLocationIntent(transcript) && !freshCurrentLocation()) {
        status.textContent = 'Detecting your current GPS location…';
        try {
          const gps = await rememberCurrentLocation();
          result = await driveRequest('/assistant/chat', {
            method: 'POST',
            body: JSON.stringify({
              messages: history,
              currentLocation: gps,
              replyLanguage: result.detectedLanguage || 'auto',
            })
          });
        } catch (error) {
          result = {
            message: browserLocationError(error),
            pendingAction: null,
            suggestedMatches: null,
          };
        }
      }

      const reply = result.message || 'How else can I help with your journey?';
      appendMessage('assistant', reply);
      addHistory('assistant', reply);
      await speakMessage(reply);
      if (result.suggestedMatches) renderMatches(result.suggestedMatches);
      if (result.pendingAction) renderAction(result.pendingAction);
      status.textContent = result.pendingAction
        ? 'Review the details and confirm when you are ready.'
        : 'Voice message understood. You can keep chatting in text or voice.';
    } catch (error) {
      thinking.remove();
      const message = error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? 'Voice processing took too long. Please record a shorter message and try again.'
        : /Failed to fetch|NetworkError/i.test(error?.message || '')
          ? 'Could not reach DRIVE AI. Check your internet connection and try again.'
          : error.message || 'Voice transcription is temporarily unavailable.';
      if (isGatewayBillingBlocked(message)) {
        voiceModeEnabled = false;
        window.speechSynthesis?.cancel();
        updateVoiceModeUI();
      }
      appendMessage('assistant', message);
      status.textContent = message;
      status.className = 'assistant-input-note error';
    } finally {
      sending = false;
      sendButton.disabled = Boolean(pendingAction);
      input.disabled = Boolean(pendingAction);
      if (micButton) micButton.disabled = Boolean(pendingAction);
      if (!pendingAction) {
        if (voiceModeEnabled) scheduleVoiceRestart();
        else input.focus();
      }
    }
  }

  function discardVoiceRecording() {
    voiceModeEnabled = false;
    updateVoiceModeUI();
    if (recording && mediaRecorder && mediaRecorder.state !== 'inactive') {
      recording = false;
      if (recordingTimeout) {
        clearTimeout(recordingTimeout);
        recordingTimeout = null;
      }
      mediaRecorder.onstop = () => {
        mediaStream?.getTracks().forEach(track => track.stop());
        mediaStream = null;
        mediaRecorder = null;
        recordingChunks = [];
        if (micButton) {
          micButton.classList.remove('recording');
          micButton.textContent = '🎙';
          micButton.disabled = Boolean(pendingAction);
          micButton.setAttribute('aria-label', 'Record a voice message');
        }
        input.disabled = Boolean(pendingAction);
        sendButton.disabled = Boolean(pendingAction);
        status.textContent = 'Voice recording discarded because the chat was closed.';
      };
      mediaRecorder.stop();
    }
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
  }

  window.addEventListener('drive-ai-widget-close', discardVoiceRecording);
  window.addEventListener('pagehide', discardVoiceRecording);

  async function startVoiceRecording() {
    if (sending || pendingAction || recording) return;
    if (!hasActiveSession()) {
      showSignInPrompt();
      voiceModeEnabled = false;
      updateVoiceModeUI();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      status.textContent = 'Voice recording is not supported in this browser. You can still type your message.';
      status.className = 'assistant-input-note error';
      voiceModeEnabled = false;
      updateVoiceModeUI();
      return;
    }
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
      const supportedTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
      const mimeType = supportedTypes.find(type => MediaRecorder.isTypeSupported?.(type));
      const recorderOptions = { audioBitsPerSecond: 32000 };
      if (mimeType) recorderOptions.mimeType = mimeType;
      mediaRecorder = new MediaRecorder(mediaStream, recorderOptions);
      recordingChunks = [];
      mediaRecorder.ondataavailable = event => {
        if (event.data?.size) recordingChunks.push(event.data);
      };
      mediaRecorder.onerror = () => {
        status.textContent = 'The microphone recording stopped unexpectedly. Please try again.';
        status.className = 'assistant-input-note error';
      };
      mediaRecorder.onstop = () => {
        const blob = new Blob(recordingChunks, { type: mediaRecorder?.mimeType || 'audio/webm' });
        mediaStream?.getTracks().forEach(track => track.stop());
        mediaStream = null;
        mediaRecorder = null;
        recordingChunks = [];
        recording = false;
        if (micButton) {
          micButton.classList.remove('recording');
          micButton.textContent = '🎙';
          micButton.setAttribute('aria-label', 'Record a voice message');
          micButton.disabled = false;
        }
        if (blob.size) void sendVoiceBlob(blob);
      };
      mediaRecorder.start(1000);
      recording = true;
      input.disabled = true;
      sendButton.disabled = true;
      micButton?.classList.add('recording');
      if (micButton) {
        micButton.textContent = '■';
        micButton.setAttribute('aria-label', 'Stop recording and send voice message');
      }
      status.className = 'assistant-input-note';
      status.textContent = 'Recording… press the microphone to send. Maximum 3 minutes per message.';
      recordingTimeout = setTimeout(stopVoiceRecording, 180000);
    } catch (error) {
      mediaStream?.getTracks().forEach(track => track.stop());
      mediaStream = null;
      status.textContent = error?.name === 'NotAllowedError'
        ? 'Microphone permission was blocked. Allow microphone access or type your message.'
        : 'Could not open the microphone. Please try again or type your message.';
      status.className = 'assistant-input-note error';
      input.disabled = false;
      sendButton.disabled = false;
      voiceModeEnabled = false;
      updateVoiceModeUI();
      if (micButton) {
        micButton.disabled = false;
        micButton.classList.remove('recording');
        micButton.textContent = '🎙';
        micButton.setAttribute('aria-label', 'Record a voice message');
      }
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    void sendMessage(input.value);
  });

  micButton?.addEventListener('click', () => {
    if (recording) {
      stopVoiceRecording();
      status.textContent = 'Sending your voice message…';
    } else {
      voiceModeEnabled = true;
      updateVoiceModeUI();
      void startVoiceRecording();
    }
  });
  voiceStopButton?.addEventListener('click', stopVoiceMode);
  useLocationButton?.addEventListener('click', async () => {
    if (sending || pendingAction || locationPreflightPending) return;
    if (!hasActiveSession()) {
      showSignInPrompt();
      return;
    }
    useLocationButton.disabled = true;
    status.className = 'assistant-input-note';
    status.textContent = 'Finding your current GPS location…';
    try {
      await rememberCurrentLocation();
      await sendMessage('Use my current GPS location as my pickup for this trip.');
    } catch (error) {
      const reply = browserLocationError(error);
      status.textContent = reply;
      status.className = 'assistant-input-note error';
    } finally {
      useLocationButton.disabled = false;
    }
  });

  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 150) + 'px';
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  document.querySelectorAll('[data-prompt]').forEach(button => {
    button.addEventListener('click', () => {
      if (pendingAction) return;
      input.value = button.dataset.prompt || '';
      input.focus();
      form.requestSubmit();
    });
  });

  $('assistantNewChat').addEventListener('click', () => {
    if (sending) return;
    if (recording) discardVoiceRecording();
    history = [];
    currentLocation = null;
    currentLocationAt = 0;
    if (useLocationButton) {
      useLocationButton.textContent = '⌖ Use my location';
      useLocationButton.classList.remove('location-ready');
      useLocationButton.title = 'Allow DRIVE AI to use your current GPS position as pickup';
    }
    clearAction();
    clearMatches();
    messageList.replaceChildren();
    appendMessage('assistant', 'হ্যালো! Passenger, Driver বা Vehicle Owner—সবাই নিজের জন্য ride book, shared ride match ও Explore করতে পারবেন। কোথায় যেতে চান?');
    status.textContent = 'New conversation started.';
    status.className = 'assistant-input-note';
    input.disabled = false;
    input.value = '';
    if (micButton) {
      micButton.disabled = false;
      micButton.classList.remove('recording');
      micButton.textContent = '🎙';
    }
    input.focus();
    if (voiceModeEnabled) scheduleVoiceRestart();
  });

})();
