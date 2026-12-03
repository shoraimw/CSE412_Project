(() => {
  const $=id=>document.getElementById(id);
  let pendingReviewAfterArrival=false;
  window.addEventListener('drive:arrival-dismissed',()=>{pendingReviewAfterArrival=true;const first=$('reviewQueue')?.querySelector('[data-review]');if(first){pendingReviewAfterArrival=false;first.click();}});
  const ratingLabels={1:'Very poor',2:'Poor',3:'Average',4:'Good',5:'Excellent'};
  function setReviewRating(value){
    const rating=Math.max(0,Math.min(5,Number(value)||0));
    $('reviewRating').value=String(rating);
    $('reviewStars')?.querySelectorAll('[data-rating]').forEach(button=>{
      const active=Number(button.dataset.rating)<=rating;
      button.textContent=active?'★':'☆';
      button.classList.toggle('selected',active);
      button.setAttribute('aria-checked',String(Number(button.dataset.rating)===rating));
    });
    if($('reviewRatingLabel'))$('reviewRatingLabel').textContent=rating?rating+' / 5 · '+ratingLabels[rating]:'Select 1–5 stars';
  }
  $('reviewStars')?.querySelectorAll('[data-rating]').forEach(button=>button.addEventListener('click',()=>setReviewRating(button.dataset.rating)));
  if(!driveRequireAuth('dashboard.html'))return;
  const activeStates=['requested','matched','driver_arriving','in_progress'];
  const trackableStates=['matched','driver_arriving','in_progress'];
  let payments=[],tripMap=null,driverMarker=null,customerMarker=null,pickupMarker=null,destinationMarker=null,routeLine=null,routeStopMarkers=[];
  let trackedRideId=null,trackingTimer=null,paymentRide=null,pendingPaymentId=null,pendingPaymentMethod=null,currentTrackedRide=null;
  let trackingMapRideId=null,trackingMapFitted=false,trackingActiveRide=false,lastCustomerPosition=null,currentRides=[];
  let paymentMethods=null,paymentMethodsLoaded=false;
  const driverRatings=new Map();
  let safetySessions=[],safetyWatchId=null,safetyLocationSending=false,safetyHeartbeatTimer=null,lastSafetyPosition=null;
  const knownRideStatuses=new Map(), knownPaymentStatuses=new Map();let firstRideLoad=true;

  const statusLabel=s=>String(s||'unknown').replaceAll('_',' ');
  const statusClass=s=>['completed','paid','approved','success'].includes(s)?'success':['pending','requested','matched','driver_arriving','in_progress','new','awaiting_driver','admin_review'].includes(s)?'warning':['rejected','cancelled','failed'].includes(s)?'danger':'';
  const item=(title,meta,status,action='')=>'<div class="list-item"><div class="list-item-main"><strong>'+driveEscape(title)+'</strong><small>'+driveEscape(meta)+'</small></div><div class="row-actions">'+(status?'<span class="pill '+statusClass(status)+'">'+driveEscape(statusLabel(status))+'</span>':'')+action+'</div></div>';
  const miniButton=(label,attr,id)=>'<button class="button-mini dark" '+attr+'="'+driveEscape(id)+'">'+label+'</button>';

  function paymentFor(ride){
    if(!ride?.rideId)return null;
    return payments.filter(payment=>payment.ride_id===ride.rideId)
      .sort((a,b)=>new Date(b.created_at||0).getTime()-new Date(a.created_at||0).getTime())[0]||null;
  }
  function paymentPurpose(payment){return String(payment?.gateway_payload?.purpose||'ride_fare');}
  function ridePaymentAmount(ride,payment){
    if(paymentPurpose(payment)==='cancellation_fee'||ride?.status==='cancelled')
      return Number(payment?.amount??ride?.cancellationFee??0);
    return Number(payment?.amount??ride?.passengerFare??ride?.actualFare??ride?.estimatedFare??0);
  }
  function ridePaymentAction(ride){
    const cancellationDue=ride.status==='cancelled'&&Number(ride.cancellationFee||0)>0;
    if(!ride.rideId||!(ride.status==='completed'||cancellationDue))return '';
    if(ride.status==='completed'&&(ride.actualFare===null||ride.actualFare===undefined)&&!paymentFor(ride))
      return '<span class="pill warning">Final fare pending</span>';
    const payment=paymentFor(ride);
    if(payment?.status==='paid')return '<span class="pill success">Paid</span>';
    if(payment?.method==='cash'){
      const cash=payment.gateway_payload?.cashCollection||{};
      if(cash.driverResponse==='not_received')return '<span class="pill danger">Admin reviewing cash dispute</span>';
      if(cash.customerReportedPaid===true)return '<span class="pill warning">Awaiting driver confirmation</span>';
      return '<span class="pill warning">Cash due to driver</span>';
    }
    if(payment?.method==='bkash'&&payment.provider_reference)
      return '<span class="pill warning">Awaiting admin verification</span>';
    if(cancellationDue)
      return '<span class="pill warning">Cancellation fee due · '+driveMoney(payment?.amount??ride.cancellationFee)+'</span>';
    return '<span class="pill warning">Payment required</span>';
  }

  function initTrackingMap(){
    if(tripMap||!window.L)return;
    tripMap=L.map('tripMap',{zoomControl:true}).setView([23.8103,90.4125],12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap contributors'}).addTo(tripMap);
  }
  function setTrackingMarker(existing,point,label){
    if(existing){tripMap.removeLayer(existing);existing=null;}
    if(point&&Number.isFinite(Number(point.lat))&&Number.isFinite(Number(point.lng)))
      existing=L.marker([Number(point.lat),Number(point.lng)]).addTo(tripMap).bindPopup(label);
    return existing;
  }
  function refreshSearchingMap(ride){
    const request=ride.request||{};
    const rawPickup={lat:Number(request.pickup_lat),lng:Number(request.pickup_lng)};
    const pickup=window.DriveTripMap?.validPoint(rawPickup)?rawPickup:lastCustomerPosition;
    const destination={lat:Number(request.destination_lat),lng:Number(request.destination_lng)};
    if(!window.L||!window.DriveTripMap||!DriveTripMap.validPoint(pickup)){
      $('trackingStatus').textContent='Searching for a nearby driver. The map animation will appear when pickup coordinates are available.';
      $('trackingBadge').textContent='Searching';
      $('shareActiveTrip').hidden=true;
      return;
    }
    initTrackingMap();
    const vehicleType=ride.vehicleType||request.requested_vehicle||'car';
    const key=ride.requestId||ride.id;
    if(trackingMapRideId!==key+':requested'){trackingMapRideId=key+':requested';trackingMapFitted=false;}
    if(!driverMarker)driverMarker=DriveTripMap.createMarker(tripMap,pickup,'vehicle','Nearby driver · Demo',vehicleType);
    else DriveTripMap.setIcon(driverMarker,'vehicle','Nearby driver · Demo',vehicleType);
    DriveTripMap.startDemo(driverMarker,pickup,destination,'requested','search:'+key);
    pickupMarker=setTrackingMarker(pickupMarker,pickup,'Passenger pickup');
    destinationMarker=setTrackingMarker(destinationMarker,DriveTripMap.validPoint(destination)?destination:null,'Drop-off');
    if(lastCustomerPosition){
      if(!customerMarker)customerMarker=DriveTripMap.createMarker(tripMap,lastCustomerPosition,'person','You are here');
      else DriveTripMap.moveTo(customerMarker,lastCustomerPosition,650);
    }
    if(routeLine){tripMap.removeLayer(routeLine);routeLine=null;}
    routeStopMarkers.forEach(marker=>tripMap.removeLayer(marker));
    routeStopMarkers=[];
    const routeStops=Array.isArray(ride.routeStops)?ride.routeStops:Array.isArray(request.route_stops)?request.route_stops:[];
    routeStops.forEach((stop,index)=>{
      const point={lat:Number(stop.lat),lng:Number(stop.lng)};
      if(DriveTripMap.validPoint(point))routeStopMarkers.push(DriveTripMap.createMarker(tripMap,point,'destination','Stop '+(index+1)+': '+String(stop.name||'Explore stop')));
    });
    const routePoints=[pickup,...routeStops.map(stop=>({lat:Number(stop.lat),lng:Number(stop.lng)})),DriveTripMap.validPoint(destination)?destination:null]
      .filter(point=>DriveTripMap.validPoint(point));
    if(routePoints.length>1)routeLine=L.polyline(routePoints.map(point=>[point.lat,point.lng]),{color:'#555',weight:4,dashArray:'7 8',opacity:.72}).addTo(tripMap);
    if(!trackingMapFitted){DriveTripMap.fit(tripMap,[...routePoints,lastCustomerPosition,driverMarker?.getLatLng()]);trackingMapFitted=true;}
    $('trackingStatus').textContent='Searching for a '+String(vehicleType).toUpperCase()+' driver. The moving vehicle is a demo animation, not a real driver location. Once a driver accepts, the map switches to that driver’s GPS when available.';
    $('trackingBadge').textContent='Searching · Demo';
    $('trackingBadge').className='pill warning';
    $('shareActiveTrip').hidden=true;
    setTimeout(()=>tripMap.invalidateSize(),100);
  }
  async function refreshTracking(ride){
    if(!ride)return;
    if(ride.status==='requested'&&!ride.rideId){refreshSearchingMap(ride);return;}
    if(!ride.rideId||!trackableStates.includes(ride.status))return;
    $('shareActiveTrip').hidden=false;
    try{
      const data=await driveRequest('/rides/'+encodeURIComponent(ride.rideId)+'/track');
      let ratingText='';
      if(ride.driver_id){
        let rating=driverRatings.get(ride.driver_id);
        if(!rating){
          try{rating=await driveRequest('/reviews/driver/'+encodeURIComponent(ride.driver_id));driverRatings.set(ride.driver_id,rating);}catch{}
        }
        if(rating)ratingText=rating.averageRating===null?'Driver: '+rating.label:'Driver rating: '+('★'.repeat(rating.stars)+'☆'.repeat(5-rating.stars))+' '+rating.label+' ('+rating.totalReviews+' reviews)';
      }
      const locationTime=data.currentLocation?.updatedAt?new Date(data.currentLocation.updatedAt).getTime():0;
      const gpsFresh=Boolean(data.currentLocation&&Number.isFinite(locationTime)&&Date.now()-locationTime<120000);
      const vehicleType=data.vehicleType||ride.vehicleType||'car';
      const trackingText=gpsFresh
        ?'Driver GPS updated '+driveDate(data.currentLocation.updatedAt)+'. Your location is shown when browser permission is enabled.'
        :'DEMO ANIMATION · The vehicle marker is moving for the university demo. Driver GPS will replace it when available.';
      $('trackingStatus').textContent=trackingText+(ratingText?' '+ratingText:'');
      if(!window.L||!window.DriveTripMap)return;
      initTrackingMap();
      const mapKey=(ride.requestId||ride.rideId)+':'+ride.status;
      if(trackingMapRideId!==mapKey){trackingMapRideId=mapKey;trackingMapFitted=false;}
      if(gpsFresh){
        if(!driverMarker)driverMarker=DriveTripMap.createMarker(tripMap,data.currentLocation,'vehicle','Driver',vehicleType);
        else{DriveTripMap.setIcon(driverMarker,'vehicle','Driver',vehicleType);DriveTripMap.moveTo(driverMarker,data.currentLocation,1100);}
        $('trackingBadge').textContent='GPS location';
        $('trackingBadge').className='pill success';
      }else{
        if(!driverMarker)driverMarker=DriveTripMap.createMarker(tripMap,data.pickup||data.destination,'vehicle','Driver · Demo',vehicleType);
        else DriveTripMap.setIcon(driverMarker,'vehicle','Driver · Demo',vehicleType);
        DriveTripMap.startDemo(driverMarker,data.pickup,data.destination,data.status,ride.rideId+':'+data.status);
        $('trackingBadge').textContent='Demo animation';
        $('trackingBadge').className='pill warning';
      }
      pickupMarker=setTrackingMarker(pickupMarker,data.pickup,'Passenger pickup');
      destinationMarker=setTrackingMarker(destinationMarker,data.destination,'Drop-off');
      if(lastCustomerPosition){
        if(!customerMarker)customerMarker=DriveTripMap.createMarker(tripMap,lastCustomerPosition,'person','You are here');
        else DriveTripMap.moveTo(customerMarker,lastCustomerPosition,650);
      }
      if(routeLine){tripMap.removeLayer(routeLine);routeLine=null;}
      routeStopMarkers.forEach(marker=>tripMap.removeLayer(marker));
      routeStopMarkers=[];
      const routeStops=Array.isArray(data.routeStops)?data.routeStops:[];
      routeStops.forEach((stop,index)=>{
        const point={lat:Number(stop.lat),lng:Number(stop.lng)};
        if(DriveTripMap.validPoint(point))routeStopMarkers.push(DriveTripMap.createMarker(tripMap,point,'destination','Stop '+(index+1)+': '+String(stop.name||'Explore stop')));
      });
      const routePoints=[data.pickup,...routeStops.map(stop=>({lat:Number(stop.lat),lng:Number(stop.lng)})),data.destination]
        .filter(point=>DriveTripMap.validPoint(point));
      if(routePoints.length>1)routeLine=L.polyline(routePoints.map(point=>[point.lat,point.lng]),{color:'#555',weight:4,dashArray:'7 8',opacity:.72}).addTo(tripMap);
      if(!trackingMapFitted){
        DriveTripMap.fit(tripMap,[gpsFresh?data.currentLocation:null,...routePoints,lastCustomerPosition]);
        trackingMapFitted=true;
      }
      setTimeout(()=>tripMap.invalidateSize(),100);
    }catch(error){$('trackingStatus').textContent='Trip tracking is temporarily unavailable: '+error.message;}
  }
  function setupTracking(active){
    const ride=active.find(r=>trackableStates.includes(r.status)&&r.rideId)||active.find(r=>r.status==='requested');
    trackingActiveRide=Boolean(ride);currentTrackedRide=ride||null;
    if(!ride){
      $('trackingCard').hidden=true;trackedRideId=null;currentTrackedRide=null;
      if(trackingTimer){clearInterval(trackingTimer);trackingTimer=null;}
      if(!safetySessions.length)stopSafetyLocationWatch();
      return;
    }
    $('trackingCard').hidden=false;
    const trackingKey=ride.requestId||ride.rideId||ride.id;
    if(trackedRideId!==trackingKey){
      trackedRideId=trackingKey;trackingMapRideId=null;trackingMapFitted=false;
      if(trackingTimer)clearInterval(trackingTimer);
      refreshTracking(ride);
      trackingTimer=setInterval(()=>{if(currentTrackedRide)refreshTracking(currentTrackedRide);},10000);
    }else refreshTracking(ride);
    if(safetyWatchId===null)startSafetyLocationWatch();
  }
  function openPayment(ride,existing=null){
    const activePayment=existing?.status==='failed'?null:existing;
    const sameRide=paymentRide?.rideId===ride?.rideId;
    const preservedChoice=sameRide&&!activePayment&&existing?.status!=='failed'
      ?(pendingPaymentMethod||$('paymentMethod').value||''):'';
    const method=String(activePayment?.method||preservedChoice||'').toLowerCase();
    const samePayment=sameRide
      &&pendingPaymentId===(activePayment?.id||null)&&pendingPaymentMethod===method;
    paymentRide=ride||null;
    pendingPaymentId=activePayment?.id||null;
    pendingPaymentMethod=method||null;
    const cancellation=paymentPurpose(existing)==='cancellation_fee'
      ||(ride?.status==='cancelled'&&Number(ride?.cancellationFee||0)>0);
    const amount=ridePaymentAmount(ride,activePayment||existing);
    $('paymentRideSummary').textContent=(cancellation?'Cancellation fee due · ':ride?'Final trip fare · ':'Payment amount · ')+driveMoney(amount);
    $('paymentMethod').value=method;
    $('paymentMethod').disabled=Boolean(activePayment?.id);
    $('paymentMethodWrap').hidden=false;
    $('paymentMethodLabel').textContent=activePayment?.id
      ?'This payment method is locked for the current payment.'
      :'Choose bKash or Cash Upon Arrival after the destination is reached.';
    if(!samePayment)$('paymentReference').value='';
    $('paymentMessage').className='message';
    syncPaymentOptions(activePayment);
    if(!$('paymentDialog').open)$('paymentDialog').showModal();
  }
  function syncPaymentOptions(existing){
    const candidate=existing||payments.find(payment=>payment.id===pendingPaymentId)||paymentFor(paymentRide);
    const currentPayment=candidate?.status==='failed'?null:candidate;
    const method=String($('paymentMethod').value||pendingPaymentMethod||'').toLowerCase();
    $('paymentMethod').disabled=Boolean(currentPayment?.id);
    $('paymentMethodLabel').textContent=currentPayment?.id
      ?'This payment method is locked for the current payment.'
      :'Choose bKash or Cash Upon Arrival after the destination is reached.';
    if(!['bkash','cash'].includes(method)){
      $('paymentWalletDetails').hidden=true;
      $('copyWalletNumber').hidden=true;
      $('paymentReferenceWrap').hidden=true;
      $('paymentReference').required=false;
      $('paymentSubmit').hidden=false;
      $('paymentSubmit').textContent='Continue';
      $('paymentSubmit').disabled=true;
      $('paymentMessage').textContent='Select bKash or Cash Upon Arrival. DRIVE asks for this choice only after the trip is completed.';
      return;
    }
    const wallet=method==='bkash';
    const account=paymentMethods?.walletAccounts?.[method];
    const hasReference=Boolean(currentPayment?.provider_reference);
    const needsIntent=!currentPayment?.id;
    const cash=currentPayment?.gateway_payload?.cashCollection||{};
    if(wallet&&currentPayment?.gateway_name==='demo'){
      $('paymentWalletDetails').hidden=false;
      $('copyWalletNumber').hidden=true;
      $('paymentWalletText').textContent='Academic bKash simulation only. Do not transfer any real money.';
      $('paymentReferenceWrap').hidden=hasReference;
      $('paymentReference').required=!hasReference;
      $('paymentReference').placeholder='DEMO-ABC123';
      $('paymentSubmit').hidden=hasReference;
      $('paymentSubmit').disabled=false;
      $('paymentSubmit').textContent='Verify demo payment';
      $('paymentMessage').textContent=hasReference?'Demo payment verified — no money transferred.':'Enter a unique test ID starting with DEMO- (at least 6 characters after the prefix).';
      return;
    }
    $('paymentReference').placeholder='Paste your bKash Transaction ID';
    $('paymentWalletDetails').hidden=!wallet;
    $('copyWalletNumber').hidden=!wallet;
    $('copyWalletNumber').textContent='Copy bKash number';
    $('copyWalletNumber').disabled=!account?.number||account?.demoOnly===true;
    $('paymentWalletText').textContent=account?.number
      ?'Send exactly '+driveBdtMoney(ridePaymentAmount(paymentRide,currentPayment))+' BDT to '+account.number+'. Display equivalent: '+driveMoney(ridePaymentAmount(paymentRide,currentPayment))+'. Copy the number, complete the transfer, then paste the Transaction ID below.'
      :'The bKash payment number has not been configured yet. Please contact DRIVE support; do not send money to a placeholder number.';
    $('paymentReferenceWrap').hidden=!wallet||hasReference||needsIntent;
    $('paymentReference').required=wallet&&!hasReference&&!needsIntent;
    if(wallet){
      if(hasReference){
        $('paymentMessage').textContent='Transaction ID '+currentPayment.provider_reference+' has been submitted. A DRIVE administrator will call you and verify the transfer manually. This payment window will remain until verification is complete.';
        $('paymentSubmit').hidden=true;
        $('paymentSubmit').disabled=false;
      }else if(needsIntent){
        $('paymentMessage').textContent=account?.number
          ?'Continue to create your bKash payment record. The Transaction ID can be submitted after the transfer.'
          :'The merchant number is not configured yet, so this payment cannot be submitted. Contact the administrator.';
        $('paymentSubmit').hidden=false;
        $('paymentSubmit').textContent='Continue to bKash';
        $('paymentSubmit').disabled=!account?.number||account?.demoOnly===true;
      }else{
        $('paymentMessage').textContent=account?.number
          ?'After paying, paste the Transaction ID from your bKash receipt. Admin verification is required before this payment is marked complete.'
          :'The merchant number is not configured yet, so this payment cannot be submitted. Contact the administrator.';
        $('paymentSubmit').hidden=false;
        $('paymentSubmit').textContent='Submit transaction ID';
        $('paymentSubmit').disabled=!account?.number||account?.demoOnly===true;
      }
      return;
    }
    $('paymentReferenceWrap').hidden=true;
    $('paymentReference').required=false;
    $('paymentSubmit').disabled=false;
    if(cash.driverResponse==='not_received'){
      $('paymentMessage').textContent='Your Driver reported that the cash was not received. DRIVE Admin has been notified and will review this payment.';
      $('paymentSubmit').hidden=true;
    }else if(cash.customerReportedPaid===true){
      $('paymentMessage').textContent='You reported that you paid '+driveMoney(ridePaymentAmount(paymentRide,currentPayment))+' in cash. Waiting for your assigned Driver to confirm receipt.';
      $('paymentSubmit').hidden=true;
    }else if(needsIntent){
      $('paymentMessage').textContent='Cash Upon Arrival: pay exactly '+driveBdtMoney(ridePaymentAmount(paymentRide,currentPayment))+' BDT to your assigned Driver. Display equivalent: '+driveMoney(ridePaymentAmount(paymentRide,currentPayment))+'. Prepare the cash payment record first.';
      $('paymentSubmit').hidden=false;
      $('paymentSubmit').textContent='Prepare cash payment';
    }else{
      $('paymentMessage').textContent='Pay exactly '+driveBdtMoney(ridePaymentAmount(paymentRide,currentPayment))+' BDT to your assigned Driver (display equivalent: '+driveMoney(ridePaymentAmount(paymentRide,currentPayment))+'). After handing over the cash, tap “I have paid cash”. Your Driver must confirm receipt.';
      $('paymentSubmit').hidden=false;
      $('paymentSubmit').textContent='I have paid cash';
    }
  }
  $('paymentMethod').addEventListener('change',()=>{
    pendingPaymentMethod=String($('paymentMethod').value||'').toLowerCase()||null;
    syncPaymentOptions(paymentFor(paymentRide));
  });
  $('copyWalletNumber').addEventListener('click',async()=>{
    const method=String($('paymentMethod').value||'bkash').toLowerCase();
    const account=paymentMethods?.walletAccounts?.[method];
    if(!account?.number||account?.demoOnly===true){
      $('paymentMessage').textContent='A verified payment number is not configured yet. Do not send money to a placeholder number.';
      $('paymentMessage').className='message error';
      return;
    }
    try{
      await navigator.clipboard.writeText(String(account.number));
      $('paymentMessage').textContent=(method==='bkash'?'bKash':'Nagad')+' number copied. Complete the transfer, then paste the Transaction ID.';
      $('paymentMessage').className='message success';
    }catch{
      $('paymentMessage').textContent='Clipboard access is unavailable. Please select and copy the displayed number manually.';
      $('paymentMessage').className='message warning';
    }
  });
  $('paymentDialog').addEventListener('cancel',event=>event.preventDefault());
  $('paymentForm').addEventListener('submit',async event=>{
    event.preventDefault();
    const button=$('paymentSubmit');
    button.disabled=true;
    try{
      const method=String($('paymentMethod').value||pendingPaymentMethod||'').toLowerCase();
      if(!['bkash','cash'].includes(method))throw new Error('Choose bKash or Cash Upon Arrival to continue.');
      pendingPaymentMethod=method;
      if(!pendingPaymentId){
        if(!paymentRide?.rideId)throw new Error('The ride is not available for payment.');
        const result=await driveRequest('/payments/intent',{method:'POST',body:JSON.stringify({rideId:paymentRide.rideId,method,currency:'BDT'})});
        pendingPaymentId=result.payment?.id;
        if(!pendingPaymentId)throw new Error('Payment intent was not created.');
        pendingPaymentMethod=method;
        if(result.payment)payments=[result.payment,...payments.filter(payment=>payment.id!==result.payment.id)];
        if(method==='bkash'){
          syncPaymentOptions(result.payment);
          $('paymentReference').focus();
          return;
        }
        syncPaymentOptions(result.payment);
        await load();
        return;
      }
      if(method==='cash'){
        const result=await driveRequest('/payments/'+encodeURIComponent(pendingPaymentId)+'/cash-paid',{method:'POST'});
        if(result.payment)payments=[result.payment,...payments.filter(payment=>payment.id!==result.payment.id)];
        $('paymentDialog').close();
        paymentRide=null;pendingPaymentId=null;pendingPaymentMethod=null;
        driveToast(result.message||'Your Driver has been asked to confirm the cash receipt.');
        await load();
        return;
      }
      if(method==='bkash'){
        const reference=$('paymentReference').value.trim();
        if(!reference)throw new Error('Paste the Transaction ID before continuing.');
        const result=await driveRequest('/payments/'+encodeURIComponent(pendingPaymentId)+'/reference',{method:'POST',body:JSON.stringify({reference})});
        $('paymentReference').value='';
        $('paymentReferenceWrap').hidden=true;
        $('paymentSubmit').hidden=true;
        $('paymentMessage').textContent=result.message||'Transaction ID submitted. Waiting for manual admin verification.';
        if(result.payment?.status==='paid'&&result.payment?.gateway_name==='demo')driveToast('Demo Payment Successful — no real money transferred.');
        $('paymentMessage').className='message warning';
        await load();
      }
    }catch(error){
      $('paymentMessage').textContent=error.message;
      $('paymentMessage').className='message error';
    }finally{
      button.disabled=false;
      syncPaymentOptions(paymentFor(paymentRide));
    }
  });
  function syncMandatoryPayment(rides){
    const finalizing=rides.filter(ride=>ride.rideId&&ride.status==='completed'
      &&(ride.actualFare===null||ride.actualFare===undefined)&&!paymentFor(ride))
      .sort((a,b)=>new Date(b.createdAt||0).getTime()-new Date(a.createdAt||0).getTime())[0];
    if(finalizing){
      openPayment(finalizing,null);
      $('paymentRideSummary').textContent='Destination reached · final fare is being calculated';
      $('paymentMethodWrap').hidden=true;
      $('paymentWalletDetails').hidden=true;
      $('copyWalletNumber').hidden=true;
      $('paymentReferenceWrap').hidden=true;
      $('paymentReference').required=false;
      $('paymentSubmit').hidden=true;
      $('paymentMessage').textContent='Final fare is not available yet. Ask your assigned driver to retry final fare. You can check again shortly.';
      $('paymentMessage').className='message warning';
      return;
    }
    const candidates=rides.filter(ride=>ride.rideId&&(
      ride.status==='completed'
      ||(ride.status==='cancelled'&&Number(ride.cancellationFee||0)>0)
    )).sort((a,b)=>new Date(b.createdAt||0).getTime()-new Date(a.createdAt||0).getTime());
    const unpaid=candidates.find(ride=>{
      const payment=paymentFor(ride);
      const cash=payment?.gateway_payload?.cashCollection||{};
      const customerAlreadyReportedCashPaid=payment?.status==='pending'
        &&payment.method==='cash'&&cash.customerReportedPaid===true;
      return payment?.status!=='paid'&&!customerAlreadyReportedCashPaid;
    });
    if(unpaid){
      const payment=paymentFor(unpaid);
      openPayment(unpaid,payment);
      return;
    }
    const currentPayment=payments.find(payment=>payment.id===pendingPaymentId)||paymentFor(paymentRide);
    const awaitingDriverConfirmation=candidates.some(ride=>{
      const payment=paymentFor(ride);
      return payment?.status==='pending'&&payment.method==='cash'
        &&payment.gateway_payload?.cashCollection?.customerReportedPaid===true;
    });
    if($('paymentDialog').open&&(currentPayment?.status==='paid'||(awaitingDriverConfirmation&&currentPayment?.method==='cash'&&currentPayment?.gateway_payload?.cashCollection?.customerReportedPaid===true))){
      $('paymentDialog').close();
      if(currentPayment?.status==='paid')driveToast('Payment verified. Thank you!');
      paymentRide=null;pendingPaymentId=null;pendingPaymentMethod=null;
    }
  }

  async function load(){
    if(!paymentMethodsLoaded){
      try{paymentMethods=await driveRequest('/payments/methods');}catch{}
      paymentMethodsLoaded=true;
    }
    try{
      const user=await driveRequest('/users/me');
      if(user.role==='admin'){location.href=driveRoleHome(user.role);return;}
      $('welcomeText').textContent='Welcome, '+(user.full_name||user.name||'there')+'. Your journeys, all in one place.';
    }catch(error){$('welcomeText').textContent=error.message;}

    let rides=[],notifications={items:[],unreadCount:0};
    try{rides=await driveRequest('/rides/my-bookings');}catch(error){$('activeRides').innerHTML='<div class="empty-state">'+driveEscape(error.message)+'</div>';}
    currentRides=Array.isArray(rides)?rides:[];
    try{notifications=await driveRequest('/notifications');}catch{}
    try{const result=await driveRequest('/payments/me');if(Array.isArray(result)){payments=result;for(const payment of payments){if(knownPaymentStatuses.has(payment.id)&&knownPaymentStatuses.get(payment.id)!=='paid'&&payment.status==='paid')driveToast(payment.gateway_name==='demo'?'Demo Payment Successful — no real money transferred.':'Payment Successful — '+driveMoney(payment.amount));knownPaymentStatuses.set(payment.id,payment.status);}}}catch{/* Preserve the last known payment state during transient errors. */}
    syncMandatoryPayment(rides);
    let sharedRides=[],myReviews=[],supportCases=[];
    try{sharedRides=await driveRequest('/rides/shared');if(!Array.isArray(sharedRides))sharedRides=[];}catch{}
    try{myReviews=await driveRequest('/reviews/me');if(!Array.isArray(myReviews))myReviews=[];}catch{}
    try{supportCases=await driveRequest('/support/cases');if(!Array.isArray(supportCases))supportCases=[];}catch{}

    for(const ride of rides){
      const id=ride.requestId||ride.id||ride.rideId,previous=knownRideStatuses.get(id);
      if(!firstRideLoad&&previous&&previous!==ride.status){
        if(ride.status==='matched')window.driveNotifyRide?.(id,'driver_assigned','passenger');
        else if(ride.status==='driver_arriving')window.driveNotifyRide?.(id,'driver_arrived','passenger');
        else if(ride.status==='in_progress')window.driveNotifyRide?.(id,'trip_started','passenger');
        else if(ride.status==='completed')window.driveArrivalNotice?.(id);
      }
      knownRideStatuses.set(id,ride.status);
    }
    const notificationRows=Array.isArray(notifications)?notifications:(notifications.items||[]);
    for(const note of notificationRows){
      if(note.type==='ride_completed'&&!note.read_at&&note.entity_id)window.driveArrivalNotice?.(note.entity_id);
    }
    firstRideLoad=false;
    const active=rides.filter(r=>activeStates.includes(r.status));
    const history=rides.filter(r=>!activeStates.includes(r.status));
    $('tripCount').textContent=rides.length;$('activeCount').textContent=active.length;
    $('unreadCount').textContent=notifications.unreadCount??0;$('paymentCount').textContent=payments.length;

    $('activeRides').innerHTML=active.length?active.map(ride=>{
      const canCancel=ride.requestId&&ride.requestStatus==='requested';
      const cancel=canCancel?miniButton('Cancel','data-cancel',ride.requestId):'';
      const rideId=ride.rideId||ride.id;
      const canChat=rideId&&trackableStates.includes(ride.status);
      const chat=canChat?miniButton('Chat','data-chat-ride',rideId):'';
      const requestCancel=canChat?miniButton('Request cancellation','data-cancel-journey',rideId):'';
      const emergency=canChat?miniButton('Emergency cancel','data-emergency-cancel',rideId):'';
      const stopSummary=Array.isArray(ride.routeStops)&&ride.routeStops.length
        ?' · Stops: '+ride.routeStops.map(stop=>stop.name||'Stop').join(' → '):'';
      return item((ride.pickupAddress||'Pickup')+' → '+(ride.destinationAddress||'Destination'),driveDate(ride.createdAt)+' · '+driveMoney(ride.passengerFare??ride.estimatedFare)+stopSummary,ride.status,cancel+chat+requestCancel+emergency+ridePaymentAction(ride));
    }).join(''):'<div class="empty-state">No active trips. Your next journey starts here.</div>';
    $('activeRides').querySelectorAll('[data-cancel-journey]').forEach(button=>button.addEventListener('click',async()=>{
      const ride=rides.find(item=>item.rideId===button.dataset.cancelJourney);
      const feePercent=Number(ride?.cancellationFeePercent??20);
      const feeAmount=Number(ride?.estimatedFare||0)*feePercent/100;
      if(!confirm('If the assigned driver approves this cancellation, a fee of '+feePercent+'% of the full estimated trip fare (about '+driveMoney(feeAmount)+') will be due. Emergency and driver-initiated cancellations are not charged. Continue?'))return;
      const reason=prompt('Why do you need to cancel this journey? Please provide at least 8 characters.');
      if(!reason)return;
      button.disabled=true;
      try{
        const result=await driveRequest('/rides/'+encodeURIComponent(button.dataset.cancelJourney)+'/cancellation-request',{method:'POST',body:JSON.stringify({reason})});
        driveToast(result.message||'Cancellation request sent to your driver.');await load();
      }catch(error){driveToast(error.message);button.disabled=false;}
    }));
    $('activeRides').querySelectorAll('[data-emergency-cancel]').forEach(button=>button.addEventListener('click',async()=>{
      if(!confirm('Emergency cancellation will immediately end the ride and notify the driver and DRIVE administrators. Continue?'))return;
      const reason=prompt('Tell us why you feel unsafe. This reason will be recorded for the safety team. No cancellation fee is charged in the current academic build.','I feel unsafe and need to end this trip immediately.');
      if(!reason)return;
      button.disabled=true;
      const send=async location=>{
        try{
          const rideId=button.dataset.emergencyCancel;
          const result=await driveRequest('/rides/'+encodeURIComponent(rideId)+'/cancellation-request',{method:'POST',body:JSON.stringify({reason,emergency:true,location})});
          try{
            const sos=await driveRequest('/safety/sos',{method:'POST',body:JSON.stringify({message:'Emergency cancellation for ride '+rideId+': '+reason,rideId,location})});
            const contacts=Array.isArray(sos.emergencyContacts)?sos.emergencyContacts:[];
            const links=contacts.map(contact=>{
              const phone=String(contact.phone||'').replace(/[^+0-9]/g,'');
              const sms='sms:'+phone+'?body='+encodeURIComponent('I need help. My DRIVE emergency cancellation was triggered.');
              return '<div class="row-actions"><a href="tel:'+phone+'">Call '+driveEscape(contact.name)+'</a><a href="'+sms+'">Text '+driveEscape(contact.name)+'</a></div>';
            }).join('');
            $('sosMessage').innerHTML=driveEscape(sos.message||'SOS recorded.')+links;
            $('sosMessage').className='message success';
            if(sos.alert?.id){const chat=$('sosChatButton');chat.dataset.safetyChatAlert=sos.alert.id;chat.dataset.safetyChatMode='customer';chat.hidden=false;chat.textContent='Chat with DRIVE admin';}
          }catch(sosError){
            $('sosMessage').textContent='Emergency cancellation was recorded, but emergency contact details could not be loaded: '+sosError.message;
            $('sosMessage').className='message warning';
          }
          driveToast(result.message||'Emergency cancellation recorded.');await load();
        }catch(error){driveToast(error.message);button.disabled=false;}
      };
      if(navigator.geolocation)navigator.geolocation.getCurrentPosition(p=>send({lat:p.coords.latitude,lng:p.coords.longitude}),()=>send(undefined),{timeout:7000});
      else send(undefined);
    }));
    $('rideHistory').innerHTML=history.length?history.slice(0,8).map(ride=>{
      const finalFare=ride.actualFare??ride.ride?.actual_fare;
      const amount=ride.status==='cancelled'&&Number(ride.cancellationFee||0)>0
        ?driveMoney(ride.cancellationFee)+' cancellation fee'
        :finalFare!==null&&finalFare!==undefined?driveMoney(finalFare)+' final':driveMoney(ride.estimatedFare)+' estimated';
      const stopSummary=Array.isArray(ride.routeStops)&&ride.routeStops.length
        ?' · Stops: '+ride.routeStops.map(stop=>stop.name||'Stop').join(' → '):'';
      return item((ride.pickupAddress||'Pickup')+' → '+(ride.destinationAddress||'Destination'),driveDate(ride.createdAt)+' · '+amount+stopSummary,ride.status,ridePaymentAction(ride));
    }).join(''):'<div class="empty-state">Completed and cancelled trips will appear here.</div>';

    const reviewedRideIds=new Set(myReviews.map(review=>review.ride_id));
    const reviewable=history.filter(ride=>ride.status==='completed'&&ride.rideId&&!reviewedRideIds.has(ride.rideId));
    $('reviewQueue').innerHTML=reviewable.length?reviewable.map(ride=>'<div class="list-item"><div class="list-item-main"><strong>'+driveEscape((ride.pickupAddress||'Pickup')+' → '+(ride.destinationAddress||'Destination'))+'</strong><small>'+driveDate(ride.createdAt)+'</small></div><button class="button-mini dark" data-review="'+driveEscape(ride.rideId)+'">Rate driver</button></div>').join(''):'<div class="empty-state">No completed rides waiting for feedback.</div>';
    $('reviewQueue').querySelectorAll('[data-review]').forEach(button=>button.addEventListener('click',()=>{
      $('reviewRideId').value=button.dataset.review;$('reviewComment').value='';$('reviewMessage').textContent='';setReviewRating(0);$('reviewDialog').showModal();
    }));
    if(pendingReviewAfterArrival){
      pendingReviewAfterArrival=false;
      $('reviewQueue').querySelector('[data-review]')?.click();
    }

    $('sharedRides').innerHTML=sharedRides.length?sharedRides.map(ride=>'<div class="list-item"><div class="list-item-main"><strong>'+driveEscape(ride.pickup_label)+' → '+driveEscape(ride.destination_label)+'</strong><small>'+driveEscape(ride.vehicle_type)+' · '+driveMoney(ride.estimated_fare)+' total · '+Number(ride.seats_available)+' seats left · '+Number(ride.distance_km||0).toFixed(1)+' km</small></div><button class="button-mini dark" data-join-shared="'+driveEscape(ride.ride_id)+'">Join</button></div>').join(''):'<div class="empty-state">No shared rides are accepting passengers right now.</div>';
    $('sharedRides').querySelectorAll('[data-join-shared]').forEach(button=>button.addEventListener('click',async()=>{
      if(!confirm('Join this shared ride? Your individual fare share will be recalculated when you join.'))return;
      button.disabled=true;
      try{const result=await driveRequest('/rides/'+encodeURIComponent(button.dataset.joinShared)+'/share',{method:'POST'});driveToast(result.message||'You joined the shared ride.');await load();}
      catch(error){driveToast(error.message);button.disabled=false;}
    }));

    $('supportRide').innerHTML='<option value="">No linked ride</option>'+rides.filter(ride=>ride.rideId).map(ride=>'<option value="'+driveEscape(ride.rideId)+'">'+driveEscape((ride.pickupAddress||'Pickup')+' → '+(ride.destinationAddress||'Destination')+' · '+statusLabel(ride.status))+'</option>').join('');
    $('supportCases').innerHTML=supportCases.length?supportCases.slice(0,8).map(c=>item(c.subject,driveDate(c.created_at)+' · '+c.category,c.status)).join(''):'<div class="empty-state">No support cases submitted yet.</div>';

    $('activeRides').querySelectorAll('[data-cancel]').forEach(button=>button.addEventListener('click',async()=>{
      button.disabled=true;
      if(!confirm('Cancel this unaccepted request? No cancellation fee applies while a driver has not accepted it.')){button.disabled=false;return;}
      try{await driveRequest('/rides/requests/'+encodeURIComponent(button.dataset.cancel)+'/cancel',{method:'POST'});driveToast('Ride request cancelled. No cancellation fee was charged.');await load();}
      catch(error){driveToast(error.message);button.disabled=false;}
    }));
    document.querySelectorAll('[data-pay]').forEach(button=>button.addEventListener('click',()=>{
      const ride=rides.find(r=>r.rideId===button.dataset.pay);if(ride)openPayment(ride);
    }));
    ['activeRides','rideHistory'].forEach(containerId=>{
      $(containerId).querySelectorAll('[data-reference]').forEach(button=>button.addEventListener('click',()=>{
        const payment=payments.find(p=>p.id===button.dataset.reference);
        const ride=rides.find(r=>r.rideId===payment?.ride_id);
        openPayment(ride,payment);
      }));
    });

    $('recentActivity').innerHTML=notifications.items?.length?notifications.items.slice(0,5).map(note=>item(note.title,note.body,note.read_at?'':'new')).join(''):'<div class="empty-state">No new updates.</div>';
    $('paymentHistory').innerHTML=payments.length?payments.slice(0,8).map(payment=>{
      const refAction=['bkash','nagad'].includes(String(payment.method).toLowerCase())&&payment.status==='pending'&&!payment.provider_reference
        ?miniButton('Add transaction ID','data-reference',payment.id):'';
      const cash=payment.gateway_payload?.cashCollection||{};
      const cashMeta=payment.method==='cash'&&cash.driverResponse==='not_received'
        ?' · Driver reports cash not received; Admin notified'
        :payment.method==='cash'&&cash.customerReportedPaid===true
          ?' · Cash reported paid; awaiting Driver confirmation'
          :payment.method==='cash'&&payment.status==='pending'?' · Pay the assigned Driver directly':'';
      const meta=driveDate(payment.created_at)+(payment.provider_reference?' · ID: '+payment.provider_reference:'')+
        cashMeta+(payment.gateway_status==='risk_hold'?' · Gateway risk review':'');
      const status=payment.gateway_status==='risk_hold'?'risk_hold'
        :payment.status==='pending'&&payment.method==='cash'&&cash.driverResponse==='not_received'?'admin_review'
        :payment.method==='cash'&&cash.customerReportedPaid===true&&payment.status==='pending'?'awaiting_driver'
        :payment.status;
      const receiptAction=payment.status==='paid'?miniButton('View receipt','data-payment-result',payment.id):miniButton('View status','data-payment-result',payment.id);
      const amountText=payment.currency==='BDT'?driveMoney(payment.amount):Number(payment.amount).toFixed(2)+' '+payment.currency;
      return item(amountText+' · '+payment.method+(payment.gateway_name==='demo'?' · DEMO (no real money)':''),meta,status,refAction+receiptAction);
    }).join(''):'<div class="empty-state">No payments yet. Eligible trips can be paid from the trip list.</div>';
    $('paymentHistory').querySelectorAll('[data-reference]').forEach(button=>button.addEventListener('click',()=>{
      const payment=payments.find(p=>p.id===button.dataset.reference);const ride=rides.find(r=>r.rideId===payment?.ride_id);openPayment(ride,payment);
    }));
    $('paymentHistory').querySelectorAll('[data-payment-result]').forEach(button=>button.addEventListener('click',()=>{
      location.href='payment-result.html?payment='+encodeURIComponent(button.dataset.paymentResult);
    }));

    try{
      const settings=await driveRequest('/safety/settings');
      let trustedContacts=Array.isArray(settings.trustedContacts)?settings.trustedContacts.slice():[];
      let emergencyContacts=Array.isArray(settings.emergencyContacts)?settings.emergencyContacts.slice():[];
      const renderContactList=()=>{
        const all=[...trustedContacts.map((x,i)=>({...x,kind:'trusted',index:i})),...emergencyContacts.map((x,i)=>({...x,kind:'emergency',index:i}))];
        $('safetyContactList').innerHTML=all.length?all.map(contact=>
          '<div class="list-item"><div class="list-item-main"><strong>'+driveEscape(contact.name)+'</strong><small>'+driveEscape(contact.phone)+' · '+driveEscape(contact.relation||'Contact')+' · '+(contact.kind==='trusted'?'Trip sharing':'Emergency')+'</small></div><button class="button-mini danger" data-remove-contact="'+contact.kind+':'+contact.index+'">Remove</button></div>'
        ).join(''):'<div class="empty-state">No trusted or emergency contacts saved yet.</div>';
        $('safetyContactList').querySelectorAll('[data-remove-contact]').forEach(button=>button.addEventListener('click',()=>{
          const [kind,index]=button.dataset.removeContact.split(':');
          if(kind==='trusted')trustedContacts.splice(Number(index),1);else emergencyContacts.splice(Number(index),1);
          renderContactList();
        }));
      };
      $('safetyPreferences').innerHTML=
        '<label class="check-row"><input type="checkbox" id="womenSafetyToggle" '+(settings.womenSafetyEnabled?'checked':'')+'> Women Safety Mode</label>'+
        '<label class="check-row"><input type="checkbox" id="verifiedDriverToggle" '+(settings.preferVerifiedDrivers!==false?'checked':'')+'> Prefer verified drivers</label>'+
        '<hr class="muted-line"><div id="safetyMonitor" class="stack"><p class="muted small">Checking active trip location sharing…</p></div><strong>Trusted & emergency contacts</strong>'+
        '<p class="muted small">Trusted contacts can receive your private trip link. Emergency contacts are shown after an SOS alert; you must choose to call or text them.</p>'+
        '<div id="safetyContactList" class="list"></div>'+
        '<div class="form-grid">'+
          '<div class="form-field"><label for="contactName">Contact name</label><input id="contactName" maxlength="80" placeholder="Full name"></div>'+
          '<div class="form-field"><label for="contactPhone">Phone number</label><input id="contactPhone" type="tel" maxlength="20" pattern="\\+?[0-9][0-9\\s-]{6,18}" placeholder="+8801XXXXXXXXX"></div>'+
          '<div class="form-field"><label for="contactRelation">Relationship</label><input id="contactRelation" maxlength="40" placeholder="Family, friend…"></div>'+
          '<div class="form-field"><label for="contactKind">Contact type</label><select id="contactKind"><option value="trusted">Trusted trip contact</option><option value="emergency">Emergency contact</option></select></div>'+
        '</div>'+
        '<div class="row-actions"><button class="button button-outline button-small" id="addSafetyContact" type="button">Add contact</button><button class="button button-dark button-small" id="saveSafety" type="button">Save preferences & contacts</button></div>';
      renderContactList();
      $('womenSafetyToggle').addEventListener('change',async()=>{
        const toggle=$('womenSafetyToggle');
        if(!toggle.checked)return;
        toggle.disabled=true;
        try{
          if(typeof window.driveOpenWomenSafetySetup!=='function')throw new Error('Women Safety setup popup is unavailable. Refresh the page and try again.');
          const saved=await window.driveOpenWomenSafetySetup({settings:{
            ...settings,
            preferVerifiedDrivers:$('verifiedDriverToggle').checked,
            trustedContacts,
            emergencyContacts
          }});
          if(!saved){toggle.checked=false;return;}
          trustedContacts=saved.trustedContacts||trustedContacts;
          emergencyContacts=saved.emergencyContacts||[];
          renderContactList();
          toggle.checked=true;
          $('safetyMessage').textContent='Women Safety enabled. Live trip monitoring starts when your next ride begins.';
          $('safetyMessage').className='message success';
        }catch(error){
          toggle.checked=false;
          $('safetyMessage').textContent=error.message;
          $('safetyMessage').className='message error';
        }finally{toggle.disabled=false;}
      });
      $('addSafetyContact').addEventListener('click',()=>{
        const name=$('contactName').value.trim(),phone=$('contactPhone').value.trim(),relation=$('contactRelation').value.trim();
        if(!name||!phone||!/^\+?[0-9][0-9\s-]{6,18}$/.test(phone)){
          $('safetyMessage').textContent='Enter a contact name and a valid phone number.';$('safetyMessage').className='message error';return;
        }
        const contact={name,phone,relation};
        const contactKind=$('contactKind').value;
        const targetContacts=contactKind==='trusted'?trustedContacts:emergencyContacts;
        const maxContacts=contactKind==='trusted'?10:5;
        if(targetContacts.length>=maxContacts){$('safetyMessage').textContent=contactKind==='trusted'?'You can save up to 10 trusted trip contacts.':'You can save up to 5 emergency contacts.';$('safetyMessage').className='message error';return;}
        targetContacts.push(contact);
        $('contactName').value='';$('contactPhone').value='';$('contactRelation').value='';
        $('safetyMessage').textContent='Contact added to the form. Save preferences & contacts to keep it.';$('safetyMessage').className='message';
        renderContactList();
      });
      $('saveSafety').addEventListener('click',async()=>{
        const canSaveEmergencyContacts=emergencyContacts.length<=5;
        if(!canSaveEmergencyContacts&&$('womenSafetyToggle').checked){$('safetyMessage').textContent='Please keep no more than 5 emergency contacts before enabling Women Safety or saving this contact list.';$('safetyMessage').className='message error';return;}
        $('saveSafety').disabled=true;
        try{
          const payload={
            womenSafetyEnabled:$('womenSafetyToggle').checked,
            preferVerifiedDrivers:$('verifiedDriverToggle').checked,
            trustedContacts
          };
          if(canSaveEmergencyContacts)payload.emergencyContacts=emergencyContacts;
          const saved=await driveRequest('/safety/settings',{method:'PUT',body:JSON.stringify(payload)});
          trustedContacts=saved.trustedContacts||[];emergencyContacts=saved.emergencyContacts||[];
          renderContactList();
          $('safetyMessage').textContent='Safety preferences and contacts saved.';$('safetyMessage').className='message success';
        }catch(error){$('safetyMessage').textContent=error.message;$('safetyMessage').className='message error';}
        finally{$('saveSafety').disabled=false;}
      });
    }catch{$('safetyPreferences').innerHTML='<div class="empty-state">Safety preferences are unavailable.</div>';}

    setupTracking(active);
    setupSafetyTracking(rides).catch(error=>{const node=$('safetyMonitor');if(node)node.textContent='Safety monitoring is unavailable: '+error.message;});
    try{const warning=sessionStorage.getItem('drive_safety_warning');if(warning){$('safetyMessage').textContent='Women Safety setup needs attention: '+warning;$('safetyMessage').className='message error';sessionStorage.removeItem('drive_safety_warning');}}catch{}
    setupShareLink();
  }


  async function setupSafetyTracking(rides){
    try{
      safetySessions=await driveRequest('/safety/trips/active');
      const remaining=[];
      for(const session of safetySessions){
        const related=rides.find(ride=>(session.rideId&&ride.rideId===session.rideId)||(session.rideRequestId&&ride.requestId===session.rideRequestId));
        if(related&&['completed','cancelled','rejected'].includes(related.status)){
          await driveRequest('/safety/trips/'+encodeURIComponent(session.id)+'/complete',{method:'POST'}).catch(()=>{});
        }else remaining.push(session);
      }
      safetySessions=remaining;
      const node=$('safetyMonitor');
      if(!node)return;
      node.innerHTML=safetySessions.length?safetySessions.map(session=>
        '<div class="list-item"><div class="list-item-main"><strong>Live trip location sharing · '+driveEscape(session.destination)+'</strong><small>Started '+driveEscape(driveDate(session.startedAt))+' · Expected '+driveEscape(driveDate(session.expectedArrivalAt))+'</small></div><span class="pill '+(session.status==='ACTIVE'?'success':'warning')+'">'+driveEscape(session.status)+'</span></div>'+
        (session.warnings?.length?'<div class="message warning">'+session.warnings.map(w=>driveEscape(w.message||w.type)).join(' · ')+'</div>':'')
      ).join(''):'<div class="empty-state">No active trip location share.</div>';
      if(safetySessions.length||trackingActiveRide)startSafetyLocationWatch();
      else stopSafetyLocationWatch();
    }catch(error){throw error;}
  }

  async function pushSafetyLocation(){
    if(safetyLocationSending||!safetySessions.length||!lastSafetyPosition)return;
    safetyLocationSending=true;
    try{
      const results=await Promise.all(safetySessions.map(session=>
        driveRequest('/safety/trips/'+encodeURIComponent(session.id)+'/location',{method:'POST',body:JSON.stringify(lastSafetyPosition)}).catch(error=>({error:error.message,id:session.id}))
      ));
      const warning=results.find(result=>result?.latestWarnings?.length);
      if(warning)$('safetyMessage').textContent=warning.latestWarnings.map(x=>x.message).join(' · ');
    }finally{safetyLocationSending=false;}
  }

  function startSafetyLocationWatch(){
    if(safetyWatchId!==null)return;
    if(!navigator.geolocation){
      const note='This browser cannot access GPS. The map will continue to show the pickup point and demo vehicle animation.';
      if($('trackingStatus')&&trackingActiveRide)$('trackingStatus').textContent=note;
      if($('safetyMonitor')&&safetySessions.length)$('safetyMonitor').innerHTML+='<p class="message warning">'+driveEscape(note)+'</p>';
      return;
    }
    safetyWatchId=navigator.geolocation.watchPosition(position=>{
      const firstCustomerFix=!lastCustomerPosition;
      lastSafetyPosition={lat:position.coords.latitude,lng:position.coords.longitude};
      lastCustomerPosition=lastSafetyPosition;
      if(tripMap&&window.DriveTripMap){
        if(!customerMarker)customerMarker=DriveTripMap.createMarker(tripMap,lastCustomerPosition,'person','You are here');
        else DriveTripMap.moveTo(customerMarker,lastCustomerPosition,650);
      }
      pushSafetyLocation();
      if(firstCustomerFix&&trackingActiveRide){
        trackingMapFitted=false;
        const activeRide=currentRides.find(ride=>ride.rideId===trackedRideId);
        if(activeRide)refreshTracking(activeRide);
      }
    },error=>{
      if(safetyWatchId!==null)navigator.geolocation.clearWatch(safetyWatchId);
      safetyWatchId=null;
      if(safetyHeartbeatTimer){clearInterval(safetyHeartbeatTimer);safetyHeartbeatTimer=null;}
      if($('trackingStatus')&&trackingActiveRide)$('trackingStatus').textContent='Your current location is unavailable: '+(error.message||'Location permission was denied.')+' The pickup marker remains visible.';
      if($('safetyMonitor')&&safetySessions.length)$('safetyMonitor').innerHTML+='<p class="message warning">GPS monitoring paused: '+driveEscape(error.message||'Location permission is unavailable.')+'</p>';
    },{enableHighAccuracy:true,maximumAge:10000,timeout:15000});
    safetyHeartbeatTimer=setInterval(()=>{if(!document.hidden)pushSafetyLocation();},15000);
  }

  function stopSafetyLocationWatch(){
    if(safetyWatchId!==null&&navigator.geolocation)navigator.geolocation.clearWatch(safetyWatchId);
    if(safetyHeartbeatTimer){clearInterval(safetyHeartbeatTimer);safetyHeartbeatTimer=null;}
    safetyWatchId=null;lastSafetyPosition=null;lastCustomerPosition=null;
    if(customerMarker&&tripMap){tripMap.removeLayer(customerMarker);customerMarker=null;}
  }

  function setupShareLink(overrideUrl=null){
    let url=overrideUrl;try{url=url||sessionStorage.getItem('drive_pending_share_url');}catch{}
    if(!url)return;
    $('shareTripBanner').hidden=false;$('openShareLink').href=url;
    $('copyShareLink').onclick=async()=>{
      try{await navigator.clipboard.writeText(url);$('shareLinkMessage').textContent='Private trip link copied. Share it only with people you trust. It expires automatically.';$('shareLinkMessage').className='message success';}
      catch{$('shareLinkMessage').textContent='Copy is unavailable. Open the link and copy the address from your browser.';$('shareLinkMessage').className='message error';}
    };
  }

  $('shareActiveTrip')?.addEventListener('click',async()=>{
    const ride=currentRides.find(item=>item.rideId===trackedRideId);
    if(!ride){driveToast('No active ride is available to share.');return;}
    const button=$('shareActiveTrip');button.disabled=true;
    try{
      const result=await driveRequest('/safety/rides/'+encodeURIComponent(ride.rideId)+'/share',{method:'POST',body:JSON.stringify({})});
      const url=new URL('shared-trip.html?token='+encodeURIComponent(result.shareToken),window.location.href).toString();
      try{sessionStorage.setItem('drive_pending_share_url',url);}catch{}
      setupShareLink(url);
      await setupSafetyTracking(currentRides);
      window.driveNotifyRide?.(ride.rideId,'trip_shared','passenger');
      $('shareLinkMessage').textContent='Your private link is ready. Copy it and send it to a trusted contact. Link expires '+driveDate(result.expiresAt)+'.';
      $('shareLinkMessage').className='message success';
    }catch(error){driveToast(error.message);}
    finally{button.disabled=false;}
  });

  $('reviewForm')?.addEventListener('submit',async event=>{
    event.preventDefault();if(!$('reviewForm').reportValidity())return;if(Number($('reviewRating').value)<1){$('reviewMessage').textContent='Please choose a star rating before submitting.';$('reviewMessage').className='message error';return;}
    const button=$('reviewSubmit');button.disabled=true;
    try{
      await driveRequest('/reviews',{method:'POST',body:JSON.stringify({
        rideId:$('reviewRideId').value,rating:Number($('reviewRating').value),comment:$('reviewComment').value.trim()||undefined
      })});
      $('reviewMessage').textContent='Thank you. Your feedback has been saved.';$('reviewMessage').className='message success';
      $('reviewDialog').close();await load();
    }catch(error){$('reviewMessage').textContent=error.message;$('reviewMessage').className='message error';}
    finally{button.disabled=false;}
  });
  $('closeReview')?.addEventListener('click',()=>$('reviewDialog').close());
  $('supportForm')?.addEventListener('submit',async event=>{
    event.preventDefault();if(!$('supportForm').reportValidity())return;
    const button=$('supportSubmit');button.disabled=true;
    try{
      const rideId=$('supportRide').value;
      const result=await driveRequest('/support/cases',{method:'POST',body:JSON.stringify({
        category:$('supportCategory').value,subject:$('supportSubject').value.trim(),
        description:$('supportDescription').value.trim(),rideId:rideId||undefined
      })});
      $('supportMessage').textContent=result.message||'Support case submitted.';$('supportMessage').className='message success';
      $('supportForm').reset();await load();
    }catch(error){$('supportMessage').textContent=error.message;$('supportMessage').className='message error';}
    finally{button.disabled=false;}
  });

  $('sosButton')?.addEventListener('click',async()=>{
    if(!confirm('Send an SOS alert to the DRIVE administrator with your current location?'))return;
    const button=$('sosButton');button.disabled=true;$('sosMessage').textContent='Sending alert…';
    const send=async location=>{
      try{
        const result=await driveRequest('/safety/sos',{method:'POST',body:JSON.stringify({message:'Emergency assistance requested from passenger dashboard.',location})});
        const contacts=Array.isArray(result.emergencyContacts)?result.emergencyContacts:[];
        const links=contacts.map(contact=>{
          const phone=String(contact.phone||'').replace(/[^+0-9]/g,'');
          const sms='sms:'+phone+'?body='+encodeURIComponent('I need help. My DRIVE SOS alert has been triggered.');
          return '<div class="row-actions"><a href="tel:'+phone+'">Call '+driveEscape(contact.name)+'</a><a href="'+sms+'">Text '+driveEscape(contact.name)+'</a></div>';
        }).join('');
        $('sosMessage').innerHTML=driveEscape(result.message||'SOS alert recorded in the DRIVE admin console.')+links;
        $('sosMessage').className='message success';
        if(result.alert?.id){const chat=$('sosChatButton');chat.dataset.safetyChatAlert=result.alert.id;chat.dataset.safetyChatMode='customer';chat.hidden=false;chat.textContent='Chat with DRIVE admin';}
      }catch(error){$('sosMessage').textContent=error.message;$('sosMessage').className='message error';}
      finally{button.disabled=false;}
    };
    if(navigator.geolocation)navigator.geolocation.getCurrentPosition(p=>send({lat:p.coords.latitude,lng:p.coords.longitude}),()=>send(undefined),{timeout:7000});
    else send(undefined);
  });
  $('logoutButton')?.addEventListener('click',()=>{stopSafetyLocationWatch();driveClearSession();location.href='index.html';});
  window.addEventListener('pagehide',stopSafetyLocationWatch);
  async function loadSosChatShortcut(){
    const button=$('sosChatButton');if(!button)return;
    try{
      const alerts=await driveRequest('/safety/alerts');
      const latest=(alerts||[]).find(alert=>['sos','ride_emergency_cancel'].includes(alert.alertType));
      if(!latest)return;
      button.dataset.safetyChatAlert=latest.id;button.dataset.safetyChatMode='customer';
      button.textContent=['resolved','false_alarm'].includes(latest.status)?'View SOS conversation':'Chat with DRIVE admin';
      button.hidden=false;
    }catch{}
  }

  load();
  loadSosChatShortcut();
  let ridePollBusy=false;
  setInterval(async()=>{if(document.hidden||ridePollBusy)return;ridePollBusy=true;try{await load();}finally{ridePollBusy=false;}},12000);
})();