import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const root=process.cwd();
const frontend=path.join(root,'frontend');
const failures=[];
const pages=[];
const scripts=[];

function walk(dir){
  for(const entry of readdirSync(dir)){
    const full=path.join(dir,entry);
    if(statSync(full).isDirectory())walk(full);
    else if(full.endsWith('.html'))pages.push(full);
    else if(full.endsWith('.js'))scripts.push(full);
  }
}
function localAssetExists(page,rawUrl){
  const clean=rawUrl.split('?')[0].split('#')[0];
  if(!clean||clean.startsWith('//')||clean.startsWith('#')||/^[a-z][a-z0-9+.-]*:/i.test(clean))return true;
  const candidate=clean.startsWith('/')
    ?path.join(frontend,clean.slice(1))
    :path.resolve(path.dirname(page),clean);
  return existsSync(candidate);
}

if(!existsSync(frontend))failures.push('Missing frontend/ assets directory.');
const driveLogoPath=path.join(frontend,'assets','drive-logo.svg');
const driveFaviconPath=path.join(frontend,'assets','drive-favicon.svg');
if(!existsSync(driveLogoPath))failures.push('Missing DRIVE header logo SVG.');
else{
  const logo=readFileSync(driveLogoPath,'utf8');
  if(!logo.includes('<title id="title">DRIVE</title>')||!logo.includes('>DRIVE</text>'))failures.push('DRIVE logo SVG must include the accessible brand title and wordmark.');
}
if(!existsSync(driveFaviconPath))failures.push('Missing DRIVE browser favicon SVG.');
if(!existsSync(path.join(root,'backend','src','worker.ts')))failures.push('Missing Cloudflare Worker entrypoint.');
if(!existsSync(path.join(root,'backend','src','database','database.service.ts')))failures.push('Missing Supabase database adapter.');
const configPath=path.join(root,'wrangler.jsonc');
if(!existsSync(configPath))failures.push('Missing wrangler.jsonc deployment configuration.');
else{
  try{
    const config=JSON.parse(readFileSync(configPath,'utf8'));
    if(config.main!=='backend/src/worker.ts')failures.push('wrangler.jsonc must point to backend/src/worker.ts.');
    if(config.assets?.directory!=='./frontend')failures.push('Cloudflare Worker assets directory must be ./frontend.');
    if(!config.assets?.run_worker_first?.includes('/api/*'))failures.push('Worker must handle /api/* before static asset fallback.');
    if(config.ai?.binding!=='AI')failures.push('Cloudflare Worker must bind Workers AI as AI.');

  }catch(error){failures.push('wrangler.jsonc is not valid JSON: '+error.message);}
}
if(existsSync(path.join(root,'vercel.json')))failures.push('Legacy Vercel deployment config must be removed.');
if(existsSync(path.join(root,'api','[...path].js')))failures.push('Legacy Vercel API catch-all must be removed.');

// Ride booking must still show useful estimates when public routing or fare APIs are unavailable.
const homeRidePath=path.join(frontend,'js','home.js');
const driveCssPath=path.join(frontend,'css','drive.css');
if(!existsSync(homeRidePath))failures.push('Missing customer ride booking script.');
else{
  const homeRide=readFileSync(homeRidePath,'utf8');
  for(const token of ['FALLBACK_FARE_RATES','approximateRoute','haversineKm','fallbackFare','/fare/estimate']){
    if(!homeRide.includes(token))failures.push('Customer ride fare workflow is missing '+token+'.');
  }
  if(!homeRide.includes("source:'fallback'"))failures.push('Customer ride fare workflow must mark fallback estimates as approximate.');
}
if(!existsSync(driveCssPath)||!readFileSync(driveCssPath,'utf8').includes('.route-summary[hidden]{display:none!important}')){
  failures.push('Hidden route summary must not display placeholder dashes before route calculation.');
}

// Driver dispatch must be isolated by the vehicle approved on the driver's application.
const ridesServiceDispatchPath=path.join(root,'backend','src','rides','rides.service.ts');
const secureClaimMigrationPath=path.join(root,'supabase','migrations','20261128183638_drive_secure_ride_claim_and_vehicle_matching.sql');
if(!existsSync(ridesServiceDispatchPath))failures.push('Missing driver request dispatch service.');
else{
  const ridesDispatch=readFileSync(ridesServiceDispatchPath,'utf8');
  for(const token of [
    "const driverVehicle=String(application.requested_vehicle_type||'').trim().toLowerCase();",
    "String(request.requested_vehicle||'').trim().toLowerCase()===driverVehicle",
    "drive_nearby_ride_requests"
  ]){
    if(!ridesDispatch.includes(token))failures.push('Driver request feed is missing exact approved-vehicle filtering: '+token);
  }
}
if(!existsSync(secureClaimMigrationPath))failures.push('Missing secure atomic ride-claim and vehicle-matching migration.');
else{
  const secureClaim=readFileSync(secureClaimMigrationPath,'utf8');
  for(const token of [
    'private.drive_claim_request',
    'security definer',
    'security invoker',
    'v_driver_vehicle is distinct from v_request.requested_vehicle',
    'rides_authorized_insert',
    'ride_requests_update'
  ]){
    if(!secureClaim.toLowerCase().includes(token.toLowerCase()))failures.push('Ride-claim migration is missing '+token+'.');
  }
}
const claimMathFixPath=path.join(root,'supabase','migrations','20261128183834_drive_secure_ride_claim_math_fix.sql');
if(!existsSync(claimMathFixPath))failures.push('Missing follow-up migration for the secure claim distance expression.');
else{
  const claimMathFix=readFileSync(claimMathFixPath,'utf8');
  if(claimMathFix.includes('pg_catalog.least')||claimMathFix.includes('pg_catalog.greatest'))failures.push('LEAST/GREATEST must remain unqualified PostgreSQL expressions.');
  if(!claimMathFix.includes('least(1.0, greatest(0.0,'))failures.push('Secure claim distance must clamp the haversine expression.');
}

// Starting a trip must not fail on duplicate notification keys or GPS history grants.
const startTripFixPath=path.join(root,'supabase','migrations','20261129120000_drive_fix_start_trip_notifications_and_gps_history_grants.sql');
if(!existsSync(startTripFixPath))failures.push('Missing Start Trip notification/GPS-history migration.');
else{
  const startTripFix=readFileSync(startTripFixPath,'utf8').toLowerCase();
  for(const token of [
    'grant select, insert on table public.trip_location_history to authenticated',
    'create or replace function public.drive_notify_ride_passenger()',
    'on conflict (user_id,type,entity_id) where entity_id is not null',
    'read_at=null',
    'created_at=now()'
  ]){
    if(!startTripFix.includes(token.toLowerCase()))failures.push('Start Trip migration is missing '+token+'.');
  }
}

