import {execFileSync} from 'node:child_process';
import {copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {type DefaultTreeAdapterTypes as Tree, parse, serialize} from 'parse5';
import {parseAst} from 'rolldown/parseAst';
import {Visitor} from 'rolldown/utils';

const modules = ['exact-modules.mjs', 'exact-app-modules/index.mjs'];

function checkScript(source: string, allowed: string[]) {
  // Dynamic imports must have literal paths. Each trusted source is bundled
  // into one module, so only the Exact activation may import other files.
  new Visitor({
    ImportExpression({source}) {
      if (source.type !== 'Literal' || !allowed.some(file => source.value === './'+file || source.value === '/'+file)) {
        throw Error('Unexpected Exact module import');
      }
    },
    ImportDeclaration() { throw Error('Unbundled Exact import'); },
    ExportAllDeclaration() { throw Error('Unbundled Exact export'); },
    ExportNamedDeclaration({source}) { if (source) throw Error('Unbundled Exact export'); }
  }).visit(parseAst(source));
  if (/\b(?:eval|Function|verifiedRegion|fetch|XMLHttpRequest|WebSocket|sendBeacon|EventSource)\b/.test(source)) {
    throw Error('Unexpected executable or network API in Exact output');
  }
}

// Exact repeats its layout declarations in the keyed DOM patcher. Remove only
// literal style fields in row attributes. Anything else needs a new CSP review.
export function activation(source: string) {
  const edits: [number,number,string][] = [];
  let localOnly = false;
  new Visitor({
    // The pinned Exact web runtime includes an HTTP dispatcher even for an
    // empty source table. Require that table to be empty and disable its only
    // network call. Reject other shapes instead of shipping a new transport.
    VariableDeclarator({id,init}) {
      if (id.type !== 'Identifier' || id.name !== 'sources') return;
      if (init?.type !== 'ArrayExpression' || init.elements.length) throw Error('Unexpected Exact HTTP sources');
      localOnly = true;
    },
    CallExpression(node) {
      if (node.callee.type === 'Identifier' && node.callee.name === 'fetch' &&
          source.slice(node.start,node.end) === 'fetch(request.url,options)') {
        edits.push([node.start,node.end,'Promise.reject(new Error("HTTP disabled"))']);
      }
    },
    Property({key,value}) {
      if (key.type !== 'Identifier' || key.name !== 'attrs' || value.type !== 'ObjectExpression') return;
      for (const field of value.properties) {
        if (field.type !== 'Property' || field.key.type !== 'Identifier' || field.key.name !== 'style') continue;
        if (field.value.type !== 'Literal' || typeof field.value.value !== 'string') throw Error('Dynamic Exact styles');
        edits.push([field.start,field.end + Number(source[field.end] === ','),'']);
      }
    }
  }).visit(parseAst(source));
  if (!localOnly) throw Error('Missing Exact source table');
  for (const [start,end,replacement] of edits.sort((a,b) => b[0]-a[0])) {
    source = source.slice(0,start) + replacement + source.slice(end);
  }
  if (/\b(?:style|cssText)\b/i.test(source)) throw Error('Unsupported inline style in Exact activation script');
  checkScript(source,modules);
  return source;
}

// Keep classic scripts in their original positions. The recorder runs before
// the first row and the activation script uses document.currentScript.parentElement.
function project(html: string, files: Record<string,Buffer>) {
  const doc = parse(html);
  let body: Tree.Element | undefined;
  let scripts = 0;
  let shortcuts = false;
  function visit(parent: Tree.ParentNode) {
    parent.childNodes = parent.childNodes.filter(n => !('tagName' in n) || n.tagName !== 'style');
    for (const node of parent.childNodes) {
      if (!('tagName' in node)) continue;
      if (node.tagName === 'body') body = node;
      if (node.tagName === 'script') {
        const [text] = node.childNodes;
        if (!body || node.attrs.length || node.childNodes.length !== 1 || !('value' in text)) {
          throw Error('Expected a classic inline Exact body script');
        }
        // Exact emits a separate, fixed keyboard dispatcher before the app.
        // Only that reviewed script may skip the app's empty HTTP table check.
        const shortcut = Bun.SHA256.hash(text.value,'hex') === '8245a874e43c756a52472170b4b08abe280729d82dd1c8f6f53e546f78c166e9';
        const file = shortcut ? 'exact-shortcuts.js' : 'exact-' + (++scripts) + '.js';
        if (shortcut) {
          if (shortcuts || scripts) throw Error('Unexpected Exact shortcut order');
          shortcuts = true;
          checkScript(text.value,[]);
          files[file] = Buffer.from(text.value);
        } else {
          files[file] = Buffer.from(activation(text.value));
        }
        node.attrs.push({name:'src',value:'./'+file});
        node.childNodes = [];
        continue;
      }
      if (['iframe','object','embed','base','template'].includes(node.tagName)) throw Error('Unexpected Exact tag '+node.tagName);
      node.attrs = node.attrs.filter(a => a.name !== 'style');
      for (const {name,value} of node.attrs) {
        if (/^on/i.test(name) || (['href','src','action','srcdoc'].includes(name) &&
            !(node.tagName === 'link' && value === 'data:,'))) {
          throw Error('Unexpected Exact attribute '+name+' on '+node.tagName);
        }
      }
      visit(node);
    }
  }
  visit(doc);
  if (!body || !shortcuts || scripts !== 1) throw Error('Expected interactive Exact output');
  return serialize(body);
}

export async function compileLibrary() {
  const dir = mkdtempSync(join(tmpdir(), 'tabfold-ui-'));
  try {
    const app = join(dir,'app');
    const out = join(dir,'web');
    mkdirSync(join(app,'modules/web'),{recursive:true});
    for (const name of ['app.json','app.contract']) copyFileSync(join('src/ui',name),join(app,name));
    const build = await Bun.build({entrypoints:['src/ui/app.ts'], target:'browser', format:'esm'});
    if (build.outputs.length !== 1) throw Error('Expected one self-contained app module');
    writeFileSync(join(app,'modules/web/index.mjs'),await build.outputs[0].text());
    execFileSync('exact',['--static-web','build',app,'--out',out],{stdio:'inherit'});
    const files: Record<string,Buffer> = {};
    for (const entry of readdirSync(out,{recursive:true,encoding:'utf8'})) {
      if (!['index.html','404.html','exact-app-modules',...modules].includes(entry)) {
        throw Error('Unexpected Exact output '+entry);
      }
    }
    for (const file of modules) {
      const source = readFileSync(join(out,file),'utf8');
      checkScript(source,[]);
      files[file] = Buffer.from(source);
    }
    const html = project(readFileSync(join(out,'index.html'),'utf8'),files);
    return {html,files};
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
}
