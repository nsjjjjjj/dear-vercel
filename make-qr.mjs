import QRCode from 'qrcode';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const url = process.argv[2] || process.env.APP_ORIGIN;
const baseName = process.argv[3] || 'dear-qr';

if (!url || !/^https?:\/\//i.test(url)) {
  console.error('사용법: node make-qr.mjs <URL> [출력파일명]');
  console.error('예시:   node make-qr.mjs https://my-dear.vercel.app dear-vercel-qr');
  process.exit(1);
}

const pngPath = path.join(dir, `${baseName}.png`);
const svgPath = path.join(dir, `${baseName}.svg`);

await QRCode.toFile(pngPath, url, {
  width: 900,
  margin: 3,
  errorCorrectionLevel: 'H',
  color: { dark: '#1e1938', light: '#ffffff' },
});

const svg = await QRCode.toString(url, {
  type: 'svg',
  margin: 3,
  errorCorrectionLevel: 'H',
  color: { dark: '#1e1938', light: '#ffffff' },
});
writeFileSync(svgPath, svg, 'utf8');

const terminalQr = await QRCode.toString(url, { type: 'terminal', small: true });
console.log(`URL: ${url}`);
console.log(`PNG: ${pngPath}`);
console.log(`SVG: ${svgPath}\n`);
console.log(terminalQr);
