(() => {
  const vehicleEmoji = type => ({car:'🚗',bike:'🏍️',cng:'🛺'})[String(type||'').toLowerCase()] || '🚘';
  const validPoint = point => point && Number.isFinite(Number(point.lat)) && Number.isFinite(Number(point.lng));
  const escapeHtml = value => String(value||'').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));

  function vehicleIcon(type,label='Driver'){
    return L.divIcon({
      className:'drive-vehicle-marker-host',
      html:'<span class="drive-vehicle-marker" aria-hidden="true">'+vehicleEmoji(type)+'</span><span class="drive-map-label">'+escapeHtml(label)+'</span>',
      iconSize:[64,58],iconAnchor:[32,28]
    });
  }
  function pointIcon(kind,label){
    const destination=kind==='destination';
    const person=kind==='person';
    const symbol=person?'👤':destination?'B':'A';
    return L.divIcon({
      className:'drive-point-marker-host',
      html:'<span class="drive-point-marker '+(destination?'is-destination':person?'is-person':'is-pickup')+'">'+symbol+'</span><span class="drive-map-label">'+escapeHtml(label|| (destination?'Drop-off':person?'You':'Pickup'))+'</span>',
      iconSize:[58,54],iconAnchor:[29,25]
    });
  }
  function createMarker(map,point,kind='pickup',label='',type='car'){
    if(!validPoint(point))return null;
    const icon=kind==='vehicle'?vehicleIcon(type,label||'Driver'):pointIcon(kind,label);
    return L.marker([Number(point.lat),Number(point.lng)],{icon,zIndexOffset:kind==='vehicle'?900:kind==='person'?700:300}).addTo(map);
  }
  function setIcon(marker,kind,label,type){
    if(!marker)return;
    marker.setIcon(kind==='vehicle'?vehicleIcon(type,label):pointIcon(kind,label));
  }
  function stopDemo(marker){
    if(marker?._driveDemo?.raf)cancelAnimationFrame(marker._driveDemo.raf);
    if(marker)marker._driveDemo=null;
  }
  function moveTo(marker,point,duration=900){
    if(!marker||!validPoint(point))return;
    stopDemo(marker);
    if(marker._driveMoveRaf)cancelAnimationFrame(marker._driveMoveRaf);
    const from=marker.getLatLng(),to=L.latLng(Number(point.lat),Number(point.lng));
    const start=performance.now();
    const tick=now=>{
      const raw=Math.min(1,(now-start)/Math.max(180,duration));
      const eased=raw<.5?2*raw*raw:1-Math.pow(-2*raw+2,2)/2;
      marker.setLatLng([from.lat+(to.lat-from.lat)*eased,from.lng+(to.lng-from.lng)*eased]);
      if(raw<1)marker._driveMoveRaf=requestAnimationFrame(tick);
      else marker._driveMoveRaf=null;
    };
    marker._driveMoveRaf=requestAnimationFrame(tick);
  }
  function startDemo(marker,pickup,destination,status,key){
    if(!marker||!validPoint(pickup))return;
    if(marker._driveDemo?.key===key)return;
    stopDemo(marker);
    if(marker._driveMoveRaf)cancelAnimationFrame(marker._driveMoveRaf);
    if(status==='requested'){
      const center={lat:Number(pickup.lat),lng:Number(pickup.lng)};
      const began=performance.now(),state={key,raf:null};
      const tick=now=>{
        const angle=((now-began)/9000)*Math.PI*2;
        marker.setLatLng([center.lat+Math.cos(angle)*0.0035,center.lng+Math.sin(angle)*0.0045]);
        state.raf=requestAnimationFrame(tick);
      };
      marker._driveDemo=state;
      state.raf=requestAnimationFrame(tick);
      return;
    }
    const inProgress=status==='in_progress'&&validPoint(destination);
    const start=inProgress
      ?{lat:Number(pickup.lat),lng:Number(pickup.lng)}
      :{lat:Number(pickup.lat)+0.008,lng:Number(pickup.lng)-0.009};
    const end=inProgress
      ?{lat:Number(destination.lat),lng:Number(destination.lng)}
      :{lat:Number(pickup.lat),lng:Number(pickup.lng)};
    const distance=Math.hypot(end.lat-start.lat,end.lng-start.lng);
    if(distance<0.0001)start.lng-=0.008;
    marker.setLatLng([start.lat,start.lng]);
    const duration=inProgress?90000:30000;
    const began=performance.now();
    const state={key,raf:null};
    const tick=now=>{
      const progress=Math.min(1,(now-began)/duration);
      const eased=progress*progress*(3-2*progress);
      marker.setLatLng([start.lat+(end.lat-start.lat)*eased,start.lng+(end.lng-start.lng)*eased]);
      if(progress<1)state.raf=requestAnimationFrame(tick);
      else state.raf=null;
    };
    marker._driveDemo=state;
    state.raf=requestAnimationFrame(tick);
  }
  function removeMarker(map,marker){if(marker&&map)map.removeLayer(marker);return null;}
  function fit(map,points){
    const valid=(points||[]).filter(validPoint);
    if(!map||!valid.length)return;
    if(valid.length===1)map.setView([Number(valid[0].lat),Number(valid[0].lng)],15);
    else map.fitBounds(L.latLngBounds(valid.map(p=>[Number(p.lat),Number(p.lng)])),{padding:[34,34],maxZoom:15});
  }
  window.DriveTripMap={vehicleEmoji,validPoint,createMarker,setIcon,moveTo,startDemo,stopDemo,removeMarker,fit};
})();