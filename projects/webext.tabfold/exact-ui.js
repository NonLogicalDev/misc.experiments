import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse, serialize, serializeOuter} from 'parse5';

// Project the Exact library and two repeatable views into the extension shell.
// The extension CSP requires external CSS. Keep the semantics, use library.css
// for all styling, and turn repeated IDs into classes before cloning rows.
export function compileLibrary() {
  const exact = process.env.EXACT_BIN || (existsSync('.tools/exact') ? '.tools/exact' : 'exact');
  const dir = mkdtempSync(join(tmpdir(), 'tabfold-ui-'));
  try {
    const out = join(dir, 'web');
    execFileSync(exact, ['--static-web', 'build', 'ui', '--out', out], {stdio:'inherit'});
    const doc = parse(readFileSync(join(out, 'index.html'), 'utf8'));
    const body = doc.childNodes.find(n => n.tagName === 'html').childNodes.find(n => n.tagName === 'body');
    const id = n => n.attrs?.find(a => a.name === 'id')?.value;
    const root = body.childNodes.find(n => id(n) === 'library');
    const clean = (node, repeated) => {
      if (!node.tagName) return;
      if (['script','style','iframe'].includes(node.tagName)) throw Error('Expected a static Exact view');
      node.attrs = node.attrs.filter(a => !['style','class','data-exact-layout'].includes(a.name));
      if (repeated) {
        const attr = node.attrs.find(a => a.name === 'id');
        if (attr) attr.name = 'class';
      }
      for (const child of node.childNodes) clean(child, repeated);
    };
    const templates = ['group','tab'].map(name => {
      const view = root.childNodes.find(n => id(n) === name + 'Template');
      root.childNodes.splice(root.childNodes.indexOf(view), 1);
      clean(view, true);
      view.attrs.find(a => a.name === 'class').value = name;
      return '<template id="' + name + 'Template">' + serializeOuter(view) + '</template>';
    });
    clean(root, false);
    return [serialize(root), ...templates].join('\n');
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}
