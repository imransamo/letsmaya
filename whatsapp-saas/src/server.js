// ─────────────────────────────────────────────────────────────────────────────
// server.js — Express app wiring everything together
//
//   • Landing page + signup/login            (public)
//   • Tenant dashboard API (JWT cookie auth)  (private, scoped per tenant)
//   • Meta WhatsApp webhook                    (verify + receive)
// ─────────────────────────────────────────────────────────────────────────────

const express = require("express");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const path = require("path");

const { Tenants, Bots, Conversations, Messages, Leads, flush, store } = require("./db");
const crypto = require("node:crypto");
const { metaClient,validMetaId,validPin }=require("./meta-embedded-signup");
const {credentialKeyReady,sealCredential}=require("./wa-credentials");
const { publicBot,cleanKnowledge,snapshot } = require("./workspace");
const { buildPrompt, listIndustries, TEMPLATES } = require("./templates");
const { handleInbound, parseMetaWebhook, sendWhatsApp, simulate } = require("./engine");

const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";
const app = express();
app.set("trust proxy",1);
app.use(express.json({ limit: "1mb", verify:(req,res,buf)=>{if(req.originalUrl.split("?")[0]==="/webhook")req.rawBody=Buffer.from(buf)} }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use((req,res,next)=>{if(req.path.startsWith("/api/")){res.set("Cache-Control","no-store");if(!["GET","HEAD","OPTIONS"].includes(req.method)&&req.get("Origin")&&req.get("Origin")!==PUBLIC_BASE_URL)return res.status(403).json({error:"Invalid origin"});}next()});
app.use(express.static(path.join(__dirname, "..", "public")));

// ─── Auth helpers ─────────────────────────────────────────────────────────────
function sign(tenant) {
  return jwt.sign({ id: tenant.id, email: tenant.email }, JWT_SECRET, { expiresIn: "30d" });
}
function auth(req, res, next) {
  const token = req.cookies.token;
  if (!token) return res.status(401).json({ error: "not logged in" });
  try {
    req.tenant = jwt.verify(token, JWT_SECRET);
    if(!Tenants.byId(req.tenant.id))return res.status(401).json({error:"Session expired"});
    next();
  } catch {
    res.status(401).json({ error: "invalid session" });
  }
}
// Ensure a bot belongs to the logged-in tenant (prevents cross-tenant access).
function ownBot(req, res, next) {
  const bot = Bots.byId(req.params.botId);
  if (!bot || bot.tenant_id !== req.tenant.id) return res.status(404).json({ error: "not found" });
  req.bot = bot;
  next();
}


// ─── Public legal/compliance pages required by Meta ──────────────────────────
const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || "https://letsmaya.com";
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || "support@letsmaya.com";
const META_API_VERSION = process.env.META_API_VERSION || "v21.0";
const META_APP_ID = process.env.META_APP_ID || "1540959850756893";
const META_CONFIG_ID = process.env.META_CONFIG_ID || "2301673067305775";
const META_APP_SECRET = process.env.META_APP_SECRET || "";
const DEFAULT_VERIFY_TOKEN = process.env.GLOBAL_VERIFY_TOKEN || "letsmaya_verify_123";

async function graphFetch(pathname, { method = "GET", accessToken, body } = {}) {
  const url = new URL(`https://graph.facebook.com/${META_API_VERSION}${pathname}`);
  if (accessToken) url.searchParams.set("access_token", accessToken);
  const response = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = data?.error?.message || `Graph API request failed: ${response.status}`;
    throw new Error(msg);
  }
  return data;
}

function legalPage(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | LetsMaya</title><style>body{font-family:Arial,sans-serif;max-width:860px;margin:40px auto;padding:0 20px;line-height:1.65;color:#10211f}h1,h2{line-height:1.2}a{color:#0f4f47}</style></head><body><p><a href="/">← Back to LetsMaya</a></p>${body}</body></html>`;
}

app.get("/privacy", (_req, res) => {
  res.type("html").send(legalPage("Privacy Policy", `
    <h1>Privacy Policy</h1>
    <p>Last updated: 31 May 2026</p>
    <p>LetsMaya provides WhatsApp AI agent tools for businesses. We collect account details, business settings, WhatsApp connection details, messages, leads, and usage information needed to run the service.</p>
    <h2>How we use data</h2>
    <p>We use data to authenticate users, operate WhatsApp automation, display conversations and leads, improve the service, provide support, and meet legal or security requirements.</p>
    <h2>WhatsApp and Meta data</h2>
    <p>When a business connects WhatsApp, we process message data and WhatsApp business identifiers only to provide the service requested by that business.</p>
    <h2>Sharing</h2>
    <p>We do not sell user data. We may share data with service providers needed for hosting, messaging, AI processing, analytics, security, and legal compliance.</p>
    <h2>Data deletion</h2>
    <p>Users can request deletion by visiting <a href="/data-deletion">/data-deletion</a> or emailing ${CONTACT_EMAIL}.</p>
    <h2>Contact</h2>
    <p>For privacy questions, contact ${CONTACT_EMAIL}.</p>
  `));
});

app.get("/terms", (_req, res) => {
  res.type("html").send(legalPage("Terms of Service", `
    <h1>Terms of Service</h1>
    <p>Last updated: 31 May 2026</p>
    <p>LetsMaya is a WhatsApp AI agent platform for businesses. By using the service, you agree to use it lawfully and only for businesses you are authorised to manage.</p>
    <h2>Customer responsibility</h2>
    <p>You are responsible for your business content, WhatsApp templates, customer communications, and compliance with applicable laws and Meta/WhatsApp policies.</p>
    <h2>Service availability</h2>
    <p>We aim to keep the service available, but we do not guarantee uninterrupted operation. Third-party services such as Meta, WhatsApp, AI providers, hosting, and payment providers may affect availability.</p>
    <h2>AI replies</h2>
    <p>AI-generated replies may require review. Businesses should monitor important customer conversations and avoid using the service for emergency, medical, legal, or financial advice without proper human oversight.</p>
    <h2>Contact</h2>
    <p>For support, contact ${CONTACT_EMAIL}.</p>
  `));
});

app.get("/data-deletion", (_req, res) => {
  res.type("html").send(legalPage("Data Deletion", `
    <h1>Data Deletion Instructions</h1>
    <p>You can request deletion of your LetsMaya account and related data by emailing ${CONTACT_EMAIL} from your registered email address.</p>
    <p>Please include your business name and the WhatsApp number connected to your account. We will review and process valid requests as soon as reasonably possible.</p>
  `));
});

// Meta Data Deletion Callback. Meta may POST a signed_request here. We return a
// confirmation code and status URL, which is the response format Meta expects.
app.post("/data-deletion", (req, res) => {
  const confirmation = `delete-${Date.now().toString(36)}`;
  console.log("Meta data deletion request received", { hasSignedRequest: !!req.body?.signed_request, confirmation });
  res.json({ url: `${PUBLIC_BASE_URL}/data-deletion?code=${confirmation}`, confirmation_code: confirmation });
});

app.get("/auth/facebook/deauthorize", (_req, res) => {
  res.type("html").send(legalPage("Facebook Deauthorization", `
    <h1>Facebook Deauthorization</h1>
    <p>This endpoint is active. If you disconnect LetsMaya from Meta, related access may be removed and you can request deletion at <a href="/data-deletion">/data-deletion</a>.</p>
  `));
});

app.post("/auth/facebook/deauthorize", (req, res) => {
  console.log("Facebook deauthorize callback received", { hasSignedRequest: !!req.body?.signed_request });
  res.json({ ok: true });
});

app.get("/auth/facebook/callback", (req, res) => {
  // Placeholder route for Meta OAuth / Embedded Signup redirect. Full token
  // exchange should be added when Embedded Signup is wired into the dashboard.
  res.type("html").send(legalPage("Facebook Login Connected", `
    <h1>Facebook Login Connected</h1>
    <p>This callback endpoint is active for LetsMaya. Return to the LetsMaya dashboard to continue setup.</p>
  `));
});

// ─── Public: industries list (used by signup form) ────────────────────────────
app.get("/api/industries", (_req, res) => res.json(listIndustries()));

// ─── Auth: signup / login / logout / me ───────────────────────────────────────
app.post("/api/signup", async (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: "all fields required" });
  if (Tenants.byEmail(email)) return res.status(409).json({ error: "email already registered" });
  const hash = await bcrypt.hash(password, 10);
  const tenant = Tenants.create({ name, email, password_hash: hash });
  res.cookie("token", sign(tenant), { httpOnly: true, sameSite: "lax", secure:process.env.NODE_ENV==="production"||req.secure, maxAge: 2592000000 });
  res.json({ ok: true, tenant: { id: tenant.id, name: tenant.name, email: tenant.email } });
});

