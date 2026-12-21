import {execFileSync} from 'node:child_process';
import {lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';

// Nix supplies the checked package and the requested output layout.
const [source, layout, ...args] = process.argv.slice(2);
const browsers = args.includes('--browsers');
const paths = args.filter(arg => arg !== '--browsers');
const directory = paths[0] ?? './dist';
if (!source || !['chrome','full'].includes(layout) || paths.length > 1 ||
    args.length !== paths.length + Number(browsers) || directory.startsWith('-')) {
  throw Error('Usage: nix run .#run-webext-build [directory] [-- --browsers]');
}
if (['','.','..'].includes(basename(directory))) throw Error('Choose a dedicated output directory.');
const dest = resolve(directory);
const chrome = join(source,'chrome');
const json = (path: string) => JSON.parse(readFileSync(path,'utf8'));
const run = (command: string, ...args: string[]) =>
  execFileSync(command,args,{stdio:'inherit',env:{...process.env,OUT_DIR:source}});

function isTabfold(path: string) {
  const file = (name: string) => lstatSync(join(path,name),{throwIfNoEntry:false})?.isFile();
  return file('manifest.json') && file('library.html') && !lstatSync(join(path,'.git'),{throwIfNoEntry:false}) &&
    json(join(path,'manifest.json')).name === 'Tabfold';
}

// A previous install may already be registered as dist/chrome in a browser.
// Keep every existing load path working when switching between the two apps.
const previous = lstatSync(dest,{throwIfNoEntry:false});
if (previous && !previous.isDirectory()) throw Error('Expected a real directory: '+dest);
const unpacked = previous !== undefined && isTabfold(dest);
const entries = previous ? readdirSync(dest,{withFileTypes:true}) : [];
const full = entries.some(e => e.name === 'chrome' && e.isDirectory() && isTabfold(join(dest,e.name)));
const packageNames = new Set(readdirSync(source));
for (const entry of entries) {
  const path = join(dest,entry.name);
  const known = packageNames.has(entry.name)
    ? full && (entry.name.endsWith('.zip') ? entry.isFile() : entry.isDirectory() && isTabfold(path))
    : unpacked && !entry.isSymbolicLink();
  if (!known) throw Error('Refusing to replace unexpected output: '+path);
}

const includeChrome = layout === 'chrome' || unpacked;
const includeFull = layout === 'full' || full;
const parent = dirname(dest);
mkdirSync(parent,{recursive:true});
const stage = mkdtempSync(join(parent,'.tabfold-install-'));
function copyChecked(from: string, to: string) {
  run('cp','-R','--no-preserve=mode',from,to);
  run('diff','-qr',from,to);
}
try {
  const next = join(stage,'next');
  if (includeChrome) copyChecked(chrome,next);
  if (includeFull) {
    const bundle = includeChrome ? join(stage,'bundle') : next;
    copyChecked(source,bundle);
    if (includeChrome) {
      for (const name of packageNames) renameSync(join(bundle,name),join(next,name));
    }
  }
  if (browsers) {
    if (json('package.json').name !== 'webext.tabfold' || json('src/manifest.json').name !== 'Tabfold') {
      throw Error('Run browser checks from projects/webext.tabfold.');
    }
    process.env.CHROME_UNPACKED = layout === 'chrome' ? next : join(next,'chrome');
    for (const browser of ['chromium','firefox']) run(process.execPath,'src/tests/'+browser+'.ts');
  }
  // Exchange on the same filesystem so a failed update leaves the old build intact.
  run('mv','-T','--no-copy',...(previous ? ['--exchange'] : []),'--',next,dest);
} finally {
  rmSync(stage,{recursive:true,force:true});
}
console.log('Chrome:',layout === 'chrome' ? dest : join(dest,'chrome'));
console.log('Firefox:',join(includeFull ? dest : source,'tabfold-firefox.zip'));
if (layout === 'full') run('sha256sum',join(dest,'tabfold-chrome.zip'),join(dest,'tabfold-firefox.zip'));