// Course-project trip completion, two-method ride payments, and cancellation fee workflow.
const demoPaymentMigrationPath=path.join(root,'supabase','migrations','20261129130000_drive_manual_demo_payment_and_driver_cash_confirmation.sql');
if(!existsSync(demoPaymentMigrationPath))failures.push('Missing driver cash payment confirmation migration.');
else{
  const demoPaymentMigration=readFileSync(demoPaymentMigrationPath,'utf8').toLowerCase();
  for(const token of [
    'private.drive_driver_cash_payments()',
    'private.drive_driver_confirm_cash_payment(p_payment_id uuid)',
    "p.method='cash'",
    "r.driver_id=v_driver",
    "set status='paid'",
    "'payment_paid'",
    'security invoker',
    'grant execute on function public.drive_driver_confirm_cash_payment(uuid) to authenticated'
  ]){
    if(!demoPaymentMigration.includes(token.toLowerCase()))failures.push('Demo payment migration is missing '+token+'.');
  }
}
const demoRidesServicePath=path.join(root,'backend','src','rides','rides.service.ts');
if(!existsSync(demoRidesServicePath))failures.push('Missing ride service for manual demo completion.');
else{
  const demoRidesService=readFileSync(demoRidesServicePath,'utf8');
  const statusStart=demoRidesService.indexOf('async updateStatus(');
  const fareStart=demoRidesService.indexOf('async finalizeFare(',statusStart);
  const statusBlock=demoRidesService.slice(statusStart,fareStart);
  const fareBlock=demoRidesService.slice(fareStart,demoRidesService.indexOf('async updateLocation(',fareStart));
  if(statusStart<0||fareStart<0||statusBlock.includes('150 metres')||statusBlock.includes(".from('trip_locations')"))failures.push('Driver manual completion must not be blocked by GPS/geofence checks.');
  if(!fareBlock.includes("fareSource:'server_calculated_booking_estimate'")||!fareBlock.includes('p_actual_fare:finalFare'))failures.push('Final payable fare must use the server-calculated booking estimate.');
}
const paymentServicePath=path.join(root,'backend','src','payments','payments.service.ts');
const paymentControllerPath=path.join(root,'backend','src','payments','payments.controller.ts');
const customerDashboardPath=path.join(frontend,'dashboard.html');
const customerDashboardScriptPath=path.join(frontend,'js','dashboard.js');
const driverDashboardScriptPath=path.join(frontend,'js','driver.js');
const adminControllerPath=path.join(root,'backend','src','admin','admin.controller.ts');
const runtimeConfigPath=path.join(root,'backend','src','config','runtime-config.ts');
if(!existsSync(runtimeConfigPath)||!readFileSync(runtimeConfigPath,'utf8').includes("DRIVE_BKASH_NUMBER"))failures.push('bKash merchant number must be supplied through DRIVE_BKASH_NUMBER.');
const workerPath=path.join(root,'backend','src','worker.ts');
if(!existsSync(workerPath)||!readFileSync(workerPath,'utf8').includes('driveBkashNumber: bindings.DRIVE_BKASH_NUMBER'))failures.push('Cloudflare Worker must pass DRIVE_BKASH_NUMBER into the runtime config.');
if(!existsSync(paymentServicePath)||!readFileSync(paymentServicePath,'utf8').includes("number:'018XXXXXXXX'"))failures.push('Nagad demo placeholder should remain isolated from ride payment choices.');
if(!existsSync(paymentServicePath)||!readFileSync(paymentServicePath,'utf8').includes('Ride payments support only bKash or Cash Upon Arrival.'))failures.push('Ride payment API must enforce only bKash or Cash Upon Arrival.');
if(!existsSync(paymentServicePath)||!readFileSync(paymentServicePath,'utf8').includes("rideMethods:"))failures.push('Payment methods response must expose the restricted ride payment choices.');

if(!existsSync(paymentControllerPath)||!readFileSync(paymentControllerPath,'utf8').includes("@Get('driver-cash')"))failures.push('Driver cash payment listing endpoint is missing.');
if(!existsSync(paymentControllerPath)||!readFileSync(paymentControllerPath,'utf8').includes("@Post(':id/cash-received')"))failures.push('Driver cash receipt confirmation endpoint is missing.');
if(!existsSync(paymentControllerPath)||!readFileSync(paymentControllerPath,'utf8').includes("@Post(':id/cash-paid')"))failures.push('Customer cash-paid report endpoint is missing.');
if(!existsSync(paymentControllerPath)||!readFileSync(paymentControllerPath,'utf8').includes("@Post(':id/cash-not-received')"))failures.push('Driver cash non-receipt report endpoint is missing.');
if(!existsSync(customerDashboardPath))failures.push('Missing customer ride payment dialog.');
else{
  const paymentDialog=readFileSync(customerDashboardPath,'utf8').split('<dialog id="paymentDialog"')[1]?.split('</dialog>')[0]||'';
  if(!paymentDialog.includes('id="paymentMethod"')||!paymentDialog.includes('id="paymentMethodWrap"')||!paymentDialog.includes('value="bkash"')||!paymentDialog.includes('value="cash"'))failures.push('Destination payment dialog must offer bKash or cash only after arrival.');
  if(paymentDialog.includes('value="nagad"')||paymentDialog.includes('Nagad'))failures.push('Ride payment dialog must not offer Nagad.');
  if(paymentDialog.includes('id="closePayment"'))failures.push('Mandatory payment dialog must not expose a close button.');
  if(!paymentDialog.includes('aria-modal="true"')||!paymentDialog.includes('payment-required-banner'))failures.push('Destination payment dialog must be mandatory and clearly marked.');
  if(!paymentDialog.includes('id="copyWalletNumber"'))failures.push('bKash payment dialog must provide a copy-number control.');
  if(!paymentDialog.includes('paymentWalletDetails'))failures.push('Wallet payment dialog must display the configured merchant number.');
}
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes('A DRIVE administrator will call you and verify the transfer manually.'))failures.push('Customer dashboard must show manual wallet verification status.');
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes("addEventListener('cancel',event=>event.preventDefault())"))failures.push('Customer must not be able to dismiss the mandatory destination payment dialog.');
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes('syncMandatoryPayment(rides)'))failures.push('Customer dashboard must automatically open the required payment dialog after arrival.');
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes('/cash-paid'))failures.push('Customer must be able to report that cash was handed to the Driver.');
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes('I have paid cash'))failures.push('Cash Upon Arrival must show a customer-paid confirmation action.');
const paymentCssPath=path.join(frontend,'css','drive.css');
if(!existsSync(paymentCssPath)||!readFileSync(paymentCssPath,'utf8').includes('[hidden]{display:none !important}'))failures.push('Hidden payment controls must remain hidden despite component display styles.');
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes('cancellationFeePercent'))failures.push('Customer cancellation UI must disclose the percentage fee before sending the request.');
const bookingPagePath=path.join(frontend,'index.html');
if(!existsSync(bookingPagePath)||readFileSync(bookingPagePath,'utf8').includes('id="bookingPaymentMethod"'))failures.push('Ride booking must not ask for a payment method before driver acceptance and destination arrival.');
if(!existsSync(bookingPagePath)||!readFileSync(bookingPagePath,'utf8').includes('only after your trip reaches its destination'))failures.push('Ride booking must explain that payment choice is deferred until arrival.');
const bookingPaymentMigrationPath=path.join(root,'supabase','migrations','20261129150000_drive_booking_payment_and_cancellation_fee.sql');
const deferredPaymentMigrationPath=path.join(root,'supabase','migrations','20261128204444_drive_defer_ride_payment_method_until_completion.sql');
if(!existsSync(deferredPaymentMigrationPath))failures.push('Missing deferred ride payment selection migration.');
else{
  const deferredPaymentMigration=readFileSync(deferredPaymentMigrationPath,'utf8').toLowerCase();
  for(const token of ['alter column payment_method drop not null','alter column payment_method drop default','passenger chooses bkash or cash after destination arrival']){
    if(!deferredPaymentMigration.includes(token))failures.push('Deferred payment migration is missing '+token+'.');
  }
}

if(!existsSync(bookingPaymentMigrationPath))failures.push('Missing booking payment and cancellation fee migration.');
else{
  const bookingPaymentMigration=readFileSync(bookingPaymentMigrationPath,'utf8').toLowerCase();
  for(const token of ['payment_method text not null default','cancellation_fee_percent numeric(5,2) not null default 20','private.drive_driver_cash_payments()','purpose', 'cancellation_fee']){
    if(!bookingPaymentMigration.includes(token.toLowerCase()))failures.push('Booking payment migration is missing '+token+'.');
  }
}

