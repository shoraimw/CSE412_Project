import {
  BadRequestException, Body, Controller, ForbiddenException, Get, Inject,
  NotFoundException, Param, Patch, Post, Delete, Query, Req, UploadedFile, UseGuards, UseInterceptors
} from '@nestjs/common';
import { Request } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { randomUUID } from 'crypto';
import { IsIn, IsString, MaxLength, MinLength, IsBoolean, IsOptional } from 'class-validator';
import { AuthGuard } from '../auth/auth.guard';
import { DatabaseService } from '../database/database.service';
import { ReviewDto, ReviewPaymentDto } from '../drivers/driver.dto';
import { TouristPlaceAdminDto } from '../tourist/tourist-admin.dto';
import { SafetyAlertMessageDto } from '../safety/safety.dto';
import { SafetyService } from '../safety/safety.service';

type AdminRequest = Request & {
  user: { id: string; accessToken: string; role: string };
};

type UserStatusDto = { is_active: boolean };
type RentalReviewDto = { status: 'approved' | 'rejected' | 'cancelled' | 'completed' };
class VehiclePhotoReviewDto extends ReviewDto {
  @IsString() @MaxLength(200) photo_path!:string;
  @IsOptional() @IsBoolean() photo_matches_vehicle?:boolean;
}
class AdminRideActionDto { @IsIn(['cancelled']) status!: 'cancelled'; @IsString() @MinLength(8) @MaxLength(500) reason!: string; }