app.post("/api/login", async (req, res) => {
  const { email, password } = req.body || {};
  const tenant = email && Tenants.byEmail(email);
  if (!tenant || !(await bcrypt.compare(password || "", tenant.password_hash)))
    return res.status(401).json({ error: "wrong email or password" });
  res.cookie("token", sign(tenant), { httpOnly: true, sameSite: "lax", secure:process.env.NODE_ENV==="production"||req.secure, maxAge: 2592000000 });
  res.json({ ok: true, tenant: { id: tenant.id, name: tenant.name, email: tenant.email } });
});

app.post("/api/logout", (_req, res) => { res.clearCookie("token"); res.json({ ok: true }); });
app.get("/api/me", auth, (req, res) => {
  const t = Tenants.byId(req.tenant.id);
  res.json({ id: t.id, name: t.name, email: t.email, plan: t.plan });
});

// ─── Bots: create / list / read / update ──────────────────────────────────────
app.post("/api/bots", auth, (req, res) => {
  const { business_name, industry, greeting, language, manager_phone } = req.body || {};
  if (typeof business_name!=="string"||!business_name.trim()||business_name.length>100||!Object.hasOwn(TEMPLATES,industry)) return res.status(400).json({ error: "Valid business name and industry required" });
  const system_prompt = buildPrompt(industry, { business_name });
  const bot = Bots.create({
    tenant_id: req.tenant.id, business_name, industry, system_prompt,
    greeting: greeting || "", language: language || "auto", manager_phone: manager_phone || "",
  });
  res.json(publicBot(bot));
});

