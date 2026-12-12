// Server-only Meta Embedded Signup v4 helper. Never log codes, PINs or tokens.
const validMetaId = s => typeof s === 'string' && /^\d{5,30}$/.test(s);
const validPin = s => typeof s === 'string' && /^\d{6}$/.test(s);
function metaClient({appId, appSecret, version='v27.0', fetcher=fetch}) {
  const api='https://graph.facebook.com/'+version;
  async function call(path,{token,params={},body,stage}={}) {
    const u=new URL(api+'/'+path);
    for(const [k,v] of Object.entries(params)) u.searchParams.set(k,v);
    const r=await fetcher(u,{method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(15000)});
    const data=await r.json().catch(()=>({}));
    if(!r.ok||data.error) throw new Error(stage||'meta_request');
    return data;
  }
  return {
    async exchange(code) {
      const d=await call('oauth/access_token',{params:{client_id:appId,client_secret:appSecret,code},stage:'code_exchange'});
      if(typeof d.access_token!=='string'||!d.access_token) throw new Error('code_exchange');
      const token=d.access_token;
      const debug=(await call('debug_token',{token:appId+'|'+appSecret,params:{input_token:token},stage:'token_validation'})).data;
      if(!debug?.is_valid||String(debug.app_id)!==appId||!['whatsapp_business_management','whatsapp_business_messaging'].every(s=>(debug.scopes||[]).includes(s))) throw new Error('token_validation');
      return {token,expiresAt:debug.expires_at>0?new Date(debug.expires_at*1000).toISOString():null};
    },
    async verifyNumber({token,wabaId,phoneId}) {
      if(!validMetaId(wabaId)||!validMetaId(phoneId)) throw new Error('invalid_assets');
      let after; let phone;
      for(let i=0;i<10;i++){
        const page=await call(wabaId+'/phone_numbers',{token,params:{fields:'id,display_phone_number',limit:'100',...(after?{after}:{})},stage:'asset_validation'});
        phone=(page.data||[]).find(p=>String(p.id)===phoneId);
        if(phone) break;
        if(!page.paging?.next||!page.paging?.cursors?.after) break;
        after=page.paging.cursors.after;
      }
      if(!phone) throw new Error('asset_validation');
      const display=String(phone.display_phone_number||'').replace(/\D/g,'');
      if(!/^\d{7,15}$/.test(display)) throw new Error('asset_validation');
      return display;
    },
    async activate({token,wabaId,phoneId,pin}) {
      if(!validMetaId(wabaId)||!validMetaId(phoneId)||!validPin(pin)) throw new Error('invalid_assets');
      const sub=await call(wabaId+'/subscribed_apps',{token,body:{},stage:'webhook_subscription'});
      if(sub.success!==true) throw new Error('webhook_subscription');
      const reg=await call(phoneId+'/register',{token,body:{messaging_product:'whatsapp',pin},stage:'phone_registration'});
      if(reg.success!==true) throw new Error('phone_registration');
    }
  };
}

module.exports={validMetaId,validPin,metaClient};
