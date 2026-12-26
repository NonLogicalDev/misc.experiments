import assert from 'node:assert/strict';
import {createServer} from 'vite';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
const server=await createServer({configFile:false,server:{middlewareMode:true},logLevel:'silent'});
try {
 const {Compare}=await server.ssrLoadModule('/job-dock.jsx');
 const group={label:'Runs',note:'',metrics:[{label:'Edge error',higherBetter:false}],rows:[{label:'Base',values:[8034.890637207031]},{label:'New',values:[6637.038433837891]},{label:'Waiting',values:[null],status:'Awaiting evaluation'}]};
 const html=renderToStaticMarkup(React.createElement(Compare,{comparisons:[group]}));
 assert.match(html,/>8034\.89</);assert.match(html,/Exact value: 8034\.890637207031/);
 assert.match(html,/>6637\.04</);assert.equal((html.match(/>Baseline</g)||[]).length,1);
 assert.equal((html.match(/>Awaiting evaluation</g)||[]).length,1);
 assert.match(html,/compare-value[^>]*>—</);assert.match(html,/−17\.40%/);
 console.log('comparison display rounds values, keeps exact hover, and avoids repeated labels');
}finally{await server.close()}