app.get("/api/bots", auth, (req, res) => res.json(Bots.byTenant(req.tenant.id).map(publicBot)));

app.get("/api/bots/:botId", auth, ownBot, (req, res) => res.json(publicBot(req.bot)));

app.put("/api/bots/:botId", auth, ownBot, (req, res) => {
  const b=req.body||{}, fields={};
  for(const k of ["business_name","system_prompt","greeting","language","manager_phone"])if(typeof b[k]==="string")fields[k]=b[k].slice(0,k==="system_prompt"?20000:500);
  if(Object.hasOwn(TEMPLATES,b.industry))fields.industry=b.industry;
  if(b.active===0||b.active===1){if(b.active===1&&["connecting","failed","connected_pending_activation"].includes(req.bot.meta_embedded_status))return res.status(409).json({error:"Use the verified activation flow"});fields.active=b.active;}
  // Do not allow ordinary updates to overwrite Meta credentials or connection state.
  if(["meta_phone_id","meta_token","meta_verify_token"].some(k=>k in b))return res.status(400).json({error:"Manual Meta connection requires a verified setup; use guided connection."});
  const updated=Bots.update(req.bot.id,fields);
  res.json(publicBot(updated));
});

// Regenerate the system prompt from the industry template (after editing name etc.)
app.post("/api/bots/:botId/reset-prompt", auth, ownBot, (req, res) => {
  const system_prompt = buildPrompt(req.bot.industry, { business_name: req.bot.business_name });
  res.json(publicBot(Bots.update(req.bot.id, { system_prompt })));
});