if(!existsSync(customerDashboardScriptPath)||readFileSync(customerDashboardScriptPath,'utf8').includes('ensureCompletedRidePayments'))failures.push('Completed rides must not auto-create a payment before the passenger chooses a method.');
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes("Choose bKash or Cash Upon Arrival to continue."))failures.push('Customer must choose a payment method in the post-arrival dialog.');
const rideServicePath=path.join(root,'backend','src','rides','rides.service.ts');
const rideControllerPath=path.join(root,'backend','src','rides','rides.controller.ts');
if(!existsSync(rideServicePath)||!readFileSync(rideServicePath,'utf8').includes('payment_method:null'))failures.push('New ride requests must leave payment_method unset.');
if(!existsSync(rideControllerPath)||!readFileSync(rideControllerPath,'utf8').includes("@Post('estimate')"))failures.push('Explore must use the authenticated server-side ride fare estimate endpoint.');
const exploreFareUiPath=path.join(frontend,'explore.html');
const exploreFareScriptPath=path.join(frontend,'js','explore.js');
if(!existsSync(exploreFareUiPath)||!readFileSync(exploreFareUiPath,'utf8').includes('id="exploreFarePreview"'))failures.push('Explore must display the estimated total fare before requesting a ride.');
if(!existsSync(exploreFareScriptPath)||!readFileSync(exploreFareScriptPath,'utf8').includes("driveRequest('/rides/estimate'"))failures.push('Explore fare preview must use the server-calculated estimate.');
const sharedApiPath=path.join(frontend,'js','api.js');
if(!existsSync(sharedApiPath)||!readFileSync(sharedApiPath,'utf8').includes('drive_currency_rates'))failures.push('All DRIVE pages must share cached multi-currency fare formatting.');

if(!existsSync(driverDashboardScriptPath)||!readFileSync(driverDashboardScriptPath,'utf8').includes('/payments/driver-cash'))failures.push('Driver dashboard must list pending cash collections.');
if(!existsSync(driverDashboardScriptPath)||!readFileSync(driverDashboardScriptPath,'utf8').includes('/cash-received'))failures.push('Driver dashboard must confirm cash received.');
if(!existsSync(driverDashboardScriptPath)||!readFileSync(driverDashboardScriptPath,'utf8').includes('/cash-not-received'))failures.push('Driver dashboard must report cash not received.');
if(!existsSync(driverDashboardScriptPath)||!readFileSync(driverDashboardScriptPath,'utf8').includes('customer_reported_paid===true'))failures.push('Driver cash prompt must wait for the customer paid report.');
if(!existsSync(adminControllerPath)||!readFileSync(adminControllerPath,'utf8').includes("if(method==='cash'&&payment.ride_id)return cashDispute"))failures.push('Admin payment queue must include only Driver-reported ride cash disputes.');
if(!existsSync(adminControllerPath)||!readFileSync(adminControllerPath,'utf8').includes('Only a Driver-reported cash dispute can be reviewed by Admin.'))failures.push('Admins must not review ordinary ride cash payments.');
if(!existsSync(adminControllerPath)||!readFileSync(adminControllerPath,'utf8').includes("const cashReady=payment.method==='cash'&&(!payment.ride_id||cashDispute);"))failures.push('Admin cash approval must remain limited to rental cash or a Driver-reported dispute.');
const cashWorkflowMigrationPath=path.join(root,'supabase','migrations','20261128203908_drive_cash_customer_report_and_driver_dispute.sql');
if(!existsSync(cashWorkflowMigrationPath))failures.push('Missing customer cash-paid and Driver non-receipt workflow migration.');
else{
  const cashWorkflowMigration=readFileSync(cashWorkflowMigrationPath,'utf8').toLowerCase();
  for(const token of ['private.drive_customer_report_cash_paid','private.drive_driver_cash_payments()','private.drive_driver_report_cash_not_received','customerreportedpaid','driverresponse','cash payment dispute requires review']){
    if(!cashWorkflowMigration.includes(token.toLowerCase()))failures.push('Cash confirmation migration is missing '+token+'.');
  }
}




// Demo ride tracking, vehicle-aware animation, in-app alerts and private trip sharing.
const tripMapScriptPath=path.join(frontend,'js','trip-map.js');
const tripExperienceCssPath=path.join(frontend,'css','trip-experience.css');
const rideNotificationsPath=path.join(frontend,'js','ride-notifications.js');
const sharedTripScriptPath=path.join(frontend,'js','shared-trip.js');
const sharedTripPagePath=path.join(frontend,'shared-trip.html');
const passengerPagePath=path.join(frontend,'dashboard.html');
const driverPagePath=path.join(frontend,'driver.html');
const safetyServicePath=path.join(root,'backend','src','safety','safety.service.ts');
const safetyControllerPath=path.join(root,'backend','src','safety','safety.controller.ts');
const tripTrackingMigrationPath=path.join(root,'supabase','migrations','20261129150000_drive_demo_trip_tracking_and_share.sql');
if(!existsSync(tripMapScriptPath))failures.push('Missing reusable animated vehicle map module.');
else{
  const tripMap=readFileSync(tripMapScriptPath,'utf8');
  for(const token of ["car:'🚗'","bike:'🏍️'","cng:'🛺'",'startDemo','moveTo'])if(!tripMap.includes(token))failures.push('Vehicle map module is missing '+token+'.');
  if(!tripMap.includes("if(status==='requested')"))failures.push('Pending ride requests must animate a nearby demo vehicle while searching for a driver.');
}
if(!existsSync(tripExperienceCssPath)||!readFileSync(tripExperienceCssPath,'utf8').includes('.drive-vehicle-marker'))failures.push('Missing animated trip marker styles.');
if(!existsSync(rideNotificationsPath)||!readFileSync(rideNotificationsPath,'utf8').includes('driveNotifyRide'))failures.push('Ride event popup and sound system is missing.');
if(!existsSync(passengerPagePath)||!readFileSync(passengerPagePath,'utf8').includes('id="shareActiveTrip"'))failures.push('Passenger dashboard is missing the live trip share action.');
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes("ride.status==='requested'"))failures.push('Passenger dashboard must show the demo driver-search animation while a ride request is pending.');
if(!existsSync(driverPagePath)||!readFileSync(driverPagePath,'utf8').includes('id="driverTripMap"'))failures.push('Driver dashboard is missing its active trip map.');
if(!existsSync(sharedTripPagePath)||!readFileSync(sharedTripPagePath,'utf8').includes('id="sharedTripMap"'))failures.push('Private shared-trip page is missing its map.');
if(!existsSync(sharedTripScriptPath)||!readFileSync(sharedTripScriptPath,'utf8').includes('data.driverLocation'))failures.push('Shared-trip page must show the driver vehicle location when available.');
if(!existsSync(safetyServicePath)||!readFileSync(safetyServicePath,'utf8').includes('async shareRide('))failures.push('Backend private trip-sharing endpoint is missing.');
if(!existsSync(safetyServicePath)||!readFileSync(safetyServicePath,'utf8').includes("from('trip_shares').delete()"))failures.push('Creating a replacement trip-share link must revoke the previous token.');
if(!existsSync(safetyControllerPath)||!readFileSync(safetyControllerPath,'utf8').includes("@Post('rides/:rideId/share')"))failures.push('Backend route for creating a trip-share link is missing.');
if(!existsSync(demoRidesServicePath)||!readFileSync(demoRidesServicePath,'utf8').includes('vehicleType:request.requested_vehicle'))failures.push('Ride tracking API must return the requested vehicle type.');
if(!existsSync(tripTrackingMigrationPath)||!readFileSync(tripTrackingMigrationPath,'utf8').includes("'driverLocation'"))failures.push('Shared-trip database function must expose the current driver marker.');

