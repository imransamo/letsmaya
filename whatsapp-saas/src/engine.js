// ─────────────────────────────────────────────────────────────────────────────
// engine.js — The brain + the pipe
//
// Handles one incoming WhatsApp message end to end:
//   1. Find which tenant's bot owns the receiving number
//   2. Load that conversation's history
//   3. Ask the AI (DeepSeek primary, Claude fallback) with the tenant's own
//      system prompt
//   4. Detect & log any lead, alert the manager
//   5. Send the reply back via Meta Cloud API
//
// Works in DEMO MODE with no Meta/DeepSeek/Anthropic keys so you can show it
// off offline.
// ─────────────────────────────────────────────────────────────────────────────

const axios = require("axios");
const Anthropic = require("@anthropic-ai/sdk");
const { Bots, Conversations, Messages, Leads } = require("./db");
const { extractLead } = require("./templates");
const { promptFor } = require("./workspace");
const { openCredential }=require("./wa-credentials");

const META_API_VERSION = process.env.META_API_VERSION || "v21.0";
const GLOBAL_ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || "";
const MODEL = process.env.CLAUDE_MODEL || "claude-haiku-4-5-20251001";

const GLOBAL_DEEPSEEK_KEY = process.env.DEEPSEEK_API_KEY || "";
const DEEPSEEK_MODEL = process.env.DEEPSEEK_MODEL || "deepseek-chat";
const DEEPSEEK_URL = "https://api.deepseek.com/chat/completions";

const anthropic = GLOBAL_ANTHROPIC_KEY ? new Anthropic({ apiKey: GLOBAL_ANTHROPIC_KEY }) : null;

// ─── Ask DeepSeek for a reply (OpenAI-compatible chat completions) ────────────
async function tryDeepSeek(bot, history) {
  if (!GLOBAL_DEEPSEEK_KEY) return null;
  const res = await axios.post(
    DEEPSEEK_URL,
    {
      model: DEEPSEEK_MODEL,
      max_tokens: 600,
      messages: [
        { role: "system", content: promptFor(bot) },
        ...history.map((m) => ({ role: m.role, content: m.content })),
      ],
    },
    { headers: { Authorization: `Bearer ${GLOBAL_DEEPSEEK_KEY}`, "Content-Type": "application/json" }, timeout: 30000 }
  );
  return res.data?.choices?.[0]?.message?.content?.trim() || null;
}

// ─── Send a text message back to the customer via Meta Cloud API ──────────────
async function sendWhatsApp(bot, toPhone, text) {
  const clean = String(toPhone).replace(/\D/g, "");
  if (!bot.meta_phone_id || !bot.meta_token) {
    return { demo: true };
  }
  if(!/^\d{7,15}$/.test(clean)||!text||String(text).length>4096)throw Error("Invalid outbound message");
  if(bot.meta_token_expiry&&Date.parse(bot.meta_token_expiry)<=Date.now())throw Error("Meta token expired");
  if(Bots.byPhoneId(bot.meta_phone_id)!==bot)throw Error("Route is not active");
  const token=openCredential(bot.meta_token,bot.id);
  const url = `https://graph.facebook.com/${META_API_VERSION}/${bot.meta_phone_id}/messages`;
  const res = await axios.post(
    url,
    { messaging_product: "whatsapp", recipient_type: "individual", to: clean, type: "text", text: { body: text } },
    { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, timeout: 30000 }
  );
  return res.data;
}

// ─── Ask the AI for a reply: DeepSeek primary, Claude fallback ────────────────
async function think(bot, history) {
  if (!GLOBAL_DEEPSEEK_KEY && !anthropic) {
    // DEMO MODE — canned but contextual so demos work with zero keys.
    const last = history[history.length - 1]?.content?.toLowerCase() || "";
    if (/price|rate|kitna|cost|how much/.test(last))
      return `Thanks for asking! I'll get you the exact pricing. Could you tell me which item or service you're interested in?`;
    if (/book|appointment|order|chahiye|want/.test(last))
      return `Happy to help with that. Can I get your name and preferred time?\n[[LEAD type=inquiry detail=demo interest captured]]`;
    return `Hi! This is the ${bot.business_name} assistant. How can I help you today? (Demo mode — connect a DeepSeek or Anthropic key for full AI replies.)`;
  }

  if (GLOBAL_DEEPSEEK_KEY) {
    try {
      const reply = await tryDeepSeek(bot, history);
      if (reply) return reply;
    } catch (e) {
      console.error("DeepSeek error, falling back to Claude:", e.response?.status || "provider_error");
    }
  }

  if (anthropic) {
    const msg = await anthropic.messages.create({
      model: MODEL,
      max_tokens: 600,
      system: [{ type: "text", text: promptFor(bot), cache_control: { type: "ephemeral" } }],
      messages: history.map((m) => ({ role: m.role, content: m.content })),
    });
    return msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
  }

  throw new Error("DeepSeek failed and no Anthropic fallback is configured.");
}

