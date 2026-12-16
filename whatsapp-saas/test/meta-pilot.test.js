const test=require('node:test'),assert=require('node:assert/strict');
const {metaClient}=require('../src/meta-embedded-signup');
const {sealCredential,openCredential}=require('../src/wa-credentials');
const key=Buffer.alloc(32,19).toString('base64');
test('pilot credential encryption rejects cross-bot use',()=>{const s=sealCredential('secret','bot1',key);assert.notEqual(s,'secret');assert.equal(openCredential(s,'bot1',key),'secret');assert.throws(()=>openCredential(s,'bot2',key));});
test('Meta connection verifies app, scopes, number ownership, and successful registration',async()=>{
 const calls=[];const fetcher=async(url,opt)=>{const path=new URL(url).pathname;calls.push(path);let data;
 if(path.endsWith('/oauth/access_token'))data={access_token:'mock'};
 else if(path.endsWith('/debug_token'))data={data:{is_valid:true,app_id:'123456',scopes:['whatsapp_business_management','whatsapp_business_messaging']}};
 else if(path.endsWith('/phone_numbers'))data={data:[{id:'123456789',display_phone_number:'+92 337 7571119'}]};
 else data={success:true};
 return {ok:true,json:async()=>data}};
 const c=metaClient({appId:'123456',appSecret:'secret',version:'v27.0',fetcher});const x=await c.exchange('mock-code');assert.equal(x.token,'mock');assert.equal(await c.verifyNumber({token:x.token,wabaId:'987654',phoneId:'123456789'}),'923377571119');await assert.rejects(c.verifyNumber({token:x.token,wabaId:'987654',phoneId:'123456780'}));await c.activate({token:x.token,wabaId:'987654',phoneId:'123456789',pin:'123456'});assert.ok(calls.some(p=>p.endsWith('/register')));
});
test('token with missing permissions or wrong app fails; unsuccessful registration fails',async()=>{
 const c=metaClient({appId:'123456',appSecret:'secret',fetcher:async(url)=>({ok:true,json:async()=>String(url).includes('oauth/access_token')?{access_token:'mock'}:String(url).includes('debug_token')?{data:{is_valid:true,app_id:'wrong',scopes:[]}}:{success:false}})});
 await assert.rejects(c.exchange('code'));await assert.rejects(c.activate({token:'mock',wabaId:'987654',phoneId:'123456789',pin:'123456'}));
});
