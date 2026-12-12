const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'maya-test-'));
process.env.DB_PATH=path.join(tmp,'test.json');
process.env.JWT_SECRET='test-only-secret-not-production';
process.env.META_APP_SECRET='test-webhook-secret';
delete process.env.DEEPSEEK_API_KEY;delete process.env.ANTHROPIC_API_KEY;
const {store,Bots,Tenants,Conversations,Messages,Leads,flush}=require('../src/db');
const {snapshot,promptFor,publicBot,cleanKnowledge,stagesFor}=require('../src/workspace');
const {simulate,handleInbound}=require('../src/engine');
const app=require('../src/server');
const jwt=require('jsonwebtoken');
let listener,base;
const owner=Tenants.create({name:'Test A',email:'a@example.test',password_hash:'test'}),other=Tenants.create({name:'Test B',email:'b@example.test',password_hash:'test'});
const bot=Bots.create({tenant_id:owner.id,business_name:'Clinic A',industry:'clinic',system_prompt:'Receptionist',meta_token:'TEST_TOKEN',meta_verify_token:'TEST_VERIFY',meta_phone_id:'12345678'});
const bot2=Bots.create({tenant_id:other.id,business_name:'Other',industry:'other'});
const conv=Conversations.getOrCreate(bot.id,owner.id,'923000000001');
const foreign=Conversations.getOrCreate(bot2.id,other.id,'923000000002');
const leadId=Leads.create({bot_id:bot2.id,tenant_id:other.id,customer:foreign.customer,type:'inquiry',detail:'test'});
const auth=(tenant)=>'token='+jwt.sign({id:tenant.id},process.env.JWT_SECRET);
async function req(url,method='GET',body,tenant=owner,headers={}){
 const r=await fetch(base+url,{method,headers:{Cookie:auth(tenant),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:r.status,data:await r.json().catch(()=>null)}
}
test.before(async()=>{listener=app.listen(0,'127.0.0.1');await new Promise(r=>listener.on('listening',r));base='http://127.0.0.1:'+listener.address().port});
test.after(async()=>{await new Promise(r=>listener.close(r));flush();fs.rmSync(tmp,{recursive:true,force:true})});
test('industry stages and verified knowledge without fictional seed data',()=>{assert.deepEqual(stagesFor('dental'),['Requested','Booked','Confirmed','Seen']);assert.match(promptFor({...bot,knowledge:['Monday','Consultation fee 100','Warm','']}),/Consultation fee 100/);assert.throws(()=>cleanKnowledge(['x']));assert.equal(publicBot(bot).meta_token,undefined);assert.equal(publicBot(bot).meta_verify_token,undefined)});
test('bot APIs mask credentials and reject cross-tenant reads and credential overwrite',async()=>{const x=await req('/api/bots/'+bot.id);assert.equal(x.status,200);assert.equal(x.data.meta_token,undefined);assert.equal(x.data.has_meta_token,true);assert.equal((await req('/api/bots/'+bot.id,'GET',undefined,other)).status,404);assert.equal((await req('/api/bots/'+bot.id,'PUT',{meta_phone_id:'1234'})).status,400)});
test('owner-only knowledge and pipeline updates',async()=>{const p='/api/bots/'+bot.id;assert.equal((await req(p+'/knowledge','PUT',{knowledge:['9-5','fee 100','polite','call team']})).status,200);assert.match(promptFor(bot),/fee 100/);assert.equal((await req(p+'/conversations/'+conv.id+'/stage','PUT',{stage:2})).status,200);assert.equal(conv.pipeline_stage,2);assert.equal((await req(p+'/conversations/'+foreign.id+'/stage','PUT',{stage:1})).status,404);assert.equal((await req('/api/leads/'+leadId+'/handled','POST')).status,404)});
test('takeover stops AI and manual reply cannot send outside the service window',async()=>{const p='/api/bots/'+bot.id+'/conversations/'+conv.id;assert.equal((await req(p+'/takeover','PUT',{taken_over:true})).status,200);const before=store.messages.length;const msg={bot,customer:conv.customer,text:'Hello',metaId:'wamid.test',timestamp:Date.now()-90000000};assert.equal((await handleInbound(msg)).paused,true);assert.equal(store.messages.length,before+1);assert.equal((await handleInbound(msg)).duplicate,true);assert.equal(store.messages.length,before+1);assert.equal((await req(p+'/reply','POST',{text:'Hi'})).status,409);});
test('test console never creates real messages, leads or external sends',async()=>{const before=[store.conversations.length,store.messages.length,store.leads.length];const result=await req('/api/bots/'+bot.id+'/test','POST',{text:'I want to book',customer:'923000000003'});assert.equal(result.status,200);assert.ok(result.data.reply);assert.deepEqual([store.conversations.length,store.messages.length,store.leads.length],before);assert.ok((await simulate({bot,text:'Hi'})).demo)});
test('snapshots exclude demo and other tenants; count only confirmed AI sends',()=>{const demo=Conversations.getOrCreate(bot.id,owner.id,'demo-customer');Messages.add(demo.id,bot.id,'user','test');Messages.add(conv.id,bot.id,'assistant','old unknown');Messages.add(conv.id,bot.id,'assistant','accepted',{delivery:'accepted'});Messages.add(conv.id,bot.id,'assistant','failed',{delivery:'failed'});const s=snapshot(bot,store.conversations,store.messages,store.leads);assert.equal(s.metrics.conversations,1);assert.equal(s.metrics.ai_replies,1);assert.equal(s.metrics.needs_attention,1);assert.equal(s.columns[2].items[0].id,conv.id)});
test('invalid webhook signatures and duplicate routing rejected; legacy signup gated',async()=>{assert.throws(()=>Bots.update(bot2.id,{meta_phone_id:bot.meta_phone_id}));assert.equal((await req('/webhook','POST',{entry:[]})).status,401);const payload=JSON.stringify({entry:[]});const sig='sha256='+crypto.createHmac('sha256',process.env.META_APP_SECRET).update(payload).digest('hex');assert.equal((await req('/webhook','POST',{entry:[]},owner,{'X-Hub-Signature-256':sig})).status,200);assert.equal((await req('/api/bots/'+bot.id+'/embedded-signup','POST',{})).status,503)});