// Keep ride cancellation on the audited role-checked RPC path.
const ridesServicePath=path.join(root,'backend','src','rides','rides.service.ts');
const driverUiPath=path.join(frontend,'js','driver.js');
const cancellationMigrationPath=path.join(root,'supabase','migrations','20261128044619_drive_authorized_driver_midtrip_cancellation.sql');
const customerCancellationMigrationPath=path.join(root,'supabase','migrations','20261128045317_drive_customer_driver_cancellation_and_guard_null_safety.sql');
if(!existsSync(ridesServicePath))failures.push('Missing rides service cancellation workflow.');
else{
  const ridesService=readFileSync(ridesServicePath,'utf8');
  if(!ridesService.includes("if(!['passenger','driver','vehicle_owner'].includes(role))"))failures.push('Customer cancellation must allow only Passenger, Driver or Vehicle Owner roles before the database participant check.');
  if(!ridesService.includes("matched:['driver_arriving'],driver_arriving:['in_progress'],in_progress:['completed']"))failures.push('Direct ride status updates must not bypass the reasoned cancellation RPC.');
}
if(!existsSync(driverUiPath)||!readFileSync(driverUiPath,'utf8').includes("['matched','driver_arriving','in_progress'].includes(status)"))failures.push('Assigned Driver cancellation UI must support active-trip ending.');
if(!existsSync(customerCancellationMigrationPath)||!readFileSync(customerCancellationMigrationPath,'utf8').includes('drive_require_cancel_rpc'))failures.push('Missing database guard for reasoned ride cancellation.');
if(!existsSync(customerCancellationMigrationPath)||!readFileSync(customerCancellationMigrationPath,'utf8').includes("'driver'::public.drive_role"))failures.push('Missing database permission for Driver-as-customer cancellation.');
const rlsOptimizationPath=path.join(root,'supabase','migrations','20261128045610_drive_rls_policy_initplan_optimization.sql');
if(!existsSync(rlsOptimizationPath)||!readFileSync(rlsOptimizationPath,'utf8').includes('auth.uid()'))failures.push('Missing RLS policy initplan optimization migration.');
const profileUiPath=path.join(frontend,'profile.html');
const profileScriptPath=path.join(frontend,'js','profile.js');
const exploreUiPath=path.join(frontend,'explore.html');
const exploreScriptPath=path.join(frontend,'js','explore.js');
const receiptUiPath=path.join(frontend,'payment-result.html');
const receiptScriptPath=path.join(frontend,'js','payment-result.js');
if(!existsSync(profileUiPath)||!readFileSync(profileUiPath,'utf8').includes('profileLanguage'))failures.push('Profile must expose the saved language preference.');
if(!existsSync(profileScriptPath)||!readFileSync(profileScriptPath,'utf8').includes('preferred_language'))failures.push('Profile must persist preferred_language.');
if(!existsSync(exploreUiPath)||!readFileSync(exploreUiPath,'utf8').includes('exploreLanguage'))failures.push('Tourist Mode must expose English/Bangla language selection.');
if(!existsSync(exploreScriptPath)||!readFileSync(exploreScriptPath,'utf8').includes("bn:"))failures.push('Tourist Mode must include Bangla interface labels.');
if(!existsSync(receiptUiPath)||!readFileSync(receiptUiPath,'utf8').includes('printReceipt'))failures.push('Confirmed payment receipt must be printable.');
if(!existsSync(receiptScriptPath)||!readFileSync(receiptScriptPath,'utf8').includes('window.print()'))failures.push('Printable receipt action must be wired.');

