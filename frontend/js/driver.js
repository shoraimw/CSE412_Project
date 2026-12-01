(() => {
  if(!driveRequireAuth('driver.html'))return;
  const $=id=>document.getElementById(id);
  const activeStates=['matched','driver_arriving','in_progress'];
  let watchId=null,lastPosition=null,available=false,onlineIntent=false,assignedTrips=[],pendingCancellationRequests=[],pendingCashPayments=[],locationSending=false,firstGpsFix=true,lastTripLocationSentAt=0,retryTimer=null;
  let driverMap=null,driverMapRideId=null,driverVehicleMarker=null,driverPickupMarker=null,driverDestinationMarker=null,driverRouteLine=null,driverStopMarkers=[],driverMapFitted=false;
  const knownRideStatuses=new Map(),seenRequestIds=new Set(),seenCashPaidReports=new Set();let firstRequestLoad=true;
  const setMessage=(id,text,kind='')=>{const el=$(id);if(el){el.textContent=text;el.className='message '+kind;}};
  const stateClass=s=>['completed','approved'].includes(s)?'success':['pending','requested','matched','driver_arriving','in_progress'].includes(s)?'warning':['rejected','cancelled'].includes(s)?'danger':'';
  const activeTrips=()=>assignedTrips.filter(ride=>activeStates.includes(ride.status));
  function initDriverMap(){
    if(driverMap||!window.L)return;
    driverMap=L.map('driverTripMap',{zoomControl:true}).setView([23.8103,90.4125],12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap contributors'}).addTo(driverMap);
  }
  function updateDriverMapFromPosition(position){
    if(!driverMap||!driverVehicleMarker||!window.DriveTripMap)return;
    const point={lat:position.coords.latitude,lng:position.coords.longitude};
    DriveTripMap.moveTo(driverVehicleMarker,point,650);
    $('driverTrackingStatus').textContent='Your GPS location is live. The map shows your vehicle, passenger pickup and destination.';
  }
  async function refreshDriverTracking(){
    const ride=activeTrips()[0];
    if(!ride){
      $('driverTrackingCard').hidden=true;driverMapRideId=null;driverMapFitted=false;
      return;
    }
    $('driverTrackingCard').hidden=false;
    if(!window.L||!window.DriveTripMap){$('driverTrackingStatus').textContent='Map library is unavailable.';return;}
    initDriverMap();
    if(driverMapRideId!==ride.id){
      driverMapRideId=ride.id;driverMapFitted=false;
      driverVehicleMarker=DriveTripMap.removeMarker(driverMap,driverVehicleMarker);
      driverPickupMarker=DriveTripMap.removeMarker(driverMap,driverPickupMarker);
      driverDestinationMarker=DriveTripMap.removeMarker(driverMap,driverDestinationMarker);
      if(driverRouteLine){driverMap.removeLayer(driverRouteLine);driverRouteLine=null;}
    }
    try{
      const data=await driveRequest('/rides/'+encodeURIComponent(ride.id)+'/track');
      const localTime=Number(lastPosition?.timestamp||0);
      const localFresh=Boolean(lastPosition&&Date.now()-localTime<120000);
      const serverTime=data.currentLocation?.updatedAt?new Date(data.currentLocation.updatedAt).getTime():0;
      const serverFresh=Boolean(data.currentLocation&&Number.isFinite(serverTime)&&Date.now()-serverTime<120000);
      const current=localFresh
        ?{lat:lastPosition.coords.latitude,lng:lastPosition.coords.longitude}
        :serverFresh?data.currentLocation:null;
      const vehicleType=ride.vehicleType||data.vehicleType||'car';
      if(current){
        if(!driverVehicleMarker)driverVehicleMarker=DriveTripMap.createMarker(driverMap,current,'vehicle','Your vehicle',vehicleType);
        else{DriveTripMap.setIcon(driverVehicleMarker,'vehicle','Your vehicle',vehicleType);DriveTripMap.moveTo(driverVehicleMarker,current,900);}
        $('driverTrackingStatus').textContent='GPS LIVE · Your current location is updating on the map.';
      }else{
        if(!driverVehicleMarker)driverVehicleMarker=DriveTripMap.createMarker(driverMap,data.pickup||data.destination,'vehicle','Your vehicle · Demo',vehicleType);
        else DriveTripMap.setIcon(driverVehicleMarker,'vehicle','Your vehicle · Demo',vehicleType);
        DriveTripMap.startDemo(driverVehicleMarker,data.pickup,data.destination,data.status,ride.id+':'+data.status);
        $('driverTrackingStatus').textContent='DEMO ANIMATION · The vehicle marker is moving for the university demo until GPS is available.';
      }
      if(data.pickup){
        if(!driverPickupMarker)driverPickupMarker=DriveTripMap.createMarker(driverMap,data.pickup,'pickup','Passenger pickup');
      }
      if(data.destination){
        if(!driverDestinationMarker)driverDestinationMarker=DriveTripMap.createMarker(driverMap,data.destination,'destination','Destination');
      }
      if(driverRouteLine){driverMap.removeLayer(driverRouteLine);driverRouteLine=null;}
      driverStopMarkers.forEach(marker=>driverMap.removeLayer(marker));
      driverStopMarkers=[];
      const routeStops=Array.isArray(data.routeStops)?data.routeStops:[];
      routeStops.forEach((stop,index)=>{
        const point={lat:Number(stop.lat),lng:Number(stop.lng)};
        if(DriveTripMap.validPoint(point)){
          driverStopMarkers.push(DriveTripMap.createMarker(driverMap,point,'destination','Stop '+(index+1)+': '+String(stop.name||'Explore stop')));
        }
      });
      const routePoints=[data.pickup,...routeStops.map(stop=>({lat:Number(stop.lat),lng:Number(stop.lng)})),data.destination]
        .filter(point=>DriveTripMap.validPoint(point));
      if(routePoints.length>1)driverRouteLine=L.polyline(routePoints.map(point=>[point.lat,point.lng]),{color:'#555',weight:4,dashArray:'7 8',opacity:.72}).addTo(driverMap);
      if(!driverMapFitted){DriveTripMap.fit(driverMap,[current,...routePoints]);driverMapFitted=true;}
      setTimeout(()=>driverMap.invalidateSize(),100);
    }catch(error){$('driverTrackingStatus').textContent='Trip map is temporarily unavailable: '+error.message;}
  }
  const setPresence=(label,buttonText,disabled=false)=>{
    $('presenceLabel').textContent=label;
    $('onlineToggle').textContent=buttonText;
    $('onlineToggle').disabled=disabled;
  };

  async function load(){
    try{
      const user=await driveRequest('/users/me');
      if(user.role==='passenger'){await showApplication();return;}
      if(user.role!=='driver'){
        $('driverStatus').textContent='Driver access required';$('driverStatus').className='pill danger';
        $('driverApplication').hidden=true;$('driverConsole').hidden=true;return;
      }
      $('driverApplication').hidden=true;$('driverConsole').hidden=false;
      $('driverStatus').textContent=user.is_verified?'Verified driver':'Verification required';
      $('driverStatus').className='pill '+(user.is_verified?'success':'warning');
      if(!user.is_verified){setMessage('gpsMessage','Your driver account is awaiting verification. You cannot go online yet.','error');$('onlineToggle').disabled=true;}
      await refresh();
      if(activeTrips().length)startLocationWatch(false);
      setInterval(async()=>{
        try{
          if(watchId!==null&&lastPosition){
            const onTrip=activeTrips().length>0;
            await updateDriverLocation(onlineIntent&&!onTrip);
            if(onTrip)await updateActiveRideLocations();
          }
          await refresh();
        }catch(error){setMessage('gpsMessage',error.message,'error');}
      },10000);
    }catch(error){$('driverStatus').textContent='Unable to load';setMessage('gpsMessage',error.message,'error');}
  }

  async function showApplication(){
    $('driverApplication').hidden=false;$('driverConsole').hidden=true;
    try{
      const app=await driveRequest('/drivers/application');
      if(app){
        $('driverApplicationState').innerHTML='<div class="list-item"><div><strong>Application status</strong><small>'+driveEscape(app.rejection_reason||'Submitted '+driveDate(app.created_at))+'</small></div><span class="pill '+stateClass(app.status)+'">'+driveEscape(app.status)+'</span></div>';
        if(app.status==='pending'){
          $('driverApplyForm').hidden=true;
          $('driverDocumentsForm').hidden=false;
          await loadDriverDocuments();
        } else if(app.status==='approved') {
          $('driverApplyForm').hidden=true;
          $('driverDocumentsForm').hidden=true;
        } else {
          $('driverApplyForm').hidden=false;
          $('driverDocumentsForm').hidden=true;
        }
      }
    }catch(error){setMessage('driverApplyMessage',error.message,'error');}
  }

  $('driverApplyForm')?.addEventListener('submit',async event=>{
    event.preventDefault();const button=$('driverApplyForm').querySelector('button');button.disabled=true;
    try{
      const result=await driveRequest('/drivers/application',{method:'POST',body:JSON.stringify({
        license_number:$('licenseNumber').value.trim(),experience_years:Number($('experienceYears').value),
        requested_vehicle_type:$('driverVehicleType').value,note:$('driverNote').value.trim()
      })});
      setMessage('driverApplyMessage',result.message||'Application submitted.','success');
      $('driverApplicationState').innerHTML='<span class="pill warning">Pending review — upload your verification documents below.</span>';
      $('driverApplyForm').hidden=true;$('driverDocumentsForm').hidden=false;
      await loadDriverDocuments();
    }catch(error){setMessage('driverApplyMessage',error.message,'error');}
    finally{button.disabled=false;}
  });

  async function loadDriverDocuments(){
    try{
      const result=await driveRequest('/verification/documents');
      const docs=result.driverDocuments||[];
      $('driverDocumentsState').innerHTML=docs.length?docs.map(doc=>'<div class="list-item"><div class="list-item-main"><strong>'+driveEscape(doc.document_type.replaceAll('_',' '))+'</strong><small>Submitted '+driveDate(doc.created_at)+'</small></div><span class="pill '+stateClass(doc.verification_status)+'">'+driveEscape(driveVerificationStatus(doc.verification_status))+'</span></div>').join(''):'<div class="empty-state">No documents uploaded yet.</div>';
      const required=['license_front','license_back','national_id'];
      const ready=required.every(type=>docs.some(doc=>doc.document_type===type&&doc.verification_status!=='rejected'));
      $('driverDocumentsForm').hidden=ready;
      if(ready)setMessage('driverDocumentsMessage','All required documents are submitted. Wait for administrator verification.','success');
    }catch(error){setMessage('driverDocumentsMessage',error.message,'error');}
  }

  $('driverDocumentsForm')?.addEventListener('submit',async event=>{
    event.preventDefault();if(!$('driverDocumentsForm').reportValidity())return;
    const button=$('driverDocumentsSubmit');button.disabled=true;
    const files=[
      ['license_front',$('licenseFront').files[0]],
      ['license_back',$('licenseBack').files[0]],
      ['national_id',$('driverNid').files[0]],
      ['vehicle_registration',$('driverVehicleRegistration').files[0]]
    ].filter(([,file])=>Boolean(file));
    try{
      for(const [type,file] of files){
        setMessage('driverDocumentsMessage','Uploading '+type.replaceAll('_',' ')+'…');
        await driveUploadVerificationDocument('driver',type,file);
      }
      $('driverDocumentsForm').reset();
      setMessage('driverDocumentsMessage','Documents uploaded and submitted for administrator review.','success');
      await loadDriverDocuments();
    }catch(error){setMessage('driverDocumentsMessage',error.message,'error');}
    finally{button.disabled=false;}
  });

  async function updateDriverLocation(isAvailable){
    if(!lastPosition||locationSending)return;
    locationSending=true;
    try{
      const c=lastPosition.coords;
      await driveRequest('/drivers/location',{method:'POST',body:JSON.stringify({
        lat:c.latitude,lng:c.longitude,heading:c.heading??undefined,
        speedKph:c.speed?c.speed*3.6:undefined,isAvailable
      })});
    }finally{locationSending=false;}
  }

  async function updateActiveRideLocations(){
    const c=lastPosition?.coords;if(!c)return;
    const now=Date.now();
    if(now-lastTripLocationSentAt<5000)return;
    lastTripLocationSentAt=now;
    const rides=activeTrips();
    await Promise.all(rides.map(ride=>driveRequest('/rides/'+encodeURIComponent(ride.id)+'/location',{
      method:'POST',body:JSON.stringify({
        lat:c.latitude,lng:c.longitude,heading:c.heading??undefined,
        speedKph:c.speed?c.speed*3.6:undefined
      })
    }).catch(error=>setMessage('gpsMessage','Trip GPS update: '+error.message,'error'))));
  }

  function startLocationWatch(makeAvailable){
    if(!navigator.geolocation){setMessage('gpsMessage','This browser does not support GPS location.','error');return;}
    onlineIntent=Boolean(makeAvailable)&&activeTrips().length===0;
    available=onlineIntent;
    if(watchId!==null)return;
    if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}
    firstGpsFix=true;
    setMessage('gpsMessage','Requesting GPS permission…');
    watchId=navigator.geolocation.watchPosition(async position=>{
      lastPosition=position;
      updateDriverMapFromPosition(position);
      const onTrip=activeTrips().length>0;
      if(onTrip){available=false;onlineIntent=false;}
      try{
        await updateDriverLocation(available&&!onTrip);
        if(onTrip){
          await updateActiveRideLocations();
          setPresence('On trip','Trip in progress',true);
          setMessage('gpsMessage','Your availability is paused while you complete this trip. Live trip location is being shared.','success');
        }else if(available){
          setPresence('Online','Go offline',false);
          setMessage('gpsMessage','You are online. Nearby ride requests refresh automatically.','success');
        }else{
          setPresence('Offline','Go online',false);
          setMessage('gpsMessage','You are offline.','');
        }
      }catch(error){setMessage('gpsMessage',error.message,'error');}
      if(firstGpsFix){firstGpsFix=false;refresh().catch(()=>{});}
    },error=>{
      if(watchId!==null)navigator.geolocation.clearWatch(watchId);
      watchId=null;
      const onTrip=activeTrips().length>0;
      if(onTrip){
        available=false;onlineIntent=false;
        setPresence('Location unavailable','Retry GPS',false);
        setMessage('gpsMessage','GPS signal interrupted. Retrying automatically…','warning');
      }else if(onlineIntent){
        available=true;
        setPresence('Reconnecting GPS','Stay online',true);
        setMessage('gpsMessage','GPS signal interrupted. DRIVE is retrying your location automatically. Keep this tab open.','warning');
      }else{
        available=false;setPresence('Offline','Go online',false);
        setMessage('gpsMessage',error.message||'Location permission is required.','error');
      }
      if(onlineIntent||onTrip){
        retryTimer=setTimeout(()=>{retryTimer=null;startLocationWatch(onlineIntent);},8000);
      }
    },{enableHighAccuracy:false,maximumAge:10000,timeout:30000});
  }

  async function stopLocationWatch(){
    available=false;onlineIntent=false;
    if(retryTimer){clearTimeout(retryTimer);retryTimer=null;}
    if(watchId!==null){navigator.geolocation.clearWatch(watchId);watchId=null;}
    if(lastPosition){try{await updateDriverLocation(false);}catch(error){setMessage('gpsMessage',error.message,'error');}}
    setPresence('Offline','Go online',false);
    setMessage('gpsMessage','You are offline.','');
  }

  async function refresh(){
    const [requestResult,trips,cancellations,cashPayments]=await Promise.all([
      driveRequest('/rides/open-requests').then(data=>({data:Array.isArray(data)?data:[]})).catch(error=>({error})),
      driveRequest('/rides'),
      driveRequest('/rides/cancellation-requests'),
      driveRequest('/payments/driver-cash').catch(()=>[])
    ]);
    const requests=requestResult.data||[];
    const nextTrips=Array.isArray(trips)?trips:[];
    const requestIds=requests.map(request=>String(request.requestId||request.id||'')).filter(Boolean);
    if(firstRequestLoad){requestIds.forEach(id=>seenRequestIds.add(id));firstRequestLoad=false;}
    else requests.forEach(request=>{
      const id=String(request.requestId||request.id||'');
      if(id&&!seenRequestIds.has(id)){
        seenRequestIds.add(id);
        window.driveNotifyRide?.(id,'new_request','driver',{
          title:'New '+String(request.vehicleType||request.requested_vehicle||'ride').toUpperCase()+' request',
          message:'A new passenger request is available. Review the pickup and accept it if you are ready.',
          icon:'🚘'
        });
      }
    });
    for(const ride of nextTrips){
      const previous=knownRideStatuses.get(ride.id);
      if(previous&&previous!==ride.status){
        if(ride.status==='driver_arriving')window.driveNotifyRide?.(ride.id,'driver_arrived','driver',{title:'Pickup reached',message:'You have marked that you arrived at the passenger pickup point.',icon:'📍'});
        else if(ride.status==='in_progress')window.driveNotifyRide?.(ride.id,'trip_started','driver',{title:'Trip started',message:'Your passenger journey is now in progress.',icon:'🛣️'});
        else if(ride.status==='completed')window.driveArrivalNotice?.(ride.id,'driver');
      }
      knownRideStatuses.set(ride.id,ride.status);
    }
    assignedTrips=nextTrips;
    pendingCancellationRequests=Array.isArray(cancellations)?cancellations:[];
    pendingCashPayments=Array.isArray(cashPayments)?cashPayments:[];
    for(const payment of pendingCashPayments){
      if(payment.customer_reported_paid===true&&!['not_received','cash_paid','digital_paid','digital_demo_paid','digital_pending'].includes(payment.driver_response)&&!seenCashPaidReports.has(payment.payment_id)){
        seenCashPaidReports.add(payment.payment_id);
        driveToast('Passenger says cash was paid. Please confirm whether you received it.');
      }
    }
    const completedTrips=assignedTrips.filter(ride=>ride.status==='completed');
    const finalizedFares=completedTrips.filter(ride=>ride.actualFare!==null&&ride.actualFare!==undefined);
    const grossFare=finalizedFares.reduce((total,ride)=>total+Number(ride.actualFare||0),0);
    $('openCount').textContent=requests.length;$('driverTripCount').textContent=assignedTrips.length;
    $('completedTripCount').textContent=completedTrips.length;
    $('driverFareTotal').textContent=driveMoney(grossFare);
    $('openRequests').innerHTML=requestResult.error
      ?'<div class="message error">Could not load ride requests: '+driveEscape(requestResult.error.message)+' — tap Refresh to try again.</div>'
      :requests.length?requests.map(ride=>{
      const requestId=ride.requestId||ride.id;
      const stops=Array.isArray(ride.routeStops)?ride.routeStops:Array.isArray(ride.route_stops)?ride.route_stops:[];
      const stopSummary=stops.length?' · Stops: '+stops.map(stop=>driveEscape(stop.name||'Stop')).join(' → '):'';
      return '<div class="list-item"><div class="list-item-main"><strong>'+driveEscape(ride.pickupAddress||ride.pickup_label||'Pickup')+' → '+driveEscape(ride.destinationAddress||ride.destination_label||'Destination')+'</strong><small>'+driveEscape(ride.vehicleType||ride.requested_vehicle)+' · '+driveMoney(ride.estimatedFare||ride.estimated_fare)+' · '+driveDate(ride.createdAt||ride.created_at)+stopSummary+'</small></div><div class="row-actions"><button class="button-mini dark" data-claim="'+driveEscape(requestId)+'">Accept ride</button><button class="button-mini" data-pass="'+driveEscape(requestId)+'">Pass</button></div></div>';
    }).join(''):'<div class="empty-state">No matching requests right now. Stay online; this list refreshes automatically. The Accept ride button will appear when a matching request arrives.</div>';
    $('openRequests').querySelectorAll('[data-pass]').forEach(button=>button.addEventListener('click',async()=>{
      button.disabled=true;
      try{
        await driveRequest('/rides/requests/'+encodeURIComponent(button.dataset.pass)+'/reject',{method:'POST'});
        driveToast('Request passed. It remains available to other drivers.');
        await refresh();
      }catch(error){driveToast(error.message);button.disabled=false;}
    }));
    $('assignedTrips').innerHTML=assignedTrips.length?assignedTrips.map(ride=>{
      const status=ride.status||'matched';let next='';
      if(status==='matched')next='driver_arriving';
      else if(status==='driver_arriving')next='in_progress';
      else if(status==='in_progress')next='completed';
      const finalFare=ride.actualFare;
      const fareText=finalFare!==null&&finalFare!==undefined?driveMoney(finalFare)+' final':driveMoney(ride.estimatedFare)+' estimated';
      const label=({driver_arriving:'Arrived at pickup',in_progress:'Start trip',completed:'Complete trip'})[next]||'';
      const statusAction=next?'<button class="button-mini dark" data-status="'+driveEscape(ride.id)+'" data-next="'+next+'">'+label+'</button>':status==='completed'&&finalFare==null?'<button class="button-mini dark" data-finalize="'+driveEscape(ride.id)+'">Retry final fare</button>':'';
      const canChat=activeStates.includes(status);
      const chatAction=canChat?'<button class="button-mini" data-chat-ride="'+driveEscape(ride.id)+'">Chat</button>':'';
      const canDriverCancel=['matched','driver_arriving','in_progress'].includes(status);
      const cancelLabel=status==='in_progress'?'End trip with reason':'Cancel accepted ride';
      const cancelAction=canDriverCancel?'<button class="button-mini danger" data-driver-cancel="'+driveEscape(ride.id)+'">'+cancelLabel+'</button>':'';
      const pending=pendingCancellationRequests.find(item=>item.ride_id===ride.id);
      const cancellationNotice=pending?'<div class="message warning">Passenger cancellation request: '+driveEscape(pending.reason)+'<div class="row-actions"><button class="button-mini dark" data-cancel-response="'+driveEscape(pending.id)+'" data-approve="true">Approve</button><button class="button-mini danger" data-cancel-response="'+driveEscape(pending.id)+'" data-approve="false">Decline</button></div></div>':'';
      const fareState=status==='completed'&&finalFare==null?'<span class="pill warning">Final fare pending</span>':'';
      const cashDue=pendingCashPayments.filter(payment=>payment.ride_id===ride.id).map(payment=>{
        const passenger=driveEscape(payment.passenger_name||'Passenger');
        const amount=driveMoney(payment.amount);
        if(payment.driver_response==='not_received'){
          return '<div class="message warning">You reported that '+passenger+' did not hand over '+amount+'. DRIVE Admin has been notified; the payment remains under review.</div>';
        }
        if(['cash_paid','digital_paid','digital_demo_paid'].includes(payment.driver_response)){
          return '<div class="message success"><strong>'+(payment.driver_response==='digital_demo_paid'?'Demo Payment Successful':'Payment Successful')+'</strong><br>'+passenger+' · '+amount+' · '+(payment.driver_response==='cash_paid'?'Cash received':payment.driver_response==='digital_demo_paid'?'Simulation only — no money transferred':'Digital payment verified')+'</div>';
        }
        if(payment.driver_response==='digital_pending'){
          return '<div class="message warning"><strong>Digital payment pending</strong><br>'+passenger+' · '+amount+' · Waiting for verification.</div>';
        }
        return '<div class="message warning"><strong>Cash collection required</strong><br>'+passenger+' · '+amount+(payment.customer_reported_paid===true?' · Passenger reported cash paid.':' · Collect cash directly from the passenger.')+
          '<div class="row-actions" style="margin-top:8px"><button class="button-mini dark" data-cash-payment="'+driveEscape(payment.payment_id)+'" data-cash-response="received">Confirm Cash Received</button>'+
          (payment.customer_reported_paid===true?'<button class="button-mini danger" data-cash-payment="'+driveEscape(payment.payment_id)+'" data-cash-response="not_received">Cash Not Received</button>':status==='completed'?'<button class="button-mini" data-bkash-switch="'+driveEscape(payment.payment_id)+'" data-demo="false">Customer wants bKash</button><button class="button-mini" data-bkash-switch="'+driveEscape(payment.payment_id)+'" data-demo="true">bKash Demo (no money)</button>':'')+'</div></div>';
      }).join('');
      const stops=Array.isArray(ride.routeStops)?ride.routeStops:[];
      const stopSummary=stops.length?'<small class="muted">Stops: '+stops.map(stop=>driveEscape(stop.name||'Stop')).join(' → ')+'</small>':'';
      return '<div class="list-item"><div class="list-item-main"><strong>'+driveEscape(ride.pickupAddress||'Pickup')+' → '+driveEscape(ride.destinationAddress||'Destination')+'</strong><small>'+driveDate(ride.createdAt)+' · '+fareText+'</small>'+stopSummary+'<span class="pill '+stateClass(status)+'">'+driveEscape(status.replaceAll('_',' '))+'</span>'+fareState+cashDue+cancellationNotice+'</div><div class="row-actions">'+statusAction+chatAction+cancelAction+'</div></div>';
    }).join(''):'<div class="empty-state">Accepted trips will appear here.</div>';

    $('openRequests').querySelectorAll('[data-claim]').forEach(button=>button.addEventListener('click',async()=>{
      button.disabled=true;
      try{
        await driveRequest('/rides/requests/'+encodeURIComponent(button.dataset.claim)+'/claim',{method:'POST'});
        available=false;await refresh();
        if(activeTrips().length){startLocationWatch(false);setPresence('On trip','Trip in progress',true);}
        driveToast('Ride accepted. Your live trip tracking is active.');
      }catch(error){driveToast(error.message);button.disabled=false;}
    }));
    $('assignedTrips').querySelectorAll('[data-driver-cancel]').forEach(button=>button.addEventListener('click',async()=>{
      const ride=assignedTrips.find(item=>item.id===button.dataset.driverCancel);
      const inProgress=ride?.status==='in_progress';
      const reason=prompt(inProgress?'Why are you ending this active trip? Please provide at least 8 characters.':'Why are you cancelling this accepted ride? Please provide at least 8 characters.');
      if(!reason)return;
      if(!confirm(inProgress?'End this active trip now? The customer and DRIVE administrators will be notified and your reason will be recorded.':'Cancel this ride before departure? The customer and DRIVE administrators will be notified.'))return;
      button.disabled=true;
      try{
        const result=await driveRequest('/rides/'+encodeURIComponent(button.dataset.driverCancel)+'/cancel',{method:'POST',body:JSON.stringify({reason})});
        available=true;
        if(watchId===null)startLocationWatch(true);
        else if(lastPosition)await updateDriverLocation(true);
        driveToast(result.message||'Ride cancelled. You are available for new requests.');
        await refresh();
        setPresence('Online','Go offline',false);
      }
      catch(error){driveToast(error.message);button.disabled=false;}
    }));
    $('assignedTrips').querySelectorAll('[data-cancel-response]').forEach(button=>button.addEventListener('click',async()=>{
      const approve=button.dataset.approve==='true';
      const note=approve?'':(prompt('Why are you declining this cancellation request? (optional)')||'');
      if(!confirm(approve?'Approve the passenger cancellation and end this ride?':'Decline the passenger cancellation request?'))return;
      button.disabled=true;
      try{const result=await driveRequest('/rides/cancellation-requests/'+encodeURIComponent(button.dataset.cancelResponse)+'/respond',{method:'POST',body:JSON.stringify({approve,note})});driveToast(result.message||'Cancellation decision saved.');await refresh();}
      catch(error){driveToast(error.message);button.disabled=false;}
    }));
    $('assignedTrips').querySelectorAll('[data-finalize]').forEach(button=>button.addEventListener('click',async()=>{
      button.disabled=true;
      try{
        const result=await driveRequest('/rides/'+encodeURIComponent(button.dataset.finalize)+'/finalize-fare',{method:'POST'});
        await refresh();
        driveToast(result.alreadyFinalized?'Final fare is already saved.':'Final fare calculated and passenger shares updated.');
      }catch(error){driveToast(error.message);button.disabled=false;}
    }));
    $('assignedTrips').querySelectorAll('[data-bkash-switch]').forEach(button=>button.addEventListener('click',async()=>{
      const demo=button.dataset.demo==='true';
      if(!confirm(demo?'Enable academic bKash simulation? Confirm both parties understand that no real money is paid.':'Confirm the passenger requested bKash instead of cash, and you have not collected cash.'))return;
      button.disabled=true;
      try{const result=await driveRequest('/payments/'+encodeURIComponent(button.dataset.bkashSwitch)+'/switch-bkash',{method:'POST',body:JSON.stringify({demo})});driveToast(result.message);await refresh();}
      catch(error){driveToast(error.message);button.disabled=false;}
    }));
    $('assignedTrips').querySelectorAll('[data-cash-response]').forEach(button=>button.addEventListener('click',async()=>{
      const payment=pendingCashPayments.find(item=>item.payment_id===button.dataset.cashPayment);
      if(!payment)return;
      const received=button.dataset.cashResponse==='received';
      if(received&&!confirm('Confirm that you personally received '+driveMoney(payment.amount)+' in cash from '+(payment.passenger_name||'the passenger')+'?'))return;
      const note=received?undefined:(prompt('Optional note for DRIVE Admin about why the cash was not received:')||'');
      if(!received&&!confirm('Report that you did not receive '+driveMoney(payment.amount)+' from '+(payment.passenger_name||'the passenger')+'? DRIVE Admin will be notified.'))return;
      button.disabled=true;
      try{
        const result=received
          ?await driveRequest('/payments/'+encodeURIComponent(payment.payment_id)+'/cash-received',{method:'POST'})
          :await driveRequest('/payments/'+encodeURIComponent(payment.payment_id)+'/cash-not-received',{method:'POST',body:JSON.stringify({note})});
        driveToast(received?'Payment Successful — cash receipt confirmed.':(result.message||'DRIVE Admin has been notified.'));
        await refresh();
      }catch(error){driveToast(error.message);button.disabled=false;}
    }));
    $('assignedTrips').querySelectorAll('[data-status]').forEach(button=>button.addEventListener('click',async()=>{
      button.disabled=true;
      try{
        const result=await driveRequest('/rides/'+encodeURIComponent(button.dataset.status)+'/status',{method:'PATCH',body:JSON.stringify({status:button.dataset.next})});
        if(button.dataset.next==='completed')window.driveArrivalNotice?.(button.dataset.status,'driver');
        await refresh();
        if(activeTrips().length){available=false;if(watchId===null)startLocationWatch(false);setPresence('On trip','Trip in progress',true);}
        else if(watchId!==null)await stopLocationWatch();
        if(button.dataset.next==='completed'){
          driveToast(result.fareFinalizationPending
            ?'Trip completed, but payable fare is pending: '+(result.fareWarning||'Retry final fare.')
            :'Trip completed. Payable amount: '+driveMoney(result.actualFare));
        }else driveToast('Trip status updated.');
      }catch(error){driveToast(error.message);button.disabled=false;}
    }));

    await refreshDriverTracking();
    if(activeTrips().length){
      available=false;
      if(watchId===null)startLocationWatch(false);
      setPresence('On trip','Trip in progress',true);
    }else if(watchId!==null&&!available){
      await stopLocationWatch();
    }
  }

  $('onlineToggle')?.addEventListener('click',()=>{
    if(activeTrips().length){if(watchId===null)startLocationWatch(false);return;}
    if(onlineIntent){stopLocationWatch();return;}
    startLocationWatch(true);
  });
  $('refreshRequests')?.addEventListener('click',()=>refresh().catch(error=>driveToast(error.message)));
  $('logoutButton')?.addEventListener('click',async()=>{if(activeTrips().length&&!confirm('You have an active trip. Logging out will stop live GPS updates. Continue?'))return;await stopLocationWatch();driveClearSession();location.href='index.html';});
  load();
  // Keep assigned-driver cash confirmations fresh while the driver dashboard is open.
  setInterval(()=>{if(!document.hidden)refresh().catch(error=>console.warn('DRIVE cash/payment refresh:',error.message));},5000);
})();