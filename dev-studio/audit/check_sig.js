const fs = require('fs');
const b = fs.readFileSync('C:/Endurolog/dist/EnduroLog_v1.2.10-beta.apk');
const magic = Buffer.from('APK Sig Block 42', 'ascii');
let mp = -1;
for (let i = b.length - 16; i >= 0; i--) {
  if (b.compare(magic, 0, 16, i, i + 16) === 0) { mp = i; break; }
}
if (mp < 0) { console.log('NO signing block magic found'); process.exit(1); }
const sizePos = mp - 8;
const size = b.readBigUInt64LE(sizePos);
const start = Number(BigInt(mp) - size); // pairs begin here; leading size field is at start-8
const names = { 0x7109871a: 'v2', 0xf05368c0: 'v3', 0xf05368c1: 'v3.1', 0xf05368b0: 'v4' };
let p = start; const found = [];
while (p + 8 <= sizePos) {
  const pairLen = Number(b.readBigUInt64LE(p));
  if (pairLen <= 0) break;
  const id = b.readUInt32LE(p + 8);
  found.push({ id: '0x' + id.toString(16), name: names[id] || '?' });
  p += 8 + pairLen;
}
console.log('magic at', mp, '| blockStart', start, '| size', size.toString());
console.log('signing block pairs:', found.map(f => f.name + '(' + f.id + ')').join(' | '));
const ids = found.map(f => parseInt(f.id, 16));
console.log('RESULT v2=' + ids.includes(0x7109871a) + ' v3=' + ids.includes(0xf05368c0));
