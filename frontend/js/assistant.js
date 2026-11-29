(() => {
  const $ = id => document.getElementById(id);
  if (!driveRequireAuth('assistant.html')) return;

  const session = driveSession();
  if (session?.role && session.role !== 'passenger') {
    location.href = driveRoleHome(session.role);
    return;
  }

  const messageList = $('assistantMessages');
  const form = $('assistantForm');
  const input = $('assistantInput');
  const sendButton = $('assistantSend');
  const status = $('assistantStatus');
  const actionCard = $('assistantActionCard');
  const matchList = $('assistantMatchList');
  const voiceToggle = $('assistantVoiceToggle');
  const voiceLanguage = $('assistantVoiceLanguage');
  let history = [];
  let pendingAction = null;
  let sending = false;
  const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;
  let voiceModeEnabled = false;
  let recognition = null;
  let recognitionActive = false;
  let speaking = false;

  function appendMessage(role, content) {
    const article = document.createElement('article');
    article.className = 'assistant-message ' + role;
    const speaker = document.createElement('span');
    speaker.className = 'assistant-speaker';
    speaker.textContent = role === 'user' ? 'YOU' : 'DRIVE AI';
    const paragraph = document.createElement('p');
    paragraph.textContent = String(content || '');
    article.append(speaker, paragraph);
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
      if (voiceModeEnabled) window.setTimeout(startListening, 350);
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
        if (voiceModeEnabled) await speakReply(updatedMessage);
        return;
      }
      const actionType = pendingAction.actionType;
      clearAction();
      clearMatches();
      let confirmationReply = '';
      if (actionType === 'create_ride' || actionType === 'create_multi_stop_ride') {
        const ride = result.result || {};
        if (ride.womenSafety?.shareToken) {
          const shareUrl = new URL('shared-trip.html?token=' + encodeURIComponent(ride.womenSafety.shareToken), location.href).toString();
          try { sessionStorage.setItem('drive_pending_share_url', shareUrl); } catch {}
        }
        confirmationReply = result.message || (actionType === 'create_multi_stop_ride'
          ? 'Your multi-stop Explore ride request has been created.'
          : 'Your ride request has been created. A nearby eligible driver can now accept it.');
        if (actionType === 'create_multi_stop_ride' && result.savedPlanId) {
          confirmationReply += ' Your optimized itinerary is also saved in Explore My Plans.';
        }
        appendMessage('assistant', confirmationReply);
        status.textContent = actionType === 'create_multi_stop_ride'
          ? 'Multi-stop ride request created successfully.'
          : 'Ride request created successfully.';
      } else {
        confirmationReply = (result.message || 'You joined the shared ride.') +
          (result.result?.passengerFare !== undefined ? ' Your current fare share is ' + driveMoney(result.result.passengerFare) + '.' : '');
        appendMessage('assistant', confirmationReply);
        status.textContent = 'Shared ride joined successfully.';
      }
      const link = element('a', 'assistant-dashboard-link', 'Open My Trips →');
      link.href = 'dashboard.html';
      messageList.appendChild(link);
      messageList.scrollTop = messageList.scrollHeight;
      if (voiceModeEnabled) {
        await speakReply(confirmationReply);
        window.setTimeout(startListening, 450);
      }
    } catch (error) {
      status.textContent = error.message || 'The action could not be confirmed.';
      status.className = 'assistant-input-note error';
      button.disabled = false;
      button.textContent = pendingAction?.actionType === 'join_shared_ride' ? 'Try again' : 'Try again';
    }
  }

  async function sendMessage(text, fromVoice = false) {
    const message = String(text || '').trim();
    if (!message || sending || pendingAction) return;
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
        body: JSON.stringify({ messages: history })
      });
      thinking.remove();
      const reply = result.message || 'How else can I help with your journey?';
      appendMessage('assistant', reply);
      addHistory('assistant', reply);
      if (result.suggestedMatches) renderMatches(result.suggestedMatches);
      if (result.pendingAction) renderAction(result.pendingAction);
      status.textContent = result.pendingAction
        ? 'Review the details and confirm when you are ready.'
        : 'You can keep chatting or ask me to plan your next journey.';
      if (voiceModeEnabled) await speakReply(reply);
    } catch (error) {
      thinking.remove();
      const reply = error.message || 'DRIVE AI is temporarily unavailable. Please try again.';
      appendMessage('assistant', reply);
      status.textContent = reply;
      status.className = 'assistant-input-note error';
      if (voiceModeEnabled) await speakReply(reply);
    } finally {
      sending = false;
      sendButton.disabled = Boolean(pendingAction);
      input.disabled = Boolean(pendingAction);
      if (!pendingAction) {
        if (voiceModeEnabled) window.setTimeout(startListening, 450);
        else if (!fromVoice) input.focus();
      }
    }
  }

  function updateVoiceButton() {
    voiceToggle.setAttribute('aria-pressed', voiceModeEnabled ? 'true' : 'false');
    voiceToggle.textContent = voiceModeEnabled ? '■ Stop voice mode' : '🎙 Start voice mode';
    voiceToggle.classList.toggle('active', voiceModeEnabled);
  }

  function stopVoiceMode() {
    voiceModeEnabled = false;
    if (recognition) {
      try { recognition.onend = null; recognition.stop(); } catch {}
      recognition = null;
    }
    recognitionActive = false;
    speaking = false;
    window.speechSynthesis?.cancel();
    updateVoiceButton();
    status.textContent = 'Voice mode stopped. You can continue typing.';
  }

  function speakReply(text) {
    if (!voiceModeEnabled || !('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
      return Promise.resolve();
    }
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(String(text || ''));
    const isBangla = /[\u0980-\u09FF]/.test(String(text || '')) || voiceLanguage.value === 'bn-BD';
    utterance.lang = isBangla ? 'bn-BD' : 'en-US';
    const voices = window.speechSynthesis.getVoices();
    const preferred = voices.find(voice => isBangla && /^bn(-|_)/i.test(voice.lang))
      || voices.find(voice => !isBangla && /^en(-|_)/i.test(voice.lang));
    if (preferred) utterance.voice = preferred;
    utterance.rate = 1;
    speaking = true;
    return new Promise(resolve => {
      utterance.onend = () => { speaking = false; resolve(); };
      utterance.onerror = () => { speaking = false; resolve(); };
      try { window.speechSynthesis.speak(utterance); }
      catch { speaking = false; resolve(); }
    });
  }

  function startListening() {
    if (!voiceModeEnabled || pendingAction || sending || speaking || recognitionActive) return;
    if (!SpeechRecognitionApi) {
      status.textContent = 'Voice recognition is not supported in this browser. Please use the latest Chrome or Edge.';
      return;
    }
    const instance = new SpeechRecognitionApi();
    instance.lang = voiceLanguage.value || 'bn-BD';
    instance.interimResults = true;
    instance.continuous = false;
    instance.maxAlternatives = 1;
    recognition = instance;
    recognitionActive = true;
    let finalTranscript = '';
    instance.onresult = event => {
      let interim = '';
      for (let index = event.resultIndex; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) finalTranscript += result[0]?.transcript || '';
        else interim += result[0]?.transcript || '';
      }
      if (interim) status.textContent = 'Listening: ' + interim;
      if (finalTranscript.trim()) {
        const transcript = finalTranscript.trim();
        finalTranscript = '';
        status.textContent = 'You said: ' + transcript;
        void sendMessage(transcript, true);
      }
    };
    instance.onerror = event => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        status.textContent = 'Microphone permission was denied. Allow microphone access in your browser settings.';
        stopVoiceMode();
      } else if (event.error !== 'no-speech' && event.error !== 'aborted') {
        status.textContent = 'Voice input error: ' + event.error + '. You can still type your message.';
      }
    };
    instance.onend = () => {
      recognitionActive = false;
      if (recognition === instance) recognition = null;
      if (voiceModeEnabled && !sending && !pendingAction && !speaking) {
        window.setTimeout(startListening, 500);
      }
    };
    try {
      instance.start();
      status.textContent = 'Listening… speak naturally in Bangla, Banglish or English.';
    } catch (error) {
      recognitionActive = false;
      recognition = null;
      status.textContent = error?.message || 'Could not start the microphone. Please try again.';
    }
  }

  voiceToggle.addEventListener('click', () => {
    if (voiceModeEnabled) {
      stopVoiceMode();
      return;
    }
    if (!SpeechRecognitionApi || !('speechSynthesis' in window)) {
      status.textContent = 'Voice mode needs a browser with Speech Recognition and Speech Synthesis. Use the latest Chrome or Edge.';
      return;
    }
    voiceModeEnabled = true;
    updateVoiceButton();
    startListening();
  });

  voiceLanguage.addEventListener('change', () => {
    if (!voiceModeEnabled) return;
    if (recognition) {
      try { recognition.onend = null; recognition.stop(); } catch {}
      recognition = null;
      recognitionActive = false;
    }
    window.setTimeout(startListening, 250);
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    void sendMessage(input.value);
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
    window.speechSynthesis?.cancel();
    history = [];
    clearAction();
    clearMatches();
    messageList.replaceChildren();
    appendMessage('assistant', 'হ্যালো! আমি DRIVE AI। কোথায় যেতে চান? চাইলে Ride estimate, booking, shared ride match অথবা Explore-এর জায়গা খুঁজে দিতে পারি।');
    status.textContent = 'New conversation started.';
    status.className = 'assistant-input-note';
    input.disabled = false;
    input.value = '';
    input.focus();
    if (voiceModeEnabled) window.setTimeout(startListening, 350);
  });

})();