// ─── Dashboard data: stats, conversations, leads ──────────────────────────────
app.get("/api/bots/:botId/stats", auth, ownBot, (req, res) => res.json(Leads.stats(req.bot.id)));
app.get("/api/bots/:botId/conversations", auth, ownBot, (req, res) => res.json(Conversations.byBot(req.bot.id)));
app.get("/api/bots/:botId/conversations/:convId", auth, ownBot, (req, res) => {
  const conv = Conversations.byId(req.params.convId);
  if (!conv || conv.bot_id !== req.bot.id) return res.status(404).json({ error: "not found" });
  res.json({ conversation: conv, messages: Messages.thread(conv.id, 100) });
});
app.get("/api/bots/:botId/leads", auth, ownBot, (req, res) => res.json(Leads.byBot(req.bot.id)));
app.post("/api/leads/:id/handled", auth, (req, res) => { if(!Leads.markHandled(req.params.id,req.tenant.id))return res.status(404).json({error:"Not found"});res.json({ ok: true }); });


// ─── Unified operator workspace (real data only) ──────────────────────────
app.get("/api/bots/:botId/workspace",auth,ownBot,(req,res)=>res.json(snapshot(req.bot,store.conversations,store.messages,store.leads)));
app.put("/api/bots/:botId/knowledge",auth,ownBot,(req,res)=>{try{res.json(publicBot(Bots.update(req.bot.id,{knowledge:cleanKnowledge(req.body?.knowledge)})))}catch(e){res.status(400).json({error:e.message})}});
function ownedConversation(req,res,next){const c=Conversations.byId(req.params.convId);if(!c||c.bot_id!==req.bot.id||c.tenant_id!==req.tenant.id||c.customer==="demo-customer")return res.status(404).json({error:"Conversation not found"});req.conv=c;next()}
app.put("/api/bots/:botId/conversations/:convId/takeover",auth,ownBot,ownedConversation,(req,res)=>{if(typeof req.body?.taken_over!=="boolean")return res.status(400).json({error:"Choose takeover state"});res.json(Conversations.update(req.conv.id,{taken_over:req.body.taken_over,needs_human:req.body.taken_over?false:req.conv.needs_human}))});
app.put("/api/bots/:botId/conversations/:convId/stage",auth,ownBot,ownedConversation,(req,res)=>{const stage=req.body?.stage;if(!Number.isInteger(stage)||stage<0||stage>3)return res.status(400).json({error:"Invalid stage"});res.json(Conversations.update(req.conv.id,{pipeline_stage:stage}))});
const manualSends=new Set();
app.post("/api/bots/:botId/conversations/:convId/reply",auth,ownBot,ownedConversation,async(req,res)=>{
 const c=req.conv,bot=req.bot,text=typeof req.body?.text==="string"?req.body.text.trim():"";
 if(!text||text.length>4096)return res.status(400).json({error:"Enter a message (max 4096 characters)"});
 if(!c.taken_over)return res.status(409).json({error:"Take over this conversation before replying"});
 if(!c.last_inbound_at||Date.now()-c.last_inbound_at>=24*3600000)return res.status(409).json({error:"Customer service window closed. An approved template is required."});
 if(!bot.meta_phone_id||!bot.meta_token||!Bots.phoneAvailable(bot.id,bot.meta_phone_id))return res.status(409).json({error:"WhatsApp connection unavailable"});
 if(manualSends.has(c.id))return res.status(409).json({error:"A reply is already being sent"});
 manualSends.add(c.id);
 try{const sent=await sendWhatsApp(bot,c.customer,text);if(!sent?.messages?.[0]?.id)throw Error("Not accepted");Messages.add(c.id,bot.id,"human",text,{delivery:"accepted"});Conversations.touch(c.id,text.slice(0,120));res.json({ok:true})}catch{res.status(502).json({error:"Meta did not confirm the reply. Check the connection before retrying."})}finally{manualSends.delete(c.id)}
});

