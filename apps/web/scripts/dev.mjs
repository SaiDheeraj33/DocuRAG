// Start `next dev` (or `next start`) using the addresses in the repo-root .env,
// so the web port and the API address are configured in exactly one place:
//   WEB_ORIGIN  -> the port this server listens on
//   API_ORIGIN  -> where /api/* requests are forwarded
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.resolve(here, '../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const port = new URL(process.env.WEB_ORIGIN ?? 'http://localhost:3000').port || '3000';
const command = process.argv[2] === 'start' ? 'start' : 'dev';
const child = spawn('npx', ['next', command, '--port', port], {
  cwd: path.resolve(here, '..'),
  stdio: 'inherit',
  shell: true,
  env: {
    ...process.env,
    API_INTERNAL_ORIGIN:
      process.env.API_INTERNAL_ORIGIN ?? process.env.API_ORIGIN ?? 'http://localhost:4000',
  },
});
child.on('exit', (code) => process.exit(code ?? 0));
