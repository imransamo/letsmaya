// Only self-service credentials are encrypted. Legacy plaintext credentials remain readable.
const crypto=require('node:crypto');
const prefix='waenc:v1:';
function key(value) {
  const decoded=Buffer.from(String(value||''),'base64');
  if(decoded.length!==32)throw new Error('WhatsApp credential encryption key missing or invalid');
  return decoded;
}
function credentialKeyReady(value=process.env.WA_CREDENTIAL_KEY) {
  try{key(value);return true}catch{return false}
}
function sealCredential(token,tenantId,value=process.env.WA_CREDENTIAL_KEY) {
  if(!token||!tenantId)throw new Error('invalid credential');
  const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key(value),nonce);
  cipher.setAAD(Buffer.from(String(tenantId)));
  const encrypted=Buffer.concat([cipher.update(token,'utf8'),cipher.final()]);
  return prefix+[nonce,cipher.getAuthTag(),encrypted].map(b=>b.toString('base64url')).join(':');
}
function openCredential(stored,tenantId,value=process.env.WA_CREDENTIAL_KEY) {
  if(!stored||stored==='***set***')return '';
  if(!stored.startsWith(prefix))return stored;
  const parts=stored.slice(prefix.length).split(':');
  if(parts.length!==3)throw new Error('invalid encrypted credential');
  const [nonce,tag,encrypted]=parts.map(p=>Buffer.from(p,'base64url'));
  if(nonce.length!==12||tag.length!==16||!encrypted.length)throw new Error('invalid encrypted credential');
  const decipher=crypto.createDecipheriv('aes-256-gcm',key(value),nonce);
  decipher.setAAD(Buffer.from(String(tenantId)));decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted),decipher.final()]).toString('utf8');
}

module.exports={credentialKeyReady,sealCredential,openCredential};
