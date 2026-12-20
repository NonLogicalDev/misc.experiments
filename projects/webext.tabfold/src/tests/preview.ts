// Fixed local calendar dates match the selected design. Never open these entries.
type Entry = [host: string, title: string];
function sample(name: string, day: number, hour: number, minute: number, starred: boolean, rows: number | Entry[]) {
  const folded = typeof rows === 'number';
  const entries: Entry[] = folded ? Array.from({length:rows},(_,i) => ['example.invalid',name+' reference '+(i+1)]) : rows;
  return {
    name,created:+new Date(2026,11,day,hour,minute),starred,folded,
    tabs:entries.map(([host,title],i) => ({title,url:'https://'+host+'/'+i}))
  };
}

export const groups = [
  sample('Browser internals',19,21,7,true,[
    ['developer.mozilla.org','WebExtensions API — MDN'],
    ['chromium.org','Chromium Architecture Overview'],
    ['firefox-source-docs.mozilla.org','Browser engine internals — Firefox Source Docs'],
    ['github.com','WHATWG HTML — HTML Standard'],
    ['developer.mozilla.org','CSS Subgrid — MDN'],
    ['github.com','Web Platform Tests'],
    ['vite.dev','Vite Build Options'],
    ['developer.chrome.com','Chrome DevTools — Performance panel']
  ]),
  sample('Linux dev tools',19,18,21,false,16),
  sample('Fonts & typography',17,14,34,true,[
    ['figma.com','A guide to variable fonts'],
    ['fonts.google.com','Google Fonts'],
    ['github.com','Variable fonts in CSS — Examples and tools'],
    ['css-tricks.com','A Complete Guide to CSS Container Queries'],
    ['fonts.adobe.com','Variable Fonts | Adobe Fonts'],
    ['youtube.com','Chrome rendering pipeline explained — YouTube']
  ]),
  sample('Steam Deck mods',15,23,9,false,14),
  sample('Wayland & graphics',6,18,18,false,[
    ['wiki.archlinux.org','Arch Linux Wiki — Wayland'],
    ['community.kde.org','KDE Plasma — Wayland Information'],
    ['gitlab.freedesktop.org','Wayland Protocols — GitLab'],
    ['docs.fedoraproject.org','Fedora Workstation — Wayland by Default']
  ]),
  sample('Reading list',-3,20,41,true,22),
  sample('Archive',-22,10,12,false,37)
];