@Controller('admin')
@UseGuards(AuthGuard)
export class AdminController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService, @Inject(SafetyService) private readonly safety: SafetyService) {}

  private check(request: AdminRequest) {
    if (request.user.role !== 'admin') {
      throw new ForbiddenException('Administrator access required.');
    }
  }

  private client(request: AdminRequest) {
    this.check(request);
    return this.db.userClient(request.user.accessToken);
  }

  private async audit(
    db: any,
    request: AdminRequest,
    action: string,
    entityType: string,
    entityId: string | null,
    details: Record<string, unknown> = {},
  ) {
    const { error } = await db.from('admin_audit_logs').insert({
      admin_id: request.user.id,
      action,
      entity_type: entityType,
      entity_id: entityId,
      details,
    });
    // Do not report a successful business operation as failed solely because
    // the audit sink is temporarily unavailable. The failure is visible in
    // Worker logs and the UI can still refresh the authoritative record.
    if (error) console.error('[DRIVE admin audit]', error.message);
  }

  @Get('overview')
  async overview(@Req() request: AdminRequest) {
    const db = this.client(request);
    const results = await Promise.all([
      db.from('profiles').select('id', { count: 'exact', head: true }),
      db.from('driver_applications').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
      db.from('vehicle_owner_applications').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
      db.from('vehicles').select('id', { count: 'exact', head: true }).or('verification_status.eq.pending,photo_review_status.eq.pending'),
      db.from('rides').select('id', { count: 'exact', head: true }).in('status', ['matched', 'driver_arriving', 'in_progress']),
      db.from('rental_bookings').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
      db.from('safety_alerts').select('id', { count: 'exact', head: true }).in('status', ['open', 'acknowledged']),
      db.from('payments').select('id', { count: 'exact', head: true }).eq('status', 'pending'),
    ]);
    const names = ['users', 'pendingDrivers', 'pendingOwners', 'pendingVehicles', 'activeRides', 'pendingRentals', 'activeSafetyAlerts', 'pendingPayments'];
    const errors = results.flatMap((result, index) => result.error ? [{ section: names[index], message: result.error.message }] : []);
    const counts = Object.fromEntries(names.map((name, index) => [name, results[index].count ?? 0]));
    return { counts, errors, generatedAt: new Date().toISOString() };
  }


  private httpImageUrl(value: string | undefined, field: string) {
    if (value === undefined || value.trim() === '') return null;
    try {
      const url = new URL(value.trim());
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Unsupported protocol');
      return url.toString();
    } catch {
      throw new BadRequestException(field + ' must be a valid HTTP or HTTPS URL.');
    }
  }

  private touristPlacePayload(dto: TouristPlaceAdminDto) {
    const payload: Record<string, unknown> = {};
    if (dto.name !== undefined) payload.name = dto.name.trim();
    if (dto.city !== undefined) payload.city = dto.city.trim();
    if (dto.category !== undefined) payload.category = dto.category.trim();
    if (dto.description !== undefined) payload.description = dto.description.trim();
    if (dto.address !== undefined) payload.address = dto.address.trim() || null;
    if (dto.latitude !== undefined) payload.latitude = dto.latitude;
    if (dto.longitude !== undefined) payload.longitude = dto.longitude;
    if (dto.isActive !== undefined) payload.is_active = dto.isActive;
    if (dto.tags !== undefined) payload.tags = dto.tags.map(value => value.trim()).filter(Boolean);
    if (dto.nearbyFacilities !== undefined) payload.nearby_facilities = dto.nearbyFacilities.map(value => value.trim()).filter(Boolean);
    if (dto.estimatedVisitHours !== undefined) payload.estimated_visit_hours = dto.estimatedVisitHours;
    if (dto.imageUrl !== undefined) payload.image_url = this.httpImageUrl(dto.imageUrl, 'Image URL');
    if (dto.imageAlt !== undefined) payload.image_alt = dto.imageAlt.trim() || null;
    if (dto.imageCredit !== undefined) payload.image_credit = dto.imageCredit.trim() || null;
    if (dto.imageSourceUrl !== undefined) payload.image_source_url = this.httpImageUrl(dto.imageSourceUrl, 'Image source URL');
    return payload;
  }

  @Get('tourist-places')
  async touristPlaces(@Req() request: AdminRequest) {
    const { data, error } = await this.client(request).from('tourist_places')
      .select('*').order('city').order('name');
    if (error) throw new BadRequestException(error.message);
    return data || [];
  }

  @Post('tourist-places')
  async createTouristPlace(@Req() request: AdminRequest, @Body() dto: TouristPlaceAdminDto) {
    const name = dto.name?.trim();
    const city = dto.city?.trim();
    const category = dto.category?.trim();
    if (!name || !city || !category) {
      throw new BadRequestException('Place name, city and category are required.');
    }
    const db = this.client(request);
    const payload = {
      ...this.touristPlacePayload(dto),
      name, city, category,
      description: dto.description?.trim() || '',
      is_active: dto.isActive ?? true,
      tags: dto.tags?.map(value => value.trim()).filter(Boolean) || [],
      nearby_facilities: dto.nearbyFacilities?.map(value => value.trim()).filter(Boolean) || [],
      estimated_visit_hours: dto.estimatedVisitHours ?? 1.5,
    };
    const { data, error } = await db.from('tourist_places').insert(payload).select('*').single();
    if (error || !data) throw new BadRequestException(error?.message || 'Destination could not be created.');
    await this.audit(db, request, 'tourist_place.created', 'tourist_place', String(data.id), { name, city, category });
    return data;
  }

  @Patch('tourist-places/:id')
  async updateTouristPlace(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() dto: TouristPlaceAdminDto,
  ) {
    const patch = this.touristPlacePayload(dto);
    if (!Object.keys(patch).length) throw new BadRequestException('Choose at least one destination field to update.');
    const db = this.client(request);
    const { data, error } = await db.from('tourist_places').update(patch).eq('id', id).select('*').maybeSingle();
    if (error || !data) throw new NotFoundException(error?.message || 'Destination not found.');
    await this.audit(db, request, 'tourist_place.updated', 'tourist_place', id, { fields: Object.keys(patch) });
    return data;
  }

  @Delete('tourist-places/:id')
  async removeTouristPlace(@Req() request: AdminRequest, @Param('id') id: string) {
    const db = this.client(request);
    const { data, error } = await db.from('tourist_places').update({ is_active: false })
      .eq('id', id).select('id,name,city,is_active').maybeSingle();
    if (error || !data) throw new NotFoundException(error?.message || 'Destination not found.');
    await this.audit(db, request, 'tourist_place.unpublished', 'tourist_place', id, { name: data.name, city: data.city });
    return { ...data, message: 'Destination removed from the public Explore catalogue.' };
  }

  @Post('tourist-places/:id/image')
  @UseInterceptors(FileInterceptor('image', {
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (_request, file, callback) => {
      const allowed = ['image/jpeg', 'image/png', 'image/webp'];
      if (!allowed.includes(file.mimetype)) {
        callback(new BadRequestException('Upload a JPG, PNG or WebP image.'), false);
        return;
      }
      callback(null, true);
    },
  }))
  async uploadTouristPlaceImage(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @UploadedFile() file: any,
  ) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose an image file before uploading.');
    const db = this.client(request);
    const { data: place, error: readError } = await db.from('tourist_places')
      .select('id,name,image_storage_path,image_alt').eq('id', id).maybeSingle();
    if (readError || !place) throw new NotFoundException(readError?.message || 'Destination not found.');

    const extension = file.mimetype === 'image/png' ? 'png' : file.mimetype === 'image/webp' ? 'webp' : 'jpg';
    const storage = db.storage.from('tourist-places');
    const path = id + '/' + randomUUID() + '.' + extension;
    const { data: uploaded, error: uploadError } = await storage.upload(path, file.buffer, {
      contentType: file.mimetype,
      cacheControl: '31536000',
      upsert: false,
    });
    if (uploadError || !uploaded) throw new BadRequestException(uploadError?.message || 'Image upload failed.');

    const imageUrl = storage.getPublicUrl(uploaded.path).data.publicUrl;
    const { data, error } = await db.from('tourist_places').update({
      image_url: imageUrl,
      image_storage_path: uploaded.path,
      image_alt: place.image_alt || place.name,
      image_credit: 'Uploaded by DRIVE administrator',
      image_source_url: null,
    }).eq('id', id).select('*').single();
    if (error || !data) {
      await storage.remove([uploaded.path]).catch(() => undefined);
      throw new BadRequestException(error?.message || 'Image was uploaded but could not be linked to the destination.');
    }
    if (place.image_storage_path) {
      const { error: cleanupError } = await storage.remove([place.image_storage_path]);
      if (cleanupError) console.error('[DRIVE Explore image cleanup]', cleanupError.message);
    }
    await this.audit(db, request, 'tourist_place.image_uploaded', 'tourist_place', id, { imagePath: uploaded.path });
    return data;
  }

  @Get('driver-applications')
  async applications(@Req() request: AdminRequest) {
    const db = this.client(request);
    const { data, error } = await db
      .from('driver_applications')
      .select('*,profiles:profiles!driver_applications_user_id_fkey(full_name,phone)')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new BadRequestException(error.message);
    return data || [];
  }

  @Patch('driver-applications/:id')
  async reviewApplication(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() dto: ReviewDto,
  ) {
    const db = this.client(request);
    if(dto.status==='approved'){
      const {data:application,error:applicationError}=await db.from('driver_applications').select('user_id').eq('id',id).maybeSingle();
      if(applicationError||!application)throw new NotFoundException(applicationError?.message||'Driver application not found.');
      const {data:documents,error:documentsError}=await db.from('driver_documents').select('document_type,verification_status').eq('driver_id',application.user_id).in('document_type',['license_front','license_back','national_id']);
      if(documentsError)throw new BadRequestException(documentsError.message);
      const approved=new Set((documents||[]).filter((d:any)=>d.verification_status==='approved').map((d:any)=>d.document_type));
      const missing=['license_front','license_back','national_id'].filter(type=>!approved.has(type));
      if(missing.length)throw new BadRequestException('Approve the required Driver documents first: '+missing.join(', ')+'.');
    }
    const { data, error } = await db.rpc('drive_admin_review_driver_application', {
      p_application_id: id,
      p_status: dto.status,
      p_rejection_reason: dto.rejection_reason || null,
    });
    if (error) throw new BadRequestException(error.message);
    await this.audit(db, request, dto.status === 'approved' ? 'driver.approved' : 'driver.rejected', 'driver_application', id, {
      status: dto.status,
      rejectionReason: dto.rejection_reason || null,
    });
    return data;
  }

  @Get('owner-applications')
  async ownerApplications(@Req() request: AdminRequest) {
    const db = this.client(request);
    const { data, error } = await db
      .from('vehicle_owner_applications')
      .select('*,profiles:profiles!vehicle_owner_applications_user_id_fkey(full_name,phone)')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new BadRequestException(error.message);
    return data || [];
  }

  @Patch('owner-applications/:id')
  async reviewOwnerApplication(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() dto: ReviewDto,
  ) {
    const db = this.client(request);
    if(dto.status==='approved'){
      const {data:application,error:applicationError}=await db.from('vehicle_owner_applications').select('user_id').eq('id',id).maybeSingle();
      if(applicationError||!application)throw new NotFoundException(applicationError?.message||'Vehicle Owner application not found.');
      const {data:documents,error:documentsError}=await db.from('owner_documents').select('document_type,verification_status').eq('owner_id',application.user_id).is('vehicle_id',null).in('document_type',['national_id','business_license']);
      if(documentsError)throw new BadRequestException(documentsError.message);
      const approved=new Set((documents||[]).filter((d:any)=>d.verification_status==='approved').map((d:any)=>d.document_type));
      const missing=['national_id','business_license'].filter(type=>!approved.has(type));
      if(missing.length)throw new BadRequestException('Approve the required Vehicle Owner documents first: '+missing.join(', ')+'.');
    }
    const { data, error } = await db.rpc('drive_admin_review_owner_application', {
      p_application_id: id,
      p_status: dto.status,
      p_rejection_reason: dto.rejection_reason || null,
    });
    if (error) throw new BadRequestException(error.message);
    await this.audit(db, request, dto.status === 'approved' ? 'owner.approved' : 'owner.rejected', 'vehicle_owner_application', id, {
      status: dto.status,
      rejectionReason: dto.rejection_reason || null,
    });
    return data;
  }

  @Get('vehicles')
  async vehicles(@Req() request: AdminRequest) {
    const db = this.client(request);
    const { data, error } = await db
      .from('vehicles')
      .select('*,owner:profiles!vehicles_owner_id_fkey(full_name,phone)')
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new BadRequestException(error.message);
    return Promise.all((data||[]).map(async row=>{
      const photo=row.photo_paths?.[0]?await db.storage.from('drive-vehicle-photos').createSignedUrl(row.photo_paths[0],600):null;
      return {...row,photo_url:photo?.data?.signedUrl||null};
    }));
  }

  @Patch('vehicles/:id')
  async verifyVehicle(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() dto: VehiclePhotoReviewDto,
  ) {
    const db = this.client(request);
    const { data: existing, error: readError } = await db
      .from('vehicles')
      .select('id,owner_id,verification_status,is_verified,photo_paths,photo_review_status')
      .eq('id', id)
      .maybeSingle();
    if (readError || !existing) throw new NotFoundException(readError?.message || 'Vehicle not found.');
    if(existing.photo_review_status!=='pending'||!existing.photo_paths?.[0]||existing.photo_paths[0]!==dto.photo_path){
      throw new BadRequestException('Vehicle photo changed or is not pending. Refresh and inspect the current photo.');
    }
    const approved = dto.status === 'approved';
    if(!approved&&!dto.rejection_reason?.trim())throw new BadRequestException('A photo rejection reason is required.');
    if(approved){
      if(dto.photo_matches_vehicle!==true)throw new BadRequestException('Confirm that the actual photo matches the vehicle details and registration.');
      const {data:preview,error:previewError}=await db.storage.from('drive-vehicle-photos').createSignedUrl(dto.photo_path,60);
      if(previewError||!preview?.signedUrl)throw new BadRequestException('The current photo cannot be reviewed.');
      const {data:registration,error:registrationError}=await db.from('owner_documents')
        .select('id').eq('owner_id',existing.owner_id).eq('vehicle_id',id)
        .eq('document_type','vehicle_registration').eq('verification_status','approved').limit(1);
      if(registrationError)throw new BadRequestException(registrationError.message);
      if(!registration?.length)throw new BadRequestException('Approve the vehicle registration document before approving this vehicle.');
    }
    const { data, error } = await db
      .from('vehicles')
      .update({
        ...(approved?{is_verified:true,verification_status:'approved',verification_rejection_reason:null}:existing.is_verified?{}:{is_verified:false,verification_status:'rejected',verification_rejection_reason:dto.rejection_reason}),
        photo_review_status: approved?'approved':'rejected',
        photo_rejection_reason: approved?null:dto.rejection_reason,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('photo_review_status','pending')
      .eq('photo_paths','{'+dto.photo_path+'}')
      .select('*')
      .maybeSingle();
    if (error || !data) throw new BadRequestException(error?.message || 'Vehicle review was already completed.');
    await this.audit(db, request, approved ? 'vehicle.approved' : 'vehicle.rejected', 'vehicle', id, {
      status: dto.status,
      rejectionReason: dto.rejection_reason || null,
      reviewedPhotoPath:dto.photo_path,photoMatchesVehicle:approved,
    });
    return data;
  }

  @Get('safety-alerts')
  async safetyAlerts(@Req() request: AdminRequest) {
    const db = this.client(request);
    const { data, error } = await db
      .from('safety_alerts')
      .select('id,user_id,ride_id,alert_type,message,latitude,longitude,status,created_at,resolved_at,profiles:profiles!safety_alerts_user_id_fkey(full_name,phone)')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw new BadRequestException(error.message);
    return data || [];
  }

  @Patch('safety-alerts/:id')
  async updateSafetyAlert(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() body: { status: string },
  ) {
    const db = this.client(request);
    if (!['acknowledged', 'resolved', 'false_alarm'].includes(body.status)) {
      throw new BadRequestException('Invalid safety alert status.');
    }
    const patch: Record<string, unknown> = { status: body.status };
    if (body.status === 'resolved' || body.status === 'false_alarm') patch.resolved_at = new Date().toISOString();
    const { data, error } = await db
      .from('safety_alerts')
      .update(patch)
      .eq('id', id)
      .in('status', ['open', 'acknowledged'])
      .select('*')
      .maybeSingle();
    if (error || !data) throw new BadRequestException(error?.message || 'Safety alert is already closed or was not found.');
    await this.audit(db, request, 'safety.' + body.status, 'safety_alert', id, { status: body.status });
    return data;
  }

  @Get('safety-alerts/:id/messages')
  async safetyAlertMessages(@Req() request: AdminRequest, @Param('id') id: string) {
    this.client(request);
    return this.safety.getAlertChat(request.user.id, request.user.accessToken, id, true);
  }

  @Post('safety-alerts/:id/messages')
  async sendSafetyAlertMessage(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() dto: SafetyAlertMessageDto,
  ) {
    this.client(request);
    return this.safety.sendAlertChatMessage(request.user.id, request.user.accessToken, id, dto.body, true);
  }

  @Get('payments')
  async payments(@Req() request: AdminRequest) {
    const db = this.client(request);
    const { data, error } = await db
      .from('payments')
      .select('*,payer:profiles!payments_user_id_fkey(full_name,phone)')
      .in('status', ['pending','paid'])
      .order('created_at', { ascending: false }).limit(200);
    if (error) throw new BadRequestException(error.message);
    // Ordinary ride cash collection stays with the assigned Driver.
    // If the Driver reports that cash was not received, surface the dispute here.
    return (data || []).filter(payment => {
      if(payment.status==='paid')return true;
      const method=String(payment.method||'').toLowerCase();
      const cashDispute=method==='cash'&&Boolean(payment.ride_id)
        &&payment.gateway_payload?.cashCollection?.driverResponse==='not_received';
      if(method==='cash'&&payment.ride_id)return cashDispute;
      if(['bkash','nagad'].includes(method))return Boolean(payment.provider_reference);
      return method==='card'&&payment.gateway_status==='risk_hold';
    });
  }

  @Patch('payments/:id')
  async updatePayment(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() dto: ReviewPaymentDto,
  ) {
    const db = this.client(request);
    const { data: payment, error: readError } = await db
      .from('payments')
      .select('id,user_id,ride_id,method,status,provider_reference,gateway_name,gateway_status,gateway_validation_id,receipt_number,gateway_payload')
      .eq('id', id)
      .maybeSingle();
    if (readError || !payment) throw new NotFoundException(readError?.message || 'Payment not found.');
    if (payment.status !== 'pending') throw new BadRequestException('Only pending payments can be reviewed.');
    const cashDispute=payment.method==='cash'&&Boolean(payment.ride_id)
      &&payment.gateway_payload?.cashCollection?.driverResponse==='not_received';
    if(payment.method==='cash'&&payment.ride_id&&!cashDispute){
      throw new ForbiddenException('Ordinary ride cash payments must be confirmed by the assigned Driver. Only a Driver-reported cash dispute can be reviewed by Admin.');
    }
    if (dto.status === 'paid') {
      const manualWalletReady=['bkash','nagad'].includes(String(payment.method).toLowerCase())&&Boolean(payment.provider_reference);
      const cashReady=payment.method==='cash'&&(!payment.ride_id||cashDispute);
      const verifiedRiskHold=payment.method==='card'&&payment.gateway_name==='sslcommerz'
        &&payment.gateway_status==='risk_hold'&&Boolean(payment.gateway_validation_id);
      if(!cashReady&&!manualWalletReady&&!verifiedRiskHold){
        throw new ForbiddenException(
          payment.method==='card'
            ?'This card payment cannot be manually approved unless SSLCOMMERZ validated it and placed it on risk hold.'
            :'A wallet payment can only be approved after the passenger submits its transaction reference.'
        );
      }
      if(verifiedRiskHold&&(!dto.adminNote||dto.adminNote.trim().length<8)){
        throw new BadRequestException('Add an administrator review note after checking the gateway and customer verification before releasing a risk-held payment.');
      }
    }
    if (dto.status === 'refunded') throw new BadRequestException('Refunds must be processed in the merchant portal before recording a refund in DRIVE.');
    const now=new Date().toISOString();
    const gatewayPayload={...(payment.gateway_payload||{}),adminReview:{
      note:dto.adminNote?.trim()||null,reviewedBy:request.user.id,reviewedAt:now,
    }};
    const patch:any={status:dto.status,updated_at:now,gateway_payload:gatewayPayload};
    if(dto.status==='paid'){
      patch.paid_at=now;
      patch.receipt_number=payment.receipt_number||'DRIVE-'+now.slice(0,10).replace(/-/g,'')+'-'+randomUUID().replace(/-/g,'').slice(0,8).toUpperCase();
      if(payment.gateway_status==='risk_hold')patch.gateway_status='ADMIN_APPROVED_RISK_HOLD';
    }else if(payment.gateway_name==='sslcommerz'){
      patch.gateway_status='ADMIN_MARKED_FAILED';
    }
    const { data, error } = await db
      .from('payments')
      .update(patch)
      .eq('id', id)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    if (error || !data) throw new BadRequestException(error?.message || 'Payment status could not be updated.');
    await this.audit(db, request, 'payment.' + dto.status, 'payment', id, {
      status:dto.status,method:payment.method,transactionReferenceSubmitted:Boolean(payment.provider_reference),
      gatewayStatus:payment.gateway_status,adminNote:dto.adminNote?.trim()||null,
    });
    const {error:notificationError}=await db.rpc('drive_admin_notify_payment_status',{
      p_payment_id:id,p_status:dto.status,p_note:dto.adminNote?.trim()||null,
    });
    if(notificationError)console.error('[DRIVE payment notification]',notificationError.message);
    return data;
  }

  @Get('users')
  async users(@Req() request: AdminRequest) {
    const db = this.client(request);
    const { data, error } = await db
      .from('profiles')
      .select('id,full_name,phone,role,is_verified,is_active,created_at')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw new BadRequestException(error.message);
    return data || [];
  }

  @Patch('users/:id/status')
  async updateUserStatus(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() body: UserStatusDto,
  ) {
    const db = this.client(request);
    if (typeof body.is_active !== 'boolean') throw new BadRequestException('is_active must be true or false.');
    if (id === request.user.id) throw new ForbiddenException('You cannot suspend your own administrator account.');
    const { data: target, error: readError } = await db
      .from('profiles')
      .select('id,role,is_active')
      .eq('id', id)
      .maybeSingle();
    if (readError || !target) throw new NotFoundException(readError?.message || 'User not found.');
    if (target.role === 'admin') throw new ForbiddenException('Administrator accounts cannot be suspended from this screen.');
    const { data, error } = await db
      .from('profiles')
      .update({ is_active: body.is_active, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id,full_name,phone,role,is_verified,is_active,created_at')
      .maybeSingle();
    if (error || !data) throw new BadRequestException(error?.message || 'Account status could not be updated.');
    await this.audit(db, request, body.is_active ? 'user.reactivated' : 'user.suspended', 'profile', id, {
      role: target.role,
      isActive: body.is_active,
    });
    return data;
  }

  @Get('rides')
  async rides(@Req() request: AdminRequest) {
    const db = this.client(request);
    const [{ data: requests, error: requestError }, { data: rides, error: ridesError }] = await Promise.all([
      db.from('ride_requests')
        .select('id,passenger_id,pickup_label,destination_label,requested_vehicle,seats_requested,is_shared,women_safety_preference,estimated_distance_km,estimated_duration_minutes,estimated_fare,currency,status,created_at,updated_at,profiles:profiles!ride_requests_passenger_id_fkey(full_name,phone)')
        .order('created_at', { ascending: false }).limit(100),
      db.from('rides')
        .select('id,request_id,driver_id,vehicle_id,status,accepted_at,started_at,completed_at,actual_fare,profiles:profiles!rides_driver_id_fkey(full_name,phone)')
        .order('created_at', { ascending: false }).limit(100),
    ]);
    if (requestError) throw new BadRequestException(requestError.message);
    if (ridesError) throw new BadRequestException(ridesError.message);
    const byRequest = new Map((rides || []).map((ride: any) => [ride.request_id, ride]));
    return (requests || []).map((item: any) => ({ ...item, ride: byRequest.get(item.id) || null }));
  }

  @Get('ride-activity')
  async rideActivity(
    @Req() request: AdminRequest,
    @Query('rideId') rideId?: string,
    @Query('requestId') requestId?: string,
  ) {
    const db=this.client(request);
    let query=db.from('ride_activity_events')
      .select('id,request_id,ride_id,actor_id,actor_role,action,from_status,to_status,reason,metadata,created_at,actor:profiles!ride_activity_events_actor_id_fkey(full_name)')
      .order('created_at',{ascending:false}).limit(200);
    if(rideId)query=query.eq('ride_id',rideId);
    if(requestId)query=query.eq('request_id',requestId);
    const {data,error}=await query;
    if(error)throw new BadRequestException(error.message);
    return data||[];
  }

  @Patch('rides/:id')
  async cancelRide(@Req()request:AdminRequest,@Param('id')id:string,@Body()dto:AdminRideActionDto){
    const db=this.client(request);
    const {data,error}=await db.rpc('drive_admin_cancel_ride',{p_request_id:id,p_reason:dto.reason.trim()});
    if(error)throw new BadRequestException(error.message);
    await this.audit(db,request,'ride.admin_cancelled','ride_request',id,{
      reason:dto.reason.trim(),rideId:data?.rideId||null,
    });
    return data;
  }

  @Get('rental-bookings')
  async rentalBookings(@Req() request: AdminRequest) {
    const db = this.client(request);
    const { data, error } = await db
      .from('rental_bookings')
      .select('id,vehicle_id,renter_id,start_at,end_at,total_amount,currency,status,pickup_note,owner_note,created_at,updated_at,vehicles:vehicles!rental_bookings_vehicle_id_fkey(make,model,plate_number,city,owner_id),renter:profiles!rental_bookings_renter_id_fkey(full_name,phone)')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw new BadRequestException(error.message);
    return data || [];
  }

  @Patch('rental-bookings/:id')
  async updateRentalBooking(
    @Req() request: AdminRequest,
    @Param('id') id: string,
    @Body() body: RentalReviewDto,
  ) {
    const db = this.client(request);
    const { data: booking, error: readError } = await db
      .from('rental_bookings')
      .select('id,status')
      .eq('id', id)
      .maybeSingle();
    if (readError || !booking) throw new NotFoundException(readError?.message || 'Rental booking not found.');
    const allowed: Record<string, string[]> = {
      pending: ['approved', 'rejected', 'cancelled'],
      approved: ['cancelled'],
      active: ['completed', 'cancelled'],
    };
    if (!allowed[booking.status]?.includes(body.status)) {
      throw new BadRequestException('This rental booking cannot move from ' + booking.status + ' to ' + body.status + '.');
    }
    const { data, error } = await db
      .from('rental_bookings')
      .update({ status: body.status, updated_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', booking.status)
      .select('*')
      .maybeSingle();
    if (error || !data) throw new BadRequestException(error?.message || 'Rental booking status could not be updated.');
    await this.audit(db, request, 'rental.' + body.status, 'rental_booking', id, {
      previousStatus: booking.status,
      status: body.status,
    });
    return data;
  }

  @Get('audit-logs')
  async auditLogs(@Req() request: AdminRequest) {
    const db = this.client(request);
    const { data, error } = await db
      .from('admin_audit_logs')
      .select('id,admin_id,action,entity_type,entity_id,details,created_at,admin:profiles!admin_audit_logs_admin_id_fkey(full_name)')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error) throw new BadRequestException(error.message);
    return data || [];
  }
}
