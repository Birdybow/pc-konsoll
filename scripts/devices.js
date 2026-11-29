import { loadDevices, revokeAllDevices, revokeDevice } from '../src/auth.js';

const args = process.argv.slice(2);

if (args.includes('--revoke-all')) {
  const n = revokeAllDevices();
  console.log(`Tilbakekalte ${n} paret(e) enhet(er).`);
  process.exit(0);
}

const revokeIdx = args.indexOf('--revoke');
if (revokeIdx !== -1 && args[revokeIdx + 1]) {
  const id = args[revokeIdx + 1];
  const ok = revokeDevice(id);
  console.log(ok ? `Enhet ${id} ble tilbakekalt.` : `Fant ingen enhet med ID ${id}.`);
  process.exit(ok ? 0 : 1);
}

const devices = loadDevices();
if (devices.length === 0) {
  console.log('Ingen parede enheter.');
  process.exit(0);
}

console.log('Parede enheter:');
for (const d of devices) {
  console.log(`- ${d.id}  ${d.label}  (${d.login})  opprettet: ${d.createdAt}  sist brukt: ${d.lastUsedAt}`);
}