if(existsSync(frontend))walk(frontend);
for(const page of pages){
  const html=readFileSync(page,'utf8');
  if(!html.includes('assets/drive-favicon.svg'))failures.push('Missing DRIVE favicon on '+path.relative(root,page)+'.');
  if(html.includes('class="brand"')&&!html.includes('class="brand-logo"'))failures.push('Missing DRIVE logo in brand header on '+path.relative(root,page)+'.');
}
let assetCount=0;
for(const page of pages){
  const html=readFileSync(page,'utf8');
  const refs=[
    ...[...html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m=>m[1]),
    ...[...html.matchAll(/<link\b[^>]*\bhref=["']([^"']+)["']/gi)].map(m=>m[1]),
    ...[...html.matchAll(/<img\b[^>]*\bsrc=["']([^"']+)["']/gi)].map(m=>m[1]),
  ];
  for(const ref of refs){
    assetCount++;
    if(!localAssetExists(page,ref))failures.push('Missing local asset referenced by '+path.relative(root,page)+': '+ref);
  }
}
for(const file of scripts){
  const result=spawnSync(process.execPath,['--check',file],{encoding:'utf8'});
  if(result.status!==0)failures.push('JavaScript syntax check failed for '+path.relative(root,file)+': '+(result.stderr||result.stdout||'unknown parser error').trim());
}
// DRIVE AI Phase 1: authenticated tool-using travel assistant with explicit confirmation.
const assistantPagePath=path.join(frontend,'assistant.html');
const assistantScriptPath=path.join(frontend,'js','assistant.js');
const assistantServicePath=path.join(root,'backend','src','assistant','assistant.service.ts');
const assistantControllerPath=path.join(root,'backend','src','assistant','assistant.controller.ts');
const assistantModulePath=path.join(root,'backend','src','assistant','assistant.module.ts');
const aiMigrationPath=path.join(root,'supabase','migrations','20261129170000_drive_ai_assistant_phase1.sql');
const aiSecurityMigrationPath=path.join(root,'supabase','migrations','20261129171500_drive_ai_private_rpc_wrappers.sql');
if(!existsSync(assistantPagePath))failures.push('Missing DRIVE AI customer page.');
if(!existsSync(assistantScriptPath))failures.push('Missing DRIVE AI chat client.');
if(!existsSync(assistantServicePath))failures.push('Missing DRIVE AI backend orchestration service.');
const ridesLocationServicePath=path.join(root,'backend','src','rides','rides.service.ts');
if(!existsSync(ridesLocationServicePath))failures.push('Missing shared location search and geocoding service.');
else{
  const ridesLocationService=readFileSync(ridesLocationServicePath,'utf8');
  for(const token of ['async searchLocations(','async reverseGeocodeCurrentLocation(','normalizeLocationQuery(','Taltola, Khilgaon, Dhaka','photon.komoot.io/api/','photon.komoot.io/reverse?','nominatim.openstreetmap.org/search?',"precision:hasHouseNumber||type==='house'?'building':'area'"]){
    if(!ridesLocationService.includes(token))failures.push('DRIVE AI location geocoder is missing '+token+'.');
  }
}
const assistantDtoPath=path.join(root,'backend','src','assistant','assistant.dto.ts');
if(!existsSync(assistantDtoPath)||!readFileSync(assistantDtoPath,'utf8').includes('@MaxLength(7000000)'))failures.push('DRIVE AI voice DTO must accept bounded three-minute audio payloads.');
if(!existsSync(assistantDtoPath)||!readFileSync(assistantDtoPath,'utf8').includes('class AssistantCurrentLocationDto'))failures.push('DRIVE AI must validate browser GPS coordinates before using them.');
if(!existsSync(assistantDtoPath)||!readFileSync(assistantDtoPath,'utf8').includes('currentLocation?: AssistantCurrentLocationDto'))failures.push('DRIVE AI chat and voice requests must accept optional browser GPS metadata.');
if(!existsSync(assistantServicePath)||!readFileSync(assistantServicePath,'utf8').includes('audio.length > 7000000'))failures.push('DRIVE AI voice service must validate the expanded audio payload limit.');
if(!existsSync(assistantControllerPath)||!readFileSync(assistantControllerPath,'utf8').includes("@UseGuards(AuthGuard)"))failures.push('DRIVE AI endpoints must require an authenticated customer session.');
if(!existsSync(assistantControllerPath)||!['passenger','driver','vehicle_owner'].every(role=>readFileSync(assistantControllerPath,'utf8').includes("'"+role+"'")))failures.push('DRIVE AI must allow Passenger, Driver and Vehicle Owner accounts.');
if(existsSync(assistantControllerPath)&&readFileSync(assistantControllerPath,'utf8').includes("request.user.role !== 'passenger'"))failures.push('DRIVE AI must not restrict the assistant to Passenger-only accounts.');
if(!existsSync(assistantControllerPath)||!readFileSync(assistantControllerPath,'utf8').includes("@Post('voice')"))failures.push('DRIVE AI must expose the authenticated multilingual voice endpoint.');
if(!existsSync(assistantControllerPath)||!readFileSync(assistantControllerPath,'utf8').includes('dto.currentLocation'))failures.push('DRIVE AI chat controller must forward browser GPS metadata to the assistant service.');
if(!existsSync(assistantModulePath)||!readFileSync(assistantModulePath,'utf8').includes('RidesModule, TouristModule'))failures.push('DRIVE AI must reuse the existing ride and Explore modules.');
if(!existsSync(runtimeConfigPath)||!readFileSync(runtimeConfigPath,'utf8').includes('ai?: DriveAiBinding'))failures.push('Runtime config must expose the Cloudflare Workers AI binding.');
if(!existsSync(workerPath)||!readFileSync(workerPath,'utf8').includes('ai: bindings.AI'))failures.push('Cloudflare Worker must pass its AI binding to NestJS.');
if(existsSync(assistantServicePath)){
  const aiService=readFileSync(assistantServicePath,'utf8');
  for(const token of [
    "drive_consume_ai_voice_request",
    "await this.consumeQuota(token, true)",
    "this.chat(userId, token, messages, true, detectedLanguage, dto.currentLocation)",
    "audioDuration > 180.5",
    "devanagariBanglaMarkers",
    "romanBanglaMarkers",
    "likelyBanglaDespiteDevanagari",
    "likelyBanglish",
    "hasArabicPhraseMarkers",
    "condition_on_previous_text: false",
    "DRIVE AI primary Whisper request failed; retrying with the minimal model input",
    "@cf/openai/whisper",
    "isCurrentLocationIntent",
    "CURRENT GPS RULE",
    "BROWSER GPS PIN",
    "reverseGeocodeCurrentLocation",
    "currentLocationRequested",
    "pickupLat: currentPickup.lat",
    "Current GPS is not available or is too imprecise. Do not geocode or invent a pickup.",
    "retryLanguage",
    "if (retryText && retryHasExpectedScript)",
    "VOICE_LANGUAGE_NAMES",
    "VOICE LANGUAGE: The customer spoke ",
    "const retryLanguage = likelyBanglaDespiteDevanagari || likelyBanglish",
    "chat_template_kwargs: { enable_thinking: false, clear_thinking: true }",
    "name: 'search_locations'",
    "await this.rides.searchLocations(locationSourceMessage)",
    "if (name === 'search_locations')",
    "confirmedPreviousLocation",
    "selectedLocationNumber",
    "private isLocationStatement",
    "रियाजबाग|रियाज़बाग|तालतला|खिलगांव",
    "Show up to three numbered candidate labels",
    "pickupLat: lat",
    "destinationLat: lat"
  ]){
    if(!aiService.includes(token))failures.push('DRIVE AI voice/language/location workflow is missing '+token+'.');
  }
  for(const token of ["@cf/zai-org/glm-4.7-flash","estimate_ride","find_shared_ride_matches","search_explore_places","prepare_ride_confirmation","prepareSharedJoin","drive_consume_ai_request","drive_join_shared_ride_with_route","this.rides.create(userId, token, confirmedRide, freshQuote)"]){
    if(!aiService.includes(token))failures.push('DRIVE AI service is missing '+token+'.');
  }
  if(aiService.includes("name: 'create_ride'"))failures.push('The model must not have a direct ride-creation tool; booking requires a customer confirmation click.');
  if(!aiService.includes("required: ['pickupAddress', 'destinationAddress', 'vehicleType']"))failures.push('AI booking must default to a private one-seat ride instead of asking unnecessary safety/sharing questions.');
  if(!aiService.includes('applySavedSafetyPreference')||!aiService.includes('Shared rides are unavailable while your Women Safety preference is enabled'))failures.push('DRIVE AI must respect saved Women Safety settings and prevent unsafe shared-ride matching.');
  if(!aiService.includes('quoteChanged')||!aiService.includes('this.rides.create(userId, token, confirmedRide, freshQuote)'))failures.push('AI ride booking must require renewed confirmation if the live fare or route changes.');
  if(!aiService.includes('@cf/openai/whisper-large-v3-turbo')||!aiService.includes('async voiceChat('))failures.push('DRIVE AI must transcribe multilingual voice messages with Whisper.');
  for(const token of ['prepare_multi_stop_ride','create_multi_stop_ride','estimateMultiStop','saveOptimizedPlan']){
    if(!aiService.includes(token))failures.push('DRIVE AI multi-stop Explore is missing '+token+'.');
  }
}
if(!existsSync(ridesServicePath)||!readFileSync(ridesServicePath,'utf8').includes('label:best.label||address.trim()'))failures.push('AI fare estimates must return the resolved pickup and destination place labels for customer review.');
if(!existsSync(ridesServicePath)||!readFileSync(ridesServicePath,'utf8').includes('trustedEstimateValid'))failures.push('AI-confirmed fare quotes must be preserved when the ride request is created.');
if(existsSync(assistantScriptPath)){
  const assistantScript=readFileSync(assistantScriptPath,'utf8');
  for(const token of ["driveRequest('/assistant/chat'","driveRequest('/assistant/confirm'","quote: pendingAction.quote","result.quoteChanged","Confirm ride request","Confirm shared ride"]){
    if(!assistantScript.includes(token))failures.push('DRIVE AI UI is missing '+token+'.');
  }
  for(const token of ["driveRequest('/assistant/voice'","MediaRecorder","speechSynthesis","showSignInPrompt","audioBitsPerSecond: 48000","mediaRecorder.start(1000)","requestBrowserLocation","freshCurrentLocation","isCurrentLocationIntent","driveRequest('/assistant/chat'","replyLanguage: result.detectedLanguage || 'auto'","setTimeout(stopVoiceRecording, 180000)","5 * 1024 * 1024"]){
    if(!assistantScript.includes(token))failures.push('DRIVE AI voice and account handling is missing '+token+'.');
  }
}
if(!existsSync(assistantPagePath)||!readFileSync(assistantPagePath,'utf8').includes('id="assistantForm"'))failures.push('DRIVE AI page must expose the text chat composer.');
if(!existsSync(assistantPagePath)||!readFileSync(assistantPagePath,'utf8').includes('id="assistantMic"')||!readFileSync(assistantPagePath,'utf8').includes('id="assistantVoiceLanguage"'))failures.push('DRIVE AI must expose a voice recorder and language selector.');
if(!existsSync(assistantPagePath)||!readFileSync(assistantPagePath,'utf8').includes('id="assistantUseLocation"'))failures.push('DRIVE AI must expose a one-tap browser GPS pickup control.');
if(!existsSync(assistantScriptPath)||!readFileSync(assistantScriptPath,'utf8').includes('action.quote?.pickupLabel'))failures.push('Ride confirmation must show the geocoded pickup and destination labels.');
if(!existsSync(bookingPagePath)||readFileSync(bookingPagePath,'utf8').includes('href="assistant.html"'))failures.push('The dedicated DRIVE AI navigation link must be removed from the homepage.');
const workerRuntimePath=path.join(root,'backend','src','worker.ts');
if(!existsSync(workerRuntimePath))failures.push('Cloudflare Worker runtime is missing.');
else{
  const workerRuntime=readFileSync(workerRuntimePath,'utf8');
  if(!workerRuntime.includes("microphone=(self)"))failures.push('DRIVE AI voice must be allowed by the microphone Permissions-Policy.');
  if(!workerRuntime.includes("express.json({ limit: '8mb' })"))failures.push('Worker JSON body limit must allow three-minute base64 voice recordings.');
  if(!workerRuntime.includes("bodyParser: false"))failures.push('Worker must disable the default small body parser before installing the bounded parser.');
}
const aiWidgetScriptPath=path.join(frontend,'js','drive-ai-widget.js');
const aiWidgetCssPath=path.join(frontend,'css','drive-ai-widget.css');
if(!existsSync(aiWidgetScriptPath)||!readFileSync(aiWidgetScriptPath,'utf8').includes('Need help?'))failures.push('The floating DRIVE AI robot launcher is missing.');
if(!existsSync(aiWidgetScriptPath)||!readFileSync(aiWidgetScriptPath,'utf8').includes('drive-ai-widget-close'))failures.push('The floating assistant must stop voice capture when the panel closes.');
if(!existsSync(aiWidgetCssPath)||!readFileSync(aiWidgetCssPath,'utf8').includes('.drive-ai-robot'))failures.push('The floating DRIVE AI robot styling is missing.');
if(!existsSync(aiWidgetScriptPath)||!readFileSync(aiWidgetScriptPath,'utf8').includes('Multi-stop'))failures.push('The floating DRIVE AI widget must offer multi-stop Explore.');
if(!existsSync(aiWidgetScriptPath)||!readFileSync(aiWidgetScriptPath,'utf8').includes('assistantVoiceStop'))failures.push('The floating DRIVE AI widget must expose a voice-mode stop control.');
if(!existsSync(aiWidgetScriptPath)||!readFileSync(aiWidgetScriptPath,'utf8').includes('assistantUseLocation'))failures.push('The floating DRIVE AI widget must expose a one-tap GPS pickup control.');
if(!existsSync(assistantPagePath)||!readFileSync(assistantPagePath,'utf8').includes('id="assistantVoiceStop"'))failures.push('The dedicated DRIVE AI page must expose a voice-mode stop control.');
if(!existsSync(assistantScriptPath)||!readFileSync(assistantScriptPath,'utf8').includes('voiceModeEnabled'))failures.push('DRIVE AI must support hands-free voice turns.');
if(!existsSync(assistantScriptPath)||!readFileSync(assistantScriptPath,'utf8').includes('create_multi_stop_ride'))failures.push('DRIVE AI chat must render and confirm multi-stop bookings.');
if(!existsSync(assistantScriptPath)||!readFileSync(assistantScriptPath,'utf8').includes('discardVoiceRecording'))failures.push('DRIVE AI must discard active microphone capture when its widget closes.');

