import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {type DefaultTreeAdapterTypes as Tree, parse, serialize, serializeOuter} from 'parse5';

// Project the Exact library and its repeatable views into the extension shell.
// The extension CSP requires external CSS. Keep the semantics, use library.css
// for all styling, and turn repeated IDs into classes before cloning rows.
export function compileLibrary() {
  const dir = mkdtempSync(join(tmpdir(), 'tabfold-ui-'));
  try {
    const out = join(dir, 'web');
    execFileSync('exact', ['--static-web', 'build', 'src/ui', '--out', out], {stdio:'inherit'});
    const doc = parse(readFileSync(join(out, 'index.html'), 'utf8'));
    function child(parent: Tree.ParentNode, match: (element: Tree.Element) => boolean) {
      const element = parent.childNodes.find((n): n is Tree.Element => 'tagName' in n && match(n));
      if (!element) throw Error('Expected an Exact view element');
      return element;
    }
    const body = child(child(doc,n => n.tagName === 'html'),n => n.tagName === 'body');
    const id = (n: Tree.Element) => n.attrs.find(a => a.name === 'id')?.value;
    const root = child(body,n => id(n) === 'library');
    const clean = (node: Tree.ChildNode, repeated: boolean) => {
      if (!('tagName' in node)) return;
      if (['script','style','iframe'].includes(node.tagName)) throw Error('Expected a static Exact view');
      node.attrs = node.attrs.filter(a => !['style','class','data-exact-layout'].includes(a.name));
      if (repeated) {
        const attr = node.attrs.find(a => a.name === 'id');
        if (attr) attr.name = 'class';
      }
      for (const child of node.childNodes) clean(child, repeated);
    };
    const templates = ['period','empty','group','tab'].map(name => {
      const view = child(root,n => id(n) === name + 'Template');
      root.childNodes.splice(root.childNodes.indexOf(view), 1);
      clean(view, true);
      view.attrs.find(a => a.name === 'class')!.value = name;
      return '<template id="' + name + 'Template">' + serializeOuter(view) + '</template>';
    });
    clean(root, false);
    // Exact's static target leaves file picking and label activation to the host.
    const manage = child(root,n => id(n) === 'manage');
    const prefs = child(root,n => id(n) === 'prefs');
    const file = child(manage,n => id(n) === 'file');
    file.attrs.find(a => a.name === 'type')!.value = 'file';
    file.attrs.push({name:'accept',value:'.txt,.json'});
    for (const dialog of [manage,prefs]) {
      child(dialog,n => n.tagName === 'button').attrs.push({name:'class',value:'close'});
    }
    for (const row of prefs.childNodes) {
      if ('tagName' in row && row.childNodes.some(n => 'tagName' in n && n.tagName === 'input')) {
        row.tagName = row.nodeName = 'label';
      }
    }
    return [serialize(root), ...templates].join('\n');
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
}
