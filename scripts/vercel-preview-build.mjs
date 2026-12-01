import {cpSync,copyFileSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
const run=(args)=>execFileSync('npm',args,{stdio:'inherit'});
run(['--prefix','backend','run','typecheck']);
run(['--prefix','backend','run','build']);
if(!existsSync('backend/dist/app.module.js'))throw new Error('Nest build output not found');
run(['--prefix','backend','prune','--omit=dev','--no-audit','--no-fund']);
const out='.vercel/output', assets=path.join(out,'static'), func=path.join(out,'functions/api/drive.func');
rmSync(out,{recursive:true,force:true});mkdirSync(func,{recursive:true});
cpSync('frontend',assets,{recursive:true});
for(const file of readdirSync(assets)){
  if(!file.endsWith('.html'))continue;
  const dest=path.join(assets,file);
  let html=readFileSync(dest,'utf8');
  html=html.replace(/<\/head>/i,'<meta name="robots" content="noindex,nofollow"></head>');
  html=html.replace(/<body([^>]*)>/i,'<body$1><div style="padding:10px 16px;background:#fff3cd;color:#412f00;font:14px system-ui;text-align:center" role="note">DRIVE · East West University · CSE412 academic preview. Do not enter real personal information, passwords or payments. Live accounts and payments are disabled.</div>');
  if(/^(login|register|forgot-password|reset-password|auth-callback)\.html$/.test(file)){
    html=html.replace(/<(input|button|select|textarea)(?=[\s>])/gi,'<$1 disabled');
    html=html.replace(/<script\b[^>]*src=["'][^"']*\/auth\.js["'][^>]*><\/script>/gi,'');
    html=html.replace(/<script\b[^>]*src=["']https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/[^"']*["'][^>]*><\/script>/gi,'');
  }
  writeFileSync(dest,html);
}
cpSync('backend/dist',path.join(func,'dist'),{recursive:true});
cpSync('backend/node_modules',path.join(func,'node_modules'),{recursive:true});
copyFileSync('scripts/vercel-preview-handler.cjs',path.join(func,'index.js'));
writeFileSync(path.join(func,'package.json'),JSON.stringify({type:'commonjs',private:true}));
writeFileSync(path.join(func,'.vc-config.json'),JSON.stringify({runtime:'nodejs22.x',handler:'index.js',launcherType:'Nodejs',maxDuration:15}));
writeFileSync(path.join(out,'config.json'),JSON.stringify({version:3,routes:[
  {src:'/(.*)',headers:{'Cache-Control':'no-store','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY','Content-Security-Policy':"form-action 'none'; frame-ancestors 'none'"},continue:true},
  {src:'/api/(.*)',dest:'/api/drive?__drive_path=$1'},
  {src:'/',dest:'/index.html'},
  {handle:'filesystem'},
  {src:'/([a-zA-Z0-9_-]+)',dest:'/$1.html',check:true}
]}));
console.log('DRIVE academic preview built from complete source, without production credentials.');