// ─── Alert the business owner when a real lead comes in ───────────────────────
async function alertManager(bot, customer, lead) {
  if (!bot.manager_phone) return;
  const txt = `🔔 ${bot.business_name} — new ${lead.type.toUpperCase()}\nFrom: ${customer}\n${lead.detail || ""}`.trim();
  try { await sendWhatsApp(bot, bot.manager_phone, txt); }
  catch (e) { console.error("manager alert failed:", e.message); }
}

// ─── Main entry: process one inbound message ──────────────────────────────────
// Returns the reply text (handy for the dashboard test console & demos).
async function simulate({bot,history=[],text}){
 const h=history.slice(-18).map(m=>({role:m.role,content:m.content})).filter(m=>['user','assistant'].includes(m.role)&&typeof m.content==='string').map(m=>({...m,content:m.content.slice(0,4000)}));
 const out=extractLead(await think(bot,[...h,{role:'user',content:text}]));
 return {...out,reply:out.clean||'Please tell us how we can help.',demo:!GLOBAL_DEEPSEEK_KEY&&!anthropic};
}
const queues=new Map();
function handleInbound(input){
 const key=input.bot.id+':'+input.customer;
 const job=(queues.get(key)||Promise.resolve()).catch(()=>{}).then(()=>processInbound(input));
 queues.set(key,job);
 return job.finally(()=>{if(queues.get(key)===job)queues.delete(key)});
}
async function processInbound({bot,customer,text,metaId,timestamp}){
 if(!bot.active||!metaId||!/^\d{7,15}$/.test(customer)||!text)return {ignored:true};
 if(Messages.hasInbound(bot.id,metaId))return {duplicate:true};
 const conv=Conversations.getOrCreate(bot.id,bot.tenant_id,customer);
 Messages.add(conv.id,bot.id,'user',text,{meta_id:metaId});
 if(!bot.meta_first_inbound_at)Bots.update(bot.id,{meta_first_inbound_at:new Date().toISOString()});
 Conversations.update(conv.id,{last_inbound_at:Math.min(Date.now(),timestamp||Date.now())});
 Conversations.touch(conv.id,text.slice(0,120));
 if(conv.taken_over)return {paused:true};
 let out;
 try{out=extractLead(await think(bot,Messages.history(conv.id,20)))}catch{out={clean:'Sorry, we are unable to reply right now. Our team can assist.',lead:null}}
 if(out.lead){
  Leads.create({bot_id:bot.id,tenant_id:bot.tenant_id,customer,type:out.lead.type,detail:out.lead.detail});
  Conversations.update(conv.id,{tag:out.lead.type,needs_human:conv.needs_human||['complaint','callback'].includes(out.lead.type)});
 }
 // Re-check handoff and routing after model latency; a human may have taken over.
 if(conv.taken_over||!bot.active||Bots.byPhoneId(bot.meta_phone_id)!==bot)return {paused:true};
 const reply=out.clean||'Please tell us how we can help.';
 let accepted=false;
 try{const sent=await sendWhatsApp(bot,customer,reply);accepted=!!sent?.messages?.[0]?.id}catch{console.error('WhatsApp reply failed')}
 Messages.add(conv.id,bot.id,'assistant',reply,{delivery:accepted?'accepted':'failed'});
 if(accepted){if(!bot.meta_first_reply_at)Bots.update(bot.id,{meta_first_reply_at:new Date().toISOString()});Conversations.touch(conv.id,reply.slice(0,120));if(out.lead&&!conv.taken_over)await alertManager(bot,customer,out.lead);}
 else Conversations.update(conv.id,{needs_human:true});
 return {reply,lead:out.lead,accepted};
}
// ─── Meta webhook payload → normalised messages ───────────────────────────────
function parseMetaWebhook(body) {
  const out = [];
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const phoneId = value.metadata?.phone_number_id;
      for (const m of value.messages || []) {
        if (m.type !== "text") continue;
        out.push({ phoneId, customer: m.from, text: m.text?.body || "", metaId:m.id, timestamp:Number(m.timestamp)*1000 });
      }
    }
  }
  return out;
}

module.exports = { handleInbound, parseMetaWebhook, sendWhatsApp, simulate, Bots };
