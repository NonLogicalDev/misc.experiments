import {defineConfig} from 'vite';
import {zipSync} from 'fflate';
import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {compileLibrary} from './exact-ui.js';

const manifest = JSON.parse(readFileSync('extension/manifest.json'));
const {version} = JSON.parse(readFileSync('package.json'));

function packageExtension(browser, bundle) {
  const settings = {...manifest, version};
  if (browser === 'firefox') {
    settings.background = {scripts: ['background.js'], type: 'module'};
    settings.browser_specific_settings = {gecko: {
      id: 'tabfold@local.invalid', strict_min_version: '140.0',
      data_collection_permissions: {required: ['none']}
    }};
  }
  const files = {'manifest.json': Buffer.from(JSON.stringify(settings, null, 2) + '\n')};
  for (const item of Object.values(bundle)) {
    files[item.fileName] = Buffer.from(item.type === 'asset' ? item.source : item.code);
  }
  const dir = 'dist/' + browser;
  mkdirSync(dir, {recursive:true});
  for (const name of readdirSync(dir)) {
    if (!Object.hasOwn(files,name)) throw Error('Unexpected file in ' + dir + ': ' + name);
  }
  for (const name of Object.keys(files)) writeFileSync(dir + '/' + name, files[name]);
  const zip = zipSync(files, {mtime: new Date(2000, 0, 1)});
  writeFileSync('dist/tabfold-' + browser + '.zip', zip);
}

export default defineConfig({
  root: 'extension',
  base: './',
  build: {
    write: false,
    minify: false,
    modulePreload: false,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: {library: resolve('extension/library.html'), background: resolve('extension/background.js')},
      output: {entryFileNames:'[name].js', chunkFileNames:'core.js', assetFileNames:'[name][extname]'}
    }
  },
  plugins: [{
    name: 'tabfold',
    enforce: 'post',
    transformIndexHtml: {
      order: 'pre',
      handler(html) { return html.replace('<!-- exact-ui -->', () => compileLibrary()); }
    },
    generateBundle(_, bundle) {
      for (const browser of ['chrome','firefox']) packageExtension(browser, bundle);
    }
  }]
});
