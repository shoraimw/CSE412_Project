import { BadRequestException,ForbiddenException,Injectable,NotFoundException,ServiceUnavailableException, Inject } from '@nestjs/common';
import {createHash,randomBytes,randomUUID} from 'crypto';
import {Buffer} from 'node:buffer';
import {DatabaseService} from '../database/database.service';
import {getDriveRuntimeConfig} from '../config/runtime-config';
import {CreateSafetyTripDto,GeoPointDto,SafetyContactDto,SafetySettingsDto,SosDto} from './safety.dto';
type Contact={id:string;name:string;phone:string;relation:string};
type Role='passenger'|'driver'|'vehicle_owner'|'admin';
type Warning={id:string;type:'ROUTE_DEVIATION'|'UNEXPECTED_DELAY';message:string;createdAt:string};
function segmentDistance(point:GeoPointDto,start:GeoPointDto,end:GeoPointDto){const mean=((point.lat+start.lat+end.lat)/3)*Math.PI/180,sx=111320*Math.cos(mean),sy=110540,px=(point.lng-start.lng)*sx,py=(point.lat-start.lat)*sy,bx=(end.lng-start.lng)*sx,by=(end.lat-start.lat)*sy,l=bx*bx+by*by,t=l===0?0:Math.max(0,Math.min(1,(px*bx+py*by)/l));return Math.sqrt((px-t*bx)**2+(py-t*by)**2);}
@Injectable()
export class SafetyService{
 constructor(@Inject(DatabaseService) private readonly database:DatabaseService){}
 private db(token:string){return this.database.userClient(token);}
 private normalizeSmsPhone(value:string):string|null{
  const cleaned=String(value||'').trim().replace(/[()\s-]/g,'');
  const digits=cleaned.replace(/\D/g,'');
  if(cleaned.startsWith('+'))return digits.length>=8&&digits.length<=15?'+'+digits:null;
  if(digits.startsWith('880')&&digits.length===13)return '+'+digits;
  if(digits.startsWith('0')&&digits.length===11)return '+880'+digits.slice(1);
  return digits.length>=8&&digits.length<=15?'+'+digits:null;
 }
 private async sendSafetySms(phone:string,body:string):Promise<{status:'sent'|'failed'|'demo';reason?:string}>{
  const config=getDriveRuntimeConfig();
  if(!config.twilioAccountSid||!config.twilioAuthToken||!config.twilioFromNumber)return {status:'demo'};
  const to=this.normalizeSmsPhone(phone);
  if(!to)return {status:'failed',reason:'Invalid phone number format.'};
  try{
   const endpoint='https://api.twilio.com/2010-04-01/Accounts/'+encodeURIComponent(config.twilioAccountSid)+'/Messages.json';
   const response=await fetch(endpoint,{
    method:'POST',
    headers:{
     Authorization:'Basic '+Buffer.from(config.twilioAccountSid+':'+config.twilioAuthToken).toString('base64'),
     'Content-Type':'application/x-www-form-urlencoded'
    },
    body:new URLSearchParams({To:to,From:config.twilioFromNumber,Body:body}).toString()
   });
   const payload:any=await response.json().catch(()=>({}));
   if(!response.ok)return {status:'failed',reason:typeof payload.message==='string'?payload.message.slice(0,180):'SMS provider rejected the message.'};
   return {status:'sent'};
  }catch{return {status:'failed',reason:'SMS provider could not be reached.'};}
 }
 private async tripHasStarted(db:any,trip:any){if(!trip.ride_request_id)return true;const query=db.from('rides').select('status').limit(1);const {data,error}=trip.ride_id?await query.eq('id',trip.ride_id).maybeSingle():await query.eq('request_id',trip.ride_request_id).maybeSingle();if(error)throw new ServiceUnavailableException(error.message);return data?.status==='in_progress';}
 async getSettings(userId:string,token:string){
  const db=this.db(token);
  const [{data:p,error:pe},{data:c,error:ce}]=await Promise.all([
   db.from('user_safety_preferences').select('*').eq('user_id',userId).maybeSingle(),
   db.from('trusted_contacts').select('id,contact_name,phone,relationship,contact_type').eq('user_id',userId).order('created_at')
  ]);
  if(pe||ce)throw new ServiceUnavailableException(pe?.message||ce?.message);
  const contacts=c||[];
  const map=(x:any)=>({id:x.id,name:x.contact_name,phone:x.phone,relation:x.relationship||'Trusted contact'});
  return {
   womenSafetyEnabled:p?.women_safety_enabled??false,
   preferVerifiedDrivers:p?.prefer_verified_drivers??true,
   autoShareLocation:p?.auto_share_location??false,
   trustedContacts:contacts.filter(x=>x.contact_type==='trusted').map(map),
   emergencyContacts:contacts.filter(x=>x.contact_type==='emergency').map(map)
  };
 }
 async saveSettings(userId:string,token:string,dto:SafetySettingsDto){
  const db=this.db(token);
  const {data:existing,error:readError}=await db.from('user_safety_preferences')
   .select('women_safety_enabled,prefer_verified_drivers,auto_share_location')
   .eq('user_id',userId).maybeSingle();
  if(readError)throw new ServiceUnavailableException(readError.message);
  const prefs={
   user_id:userId,
   women_safety_enabled:dto.womenSafetyEnabled??existing?.women_safety_enabled??false,
   prefer_verified_drivers:dto.preferVerifiedDrivers??existing?.prefer_verified_drivers??true,
   auto_share_location:dto.autoShareLocation??existing?.auto_share_location??false
  };
  const {error:pe}=await db.from('user_safety_preferences').upsert(prefs,{onConflict:'user_id'});
  if(pe)throw new BadRequestException(pe.message);
  const replace=async(type:'trusted'|'emergency',incoming:SafetyContactDto[]|undefined)=>{
   if(incoming===undefined)return;
   const {error:de}=await db.from('trusted_contacts').delete().eq('user_id',userId).eq('contact_type',type);
   if(de)throw new BadRequestException(de.message);
   if(!incoming.length)return;
   const rows=incoming.map(x=>({user_id:userId,contact_name:x.name.trim(),phone:x.phone.trim(),relationship:x.relation?.trim()||null,contact_type:type}));
   const {error:ie}=await db.from('trusted_contacts').insert(rows);
   if(ie)throw new BadRequestException(ie.message);
  };
  await replace('trusted',dto.trustedContacts);
  await replace('emergency',dto.emergencyContacts);
  return this.getSettings(userId,token);
 }
 async getVerifiedDrivers(token:string){const {data,error}=await this.db(token).rpc('drive_verified_drivers');if(error)throw new ServiceUnavailableException(error.message);return data||[];}
 async startTrip(userId:string,token:string,dto:CreateSafetyTripDto){const now=new Date(),expected=new Date(now.getTime()+dto.estimatedDurationMinutes*60000);const point=dto.initialLocation;const payload={user_id:userId,destination:dto.destination.trim(),started_at:now.toISOString(),expected_arrival_at:expected.toISOString(),status:'ACTIVE',current_lat:point?.lat??null,current_lng:point?.lng??null,planned_route:dto.plannedRoute||[],warnings:[]};const {data,error}=await this.db(token).from('safety_trip_sessions').insert(payload).select('*').single();if(error||!data)throw new BadRequestException(error?.message||'Safety trip could not be started.');if(point)await this.db(token).from('safety_trip_locations').insert({safety_trip_id:data.id,user_id:userId,latitude:point.lat,longitude:point.lng});return {trip:this.formatTrip(data),monitoring:{routeDeviationEnabled:(dto.plannedRoute||[]).length>=2,routeDeviationThresholdMeters:500,delayGraceMinutes:10},note:(dto.plannedRoute||[]).length>=2?'Route deviation monitoring is enabled.':'Delay monitoring is enabled; add at least two planned route coordinates for deviation monitoring.'};}
 async getActiveTrips(userId:string,token:string){const db=this.db(token);const {data,error}=await db.from('safety_trip_sessions').select('*').eq('user_id',userId).neq('status','COMPLETED').order('started_at',{ascending:false});if(error)throw new ServiceUnavailableException(error.message);const trips=data||[];for(const trip of trips){const hasStarted=await this.tripHasStarted(db,trip);if(trip.status==='ACTIVE'&&hasStarted&&Date.now()>new Date(trip.expected_arrival_at).getTime()+10*60000){const warnings=[...(trip.warnings||[])];if(!warnings.some((w:any)=>w.type==='UNEXPECTED_DELAY'))warnings.push({id:randomUUID(),type:'UNEXPECTED_DELAY',message:'The trip is more than 10 minutes past its estimated arrival time.',createdAt:new Date().toISOString()});await db.from('safety_trip_sessions').update({status:'DELAYED',warnings,updated_at:new Date().toISOString()}).eq('id',trip.id).eq('user_id',userId);trip.status='DELAYED';trip.warnings=warnings;}}return trips.map(x=>this.formatTrip(x));}
 async shareTrip(userId:string,token:string,tripId:string,contactIds:string[]){const db=this.db(token);const {data:trip,error:te}=await db.from('safety_trip_sessions').select('id,status').eq('id',tripId).eq('user_id',userId).maybeSingle();if(te||!trip)throw new NotFoundException('Trip not found.');if(trip.status==='COMPLETED')throw new BadRequestException('Completed trips cannot be shared.');const {data:contacts,error:ce}=await db.from('trusted_contacts').select('id,contact_name,phone').eq('user_id',userId).eq('contact_type','trusted').in('id',contactIds);if(ce||!contacts?.length)throw new BadRequestException('Select at least one saved trusted contact.');const shareToken=randomBytes(32).toString('hex');const tokenHash=createHash('sha256').update(shareToken).digest('hex');const expiresAt=new Date(Date.now()+24*60*60*1000).toISOString();const {error:ie}=await db.from('trip_shares').insert({safety_trip_id:tripId,user_id:userId,token_hash:tokenHash,contact_ids:contacts.map(x=>x.id),expires_at:expiresAt});if(ie)throw new BadRequestException(ie.message);return {shareToken,expiresAt,sharedContacts:contacts.map(x=>({id:x.id,name:x.contact_name,phone:x.phone})),notificationDelivery:'SIMULATED_ONLY',message:'A private live-trip link was created. SMS or WhatsApp delivery is not configured.'};}
 async notifyRideStart(rideId:string){
  // Runs from the trusted server when the assigned driver starts the trip.
  // This does not depend on the passenger dashboard polling in the browser.
  const db=this.database.serviceClient();
  const {data:ride,error:rideError}=await db.from('rides')
   .select('id,request_id,status,started_at,ride_requests!inner(id,passenger_id,destination_label,estimated_duration_minutes,women_safety_preference)')
   .eq('id',rideId).maybeSingle();
  if(rideError||!ride)throw new NotFoundException(rideError?.message||'Ride not found.');
  if(ride.status!=='in_progress')return {notificationDelivery:'NOT_STARTED',message:'The trip has not started yet.'};
  const request=Array.isArray(ride.ride_requests)?ride.ride_requests[0]:ride.ride_requests;
  if(!request?.passenger_id)throw new NotFoundException('Passenger booking could not be found.');
  const userId=String(request.passenger_id);
  const [{data:preference,error:preferenceError},{data:contacts,error:contactsError},{data:existing,error:sessionError}]=await Promise.all([
   db.from('user_safety_preferences').select('women_safety_enabled,auto_share_location').eq('user_id',userId).maybeSingle(),
   db.from('trusted_contacts').select('id,contact_name,phone').eq('user_id',userId).eq('contact_type','emergency').order('created_at',{ascending:true}).limit(10),
   db.from('safety_trip_sessions').select('id,status,auto_share_notified_at,auto_share_delivery').eq('user_id',userId).eq('ride_request_id',ride.request_id).maybeSingle()
  ]);
  if(preferenceError||contactsError||sessionError)throw new ServiceUnavailableException(preferenceError?.message||contactsError?.message||sessionError?.message);
  const enabled=(preference?.women_safety_enabled===true||request.women_safety_preference===true)&&preference?.auto_share_location===true;
  if(!enabled)return {notificationDelivery:'DISABLED',message:'Automatic Women Safety sharing is disabled.'};
  if(!contacts?.length)return {notificationDelivery:'NO_CONTACTS',message:'No emergency contacts are saved for automatic sharing.'};
  if(existing?.auto_share_notified_at){
   const prior=existing.auto_share_delivery||{};
   return {
    notificationDelivery:prior.status||'ALREADY_SENT',
    alreadyNotified:true,
    message:prior.message||'Women Safety contacts were already notified for this trip.'
   };
  }

  const now=new Date();
  const duration=Math.max(1,Number(request.estimated_duration_minutes||30));
  let safetyTripId=existing?.id;
  if(existing){
   const {error}=await db.from('safety_trip_sessions').update({
    ride_id:ride.id,destination:String(request.destination_label||'Your destination'),
    started_at:ride.started_at||now.toISOString(),
    expected_arrival_at:new Date(now.getTime()+(duration+10)*60000).toISOString(),
    status:'ACTIVE',updated_at:now.toISOString()
   }).eq('id',existing.id).eq('user_id',userId);
   if(error)throw new BadRequestException(error.message);
  }else{
   const {data:created,error}=await db.from('safety_trip_sessions').insert({
    user_id:userId,ride_id:ride.id,ride_request_id:ride.request_id,
    destination:String(request.destination_label||'Your destination'),
    started_at:ride.started_at||now.toISOString(),
    expected_arrival_at:new Date(now.getTime()+(duration+10)*60000).toISOString(),
    status:'ACTIVE',warnings:[]
   }).select('id').single();
   if(error||!created)throw new BadRequestException(error?.message||'Trip safety session could not be created.');
   safetyTripId=created.id;
  }

  const {error:revokeError}=await db.from('trip_shares').delete().eq('safety_trip_id',safetyTripId).eq('user_id',userId);
  if(revokeError)throw new BadRequestException(revokeError.message);
  const shareToken=randomBytes(32).toString('hex');
  const tokenHash=createHash('sha256').update(shareToken).digest('hex');
  const expiresAt=new Date(Date.now()+24*60*60*1000).toISOString();
  const {error:shareError}=await db.from('trip_shares').insert({
   safety_trip_id:safetyTripId,user_id:userId,token_hash:tokenHash,
   contact_ids:contacts.map(contact=>contact.id),expires_at:expiresAt
  });
  if(shareError)throw new BadRequestException(shareError.message);

  const config=getDriveRuntimeConfig();
  const shareUrl=config.appBaseUrl.replace(/\/+$/,'')+'/shared-trip.html?token='+shareToken;
  const smsResults:any[]=[];
  for(const contact of contacts){
   const body='DRIVE Women Safety: Your trusted contact is sharing a live trip with you. Destination: '+
    String(request.destination_label||'Not specified')+'. Track live location: '+shareUrl+
    '. This private link expires in 24 hours.';
   const delivery=await this.sendSafetySms(contact.phone,body);
   smsResults.push({name:contact.contact_name,status:delivery.status,reason:delivery.reason});
  }
  const sentCount=smsResults.filter(result=>result.status==='sent').length;
  const demoCount=smsResults.filter(result=>result.status==='demo').length;
  const failedCount=smsResults.filter(result=>result.status==='failed').length;
  let notificationDelivery='LINK_ONLY';
  if(sentCount===contacts.length)notificationDelivery='SENT';
  else if(sentCount>0)notificationDelivery='PARTIAL';
  else if(demoCount===contacts.length)notificationDelivery='DEMO_NOT_SENT';
  else notificationDelivery='FAILED';
  const message=notificationDelivery==='SENT'
   ?'The SMS provider accepted your private live-trip link for '+sentCount+' emergency contact(s).'
   :notificationDelivery==='PARTIAL'
    ?'The SMS provider accepted '+sentCount+' message(s); '+failedCount+' message(s) failed.'
    :notificationDelivery==='DEMO_NOT_SENT'
     ?'Demo mode: the private live-trip link was created, but no SMS was sent because the DRIVE SMS gateway is not configured.'
     :'The private live-trip link was created, but SMS delivery failed. Check the gateway and recipient numbers.';
  const deliverySummary={status:notificationDelivery,sentCount,failedCount,demoCount,message,contacts:smsResults};
  const {error:markError}=await db.from('safety_trip_sessions').update({
   auto_share_notified_at:new Date().toISOString(),auto_share_delivery:deliverySummary,updated_at:new Date().toISOString()
  }).eq('id',safetyTripId).eq('user_id',userId);
  if(markError)throw new BadRequestException(markError.message);
  return {notificationDelivery,sentCount,failedCount,demoCount,message};
 }

