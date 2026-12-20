// The Nix app passes a checked, immutable package as the first argument.
import {lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {join} from 'node:path';

const [source, ...args] = process.argv.slice(2);
if (!source || (args.length && (args.length !== 1 || args[0] !== '--browsers'))) {
  throw Error('Usage: nix run .#install [-- --browsers]');
}
const json = (file: string) => JSON.parse(readFileSync(file,'utf8'));
if (json('package.json').name !== 'webext.tabfold' || json('src/manifest.json').name !== 'Tabfold') {
  throw Error('Run the installer from projects/webext.tabfold.');
}
const run = (command: string, ...args: string[]) =>
  execFileSync(command,args,{stdio:'inherit',env:{...process.env,OUT_DIR:source}});

if (args.includes('--browsers')) {
  for (const browser of ['chromium','firefox']) run(process.execPath,'src/tests/'+browser+'.ts');
}

// Only replace the generated distribution. Never follow a symlink or
// discard an unrelated top-level file in dist.
const previous = lstatSync('dist',{throwIfNoEntry:false});
if (previous) {
  if (!previous.isDirectory()) throw Error('Expected dist to be a real directory.');
  const files = new Set(readdirSync(source));
  for (const entry of readdirSync('dist',{withFileTypes:true})) {
    const path = join('dist',entry.name);
    if (!files.has(entry.name) || (entry.name.endsWith('.zip') ? !entry.isFile() :
        !entry.isDirectory() || json(join(path,'manifest.json')).name !== 'Tabfold')) {
      throw Error('Refusing to replace unexpected output: '+path);
    }
  }
}

// Stage on the same filesystem, then publish both browsers in one rename.
// A failed copy, verification or exchange leaves the installed build intact.
const stage = mkdtempSync('.tabfold-install-');
try {
  const next = join(stage,'dist');
  run('cp','-R','--no-preserve=mode',source,next);
  run('diff','-qr',source,next);
  run('mv','-T','--no-copy',...(previous ? ['--exchange'] : []),next,'dist');
} finally {
  rmSync(stage,{recursive:true,force:true});
}
run('sha256sum','dist/tabfold-chrome.zip','dist/tabfold-firefox.zip');