// ─── Meta Embedded Signup config for SaaS onboarding ─────────────────────────
// Default closed. Explicit pilot email + pilot number prevents accidental onboarding.
const pilotEmails=new Set((process.env.META_PILOT_EMAILS||'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean));
const pilotTenants=new Set((process.env.META_PILOT_TENANT_IDS||'').split(',').map(x=>x.trim()).filter(Boolean));
const pilotPhones=new Set((process.env.META_PILOT_PHONES||'').split(',').map(x=>x.replace(/\D/g,'')).filter(x=>/^\d{7,15}$/.test(x)));
const pilotVersion=process.env.META_PILOT_API_VERSION||'';
const attempts=new Map();
function pilotReady(req){
 return process.env.META_PILOT_ENABLED==='true'&&validMetaId(process.env.META_APP_ID)&&validMetaId(process.env.META_CONFIG_ID)&&!!META_APP_SECRET&&/^v\d+\.\d+$/.test(pilotVersion)&&pilotPhones.size>0&&credentialKeyReady()&&pilotTenants.has(req.tenant.id)&&pilotEmails.has(String(Tenants.byId(req.tenant.id)?.email||'').toLowerCase());
}
app.get('/api/meta/app-config',auth,(req,res)=>res.json({appId:META_APP_ID,configId:META_CONFIG_ID,apiVersion:pilotVersion,ready:pilotReady(req)}));
app.post('/api/bots/:botId/embedded-signup/start',auth,ownBot,(req,res)=>{
 if(!pilotReady(req))return res.status(503).json({error:'Pilot not enabled for this account'});
 const bot=req.bot;
 if(bot.meta_phone_id||bot.meta_token||['connecting','failed','connected_pending_activation'].includes(bot.meta_embedded_status))return res.status(409).json({error:'Existing or incomplete connection requires administrator reconciliation'});
 const nonce=crypto.randomBytes(32).toString('base64url');
 attempts.set(bot.id,{nonce,expires:Date.now()+900000,owner:req.tenant.id});
 for(const [id,a] of attempts)if(a.expires<Date.now())attempts.delete(id);
 res.json({nonce,appId:META_APP_ID,configId:META_CONFIG_ID,apiVersion:pilotVersion});
});
app.post('/api/bots/:botId/embedded-signup',auth,ownBot,async(req,res)=>{
 if(!pilotReady(req))return res.status(503).json({error:'Pilot not enabled for this account'});
 const bot=req.bot, a=attempts.get(bot.id),{nonce,code,phone_number_id:phoneId,waba_id:wabaId,pin,event}=req.body||{};
 if(!a||a.owner!==req.tenant.id||a.expires<Date.now()||a.nonce!==nonce)return res.status(400).json({error:'Expired or invalid signup attempt'});
 if(event!=='FINISH'||typeof code!=='string'||!code||code.length>4096||!validMetaId(phoneId)||!validMetaId(wabaId)||!validPin(pin))return res.status(400).json({error:'Completed Meta signup and six-digit registration PIN required'});
 if(bot.meta_phone_id||bot.meta_token||bot.meta_embedded_status==='connecting')return res.status(409).json({error:'Connection already exists or needs reconciliation'});
 attempts.delete(bot.id);
 Bots.update(bot.id,{active:0,meta_embedded_status:'connecting'});flush();
 let reserved=false;
 try{
  const client=metaClient({appId:META_APP_ID,appSecret:META_APP_SECRET,version:pilotVersion});
  const {token,expiresAt}=await client.exchange(code);
  const display=await client.verifyNumber({token,wabaId,phoneId});
  if(!pilotPhones.has(display))throw Error('pilot_number_not_allowed');
  if(!Bots.phoneAvailable(bot.id,phoneId))throw Error('duplicate_number');
  const encrypted=sealCredential(token,bot.id);
  // Reserve locally before mutating Meta, never assign another bot's number.
  Bots.update(bot.id,{meta_phone_id:phoneId,meta_waba_id:wabaId,meta_token:encrypted,meta_display_phone:display,meta_token_expiry:expiresAt,meta_subscribe_status:'pending'});
  reserved=true;flush();
  await client.activate({token,wabaId,phoneId,pin});
  Bots.update(bot.id,{meta_embedded_status:'connected_pending_activation',meta_subscribe_status:'subscribed',meta_onboarded_at:new Date().toISOString(),active:0});flush();
  res.json({ok:true,bot:publicBot(bot)});
 }catch(e){
  Bots.update(bot.id,{meta_embedded_status:reserved?'failed':'manual',active:0});flush();
  res.status(409).json({error:reserved?'Meta connection incomplete. Administrator reconciliation required; do not reconnect.':'Signup failed verification. Restart the pilot flow.'});
 }
});
app.post('/api/bots/:botId/embedded-signup/activate',auth,ownBot,(req,res)=>{
 if(!pilotReady(req))return res.status(503).json({error:'Pilot not enabled'});
 const b=req.bot;
 if(b.meta_embedded_status!=='connected_pending_activation'||!b.meta_token||!b.meta_phone_id||b.meta_subscribe_status!=='subscribed'||!pilotPhones.has(b.meta_display_phone)||!Bots.phoneAvailable(b.id,b.meta_phone_id)||(b.meta_token_expiry&&Date.parse(b.meta_token_expiry)<=Date.now()))return res.status(409).json({error:'Connection is not ready'});
 Bots.update(b.id,{meta_embedded_status:'connected',active:1});flush();res.json(publicBot(b));
});

// ─── Test console: simulate a customer message (no WhatsApp needed) ────────────
app.post("/api/bots/:botId/test", auth, ownBot, async (req, res) => {
  const { text,history } = req.body || {};
  if(typeof text!=="string"||!text.trim()||text.length>4000)return res.status(400).json({error:"Enter a test message"});
  try{res.json(await simulate({bot:req.bot,text,history:Array.isArray(history)?history:[]}))}catch{res.status(502).json({error:"AI test temporarily unavailable"})}
});

// ─── Meta webhook: verification (GET) ─────────────────────────────────────────
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe") {
    // Accept if it matches ANY tenant's verify token, or the global fallback.
    const global = process.env.GLOBAL_VERIFY_TOKEN;
    const matchGlobal = global && token === global;
    const matchBot = !!Bots.byVerifyToken(token);
    if (matchGlobal || matchBot) return res.status(200).send(challenge);
  }
  res.sendStatus(403);
});

