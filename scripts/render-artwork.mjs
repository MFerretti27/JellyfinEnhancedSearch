import sharp from 'sharp';

const input = new URL('../assets/jellyfinenhancedsearch.svg', import.meta.url);
const output = new URL('../assets/jellyfinenhancedsearch.png', import.meta.url);
await sharp(input.pathname).png().toFile(output.pathname);
console.log('Rendered assets/jellyfinenhancedsearch.png (1280 × 720).');
