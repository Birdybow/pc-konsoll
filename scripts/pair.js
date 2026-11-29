import QRCode from 'qrcode';
import { PUBLIC_ORIGIN, validateConfigOrThrow } from '../src/config.js';
import { createPendingPairCode } from '../src/auth.js';

validateConfigOrThrow();
const { code, expiresAt } = createPendingPairCode(10 * 60 * 1000);
const url = `${PUBLIC_ORIGIN}/#pair=${encodeURIComponent(code)}`;
const expTime = new Date(expiresAt).toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' });

console.log('');
console.log('=== PC Konsoll — Par ny mobil ===');
console.log(`Gyldig i 10 minutter (til kl. ${expTime}) · kan bare brukes én gang.`);
console.log('');
console.log(`Lenke: ${url}`);
console.log(`Kode:  ${code}`);
console.log('');

try {
  const qr = await QRCode.toString(url, { type: 'terminal', small: true });
  console.log(qr);
} catch {
  // Hvis terminalen ikke kan tegne QR, holder lenke/kode fint
}