if(!existsSync(bookingPagePath)||!readFileSync(bookingPagePath,'utf8').includes('js/drive-ai-widget.js'))failures.push('The homepage must load the floating DRIVE AI widget.');
const driveAiWidgetPages=['index.html','dashboard.html','driver.html','owner.html','vehicles.html','explore.html','profile.html','notifications.html','login.html','register.html','forgot-password.html','reset-password.html','shared-trip.html','payment-result.html'];
for(const pageName of driveAiWidgetPages){
  const pagePath=path.join(frontend,pageName);
  if(!existsSync(pagePath)||!readFileSync(pagePath,'utf8').includes('js/drive-ai-widget.js'))failures.push('Floating DRIVE AI is missing from '+pageName+'.');
  if(!existsSync(pagePath)||!readFileSync(pagePath,'utf8').includes('css/drive-ai-widget.css'))failures.push('Floating DRIVE AI styles are missing from '+pageName+'.');
  if(existsSync(pagePath)&&readFileSync(pagePath,'utf8').includes('href="assistant.html"'))failures.push('Dedicated DRIVE AI navigation must not appear on '+pageName+'.');
}
if(!existsSync(aiMigrationPath))failures.push('Missing DRIVE AI quota and shared-route matching migration.');
else{
  const aiMigration=readFileSync(aiMigrationPath,'utf8').toLowerCase();
  for(const token of ['drive_ai_usage','drive_consume_ai_request','drive_find_shared_ride_matches','drive_join_shared_ride_with_route','pickup_lat','destination_lat']){
    if(!aiMigration.includes(token))failures.push('DRIVE AI migration is missing '+token+'.');
  }
}
if(!existsSync(aiSecurityMigrationPath))failures.push('Missing private-schema DRIVE AI RPC wrapper migration.');
else{
  const aiSecurity=readFileSync(aiSecurityMigrationPath,'utf8').toLowerCase();
  for(const token of ['private.drive_ai_usage','private.drive_consume_ai_request','private.drive_find_shared_ride_matches','security definer','create or replace function public.drive_consume_ai_request()']){
    if(!aiSecurity.includes(token))failures.push('DRIVE AI security migration is missing '+token+'.');
  }
}
const aiSharedVehicleMigrationPath=path.join(root,'supabase','migrations','20261129173000_drive_ai_shared_vehicle_guard.sql');
if(!existsSync(aiSharedVehicleMigrationPath))failures.push('Missing server-side shared-ride vehicle compatibility guard.');
else{
  const aiSharedVehicleMigration=readFileSync(aiSharedVehicleMigrationPath,'utf8').toLowerCase();
  for(const token of ['p_vehicle_type text','v_request.requested_vehicle is distinct from p_vehicle_type','pickup and destination must each be within 3 km']){
    if(!aiSharedVehicleMigration.includes(token))failures.push('Shared-ride compatibility guard is missing '+token+'.');
  }
}
const aiMultiRoleMigrationPath=path.join(root,'supabase','migrations','20261129050240_drive_ai_multirole_and_self_claim_guard.sql');
if(!existsSync(aiMultiRoleMigrationPath))failures.push('Missing multi-role AI access and self-accept protection migration.');
else{
  const aiMultiRoleMigration=readFileSync(aiMultiRoleMigrationPath,'utf8');
  for(const token of ['vehicle_owner','drive_nearby_ride_requests','q.passenger_id <> v_driver','drive_prevent_self_claim','old.passenger_id = (select auth.uid())']){
    if(!aiMultiRoleMigration.includes(token))failures.push('Multi-role and self-accept migration is missing '+token+'.');
  }
}
const aiThreeMinuteQuotaMigrationPath=path.join(root,'supabase','migrations','20261129200000_drive_ai_multirole_quota_and_voice_3m.sql');
if(!existsSync(aiThreeMinuteQuotaMigrationPath))failures.push('Missing three-minute voice and multi-role DRIVE AI quota migration.');
else{
  const aiThreeMinuteQuotaMigration=readFileSync(aiThreeMinuteQuotaMigrationPath,'utf8');
  for(const token of ["'passenger', 'driver', 'vehicle_owner'","drive-ai-global-24h","globalDailyLimit", "200"]){
    if(!aiThreeMinuteQuotaMigration.includes(token))failures.push('DRIVE AI multi-role quota migration is missing '+token+'.');
  }
}
const aiVoiceBudgetMigrationPath=path.join(root,'supabase','migrations','20261129203000_drive_ai_voice_budget_guard.sql');
if(!existsSync(aiVoiceBudgetMigrationPath))failures.push('Missing separate daily voice budget migration.');
else{
  const aiVoiceBudgetMigration=readFileSync(aiVoiceBudgetMigrationPath,'utf8');
  for(const token of ['is_voice','drive_consume_ai_voice_request','voice_daily_limit','voice_global_limit','voiceDailyLimit','globalVoiceDailyLimit']){
    if(!aiVoiceBudgetMigration.includes(token))failures.push('DRIVE AI voice budget migration is missing '+token+'.');
  }
}
const aiGlobalQuotaMigrationPath=path.join(root,'supabase','migrations','20261129174000_drive_ai_global_quota_guard.sql');
if(!existsSync(aiGlobalQuotaMigrationPath))failures.push('Missing global daily Workers AI quota guard.');
else{
  const aiGlobalQuotaMigration=readFileSync(aiGlobalQuotaMigrationPath,'utf8').toLowerCase();
  if(!aiGlobalQuotaMigration.includes('v_global_day_count >= 200'))failures.push('DRIVE AI global daily request limit must remain bounded.');
}
if(!existsSync(assistantControllerPath)||!readFileSync(assistantControllerPath,'utf8').includes("@Post('prepare-shared-join')"))failures.push('Shared-ride matching must have a customer-confirmed join preparation endpoint.');
if(!existsSync(assistantScriptPath)||!readFileSync(assistantScriptPath,'utf8').includes("driveRequest('/assistant/prepare-shared-join'"))failures.push('Shared-ride match cards must revalidate before presenting a join confirmation.');
if(!existsSync(assistantPagePath)||!readFileSync(assistantPagePath,'utf8').includes('id="assistantMatchList"'))failures.push('DRIVE AI must render structured shared-ride match cards.');

