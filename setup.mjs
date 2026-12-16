// Puts the app online, or updates it: node setup.mjs
// The first run makes the app code and encryption keys. They stay in .secrets.json and in your Cloudflare account.
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, randomInt } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

process.chdir(import.meta.dirname);
const FILE = '.secrets.json';
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // none that look alike

if (!existsSync(FILE)) {
  writeFileSync(FILE, JSON.stringify({
    APP_CODE: Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-'),
    TOKEN_KEY: randomBytes(32).toString('base64'),
    VAPID_KEY: JSON.stringify(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' })),
  }, null, 2));
}

const { status } = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'deploy', '--secrets-file', FILE], { stdio: 'inherit' });
if (status !== 0) {
  console.error('\nThe app is not online yet. The reason is in the lines above. You can run this again safely.');
  process.exit(1);
}
console.log(`
Your app is online. Its address is the line above that starts with https://class-attendance

Your app code: ${JSON.parse(readFileSync(FILE, 'utf8')).APP_CODE}

You need it once on each device. Keep it private: it opens your app.`);
