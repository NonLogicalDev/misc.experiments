import assert from 'node:assert/strict';
import {setTimeout as sleep} from 'node:timers/promises';

// Runs in the disposable library after the ordinary ungrouped workflow.
export async function checkTabGroups(base: string, evaluate: (code: string) => Promise<unknown>, activate: (enabling: boolean) => Promise<void>) {
  const run = (expression: string) => evaluate('(async api=>{return '+expression+'})(globalThis.browser ?? chrome)');
  async function wait(expression: string) {
    for (let i=0;i<80;i++) {
      if (await run(expression)) return;
      await sleep(80);
    }
    throw Error('Timed out: '+expression+'\n'+await evaluate('document.body.innerText.slice(0,430)'));
  }
  const access = 'api.permissions.contains({permissions:["tabGroups"]})';
  async function toggle(on: boolean) {
    await evaluate('document.querySelector("#settings").click()');
    await wait('!document.querySelector("#respectGroups").disabled');
    await evaluate('document.querySelector("#respectGroups").focus()');
    await activate(on);
    await wait('document.querySelector("#respectGroups").ariaChecked==="'+on+'"');
    assert.equal(await run(access),on);
    await evaluate('document.querySelector("#prefs [data-testid=close]").click()');
  }

  await run('api.tabs.getCurrent().then(t=>api.tabs.update(t.id,{active:true})).then(()=>true)');
  await wait('!document.hidden');
  assert.equal(await run(access),false);
  await toggle(true);
  const library = await run('api.tabs.getCurrent().then(t=>t.id)');
  const urls = ['/group-a','/group-b','/outside'].map(path=>base+path);
  await run(`(async () => {
    await api.storage.local.set({groups:[],copy:false,keep:true});
    const ids = [];
    for (const url of ${JSON.stringify(urls)}) ids.push((await api.tabs.create({url,active:false})).id);
    const groupId = await api.tabs.group({tabIds:ids.slice(0,2)});
    await api.tabGroups.update(groupId,{title:'Work project',color:'purple'});
    return true;
  })()`);
  await wait('api.tabs.query({}).then(ts=>ts.every(t=>t.status==="complete"))');
  await wait('!!document.querySelector("[data-testid=empty]")');
  await evaluate('document.querySelector("#save").click()');
  await wait('!!document.querySelector("[data-color=purple]")');
  await wait('api.tabs.query({}).then(ts=>!ts.some(t=>'+JSON.stringify(urls)+'.includes(t.url)))');
  const groups = JSON.parse(String(await run('api.storage.local.get("groups").then(d=>JSON.stringify(d.groups))')));
  assert.equal(groups.length,2);
  const native = groups.find((g: {browserGroup?: unknown}) => g.browserGroup);
  assert.equal(native.name,'Work project');
  assert.deepEqual(native.browserGroup,{color:'purple',collapsed:false});
  assert.deepEqual(native.tabs.map((t: {url:string})=>t.url),urls.slice(0,2));
  await evaluate('document.querySelector("[data-color=purple] [data-testid=restore]").click()');
  await wait('api.tabGroups.query({title:"Work project",color:"purple"}).then(gs=>gs.length===1)');
  const restored = await run('api.tabGroups.query({title:"Work project"}).then(([g])=>api.tabs.query({groupId:g.id})).then(ts=>JSON.stringify(ts.map(t=>t.url)))');
  assert.deepEqual(JSON.parse(String(restored)),urls.slice(0,2));
  await run('api.tabs.update('+library+',{active:true}).then(()=>true)');
  await wait('!document.hidden');
  await toggle(false);
  console.log('PASS: optional tab group permission, separate capture, named and colored native restore, release access.');
}
