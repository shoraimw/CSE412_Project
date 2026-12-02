import { cpSync, copyFileSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const run = (args) => execFileSync('npm', args, { stdio: 'inherit' });

run(['--prefix', 'backend', 'run', 'typecheck']);
run(['--prefix', 'backend', 'run', 'build']);

if (!existsSync('backend/dist/app.module.js')) {
  throw new Error('NestJS build output was not created at backend/dist/app.module.js');
}

run(['--prefix', 'backend', 'prune', '--omit=dev', '--no-audit', '--no-fund']);

const output = '.vercel/output';
const staticDir = path.join(output, 'static');
const functionDir = path.join(output, 'functions', 'api', 'drive.func');

rmSync(output, { recursive: true, force: true });
mkdirSync(staticDir, { recursive: true });
mkdirSync(functionDir, { recursive: true });

cpSync('frontend', staticDir, { recursive: true });
cpSync('backend/dist', path.join(functionDir, 'dist'), { recursive: true });
cpSync('backend/node_modules', path.join(functionDir, 'node_modules'), { recursive: true });
copyFileSync('scripts/vercel-production-handler.cjs', path.join(functionDir, 'index.js'));

writeFileSync(
  path.join(functionDir, 'package.json'),
  JSON.stringify({ type: 'commonjs', private: true }),
);
writeFileSync(
  path.join(functionDir, '.vc-config.json'),
  JSON.stringify({
    runtime: 'nodejs22.x',
    handler: 'index.js',
    launcherType: 'Nodejs',
    maxDuration: 60,
    regions: ['sin1'],
  }),
);

writeFileSync(
  path.join(output, 'config.json'),
  JSON.stringify({
    version: 3,
    routes: [
      {
        src: '/(.*)',
        headers: {
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'Referrer-Policy': 'strict-origin-when-cross-origin',
          'Permissions-Policy': 'geolocation=(self), notifications=(self), camera=(), microphone=(self)',
          'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
          'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
        },
        continue: true,
      },
      { src: '/api/(.*)', dest: '/api/drive?__drive_path=$1' },
      { src: '/', dest: '/index.html' },
      { handle: 'filesystem' },
      { src: '/([a-zA-Z0-9_-]+)', dest: '/$1.html', check: true },
    ],
  }),
);

console.log('DRIVE production output built for Vercel: static frontend + NestJS API + Vercel AI Gateway adapter.');