 async shareRide(userId:string,token:string,rideId:string,role:Role){
  if(role!=='passenger')throw new ForbiddenException('Only the passenger can create a private trip-sharing link.');
  const db=this.db(token);
  const {data:ride,error:rideError}=await db.from('rides')
    .select('id,request_id,status,started_at,ride_requests!inner(passenger_id,destination_label,estimated_duration_minutes)')
    .eq('id',rideId).maybeSingle();
  if(rideError||!ride)throw new NotFoundException('Ride not found.');
  const request=Array.isArray(ride.ride_requests)?ride.ride_requests[0]:ride.ride_requests;
  if(!request||request.passenger_id!==userId)throw new ForbiddenException('Only the passenger on this ride can share its location.');
  if(!['matched','driver_arriving','in_progress'].includes(ride.status))throw new BadRequestException('Only an active accepted ride can be shared.');

  const [{data:existing,error:sessionError},{data:preference,error:preferenceError}]=await Promise.all([
   db.from('safety_trip_sessions').select('id,status').eq('user_id',userId).eq('ride_request_id',ride.request_id).maybeSingle(),
   db.from('user_safety_preferences').select('women_safety_enabled,auto_share_location').eq('user_id',userId).maybeSingle()
  ]);
  if(sessionError||preferenceError)throw new ServiceUnavailableException(sessionError?.message||preferenceError?.message);
  const autoShare=preference?.women_safety_enabled===true&&preference?.auto_share_location===true;
  let contacts:any[]=[];
  if(autoShare){
   const {data,error}=await db.from('trusted_contacts').select('id,contact_name,phone')
    .eq('user_id',userId).eq('contact_type','emergency').order('created_at',{ascending:true}).limit(10);
   if(error)throw new ServiceUnavailableException(error.message);
   contacts=data||[];
  }

  const now=new Date();
  const duration=Math.max(1,Number(request.estimated_duration_minutes||30));
  const sessionPayload={
    user_id:userId,ride_id:ride.id,ride_request_id:ride.request_id,
    destination:String(request.destination_label||'Your destination'),
    started_at:ride.started_at||now.toISOString(),
    expected_arrival_at:new Date(now.getTime()+(duration+10)*60000).toISOString(),
    status:'ACTIVE'
  };
  let safetyTripId=existing?.id;
  if(existing){
    if(existing.status==='COMPLETED'){
      const {error}=await db.from('safety_trip_sessions').update(sessionPayload).eq('id',existing.id).eq('user_id',userId);
      if(error)throw new BadRequestException(error.message);
    }else{
      const updates:any={ride_id:ride.id};
      if(ride.status==='in_progress'){
        updates.started_at=ride.started_at||now.toISOString();
        updates.expected_arrival_at=new Date(now.getTime()+(duration+10)*60000).toISOString();
        updates.status='ACTIVE';
      }
      const {error}=await db.from('safety_trip_sessions').update(updates).eq('id',existing.id).eq('user_id',userId);
      if(error)throw new BadRequestException(error.message);
    }
  }else{
    const {data:created,error}=await db.from('safety_trip_sessions').insert(sessionPayload).select('id').single();
    if(error||!created)throw new BadRequestException(error?.message||'Trip-sharing session could not be created.');
    safetyTripId=created.id;
  }

  const {error:revokeError}=await db.from('trip_shares').delete().eq('safety_trip_id',safetyTripId).eq('user_id',userId);
  if(revokeError)throw new BadRequestException(revokeError.message);
  const shareToken=randomBytes(32).toString('hex');
  const tokenHash=createHash('sha256').update(shareToken).digest('hex');
  const expiresAt=new Date(Date.now()+24*60*60*1000).toISOString();
  const {error:shareError}=await db.from('trip_shares').insert({
    safety_trip_id:safetyTripId,user_id:userId,token_hash:tokenHash,
    contact_ids:contacts.map(contact=>contact.id),expires_at:expiresAt
  });
  if(shareError)throw new BadRequestException(shareError.message);

  const config=getDriveRuntimeConfig();
  const shareUrl=config.appBaseUrl.replace(/\/+$/,'')+'/shared-trip.html?token='+shareToken;
  const smsResults:any[]=[];
  for(const contact of contacts){
   const body='DRIVE Women Safety: A trusted contact has shared a live trip with you. Destination: '+
    String(request.destination_label||'Not specified')+'. Track live location: '+shareUrl+
    '. This private link expires in 24 hours.';
   const delivery=await this.sendSafetySms(contact.phone,body);
   smsResults.push({contactId:contact.id,name:contact.contact_name,status:delivery.status,reason:delivery.reason});
  }
  const sentCount=smsResults.filter(result=>result.status==='sent').length;
  const demoCount=smsResults.filter(result=>result.status==='demo').length;
  const failedCount=smsResults.filter(result=>result.status==='failed').length;
  let notificationDelivery='LINK_ONLY';
  if(contacts.length){
   if(sentCount===contacts.length)notificationDelivery='SENT';
   else if(sentCount>0)notificationDelivery='PARTIAL';
   else if(demoCount===contacts.length)notificationDelivery='DEMO_NOT_SENT';
   else notificationDelivery='FAILED';
  }
  const message=notificationDelivery==='SENT'
   ?'The SMS provider accepted your private live-trip link for '+sentCount+' emergency contact(s).'
   :notificationDelivery==='PARTIAL'
    ?'The SMS provider accepted '+sentCount+' message(s); '+failedCount+' message(s) failed. Check the recipient numbers or SMS gateway.'
    :notificationDelivery==='DEMO_NOT_SENT'
     ?'Demo mode: the private live-trip link was created, but no SMS was sent because the DRIVE SMS gateway is not configured.'
     :notificationDelivery==='FAILED'
      ?'The private live-trip link was created, but SMS delivery failed. Check the SMS gateway configuration and recipient numbers.'
      :'The private live-trip link was created. Add emergency contacts and enable automatic sharing to send SMS notifications.';
  if(autoShare&&contacts.length){
   const deliverySummary={status:notificationDelivery,sentCount,failedCount,demoCount,message,contacts:smsResults};
   const {error:notifyError}=await db.from('safety_trip_sessions')
    .update({auto_share_notified_at:new Date().toISOString(),auto_share_delivery:deliverySummary,updated_at:new Date().toISOString()})
    .eq('id',safetyTripId).eq('user_id',userId);
   if(notifyError)throw new BadRequestException(notifyError.message);
  }
  return {
    safetyTripId,shareToken,shareUrl,expiresAt,
    notificationDelivery,
    smsConfigured:Boolean(config.twilioAccountSid&&config.twilioAuthToken&&config.twilioFromNumber),
    smsResults,sentCount,failedCount,demoCount,
    message
  };
 }
 async getSharedTrip(token:string){if(!/^[a-f0-9]{64}$/i.test(token))throw new NotFoundException('This trip-sharing link is invalid or expired.');const tokenHash=createHash('sha256').update(token).digest('hex');const {data,error}=await this.database.publicClient().rpc('drive_get_shared_trip',{p_token_hash:tokenHash});if(error||!data)throw new NotFoundException('This trip-sharing link is invalid or expired.');return data;}
 async updateLocation(userId:string,token:string,tripId:string,point:GeoPointDto){const db=this.db(token);const {data:trip,error}=await db.from('safety_trip_sessions').select('*').eq('id',tripId).eq('user_id',userId).maybeSingle();if(error||!trip)throw new NotFoundException('Trip not found.');if(trip.status==='COMPLETED')throw new BadRequestException('This trip has already been completed.');const hasStarted=await this.tripHasStarted(db,trip);const route=(trip.planned_route||[]) as GeoPointDto[];const warnings=[...(trip.warnings||[])];if(hasStarted&&route.length>=2){let min=Infinity;for(let i=0;i<route.length-1;i++)min=Math.min(min,segmentDistance(point,route[i],route[i+1]));if(min>500&&!warnings.some((w:any)=>w.type==='ROUTE_DEVIATION'&&Date.now()-new Date(w.createdAt).getTime()<5*60000))warnings.push({id:randomUUID(),type:'ROUTE_DEVIATION',message:'Current location is more than 500 metres from the planned route.',createdAt:new Date().toISOString()});}let status=trip.status;if(status==='ACTIVE'&&hasStarted&&Date.now()>new Date(trip.expected_arrival_at).getTime()+10*60000){status='DELAYED';warnings.push({id:randomUUID(),type:'UNEXPECTED_DELAY',message:'The trip is more than 10 minutes past its estimated arrival time.',createdAt:new Date().toISOString()});}const now=new Date().toISOString();const {data:updated,error:ue}=await db.from('safety_trip_sessions').update({current_lat:point.lat,current_lng:point.lng,warnings,status,updated_at:now}).eq('id',tripId).eq('user_id',userId).select('*').single();if(ue||!updated)throw new BadRequestException(ue?.message||'Location update failed.');const {error:le}=await db.from('safety_trip_locations').insert({safety_trip_id:tripId,user_id:userId,latitude:point.lat,longitude:point.lng});if(le)throw new BadRequestException(le.message);return {trip:this.formatTrip(updated),latestWarnings:warnings.slice(-3)};}
 async completeTrip(userId:string,token:string,tripId:string){const {data,error}=await this.db(token).from('safety_trip_sessions').update({status:'COMPLETED',updated_at:new Date().toISOString()}).eq('id',tripId).eq('user_id',userId).select('*').maybeSingle();if(error||!data)throw new NotFoundException('Trip not found.');return {message:'Trip marked as completed.',trip:this.formatTrip(data)};}
 async createSos(userId:string,token:string,dto:SosDto){
  const db=this.db(token);
  if(dto.tripId){
    const {data:trip,error}=await db.from('safety_trip_sessions').select('id,status').eq('id',dto.tripId).eq('user_id',userId).maybeSingle();
    if(error||!trip)throw new NotFoundException('Trip not found.');
    if(trip.status!=='COMPLETED')await db.from('safety_trip_sessions').update({status:'EMERGENCY',updated_at:new Date().toISOString()}).eq('id',dto.tripId).eq('user_id',userId);
  }
  let rideId:string|null=null;
  if(dto.rideId){
    const {data:ride,error:rideError}=await db.from('rides').select('id').eq('id',dto.rideId).maybeSingle();
    if(rideError||!ride)throw new NotFoundException('Ride not found.');
    const {data:membership,error:membershipError}=await db.from('ride_passengers').select('ride_id').eq('ride_id',dto.rideId).eq('passenger_id',userId).maybeSingle();
    if(membershipError||!membership)throw new ForbiddenException('Only a passenger on this ride can attach an SOS alert.');
    rideId=ride.id;
  }
  let alert:any=null;
  if(rideId){
    const {data:existing,error:existingError}=await db.from('safety_alerts').select('*')
      .eq('user_id',userId).eq('ride_id',rideId).eq('alert_type','ride_emergency_cancel')
      .order('created_at',{ascending:false}).limit(1).maybeSingle();
    if(existingError)throw new ServiceUnavailableException(existingError.message);
    alert=existing;
  }
  if(!alert){
    const {data,error}=await db.from('safety_alerts').insert({
      user_id:userId,ride_id:rideId,alert_type:'sos',
      message:(dto.message||'Emergency assistance requested.').trim(),
      latitude:dto.location?.lat??null,longitude:dto.location?.lng??null,status:'open'
    }).select('*').single();
    if(error||!data)throw new BadRequestException(error?.message||'SOS could not be recorded.');
    alert=data;
  }
  const settings=await this.getSettings(userId,token);
  return {
    alert,
    emergencyContactsConfigured:settings.emergencyContacts.length,
    emergencyContacts:settings.emergencyContacts,
    notificationDelivery:'USER_ACTION_REQUIRED',
    message:settings.emergencyContacts.length
      ?'SOS recorded and DRIVE administrators have an in-app alert. Use the message links below to contact your saved emergency contacts; you must press Send in your messaging app.'
      :'SOS recorded and DRIVE administrators have an in-app alert, but no emergency contacts are saved.'
  };
 }
 async getAlertChat(userId:string,token:string,alertId:string,admin=false){
  const db=this.db(token);
  let alertQuery=db.from('safety_alerts').select('id,user_id,status,created_at').eq('id',alertId);
  if(!admin)alertQuery=alertQuery.eq('user_id',userId);
  const {data:alert,error:alertError}=await alertQuery.maybeSingle();
  if(alertError||!alert)throw new NotFoundException('SOS alert not found.');
  const {data:messages,error}=await db.from('safety_alert_messages')
    .select('id,alert_id,sender_id,body,created_at')
    .eq('alert_id',alertId).order('created_at',{ascending:true}).limit(300);
  if(error)throw new ServiceUnavailableException(error.message);
  return {alert,messages:messages||[]};
 }
 async sendAlertChatMessage(userId:string,token:string,alertId:string,body:string,admin=false){
  const message=String(body||'').trim();
  if(!message||message.length>2000)throw new BadRequestException('Message must contain 1–2000 characters.');
  const db=this.db(token);
  let alertQuery=db.from('safety_alerts').select('id,user_id,status').eq('id',alertId);
  if(!admin)alertQuery=alertQuery.eq('user_id',userId);
  const {data:alert,error:alertError}=await alertQuery.maybeSingle();
  if(alertError||!alert)throw new NotFoundException('SOS alert not found.');
  if(!['open','acknowledged'].includes(alert.status)){
    throw new BadRequestException('This SOS conversation is closed and can only be viewed.');
  }
  const {data,error}=await db.from('safety_alert_messages')
    .insert({alert_id:alertId,sender_id:userId,body:message})
    .select('id,alert_id,sender_id,body,created_at')
    .single();
  if(error||!data)throw new BadRequestException(error?.message||'Message could not be sent.');
  return {message:'Message sent.',item:data};
 }
 async getAlerts(userId:string,token:string){const {data,error}=await this.db(token).from('safety_alerts').select('*').eq('user_id',userId).order('created_at',{ascending:false}).limit(50);if(error)throw new ServiceUnavailableException(error.message);return (data||[]).map(a=>({id:a.id,message:a.message||'Emergency alert',status:a.status,createdAt:a.created_at,alertType:a.alert_type,notifiedContacts:[]}));}
 private formatTrip(t:any){return {id:t.id,userId:t.user_id,rideId:t.ride_id||null,rideRequestId:t.ride_request_id||null,destination:t.destination,startedAt:t.started_at,expectedArrivalAt:t.expected_arrival_at,status:t.status,autoShareNotifiedAt:t.auto_share_notified_at||null,autoShareDelivery:t.auto_share_delivery||null,currentLocation:t.current_lat===null||t.current_lng===null?null:{lat:t.current_lat,lng:t.current_lng,updatedAt:t.updated_at},plannedRoute:t.planned_route||[],warnings:t.warnings||[]};}
}