const multiStopMigrationPath=path.join(root,'supabase','migrations','20261129190000_drive_multistop_ride_routes.sql');
if(!existsSync(multiStopMigrationPath))failures.push('Missing persisted multi-stop ride route migration.');
else{
  const multiStopMigration=readFileSync(multiStopMigrationPath,'utf8').toLowerCase();
  if(!multiStopMigration.includes('route_stops jsonb'))failures.push('Ride requests must persist the ordered multi-stop route.');
}
const routesServicePath=path.join(root,'backend','src','routes','routes.service.ts');
if(!existsSync(routesServicePath)||!readFileSync(routesServicePath,'utf8').includes('async optimizeStops('))failures.push('Backend must optimize the order of multiple Explore stops.');
if(!existsSync(routesServicePath)||!readFileSync(routesServicePath,'utf8').includes('destination=any'))failures.push('OSRM must optimize the final Explore destination as well as intermediate stops.');
const rideDtoPath=path.join(root,'backend','src','rides','rides.dto.ts');
if(!existsSync(rideDtoPath)||!readFileSync(rideDtoPath,'utf8').includes('routeStopIds?:string[]'))failures.push('Ride booking DTO must validate selected Explore stop IDs.');
const multiStopRidesPath=path.join(root,'backend','src','rides','rides.service.ts');
if(!existsSync(multiStopRidesPath)||!readFileSync(multiStopRidesPath,'utf8').includes('async estimateMultiStop('))failures.push('Ride service must calculate a backend-authoritative multi-stop fare.');
if(!existsSync(multiStopRidesPath)||!readFileSync(multiStopRidesPath,'utf8').includes('route_stops:multiStopQuote?.routeStops||[]'))failures.push('Ride requests must store the optimized stop order.');
const touristServicePath=path.join(root,'backend','src','tourist','tourist.service.ts');
if(!existsSync(touristServicePath)||!readFileSync(touristServicePath,'utf8').includes('async saveOptimizedPlan('))failures.push('Confirmed multi-stop Explore itineraries must be saved to My Plans.');
if(!existsSync(driverDashboardScriptPath)||!readFileSync(driverDashboardScriptPath,'utf8').includes('ride.routeStops'))failures.push('Driver workspace must show every ordered Explore stop.');
if(!existsSync(customerDashboardScriptPath)||!readFileSync(customerDashboardScriptPath,'utf8').includes('ride.routeStops'))failures.push('Passenger My Trips must show every ordered Explore stop.');


/* Authentication, notification, and Women Safety regression checks. */
const authLoginPagePath=path.join(frontend,'login.html');
const authClientScriptPath=path.join(frontend,'js','auth.js');
const authControllerFilePath=path.join(root,'backend','src','auth','auth.controller.ts');
const authServiceFilePath=path.join(root,'backend','src','auth','auth.service.ts');
const authDtoFilePath=path.join(root,'backend','src','auth','dto','login.dto.ts');
const emailCallbackScriptPath=path.join(frontend,'js','email-confirmation.js');
if(existsSync(authLoginPagePath)&&readFileSync(authLoginPagePath,'utf8').includes('phoneOtp'))failures.push('Mobile OTP sign-in UI must remain removed.');
if(existsSync(authClientScriptPath)&&readFileSync(authClientScriptPath,'utf8').includes('phoneOtp'))failures.push('Mobile OTP client handlers must remain removed.');
if(existsSync(authControllerFilePath)&&readFileSync(authControllerFilePath,'utf8').includes('phone-otp'))failures.push('Mobile OTP API routes must remain removed.');
const authRegisterPagePath=path.join(frontend,'register.html');
if(existsSync(authLoginPagePath)){
  const loginPage=readFileSync(authLoginPagePath,'utf8');
  if(loginPage.includes('googleSignInButton')||/Continue with Google/i.test(loginPage))failures.push('Google sign-in must not appear on the login page.');
  if(loginPage.includes('supabase-js'))failures.push('Login page must not load the Supabase browser SDK for social sign-in.');
}
if(existsSync(authRegisterPagePath)){
  const registerPage=readFileSync(authRegisterPagePath,'utf8');
  if(registerPage.includes('googleSignInButton')||/Sign up with Google/i.test(registerPage))failures.push('Google sign-in must not appear on the registration page.');
  if(registerPage.includes('supabase-js'))failures.push('Registration page must not load the Supabase browser SDK for social sign-in.');
}
if(existsSync(authClientScriptPath)){
  const authClient=readFileSync(authClientScriptPath,'utf8');
  if(authClient.includes('signInWithOAuth')||authClient.includes('googleSignInButton')||authClient.includes("provider:'google'")||authClient.includes("provider: 'google'"))failures.push('Google/social sign-in client code must remain removed.');
}
if(existsSync(authControllerFilePath)){
  const authController=readFileSync(authControllerFilePath,'utf8');
  if(authController.includes('oauth-session')||authController.includes('OAuthSessionDto'))failures.push('Google/OAuth session endpoint and DTO must remain removed.');
  if(!authController.includes("@Post('email-session')"))failures.push('Email confirmation session endpoint is missing.');
}
if(existsSync(authServiceFilePath)){
  const authService=readFileSync(authServiceFilePath,'utf8');
  if(authService.includes('oauthSession')||authService.includes('oauth-session'))failures.push('Google/OAuth session service must remain removed.');
  if(!authService.includes("data.user.app_metadata?.provider!=='email'"))failures.push('Backend must reject non-email identity sessions.');
  if(!authService.includes("emailRedirectTo: baseUrl + '/oauth-callback.html'"))failures.push('Email confirmation must explicitly redirect to the existing Cloudflare auth callback.');
}
if(existsSync(authDtoFilePath)){
  const authDto=readFileSync(authDtoFilePath,'utf8');
  if(authDto.includes('PhoneOtpDto'))failures.push('Mobile OTP DTOs must remain removed.');
  if(authDto.includes('OAuthSessionDto'))failures.push('OAuth session DTO must remain removed.');
  if(!authDto.includes('EmailSessionDto'))failures.push('Email session DTO is missing.');
}
if(existsSync(path.join(frontend,'js','oauth-callback.js')))failures.push('Legacy OAuth callback script must be removed.');
if(existsSync(emailCallbackScriptPath)){
  const callback=readFileSync(emailCallbackScriptPath,'utf8');
  if(!callback.includes('exchangeCodeForSession')||!callback.includes('setSession'))failures.push('Email confirmation callback must support Supabase PKCE and implicit email confirmation sessions.');
  if(!callback.includes("session.user?.app_metadata?.provider!=='email'"))failures.push('Email confirmation callback must reject Google and other social identities.');
  if(!callback.includes("driveRequest('/auth/email-session'"))failures.push('Email confirmation callback must use the email-only backend session endpoint.');
}

