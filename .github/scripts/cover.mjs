// Builds cover.png (800×534, 150 KB at most: rules of the Gladys store) from
// docs/cover.svg, the cover drawn for this integration.
//
//   npm install --no-save @resvg/resvg-js
//   node .github/scripts/cover.mjs [docs/cover.svg] [cover.png]

import { readFileSync, writeFileSync } from 'node:fs';

const input = process.argv[2] ?? 'docs/cover.svg';
const output = process.argv[3] ?? 'cover.png';
const MAX_BYTES = 150 * 1024;

let Resvg;
try {
  ({ Resvg } = await import('@resvg/resvg-js'));
} catch {
  console.error('Install the converter first: npm install --no-save @resvg/resvg-js');
  process.exit(1);
}

const image = new Resvg(readFileSync(input, 'utf8'), {
  fitTo: { mode: 'width', value: 800 },
  font: { loadSystemFonts: true },
}).render();
if (image.width !== 800 || image.height !== 534) {
  console.error(`The cover is ${image.width}×${image.height}: draw the SVG at 800×534.`);
  process.exit(1);
}
const png = image.asPng();
if (png.length > MAX_BYTES) {
  console.error(
    `The cover weighs ${png.length} bytes (150 KB at most): use fewer gradients or images.`,
  );
  process.exit(1);
}
writeFileSync(output, png);
console.log(`${output}: ${image.width}×${image.height}, ${Math.round(png.length / 1024)} KB`);
