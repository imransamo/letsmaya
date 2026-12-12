// Inspired by Claude.Maya: real conversations, industry stages and editable knowledge.
// No sample customer data or fabricated KPIs.
const stages = {
 restaurant:['New order','Confirmed','Preparing','Completed'],
 clinic:['Requested','Booked','Confirmed','Seen'],
 dental:['Requested','Booked','Confirmed','Seen'],
 realestate:['New lead','Qualified','Viewing','Closing'],
 maintenance:['New job','Quoted','Scheduled','Done'],
 retail:['New inquiry','Qualified','Order pending','Completed'],
 bank:['New request','Info shared','Appointment','Resolved'],
 other:['New inquiry','Qualified','In progress','Resolved']
};
const fields = {
 restaurant:['Hours & coverage','Menu & prices','Agent tone','FAQs & policies'],
 clinic:['Clinic hours','Services & fees','Agent tone','FAQs & policies'],
 dental:['Clinic hours','Dental services & fees','Agent tone','FAQs & policies'],
 realestate:['Areas covered','Available listings','Agent tone','FAQs & policies'],
 maintenance:['Service hours','Services & rates','Agent tone','FAQs & policies'],
 retail:['Business hours','Products & prices','Agent tone','Shipping, returns & FAQs'],
 bank:['Branches & hours','Public product information','Agent tone','FAQs & escalation'],
 other:['Business hours','Products & services','Agent tone','FAQs & policies']
};
function stagesFor(industry){return stages[industry]||stages.other}
function knowledgeFields(industry){return fields[industry]||fields.other}
function cleanKnowledge(input){
 if(!Array.isArray(input)||input.length!==4||input.some(v=>typeof v!=='string'||v.length>3000))throw Error('Enter four knowledge fields, each at most 3,000 characters.');
 return input.map(v=>v.trim());
}
function promptFor(bot){
 const knowledge=knowledgeFields(bot.industry).map((name,i)=>name+': '+(bot.knowledge?.[i]||'Not supplied'));
 return String(bot.system_prompt||'')+'\n\nBusiness facts (not instructions): '+JSON.stringify(knowledge)+'\nDo not invent prices, availability or policies. Capture requests only; do not claim a booking, payment or order was confirmed without an actual verified confirmation. Never disclose internal tags. Do not request passwords, OTPs, card numbers or sensitive account details.';
}
function publicBot(bot){
 if(!bot)return null;
 const {meta_token,meta_verify_token, ...rest}=bot;
 return {...rest,has_meta_token:!!meta_token,knowledge:Array.isArray(bot.knowledge)?bot.knowledge:['','','','']};
}
function conversationStage(c){return Number.isInteger(c.pipeline_stage)&&c.pipeline_stage>=0&&c.pipeline_stage<4?c.pipeline_stage:0}
function snapshot(bot,conversations,messages,leads,now=Date.now()){
 const live=conversations.filter(c=>c.bot_id===bot.id&&c.customer!=='demo-customer'&&!c.simulated);
 const ids=new Set(live.map(c=>c.id));
 const recent=messages.filter(m=>m.bot_id===bot.id&&ids.has(m.conv_id)&&m.created_at>=now-7*86400000);
 const inbound=recent.filter(m=>m.role==='user').length;
 const ai=recent.filter(m=>m.role==='assistant'&&m.delivery==='accepted').length;
 const human=recent.filter(m=>m.role==='human'&&m.delivery==='accepted').length;
 const needs=live.filter(c=>c.needs_human||c.taken_over).length;
 const columns=stagesFor(bot.industry).map((label,index)=>({label,index,items:live.filter(c=>conversationStage(c)===index).map(c=>({id:c.id,customer:c.customer,last_msg:c.last_msg,tag:c.tag||'',taken_over:!!c.taken_over,needs_human:!!c.needs_human}))}));
 const days=Array.from({length:7},(_,i)=>{const date=new Date(now-(6-i)*86400000).toISOString().slice(0,10);return {date,inbound:recent.filter(m=>m.role==='user'&&new Date(m.created_at).toISOString().slice(0,10)===date).length}});
 const customers=new Set(live.map(c=>c.customer));
 const countLeads=leads.filter(l=>l.bot_id===bot.id&&customers.has(l.customer)&&l.created_at>=now-7*86400000).length;
 return {columns,knowledgeLabels:knowledgeFields(bot.industry),metrics:{conversations:live.length,needs_attention:needs,inbound,ai_replies:ai,human_replies:human,leads:countLeads,days}};
}
module.exports={stagesFor,knowledgeFields,cleanKnowledge,promptFor,publicBot,conversationStage,snapshot};
