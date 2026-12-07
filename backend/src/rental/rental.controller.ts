import {BadRequestException,Body,Controller,ForbiddenException,Get,Param,Patch,Post,Query,Req,UseGuards,ServiceUnavailableException,NotFoundException,Inject,UploadedFile,UseInterceptors} from '@nestjs/common';
import {Request} from 'express';
import {FileInterceptor} from '@nestjs/platform-express';
import {randomUUID} from 'crypto';
import {DatabaseService} from '../database/database.service';
import {AuthGuard} from '../auth/auth.guard';
import {CreateBookingDto} from './dto/create-booking.dto';
import {CreateVehicleDto,UpdateVehicleDto} from './dto/vehicle.dto';
type AuthReq=Request&{user:{id:string;accessToken:string;role:'passenger'|'driver'|'vehicle_owner'|'admin'}};
function validDate(s:string){const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(s);if(!m)return false;const d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3]));return d.getUTCFullYear()===+m[1]&&d.getUTCMonth()===+m[2]-1&&d.getUTCDate()===+m[3];}
function dhakaToday(){return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Dhaka',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());}
@Controller('rental')
export class RentalController{
 constructor(@Inject(DatabaseService) private readonly database:DatabaseService){}
 private async hasOwnerCapability(r:AuthReq):Promise<boolean>{
  if(r.user.role==='vehicle_owner')return true;
  const {data,error}=await this.database.userClient(r.user.accessToken)
    .from('vehicle_owner_applications').select('id')
    .eq('user_id',r.user.id).eq('status','approved').maybeSingle();
  if(error)throw new ServiceUnavailableException(error.message);
  return Boolean(data);
 }
 private async assertOwnerAccess(r:AuthReq,allowAdmin=true){
  if(allowAdmin&&r.user.role==='admin')return;
  if(await this.hasOwnerCapability(r))return;
  throw new ForbiddenException('Vehicle Owner access is required.');
 }
 @Get('vehicles')async getVehicles(@Query('type')type='All',@Query('location')location='',@Query('max_price')maxPrice=''){
  const max=maxPrice===''?null:Number(maxPrice);if(max!==null&&(!Number.isFinite(max)||max<0))throw new BadRequestException('Maximum price must be a valid positive number.');
  const db=this.database.publicClient();
  let query=db.from('vehicles').select('id,make,model,vehicle_type,city,seats,price_per_day,price_per_km,photo_paths,description,model_year,color').eq('is_verified',true).eq('is_available',true).eq('verification_status','approved').eq('photo_review_status','approved');
  if(type!=='All')query=query.eq('vehicle_type',type.toLowerCase());if(location.trim())query=query.ilike('city','%'+location.trim()+'%');if(max!==null)query=query.lte('price_per_day',max);
  const {data,error}=await query.order('created_at',{ascending:false});if(error)throw new ServiceUnavailableException(error.message);
  const catalog=await Promise.all((data||[]).map(async v=>{
    if(!v.photo_paths?.[0])return null;
    const {data:photo,error:photoError}=await db.storage.from('drive-vehicle-photos').createSignedUrl(v.photo_paths[0],900);
    if(photoError||!photo?.signedUrl)return null;
    return {id:v.id,name:[v.make,v.model].filter(Boolean).join(' '),type:v.vehicle_type,location:v.city,seats:v.seats,price:Number(v.price_per_day||0),image:photo.signedUrl,images:[photo.signedUrl],description:v.description,year:v.model_year,color:v.color,pricePerKm:v.price_per_km};
  }));
  return catalog.filter(Boolean);
 }
 @Get('owner/vehicles')@UseGuards(AuthGuard)async ownerVehicles(@Req()r:AuthReq){await this.assertOwnerAccess(r);const db=this.database.userClient(r.user.accessToken);const {data,error}=await db.from('vehicles').select('*').eq('owner_id',r.user.id).order('created_at',{ascending:false});if(error)throw new ServiceUnavailableException(error.message);return Promise.all((data||[]).map(async v=>{const photo=v.photo_paths?.[0]?await db.storage.from('drive-vehicle-photos').createSignedUrl(v.photo_paths[0],600):null;return {...v,photo_url:photo?.data?.signedUrl||null};}));}
 @Post('vehicles')@UseGuards(AuthGuard)async createVehicle(@Req()r:AuthReq,@Body()d:CreateVehicleDto){await this.assertOwnerAccess(r,false);const payload={owner_id:r.user.id,make:d.make.trim(),model:d.model.trim(),vehicle_type:d.vehicle_type,plate_number:d.plate_number.trim().toUpperCase(),city:d.city?.trim()||'Dhaka',seats:d.seats||1,price_per_day:d.price_per_day??null,price_per_km:d.price_per_km??null,color:d.color?.trim()||null,model_year:d.model_year??null,description:d.description?.trim()||null,photo_paths:[],is_available:true,is_verified:false};const {data,error}=await this.database.userClient(r.user.accessToken).from('vehicles').insert(payload).select('*').single();if(error||!data)throw new BadRequestException(error?.message||'Vehicle could not be submitted.');return {message:'Vehicle submitted for administrator verification. It will appear in the public catalog after approval.',vehicle:data};}
 @Post('vehicles/:id/photo')@UseGuards(AuthGuard)
 @UseInterceptors(FileInterceptor('image',{limits:{fileSize:5*1024*1024}}))
 async uploadPhoto(@Req()r:AuthReq,@Param('id')id:string,@UploadedFile()file:any){
  await this.assertOwnerAccess(r,false);
  const db=this.database.userClient(r.user.accessToken);
  const {data:vehicle,error:readError}=await db.from('vehicles').select('id,owner_id,photo_paths').eq('id',id).eq('owner_id',r.user.id).maybeSingle();
  if(readError||!vehicle)throw new NotFoundException('Vehicle not found for this owner.');
  const buffer:Buffer=file?.buffer;
  if(!buffer||buffer.length<12||buffer.length>5*1024*1024)throw new BadRequestException('Choose a JPG, PNG or WebP photo up to 5 MB.');
  const jpeg=buffer[0]===255&&buffer[1]===216&&buffer[2]===255;
  const png=buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  const webp=buffer.subarray(0,4).toString()==='RIFF'&&buffer.subarray(8,12).toString()==='WEBP';
  const extension=jpeg?'jpg':png?'png':webp?'webp':null;
  const contentType=jpeg?'image/jpeg':png?'image/png':webp?'image/webp':'';
  if(!extension||file.mimetype!==contentType)throw new BadRequestException('Invalid image format. Upload a real JPG, PNG or WebP photo.');
  const path=r.user.id+'/'+vehicle.id+'/'+randomUUID()+'.'+extension;
  const {error:uploadError}=await db.storage.from('drive-vehicle-photos').upload(path,buffer,{contentType,upsert:false,cacheControl:'60'});
  if(uploadError)throw new BadRequestException(uploadError.message);
  const {data,error}=await db.from('vehicles').update({photo_paths:[path],updated_at:new Date().toISOString()}).eq('id',id).eq('owner_id',r.user.id).select('*').single();
  if(error||!data)throw new BadRequestException(error?.message||'Photo could not be linked to the vehicle.');
  return {message:'Actual vehicle photo submitted for administrator review. New rentals are unavailable until approved.',vehicle:data};
 }
 @Patch('vehicles/:id')@UseGuards(AuthGuard)async updateVehicle(@Req()r:AuthReq,@Param('id')id:string,@Body()d:UpdateVehicleDto){await this.assertOwnerAccess(r);const patch:any={};for(const key of ['price_per_day','price_per_km','is_available','description'])if((d as any)[key]!==undefined)patch[key]=(d as any)[key];if(!Object.keys(patch).length)throw new BadRequestException('No vehicle changes provided.');const {data,error}=await this.database.userClient(r.user.accessToken).from('vehicles').update(patch).eq('id',id).eq('owner_id',r.user.id).select('*').maybeSingle();if(error||!data)throw new NotFoundException(error?.message||'Vehicle not found.');return data;}
 @Get('bookings')@UseGuards(AuthGuard)async listBookings(@Req()r:AuthReq){const {data,error}=await this.database.userClient(r.user.accessToken).from('rental_bookings').select('*,vehicles(make,model,city,photo_paths)').eq('renter_id',r.user.id).order('created_at',{ascending:false});if(error)throw new ServiceUnavailableException(error.message);return data||[];}
 @Get('owner/bookings')@UseGuards(AuthGuard)async ownerBookings(@Req()r:AuthReq){await this.assertOwnerAccess(r);const {data,error}=await this.database.userClient(r.user.accessToken).from('rental_bookings').select('*,vehicles!inner(id,make,model,city,owner_id)').eq('vehicles.owner_id',r.user.id).order('created_at',{ascending:false});if(error)throw new ServiceUnavailableException(error.message);return data||[];}
 @Post('bookings')@UseGuards(AuthGuard)async createBooking(@Req()r:AuthReq,@Body()d:CreateBookingDto){if(!validDate(d.start_date)||!validDate(d.end_date)||d.start_date<dhakaToday()||d.end_date<d.start_date||!d.customer_name.trim())throw new BadRequestException('Please provide valid rental dates and customer details.');const db=this.database.userClient(r.user.accessToken);const {data:v,error:ve}=await db.from('vehicles').select('id,owner_id,price_per_day,is_verified,is_available,verification_status,photo_review_status').eq('id',d.vehicle_id).maybeSingle();if(ve||!v||!v.is_verified||!v.is_available||v.verification_status!=='approved'||v.photo_review_status!=='approved')throw new BadRequestException('This vehicle is not currently available for booking.');if(v.owner_id===r.user.id)throw new BadRequestException('You cannot rent your own vehicle.');if(v.price_per_day===null)throw new BadRequestException('This vehicle has no daily rental price.');const start=new Date(d.start_date+'T00:00:00+06:00'),end=new Date(d.end_date+'T23:59:59+06:00');const days=Math.max(1,Math.ceil((Date.parse(d.end_date)-Date.parse(d.start_date))/86400000)+1);const total=Number((Number(v.price_per_day)*days).toFixed(2));const {data,error}=await db.from('rental_bookings').insert({vehicle_id:v.id,renter_id:r.user.id,start_at:start.toISOString(),end_at:end.toISOString(),total_amount:total,currency:'BDT',pickup_note:d.customer_name.trim()}).select('*').single();if(error||!data)throw new BadRequestException(error?.message||'Rental request could not be created.');return {message:'Rental request submitted. The vehicle owner must approve it before confirmation.',booking:data};}
 @Patch('bookings/:id/status')@UseGuards(AuthGuard)async updateBookingStatus(@Req()r:AuthReq,@Param('id')id:string,@Body()body:{status:string}){
  await this.assertOwnerAccess(r);
  if(!['approved','rejected','active','completed','cancelled'].includes(body.status))throw new BadRequestException('Invalid booking status.');
  const db=this.database.userClient(r.user.accessToken);
  const {data:booking,error:readError}=await db.from('rental_bookings')
    .select('id,status,vehicles!inner(owner_id)').eq('id',id).maybeSingle();
  if(readError||!booking)throw new NotFoundException(readError?.message||'Rental booking not found.');
  const vehicle=Array.isArray(booking.vehicles)?booking.vehicles[0]:booking.vehicles;
  if(r.user.role!=='admin'&&vehicle?.owner_id!==r.user.id)throw new ForbiddenException('You can only manage bookings for your own vehicles.');
  const allowed:Record<string,string[]>={pending:['approved','rejected','cancelled'],approved:['active','cancelled'],active:['completed','cancelled'],rejected:[],completed:[],cancelled:[]};
  if(!allowed[booking.status]?.includes(body.status))throw new BadRequestException('This rental booking cannot move from '+booking.status+' to '+body.status+'.');
  if(body.status==='active'){
    const {data:paidPayment,error:paymentError}=await db.from('payments')
      .select('id').eq('rental_booking_id',id).eq('status','paid').limit(1).maybeSingle();
    if(paymentError)throw new ServiceUnavailableException(paymentError.message);
    if(!paidPayment)throw new BadRequestException('Confirm the rental payment before marking the booking active.');
  }
  const {data,error}=await db.from('rental_bookings')
    .update({status:body.status,updated_at:new Date().toISOString()})
    .eq('id',id).eq('status',booking.status).select('*').maybeSingle();
  if(error||!data)throw new BadRequestException(error?.message||'Rental booking status changed. Refresh and try again.');
  return data;
 }
}