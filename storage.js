// Permanent storage via Cloudinary (set CLOUDINARY_URL). Without it files stay on local disk (lost on Render free).
const fs=require('fs'),{cloudSign}=require('./lib');
const cfg=()=>{const m=/^cloudinary:\/\/([^:]+):([^@]+)@(.+)$/.exec(process.env.CLOUDINARY_URL||'');return m?{key:m[1],secret:m[2],cloud:m[3]}:null};
exports.enabled=()=>!!cfg();
exports.save=async f=>{const c=cfg();if(!c)return '/uploads/'+f.filename;
 try{const type=f.mimetype.startsWith('video')?'video':'image',ts=Math.floor(Date.now()/1000),p={folder:'aniverse',timestamp:ts};
  const fd=new FormData();fd.append('file',fs.openAsBlob?await fs.openAsBlob(f.path):new Blob([fs.readFileSync(f.path)]),f.originalname);
  fd.append('api_key',c.key);fd.append('timestamp',ts);fd.append('folder','aniverse');fd.append('signature',cloudSign(p,c.secret));
  const r=await fetch(`https://api.cloudinary.com/v1_1/${c.cloud}/${type}/upload`,{method:'POST',body:fd}),j=await r.json();
  if(!r.ok)throw new Error('Cloudinary: '+(j.error&&j.error.message||r.status));return j.secure_url}
 finally{fs.unlink(f.path,()=>{})}};
