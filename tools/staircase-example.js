// Build the local example from the original debug archive, excluding results
// and machine settings. Keep the customer's source drawings out of git.
const fs = require('node:fs');
const Zip = require('../js/zip');
async function main() {
  const entries = await Zip.read(fs.readFileSync(process.argv[2] || 'debug/nest-debug-20261220-131302.zip'));
  const debug = JSON.parse(new TextDecoder().decode(entries.find(e=>e.name==='debug.json').data));
  const sources = entries.filter(e=>e.name.startsWith('sources/') && /\.dxf$/i.test(e.name));
  if (sources.length!==4 || debug.files.length!==4) throw Error('Expected the four staircase drawings');
  const files = debug.files.map(({name,options})=>({name,options}));
  if (!files.every(f=>sources.some(s=>s.name==='sources/'+f.name))) throw Error('Missing drawing');
  fs.writeFileSync('examples/staircase.zip',Zip.bytes([...sources,{name:'files.json',data:JSON.stringify(files)}]));
}
main().catch(e=>{ console.error(e); process.exitCode=1; });
