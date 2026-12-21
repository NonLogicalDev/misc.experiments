import {defineConfig} from 'vite';
import {zipSync} from 'fflate';
import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {dirname,resolve,relative,join} from 'node:path';
import {compileLibrary} from './exact-ui.ts';

const out = resolve(process.env.OUT_DIR || 'dist');
let runtime: Record<string,Buffer> = {};
const media: Record<string,Buffer> = {};
for (const asset of readdirSync('assets',{recursive:true,withFileTypes:true})) {
  if (!asset.isFile()) continue;
  const file = join(asset.parentPath,asset.name);
  if (/^assets\/(icons\/[a-z0-9-]+\.png|fonts\/inter\.woff2|licenses\.txt)$/.test(file)) {
    media[file] = readFileSync(file);
  }
}
function write(dir: string, file: string, bytes: Buffer) {
  const target = join(dir,file);
  mkdirSync(dirname(target),{recursive:true});
  writeFileSync(target,bytes);
}

const manifest = JSON.parse(readFileSync('src/manifest.json','utf8'));
const {version} = JSON.parse(readFileSync('package.json','utf8'));

function packageExtension(browser: string, bundle: import('rolldown').OutputBundle) {
  const settings = {...manifest, version};
  if (browser === 'firefox') {
    settings.sidebar_action = {
      default_panel: 'library.html', default_title: manifest.name,
      default_icon: manifest.icons, open_at_install: false
    };
    settings.background = {scripts: ['background.js'], type: 'module'};
    settings.browser_specific_settings = {gecko: {
      id: 'tabfold@local.invalid', strict_min_version: '140.0',
      data_collection_permissions: {required: ['none']}
    }};
  }
  if (browser === 'chrome') {
    settings.permissions = [...manifest.permissions, 'favicon', 'sidePanel'];
    settings.side_panel = {default_path:'library.html'};
  }
  const files: Record<string, Buffer> = {...media, ...runtime, 'manifest.json': Buffer.from(JSON.stringify(settings, null, 2) + '\n')};
  for (const item of Object.values(bundle)) {
    if (!['background.js','library.html','library.css'].includes(item.fileName)
        && !Object.hasOwn(media,item.fileName)) throw Error('Unexpected Vite output '+item.fileName);
    files[item.fileName] = Buffer.from(item.type === 'asset' ? item.source : item.code);
  }
  if (!files['background.js'] || !files['library.html'] || !files['library.css'] || !files['exact-1.js']) {
    throw Error('Incomplete Tabfold build');
  }
  const dir = join(out,browser);
  mkdirSync(dir, {recursive:true});
  for (const entry of readdirSync(dir,{recursive:true,withFileTypes:true})) {
    if (entry.isDirectory()) continue;
    const name = relative(dir,join(entry.parentPath,entry.name));
    if (!Object.hasOwn(files,name)) throw Error('Unexpected file in ' + dir + ': ' + name);
  }
  for (const name of Object.keys(files)) write(dir,name,files[name]);
  // File enumeration order differs between Nix sandboxes and local checkouts.
  const sorted = Object.fromEntries(Object.keys(files).sort().map(name => [name,files[name]]));
  const zip = zipSync(sorted, {mtime: new Date(2000, 0, 1)});
  writeFileSync(join(out,'tabfold-' + browser + '.zip'), zip);
}

export default defineConfig({
  root: 'src/ui',
  publicDir: false,
  resolve: {alias: {'/assets': resolve('assets')}},
  base: './',
  build: {
    write: false,
    minify: false,
    modulePreload: false,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: {library: resolve('src/ui/library.html'), background: resolve('src/background.ts')},
      output: {
        entryFileNames: '[name].js',
        assetFileNames: asset => {
          const name = asset.names[0];
          if (name.endsWith('.png')) return 'assets/icons/[name][extname]';
          if (name.endsWith('.woff2')) return 'assets/fonts/[name][extname]';
          return '[name][extname]';
        }
      }
    }
  },
  plugins: [{
    name: 'tabfold',
    enforce: 'post',
    transformIndexHtml: {
      // Insert the external scripts after Vite has processed the extension shell.
      order: 'post',
      async handler(html) {
        if (!html.includes('<!-- exact-ui -->')) throw Error('Missing Exact mount');
        const compiled = await compileLibrary();
        runtime = compiled.files;
        return html.replace('<!-- exact-ui -->', () => compiled.html);
      }
    },
    generateBundle(_, bundle) {
      for (const browser of ['chrome','firefox']) packageExtension(browser, bundle);
    }
  }]
});
