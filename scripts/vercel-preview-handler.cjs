require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const express = require('express');
const { AppModule } = require('./dist/app.module');
const { setDriveRuntimeConfig } = require('./dist/config/runtime-config');
let appPromise;
async function bootstrap() {
  // Academic preview: never connect to production accounts, keys, or payments.
  setDriveRuntimeConfig({supabaseUrl:'',supabaseAnonKey:'',supabaseServiceRoleKey:'',corsOrigin:'',appBaseUrl:'',sslcommerzStoreId:'',sslcommerzStorePassword:'',sslcommerzMode:'sandbox',drivePaymentWebhookSecret:'',driveFareFinalizationSecret:'',driveBkashNumber:'',nodeEnv:'production'});
  const app = await NestFactory.create(AppModule,{bodyParser:false,logger:['error','warn']});
  app.use(express.json({limit:'64kb'}));
  app.useGlobalPipes(new ValidationPipe({whitelist:true,forbidNonWhitelisted:true,transform:true,transformOptions:{enableImplicitConversion:true}}));
  app.setGlobalPrefix('api');
  await app.init();
  return app.getHttpAdapter().getInstance();
}
module.exports = async (req,res) => {
  const url = new URL(req.url,'http://localhost');
  let path = url.pathname;
  if (path === '/api/drive' && url.searchParams.has('__drive_path')) path = '/api/' + url.searchParams.get('__drive_path');
  const allowed = (req.method === 'GET' && ['/api/health','/api/health/ready','/api/payments/methods','/api/payments/currencies','/api/payments/rates'].includes(path)) || (req.method === 'POST' && ['/api/fare/estimate','/api/routes/optimize'].includes(path));
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Robots-Tag','noindex, nofollow');
  if (!allowed) { res.statusCode=503; res.setHeader('Content-Type','application/json'); return res.end(JSON.stringify({message:'Restricted academic preview: account, payment and live data services are not enabled.'})); }
  req.url = path;
  try { appPromise ||= bootstrap().catch(error=>{appPromise=undefined;throw error;}); const app = await appPromise; return app(req,res); }
  catch(error) { console.error('DRIVE preview initialization failed',error?.message); if(!res.headersSent){res.statusCode=500;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({message:'Preview backend initialization failed.'}));} }
};