const adminActionRegressionPath=path.join(frontend,'js','admin.js');
if(existsSync(adminActionRegressionPath)){
  const adminScript=readFileSync(adminActionRegressionPath,'utf8');
  if(!adminScript.includes('reason.trim().length<8')||!adminScript.includes('body={status:action,reason:reason.trim()}'))failures.push('Admin ride cancellation must send a valid audit reason.');
  if(!adminScript.includes("if(!['pricing','places'].includes(activeTab))await showTab(activeTab)"))failures.push('Admin lists must refresh in the background without overwriting pricing/place edits.');
}
const notificationPageRegressionPath=path.join(frontend,'notifications.html');
const notificationsScriptRegressionPath=path.join(frontend,'js','notifications.js');
const aiLauncherRegressionPath=path.join(frontend,'js','drive-ai-widget.js');
if(existsSync(notificationPageRegressionPath)){
  const notificationPage=readFileSync(notificationPageRegressionPath,'utf8');
  if(!notificationPage.includes('js/ride-notifications.js')||!notificationPage.includes('css/trip-experience.css'))failures.push('Activity page must load the notification popup and sound toggle styles.');
}
if(existsSync(notificationsScriptRegressionPath)){
  const notificationScript=readFileSync(notificationsScriptRegressionPath,'utf8');
  if(!notificationScript.includes('driveNotifyRide')||!notificationScript.includes('setInterval'))failures.push('Activity page must poll for new notifications and play notification sounds.');
}
if(existsSync(rideNotificationsPath)&&!readFileSync(rideNotificationsPath,'utf8').includes('drive:sound-toggle-ready'))failures.push('Notification sound toggle must notify the AI launcher for collision-safe placement.');
if(existsSync(aiLauncherRegressionPath)&&!readFileSync(aiLauncherRegressionPath,'utf8').includes('avoidSoundToggle'))failures.push('DRIVE AI launcher must not overlap the notification sound toggle.');
const womenSafetySetupPath=path.join(frontend,'js','women-safety-setup.js');
const womenSafetyHomePath=path.join(frontend,'js','home.js');
const womenSafetyDashboardPath=path.join(frontend,'js','dashboard.js');
const womenSafetyDtoPath=path.join(root,'backend','src','safety','safety.dto.ts');
const womenSafetyRidesPath=path.join(root,'backend','src','rides','rides.service.ts');
if(!existsSync(womenSafetySetupPath)||!readFileSync(womenSafetySetupPath,'utf8').includes('womenSafetySave'))failures.push('Reusable Women Safety contact setup popup is missing.');
if(!existsSync(womenSafetyHomePath)||!readFileSync(womenSafetyHomePath,'utf8').includes('driveOpenWomenSafetySetup'))failures.push('Ride booking must open the Women Safety setup popup when enabled.');
if(!existsSync(womenSafetyDashboardPath)||!readFileSync(womenSafetyDashboardPath,'utf8').includes('driveOpenWomenSafetySetup'))failures.push('Dashboard settings must open the Women Safety setup popup when enabled.');
if(existsSync(womenSafetyDtoPath)&&!readFileSync(womenSafetyDtoPath,'utf8').includes('@ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => SafetyContactDto)\n  emergencyContacts'))failures.push('Backend must limit saved emergency contacts to five.');
if(existsSync(womenSafetyRidesPath)){
  const safetyRides=readFileSync(womenSafetyRidesPath,'utf8');
  if(!safetyRides.includes("dto.womenSafetyPreference!==undefined"))failures.push('A passenger must be able to opt out of Women Safety for an individual ride.');
  if(!safetyRides.includes(".in('contact_type',['trusted','emergency'])"))failures.push('Women Safety live-trip links must include saved emergency contacts.');
}
if(existsSync(safetyServicePath)){
  const safetyService=readFileSync(safetyServicePath,'utf8');
  if(!safetyService.includes('Demo mode: no SMS was sent automatically.'))failures.push('SOS must clearly disclose that demo mode does not send SMS automatically.');
  if(!safetyService.includes("in('contact_type',['trusted','emergency'])"))failures.push('Private live-trip sharing must accept emergency contacts as recipients.');
}


/* Password recovery must restore the Supabase session before updating a password. */
const resetPasswordPagePath=path.join(frontend,'reset-password.html');
if(!existsSync(resetPasswordPagePath)||!readFileSync(resetPasswordPagePath,'utf8').includes('id="resetPasswordForm"'))failures.push('Password recovery page/form is missing.');
if(existsSync(authClientScriptPath)){
  const recoveryClient=readFileSync(authClientScriptPath,'utf8');
  if(!recoveryClient.includes("recoveryParam('refresh_token')")||!recoveryClient.includes('JSON.stringify({password,refreshToken})'))failures.push('Password recovery must send both Supabase recovery tokens to the API.');
}
if(existsSync(authDtoFilePath)&&!readFileSync(authDtoFilePath,'utf8').includes('refreshToken!: string'))failures.push('Password update DTO must validate the recovery refresh token.');
if(existsSync(authControllerFilePath)&&!readFileSync(authControllerFilePath,'utf8').includes('dto.refreshToken, request.user.id, dto.password'))failures.push('Password update controller must bind the recovery refresh token to the authenticated user.');
if(existsSync(authServiceFilePath)){
  const passwordRecoveryService=readFileSync(authServiceFilePath,'utf8');
  if(!passwordRecoveryService.includes('client.auth.setSession({')||!passwordRecoveryService.includes('refresh_token: refreshToken'))failures.push('Password update service must restore the Supabase Auth session with both recovery tokens.');
  if(!passwordRecoveryService.includes('sessionData.user?.id !== expectedUserId'))failures.push('Password recovery session must match the user authenticated by the access token.');
  if(!passwordRecoveryService.includes('client.auth.updateUser({ password })'))failures.push('Password update must run with the restored Supabase Auth session.');
}

if(failures.length){
  for(const failure of failures)console.error('FAIL:',failure);
  process.exit(1);
}
console.log('DRIVE Cloudflare smoke check passed: '+pages.length+' HTML pages, '+assetCount+' script/stylesheet references and '+scripts.length+' JavaScript files.');
