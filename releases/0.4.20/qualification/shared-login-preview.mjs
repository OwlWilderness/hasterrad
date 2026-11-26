// Ongoing loopback-only synthetic preview. A restart discards its SQLite/profile fixtures.
import {rmSync} from 'node:fs';
import {prepareDirectory,sharedFixture} from './tests/shared-login-fixture.mjs';
const root=prepareDirectory();
let fixture;
try {
  fixture=await sharedFixture({root,appPort:18720,issuerPort:18721});
  fixture.seedActors();
  console.log(`Synthetic Hasterrad: ${fixture.origin}/`);
  console.log(`Disposable registration callback: ${fixture.callback}`);
  console.log('No real credentials. Ctrl-C to stop and delete the synthetic stores.');
} catch(error) {
  await fixture?.close();rmSync(root,{recursive:true,force:true});throw error;
}
let stopping=false;
const stop=async()=>{if(stopping)return;stopping=true;try{await fixture.close();}finally{rmSync(root,{recursive:true,force:true});}};
process.once('SIGTERM',stop);process.once('SIGINT',stop);