// ─── Meta webhook: incoming messages (POST) ───────────────────────────────────
app.post("/webhook", async (req, res) => {
  if(!META_APP_SECRET)return res.sendStatus(503);
  const got=Buffer.from(req.get("X-Hub-Signature-256")||"");
  const want=Buffer.from("sha256="+crypto.createHmac("sha256",META_APP_SECRET).update(req.rawBody||Buffer.alloc(0)).digest("hex"));
  if(got.length!==want.length||!crypto.timingSafeEqual(got,want))return res.sendStatus(401);
  res.sendStatus(200); // ack immediately; process async
  try {
    const msgs = parseMetaWebhook(req.body);
    for (const { phoneId, customer, text, metaId, timestamp } of msgs) {
      const bot = Bots.byPhoneId(phoneId);
      if (!bot) { console.warn("no bot for phoneId", phoneId); continue; }
      await handleInbound({ bot, customer, text, metaId, timestamp });
    }
  } catch (e) {
    console.error("webhook processing error:", e.message);
  }
});

// ─── Health ───────────────────────────────────────────────────────────────────
app.get("/api/health", (_req, res) => res.json({ status: "ok", time: new Date().toISOString() }));

const PORT = process.env.PORT || 3000;
if(require.main===module)app.listen(PORT, () => console.log(`🚀 WA Agent Platform on :${PORT}`));

if(require.main===module)for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { try { flush(); } catch {} process.exit(0); });

module.exports = app;
