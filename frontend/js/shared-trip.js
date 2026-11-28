(() => {
  const token=new URLSearchParams(location.search).get('token');
  const info=document.getElementById('sharedTripInfo');
  let map=null,driverMarker=null,passengerMarker=null,pickupMarker=null,destinationMarker=null,pathLine=null,rideRouteLine=null,timer=null,failed=false,fitted=false,lastRideStatus=null;
  if(!token){info.textContent='This shared-trip link is missing its access token.';return;}
  function initMap(){
    if(map||!window.L)return;
    map=L.map('sharedTripMap',{zoomControl:true}).setView([23.8103,90.4125],12);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap contributors'}).addTo(map);
  }
  function updateMarker(existing,point,kind,label,vehicleType){
    if(!window.DriveTripMap||!map||!DriveTripMap.validPoint(point))return existing;
    if(!existing)return DriveTripMap.createMarker(map,point,kind,label,vehicleType);
    DriveTripMap.setIcon(existing,kind,label,vehicleType);
    DriveTripMap.moveTo(existing,point,900);
    return existing;
  }
  async function refresh(){
    if(failed)return;
    try{
      const data=await driveRequest('/safety/shared/'+encodeURIComponent(token));
      const locations=Array.isArray(data.recentLocations)?data.recentLocations:[];
      const current=data.currentLocation||locations[locations.length-1]||null;
      const vehicleType=data.vehicleType||'car';
      const rideStatus=data.rideStatus||data.status||'ACTIVE';
      if(lastRideStatus&&data.rideStatus&&lastRideStatus!==data.rideStatus){
        if(data.rideStatus==='matched')window.driveNotifyRide?.(token,'driver_assigned','passenger');
        else if(data.rideStatus==='driver_arriving')window.driveNotifyRide?.(token,'driver_arrived','passenger');
        else if(data.rideStatus==='in_progress')window.driveNotifyRide?.(token,'trip_started','passenger');
        else if(data.rideStatus==='completed')window.driveArrivalNotice?.('shared-'+token);
      }
      lastRideStatus=data.rideStatus||lastRideStatus;
      const vehicleLabel=({car:'Car',bike:'Bike',cng:'CNG'})[String(vehicleType).toLowerCase()]||'Driver vehicle';
      info.innerHTML=
        '<div class="list-item"><div class="list-item-main"><strong>'+driveEscape(data.destination||'Shared journey')+'</strong><small>Last update: '+driveEscape(driveDate(data.lastUpdatedAt))+'</small></div><span class="pill">'+driveEscape(rideStatus)+'</span></div>'+
        (data.vehicleType?'<div class="list-item"><div class="list-item-main"><strong>'+driveEscape(vehicleLabel)+' approaching / on trip</strong><small>Vehicle marker is GPS-based when fresh; otherwise it uses a demo animation.</small></div></div>':'')+
        '<div class="list-item"><div class="list-item-main"><strong>Expected arrival</strong><small>'+driveEscape(driveDate(data.expectedArrivalAt))+'</small></div></div>'+
        (data.privacyNote?'<p class="muted small">'+driveEscape(data.privacyNote)+'</p>':'')+
        (data.warnings?.length?'<div class="message warning">'+data.warnings.map(w=>driveEscape(w.message||w.type)).join(' · ')+'</div>':'');
      if(window.L&&window.DriveTripMap){
        initMap();
        const valid=locations.filter(DriveTripMap.validPoint);
        if(pathLine){map.removeLayer(pathLine);pathLine=null;}
        if(valid.length>1)pathLine=L.polyline(valid.map(p=>[Number(p.lat),Number(p.lng)]),{color:'#111',weight:4,opacity:.75}).addTo(map);
        if(current)passengerMarker=updateMarker(passengerMarker,current,'person','Passenger location');
        if(data.pickup)pickupMarker=updateMarker(pickupMarker,data.pickup,'pickup','Pickup');
        if(data.destinationPoint)destinationMarker=updateMarker(destinationMarker,data.destinationPoint,'destination','Destination');
        const driverTime=data.driverLocation?.updatedAt?new Date(data.driverLocation.updatedAt).getTime():0;
        const driverFresh=Boolean(data.driverLocation&&Number.isFinite(driverTime)&&Date.now()-driverTime<120000);
        if(data.vehicleType&&data.pickup&&data.destinationPoint){
          if(driverFresh)driverMarker=updateMarker(driverMarker,data.driverLocation,'vehicle','Driver',vehicleType);
          else{
            if(!driverMarker)driverMarker=DriveTripMap.createMarker(map,data.pickup,'vehicle','Driver · Demo',vehicleType);
            else DriveTripMap.setIcon(driverMarker,'vehicle','Driver · Demo',vehicleType);
            DriveTripMap.startDemo(driverMarker,data.pickup,data.destinationPoint,data.rideStatus||'driver_arriving','share:'+token+':'+(data.rideStatus||'driver_arriving'));
          }
        }
        if(rideRouteLine){map.removeLayer(rideRouteLine);rideRouteLine=null;}
        if(data.pickup&&data.destinationPoint)rideRouteLine=L.polyline([[data.pickup.lat,data.pickup.lng],[data.destinationPoint.lat,data.destinationPoint.lng]],{color:'#666',weight:3,dashArray:'6 8',opacity:.7}).addTo(map);
        if(!fitted){
          DriveTripMap.fit(map,[current,driverFresh?data.driverLocation:null,data.pickup,data.destinationPoint]);
          fitted=true;
        }
        setTimeout(()=>map.invalidateSize(),100);
      }
    }catch(error){
      failed=true;info.textContent=error.message||'This shared-trip link is invalid, ended or has expired.';
      if(timer){clearInterval(timer);timer=null;}
    }
  }
  refresh();
  timer=setInterval(refresh,12000);
  window.addEventListener('pagehide',()=>{if(timer)clearInterval(timer);});
})();