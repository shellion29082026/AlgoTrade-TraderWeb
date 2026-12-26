// Points this app at your backend when it runs on Vercel. Run once, then commit vercel.json.
// npm run set-backend -- https://api.yourfirm.com
import { readFileSync, writeFileSync } from 'node:fs';
let u; try { u = new URL(process.argv[2]); } catch { /* handled below */ }
if (!u || u.protocol !== 'https:' || u.pathname !== '/' || u.search || u.hash || u.username) { console.error('Give the https address of your backend, for example: npm run set-backend -- https://api.yourfirm.com'); process.exit(1); }
const v = JSON.parse(readFileSync('vercel.json', 'utf8')); v.rewrites[0].destination = `${u.origin}/api/:path*`;
const csp = v.headers[0].headers.find(h => h.key === 'Content-Security-Policy'); csp.value = csp.value.replace(/connect-src [^;]*/, `connect-src 'self' wss://${u.host}`);
writeFileSync('vercel.json', JSON.stringify(v, null, 2) + '\n'); console.log(`vercel.json now uses ${u.origin}`);
