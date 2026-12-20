// Rasterize only the selected library glyphs when updating assets. No icon code or
// external references are used at runtime.
import {readFileSync,writeFileSync} from 'node:fs';
import {Resvg} from '@resvg/resvg-js';
import {sites} from '../lib/sites.ts';

interface IconSet {
  height: number;
  width: number;
  icons: Record<string, {body: string; left?: number; top?: number; width?: number; height?: number}>;
}

function collection(name: string): IconSet {
  return JSON.parse(readFileSync('node_modules/@iconify-json/' + name + '/icons.json','utf8'));
}

function png(set: IconSet, name: string, color: string, size = 48) {
  const icon = set.icons[name];
  const box = [icon.left || 0, icon.top || 0, icon.width || set.width, icon.height || set.height];
  const source = '<svg xmlns="http://www.w3.org/2000/svg" width="' + size + '" height="' + size +
    '" viewBox="' + box.join(' ') + '" color="' + color + '">' + icon.body + '</svg>';
  return new Resvg(source).render().asPng();
}

function generate() {
  const ph = collection('ph');
  const logos = collection('logos');
  const simple = collection('simple-icons');
  const files: Record<string,Buffer> = {
    'icon.png': png(ph, 'stack-fill', '#ff674b', 128),
    'inter.woff2': readFileSync('node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2'),
    'licenses.txt': Buffer.from([
      readFileSync('assets/icons/PHOSPHOR-LICENSE.txt','utf8'),
      readFileSync('node_modules/@fontsource-variable/inter/LICENSE','utf8'),
      'SVG Logos by Gil Barbara and Simple Icons (CC0). Site marks belong to their respective owners.'
    ].join('\n\n'))
  };
  for (const name of ['calendar-blank','magnifying-glass','gear','arrows-down-up','stack','caret-down','star','star-fill',
    'play','lock','lock-open','dots-three-bold','dots-six-vertical-bold','x','monitor','globe','arrow-square-out']) {
    files[name+'.png'] = png(ph, name, name === 'globe' ? '#a7aec9' : '#ffffff');
  }
  for (const name of new Set(Object.values(sites))) {
    const source = ['github','mdnwebdocs','w3c'].includes(name) ? simple : logos;
    files['site-'+name+'.png'] = png(source,name,'#ffffff');
  }
  return files;
}

for (const [name,data] of Object.entries(generate())) {
  const dir = name.endsWith('.png') ? 'icons/' : name.endsWith('.woff2') ? 'fonts/' : '';
  writeFileSync('assets/' + dir + name, data);
}
