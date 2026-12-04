const crypto=require('crypto');
const safeEq=(a,b)=>{const x=Buffer.from(String(a??'')),y=Buffer.from(String(b??''));return x.length===y.length&&crypto.timingSafeEqual(x,y)};
// Telegram Mini App initData verification (official HMAC method)
function verifyInit(init,token,maxAge=86400,now=Date.now()/1000){
 if(!init||!token)return null;const p=new URLSearchParams(init),h=p.get('hash');if(!h)return null;p.delete('hash');
 const s=[...p.entries()].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>k+'='+v).join('\n');
 const key=crypto.createHmac('sha256','WebAppData').update(token).digest();
 if(!safeEq(crypto.createHmac('sha256',key).update(s).digest('hex'),h))return null;
 const t=Number(p.get('auth_date'));if(!t||now-t>maxAge||t-now>300)return null;
 try{const u=JSON.parse(p.get('user'));return u&&u.id?u:null}catch{return null}}
// Ad postback: accepts ?secret=SECRET or ?sig=HMAC_SHA256_hex(sub_id, SECRET)
function postbackOk(query,env){const s=env.AD_POSTBACK_SECRET;if(!s||s.length<8)return false;
 if(query.secret&&safeEq(query.secret,s))return true;
 if(query.sig&&query.sub_id)return safeEq(String(query.sig).toLowerCase(),crypto.createHmac('sha256',s).update(String(query.sub_id)).digest('hex'));return false}
const ipOk=(ip,env)=>{const l=(env.AD_POSTBACK_IPS||'').split(',').map(x=>x.trim()).filter(Boolean);return !l.length||l.includes(String(ip).replace('::ffff:',''))};
const cloudSign=(params,secret)=>crypto.createHash('sha1').update(Object.keys(params).sort().map(k=>k+'='+params[k]).join('&')+secret).digest('hex');
const fill=(t,v)=>String(t||'').replace(/\{(\w+)\}/g,(m,k)=>v[k]??'');
const isUrl=u=>{try{return /^https?:$/.test(new URL(u).protocol)}catch{return false}};
module.exports={safeEq,verifyInit,postbackOk,ipOk,cloudSign,fill,isUrl};
