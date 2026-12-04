const express=require('express'),helmet=require('helmet'),rateLimit=require('express-rate-limit'),jwt=require('jsonwebtoken'),bcrypt=require('bcryptjs'),
multer=require('multer'),crypto=require('crypto'),fs=require('fs'),path=require('path'),{Pool}=require('pg'),
{verifyInit,postbackOk,ipOk,fill,isUrl}=require('./lib'),storage=require('./storage');
const E=process.env,PUBLIC=(E.PUBLIC_URL||E.RENDER_EXTERNAL_URL||'').replace(/\/$/,'');
if(!E.DATABASE_URL||!E.JWT_SECRET||E.JWT_SECRET.length<16){console.error('FATAL: DATABASE_URL and JWT_SECRET (min 16 chars) are required');process.exit(1)}
const pool=new Pool({connectionString:E.DATABASE_URL,ssl:/localhost|127\.0\.0\.1/.test(E.DATABASE_URL)?false:{rejectUnauthorized:false}});
const q=(s,p)=>pool.query(s,p),app=express(),W=a=>(req,res,n)=>a(req,res,n).catch(e=>{console.error(e);res.status(500).json({error:'server error'})});
const bad=(res,m)=>res.status(400).json({error:m});
app.set('trust proxy',1);app.use(helmet({contentSecurityPolicy:false,crossOriginResourcePolicy:false,frameguard:false}));app.use(express.json({limit:'1mb'}));
const ext={image:/\.(jpe?g|png|webp|gif)$/i,video:/\.(mp4|webm|mkv|mov)$/i};
const UP=path.join(__dirname,'../uploads');fs.mkdirSync(UP,{recursive:true});process.on('unhandledRejection',e=>console.error('unhandled',e));
const up=multer({storage:multer.diskStorage({destination:UP,filename:(r,f,cb)=>cb(null,crypto.randomBytes(12).toString('hex')+path.extname(f.originalname).toLowerCase())}),limits:{fileSize:500*1024*1024,files:3},
 fileFilter:(r,f,cb)=>{const k=f.fieldname==='video'?'video':['poster','banner','logo','home_banner'].includes(f.fieldname)?'image':null;cb(null,!!k&&f.mimetype.startsWith(k+'/')&&ext[k].test(f.originalname))}}).any();
const withUp=(req,res,next)=>up(req,res,err=>{if(err)return bad(res,err.message);res.on('finish',()=>(req.files||[]).filter(f=>!f.used).forEach(f=>fs.unlink(f.path,()=>{})));next()});
const fileUrl=async(req,n)=>{const f=(req.files||[]).find(x=>x.fieldname===n);if(!f)return null;f.used=true;return storage.save(f)};
const sign=o=>jwt.sign(o,E.JWT_SECRET,{expiresIn:'7d'});
const auth=role=>(req,res,n)=>{try{const d=jwt.verify((req.headers.authorization||'').slice(7),E.JWT_SECRET);if(d.role!==role)throw 0;req.u=d;n()}catch{res.status(401).json({error:'unauthorized'})}};
const admin=auth('admin'),user=auth('user');
const settings=async()=>Object.fromEntries((await q('SELECT key,value FROM website_settings')).rows.map(r=>[r.key,r.value]));
const SKEYS=['site_name','theme_color','seo_title','seo_description','maintenance','maintenance_text','logo','home_banner'];
app.get('/healthz',W(async(req,res)=>{await q('SELECT 1');res.send('ok')}));
app.use('/api',rateLimit({windowMs:60000,limit:150}));
app.get('/api/settings',W(async(req,res)=>res.json(await settings())));
app.get('/api/config',(r,x)=>x.json({bot:E.BOT_USERNAME||''}));
// maintenance mode blocks the public API (admin + postback stay open)
app.use('/api',W(async(req,res,next)=>{if(/^\/(admin|ads\/postback|settings|config)/.test(req.path))return next();
 if((await settings()).maintenance==='true')return res.status(503).json({error:'maintenance'});next()}));
// ---- Telegram login
app.post('/api/auth/telegram',W(async(req,res)=>{const u=verifyInit(req.body.initData,E.BOT_TOKEN);if(!u)return res.status(401).json({error:'invalid'});
 const me=(await q(`INSERT INTO users(tg_id,name,username) VALUES($1,$2,$3) ON CONFLICT(tg_id) DO UPDATE SET name=$2,username=$3 RETURNING *`,[u.id,u.first_name||'User',u.username||null])).rows[0];
 if(me.blocked)return res.status(403).json({error:'blocked'});
 const ref=parseInt(req.body.ref,10);if(ref&&ref!==me.id&&!me.referred_by&&(await q('SELECT 1 FROM users WHERE id=$1',[ref])).rowCount){
  await q('UPDATE users SET referred_by=$1 WHERE id=$2',[ref,me.id]);await q('INSERT INTO referrals(referrer_id,referred_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[ref,me.id])}
 res.json({token:sign({role:'user',id:me.id}),user:{id:me.id,name:me.name}})}));
// blocked users are rejected on every request
const liveUser=[user,W(async(req,res,next)=>{const r=await q('SELECT blocked FROM users WHERE id=$1',[req.u.id]);if(!r.rows[0]||r.rows[0].blocked)return res.status(403).json({error:'blocked'});next()})];
// ---- Public
app.get('/api/anime',W(async(req,res)=>{const c=parseInt(req.query.category,10)||0;
 res.json((await q(`SELECT a.id,a.title,a.poster,a.year,a.status FROM anime a WHERE a.published AND a.title ILIKE $1 ${c?'AND a.id IN (SELECT anime_id FROM anime_categories WHERE category_id=$2)':''} ORDER BY a.created_at DESC LIMIT 60`,c?['%'+String(req.query.q||'').slice(0,60)+'%',c]:['%'+String(req.query.q||'').slice(0,60)+'%'])).rows)}));
app.get('/api/categories',W(async(req,res)=>res.json((await q('SELECT * FROM categories ORDER BY name')).rows)));
app.get('/api/anime/:id',W(async(req,res)=>{const a=(await q('SELECT * FROM anime WHERE id=$1 AND published',[parseInt(req.params.id,10)||0])).rows[0];if(!a)return res.sendStatus(404);
 await q('UPDATE anime SET views=views+1 WHERE id=$1',[a.id]);a.episodes=(await q('SELECT id,number,title,ads_required FROM episodes WHERE anime_id=$1 AND published ORDER BY number',[a.id])).rows;res.json(a)}));
// ---- Unlock (server side only)
async function unlocked(uid,ep){const e=(await q('SELECT ads_required FROM episodes WHERE id=$1 AND published',[ep])).rows[0];if(!e)return{ok:false,need:0,done:0};
 if(e.ads_required===0)return{ok:true,need:0,done:0};
 const p=(await q('SELECT completed,unlocked FROM unlock_progress WHERE user_id=$1 AND episode_id=$2',[uid,ep])).rows[0]||{completed:0};return{ok:!!p.unlocked,need:e.ads_required,done:p.completed||0}}
const eid=r=>parseInt(r.params.id,10)||0;
app.get('/api/episodes/:id/status',liveUser,W(async(req,res)=>res.json(await unlocked(req.u.id,eid(req)))));
app.post('/api/episodes/:id/ad/start',liveUser,W(async(req,res)=>{const st=await unlocked(req.u.id,eid(req));if(st.ok)return bad(res,'already unlocked');
 const pend=(await q(`SELECT count(*)::int n FROM ad_sessions WHERE user_id=$1 AND episode_id=$2 AND verified=false AND created_at>now()-interval '1 hour'`,[req.u.id,eid(req)])).rows[0].n;
 if(pend>=st.need*3)return res.status(429).json({error:'too many pending ads'});
 const ad=(await q('SELECT * FROM advertisements WHERE enabled ORDER BY random() LIMIT 1')).rows[0];if(!ad)return res.status(404).json({error:'no ad'});
 const t=crypto.randomBytes(16).toString('hex');await q('INSERT INTO ad_sessions(token,user_id,episode_id,ad_id) VALUES($1,$2,$3,$4)',[t,req.u.id,eid(req),ad.id]);
 res.json({url:ad.url+(ad.url.includes('?')?'&':'?')+'sub_id='+t})}));
// Provider calls: /api/ads/postback?sub_id=TOKEN&secret=SECRET   (or &sig=HMAC_SHA256(sub_id))
app.get('/api/ads/postback',W(async(req,res)=>{if(!ipOk(req.ip,E)||!postbackOk(req.query,E))return res.sendStatus(403);
 const minS=Number(E.AD_MIN_SECONDS||5);
 const s=(await q(`UPDATE ad_sessions SET verified=true WHERE token=$1 AND verified=false AND created_at>now()-interval '1 hour' AND created_at<now()-($2::int*interval '1 second') RETURNING *`,[String(req.query.sub_id||''),minS])).rows[0];
 if(!s)return res.status(404).send('invalid, expired, used or too fast');
 await q(`INSERT INTO unlock_progress(user_id,episode_id,completed) VALUES($1,$2,1) ON CONFLICT(user_id,episode_id) DO UPDATE SET completed=LEAST(unlock_progress.completed+1,(SELECT ads_required FROM episodes WHERE id=$2))`,[s.user_id,s.episode_id]);
 await q(`UPDATE unlock_progress SET unlocked=true WHERE user_id=$1 AND episode_id=$2 AND completed>=(SELECT ads_required FROM episodes WHERE id=$2)`,[s.user_id,s.episode_id]);res.send('ok')}));
app.get('/api/episodes/:id/source',liveUser,W(async(req,res)=>{const s=await unlocked(req.u.id,eid(req));if(!s.ok)return res.status(403).json({error:'locked',...s});
 await q('UPDATE episodes SET views=views+1 WHERE id=$1',[eid(req)]);res.json((await q('SELECT url,quality FROM video_sources WHERE episode_id=$1 AND url IS NOT NULL',[eid(req)])).rows)}));
app.post('/api/progress',liveUser,W(async(req,res)=>{const e=parseInt(req.body.episode,10);if(!e)return bad(res,'episode');
 await q(`INSERT INTO watch_history(user_id,episode_id,position) VALUES($1,$2,$3) ON CONFLICT(user_id,episode_id) DO UPDATE SET position=$3,updated_at=now()`,[req.u.id,e,Math.max(0,Math.floor(Number(req.body.position)||0))]);res.json({ok:1})}));
app.post('/api/watchlist/:id',liveUser,W(async(req,res)=>{await q('INSERT INTO watchlists VALUES($1,$2) ON CONFLICT DO NOTHING',[req.u.id,eid(req)]);res.json({ok:1})}));
app.get('/api/watchlist',liveUser,W(async(req,res)=>res.json((await q('SELECT a.id,a.title,a.poster FROM watchlists w JOIN anime a ON a.id=w.anime_id WHERE w.user_id=$1',[req.u.id])).rows)));
// ---- Telegram announce
let bot=null;const abs=u=>u&&(/^https?:/.test(u)?u:PUBLIC&&PUBLIC+u);
async function announce(text,photo,btnText,btnUrl,force){try{const s=(await q('SELECT * FROM telegram_settings WHERE id=1')).rows[0];
 if(!bot||!s.channel_id||!(s.announce||force))return{skipped:true};const o=btnUrl?{reply_markup:{inline_keyboard:[[{text:btnText,url:btnUrl}]]}}:{};
 if(photo)await bot.api.sendPhoto(s.channel_id,photo,{caption:text.slice(0,1000),...o});else await bot.api.sendMessage(s.channel_id,text,o);return{sent:true}}
 catch(e){console.error('announce',e.message);if(force)throw e;return{error:e.message}}}
const tpl=async k=>(await q('SELECT announce_template,episode_template FROM telegram_settings WHERE id=1')).rows[0][k];
const annAnime=async a=>announce(fill(await tpl('announce_template'),{title:a.title,description:(a.description||'').slice(0,300)}),abs(a.poster),'Watch Now',`https://t.me/${E.BOT_USERNAME}?start=a_${a.id}`);
const annEp=async(a,e)=>announce(fill(await tpl('episode_template'),{title:a.title,episode:e.number}),abs(a.poster),'Watch Episode',`https://t.me/${E.BOT_USERNAME}?start=ep_${e.id}`);
// ---- Admin
app.post('/api/admin/login',rateLimit({windowMs:900000,limit:10}),W(async(req,res)=>{const a=(await q('SELECT * FROM admins WHERE username=$1',[String(req.body.username||'')])).rows[0];
 if(!a||!(await bcrypt.compare(String(req.body.password||''),a.password_hash)))return res.status(401).json({error:'wrong'});res.json({token:sign({role:'admin',id:a.id})})}));
app.post('/api/admin/password',admin,W(async(req,res)=>{const a=(await q('SELECT * FROM admins WHERE id=$1',[req.u.id])).rows[0],n=String(req.body.new||'');
 if(!a||!(await bcrypt.compare(String(req.body.old||''),a.password_hash)))return bad(res,'old password wrong');if(n.length<10)return bad(res,'min 10 chars');
 await q('UPDATE admins SET password_hash=$1 WHERE id=$2',[await bcrypt.hash(n,12),a.id]);res.json({ok:1})}));
app.get('/api/admin/stats',admin,W(async(req,res)=>{const c=t=>q(`SELECT count(*)::int n FROM ${t}`).then(r=>r.rows[0].n);
 res.json({users:await c('users'),anime:await c('anime'),episodes:await c('episodes'),views:(await q('SELECT coalesce(sum(views),0)::int n FROM episodes')).rows[0].n,unlocks:(await q('SELECT count(*)::int n FROM unlock_progress WHERE unlocked')).rows[0].n,
 verified_ads:(await q('SELECT a.name,count(s.token)::int n FROM advertisements a LEFT JOIN ad_sessions s ON s.ad_id=a.id AND s.verified GROUP BY a.id,a.name')).rows,
 recent_users:(await q('SELECT name,created_at FROM users ORDER BY id DESC LIMIT 5')).rows})}));
app.get('/api/admin/anime',admin,W(async(req,res)=>res.json((await q('SELECT a.id,a.title,a.published,(SELECT count(*)::int FROM episodes e WHERE e.anime_id=a.id) eps FROM anime a ORDER BY a.id DESC')).rows)));
app.get('/api/admin/anime/:id',admin,W(async(req,res)=>{const a=(await q('SELECT * FROM anime WHERE id=$1',[eid(req)])).rows[0];if(!a)return res.sendStatus(404);
 a.cats=(await q('SELECT category_id FROM anime_categories WHERE anime_id=$1',[a.id])).rows.map(r=>r.category_id);
 a.episodes=(await q(`SELECT e.*,(SELECT url FROM video_sources v WHERE v.episode_id=e.id LIMIT 1) url,(SELECT tg_file_id FROM video_sources v WHERE v.episode_id=e.id LIMIT 1) tg_file_id FROM episodes e WHERE anime_id=$1 ORDER BY number`,[a.id])).rows;res.json(a)}));
const setCats=async(id,b)=>{if(b.cats_set!=='1')return;await q('DELETE FROM anime_categories WHERE anime_id=$1',[id]);for(const c of [].concat(b.categories||[]).map(Number).filter(Boolean))await q('INSERT INTO anime_categories VALUES($1,$2) ON CONFLICT DO NOTHING',[id,c])};
app.post('/api/admin/anime',admin,withUp,W(async(req,res)=>{const b=req.body;if(!b.title||b.title.length>200)return bad(res,'title required');
 const r=(await q(`INSERT INTO anime(title,alt_title,description,year,status,language,subtitle,poster,banner,published) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
 [b.title,b.alt_title,b.description,parseInt(b.year,10)||null,b.status||'ongoing',b.language,b.subtitle,await fileUrl(req,'poster'),await fileUrl(req,'banner'),b.published==='true'])).rows[0];
 await setCats(r.id,{...b,cats_set:'1'});if(r.published)annAnime(r);res.json(r)}));
app.put('/api/admin/anime/:id',admin,withUp,W(async(req,res)=>{const b=req.body,id=eid(req),old=(await q('SELECT published FROM anime WHERE id=$1',[id])).rows[0];if(!old)return res.sendStatus(404);
 const r=(await q(`UPDATE anime SET title=COALESCE($2,title),alt_title=COALESCE($3,alt_title),description=COALESCE($4,description),year=COALESCE($5,year),status=COALESCE($6,status),language=COALESCE($7,language),subtitle=COALESCE($8,subtitle),poster=COALESCE($9,poster),banner=COALESCE($10,banner),published=COALESCE($11,published) WHERE id=$1 RETURNING *`,
 [id,b.title||null,b.alt_title??null,b.description??null,parseInt(b.year,10)||null,b.status||null,b.language??null,b.subtitle??null,await fileUrl(req,'poster'),await fileUrl(req,'banner'),b.published==null?null:b.published==='true'])).rows[0];
 await setCats(id,b);if(r.published&&!old.published)annAnime(r);res.json(r)}));
app.post('/api/admin/anime/:id/publish',admin,W(async(req,res)=>{const id=eid(req),old=(await q('SELECT published FROM anime WHERE id=$1',[id])).rows[0];if(!old)return res.sendStatus(404);
 const r=(await q('UPDATE anime SET published=$2 WHERE id=$1 RETURNING *',[id,!!req.body.published])).rows[0];if(r.published&&!old.published)annAnime(r);res.json({ok:1})}));
app.delete('/api/admin/anime/:id',admin,W(async(req,res)=>{await q('DELETE FROM anime WHERE id=$1',[eid(req)]);res.json({ok:1})}));
async function setSource(epId,req){const b=req.body,url=await fileUrl(req,'video')||(b.url&&isUrl(b.url)?b.url:null);if(!url&&!b.tg_file_id)return;
 await q('DELETE FROM video_sources WHERE episode_id=$1',[epId]);await q('INSERT INTO video_sources(episode_id,url,tg_file_id) VALUES($1,$2,$3)',[epId,url,b.tg_file_id||null])}
const adsN=v=>{const n=parseInt(v,10);return Number.isFinite(n)?Math.min(Math.max(n,0),20):4};
app.post('/api/admin/episodes',admin,withUp,W(async(req,res)=>{const b=req.body,a=(await q('SELECT * FROM anime WHERE id=$1',[parseInt(b.anime_id,10)||0])).rows[0];
 if(!a||!parseInt(b.number,10))return bad(res,'anime and episode number required');
 const e=(await q('INSERT INTO episodes(anime_id,number,title,ads_required) VALUES($1,$2,$3,$4) RETURNING *',[a.id,parseInt(b.number,10),b.title,adsN(b.ads_required)])).rows[0];
 await setSource(e.id,req);if(a.published)annEp(a,e);res.json(e)}));
app.put('/api/admin/episodes/:id',admin,withUp,W(async(req,res)=>{const b=req.body,id=eid(req);
 const e=(await q('UPDATE episodes SET number=COALESCE($2,number),title=COALESCE($3,title),ads_required=COALESCE($4,ads_required),published=COALESCE($5,published) WHERE id=$1 RETURNING *',
 [id,parseInt(b.number,10)||null,b.title??null,b.ads_required===''||b.ads_required==null?null:adsN(b.ads_required),b.published==null?null:b.published==='true'])).rows[0];
 if(!e)return res.sendStatus(404);await setSource(id,req);res.json(e)}));
app.delete('/api/admin/episodes/:id',admin,W(async(req,res)=>{await q('DELETE FROM episodes WHERE id=$1',[eid(req)]);res.json({ok:1})}));
app.post('/api/admin/episodes/:id/announce',admin,W(async(req,res)=>{const e=(await q('SELECT * FROM episodes WHERE id=$1',[eid(req)])).rows[0],a=e&&(await q('SELECT * FROM anime WHERE id=$1',[e.anime_id])).rows[0];if(!e)return res.sendStatus(404);
 try{res.json(await announce(fill(await tpl('episode_template'),{title:a.title,episode:e.number}),abs(a.poster),'Watch Episode',`https://t.me/${E.BOT_USERNAME}?start=ep_${e.id}`,true))}catch(x){bad(res,x.message)}}));
app.get('/api/admin/ads',admin,W(async(req,res)=>res.json((await q('SELECT * FROM advertisements ORDER BY id')).rows)));
app.post('/api/admin/ads',admin,W(async(req,res)=>{if(!isUrl(req.body.url))return bad(res,'valid http(s) url required');res.json((await q('INSERT INTO advertisements(name,url) VALUES($1,$2) RETURNING *',[String(req.body.name||'').slice(0,80),req.body.url])).rows[0])}));
app.put('/api/admin/ads/:id',admin,W(async(req,res)=>{if(!isUrl(req.body.url))return bad(res,'valid url');await q('UPDATE advertisements SET name=$2,url=$3 WHERE id=$1',[eid(req),String(req.body.name||'').slice(0,80),req.body.url]);res.json({ok:1})}));
app.post('/api/admin/ads/:id/toggle',admin,W(async(req,res)=>{await q('UPDATE advertisements SET enabled=NOT enabled WHERE id=$1',[eid(req)]);res.json({ok:1})}));
app.delete('/api/admin/ads/:id',admin,W(async(req,res)=>{await q('DELETE FROM advertisements WHERE id=$1',[eid(req)]);res.json({ok:1})}));
app.get('/api/admin/users',admin,W(async(req,res)=>res.json((await q(`SELECT u.id,u.name,u.username,u.blocked,(SELECT count(*)::int FROM watch_history w WHERE w.user_id=u.id) watched,(SELECT count(*)::int FROM referrals r WHERE r.referrer_id=u.id) refs FROM users u WHERE u.name ILIKE $1 OR u.username ILIKE $1 ORDER BY u.id DESC LIMIT 100`,['%'+String(req.query.q||'').slice(0,50)+'%'])).rows)));
app.post('/api/admin/users/:id/block',admin,W(async(req,res)=>{await q('UPDATE users SET blocked=$2 WHERE id=$1',[eid(req),!!req.body.blocked]);res.json({ok:1})}));
app.post('/api/admin/categories',admin,W(async(req,res)=>{const n=String(req.body.name||'').trim();if(!n||n.length>40)return bad(res,'name');res.json((await q('INSERT INTO categories(name) VALUES($1) ON CONFLICT(name) DO UPDATE SET name=EXCLUDED.name RETURNING *',[n])).rows[0])}));
app.put('/api/admin/categories/:id',admin,W(async(req,res)=>{const n=String(req.body.name||'').trim();if(!n||n.length>40)return bad(res,'name');await q('UPDATE categories SET name=$2 WHERE id=$1',[eid(req),n]);res.json({ok:1})}));
app.delete('/api/admin/categories/:id',admin,W(async(req,res)=>{await q('DELETE FROM categories WHERE id=$1',[eid(req)]);res.json({ok:1})}));
app.get('/api/admin/settings',admin,W(async(req,res)=>res.json(await settings())));
app.put('/api/admin/settings',admin,withUp,W(async(req,res)=>{const b=req.body;if(b.logo===undefined)delete b.logo;
 for(const f of['logo','home_banner']){const u=await fileUrl(req,f);if(u)b[f]=u}
 for(const k of SKEYS)if(b[k]!==undefined)await q('INSERT INTO website_settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=$2',[k,String(b[k]).slice(0,500)]);res.json(await settings())}));
app.get('/api/admin/telegram',admin,W(async(req,res)=>res.json((await q('SELECT * FROM telegram_settings WHERE id=1')).rows[0])));
app.post('/api/admin/telegram',admin,W(async(req,res)=>{const b=req.body,ch=String(b.channel_id||'').trim();if(ch&&!/^(@\w{4,}|-?\d+)$/.test(ch))return bad(res,'channel must be @name or -100...');
 await q('UPDATE telegram_settings SET channel_id=$1,announce=$2,welcome_text=COALESCE($3,welcome_text),announce_template=COALESCE($4,announce_template),episode_template=COALESCE($5,episode_template) WHERE id=1',[ch||null,!!b.announce,b.welcome_text??null,b.announce_template??null,b.episode_template??null]);res.json({ok:1})}));
app.post('/api/admin/telegram/test',admin,W(async(req,res)=>{try{res.json(await announce('AniVerse test message OK',null,null,null,true))}catch(e){bad(res,e.message)}}));
app.get('/api/admin/selftest',admin,W(async(req,res)=>{const out=[],ok=(n,v,d='')=>out.push({check:n,ok:!!v,detail:d});
 const need=['users','admins','anime','categories','seasons','episodes','video_sources','watch_history','watchlists','advertisements','unlock_progress','referrals','telegram_settings','website_settings','ad_sessions','anime_categories'];
 const have=(await q(`SELECT table_name FROM information_schema.tables WHERE table_schema='public'`)).rows.map(r=>r.table_name);const miss=need.filter(t=>!have.includes(t));ok('database tables',!miss.length,miss.join(','));
 ok('admin exists',(await q('SELECT 1 FROM admins')).rowCount>0);ok('categories seeded',(await q('SELECT 1 FROM categories')).rowCount>0);
 ok('PUBLIC_URL https',PUBLIC.startsWith('https://'),PUBLIC);ok('BOT_TOKEN set',!!E.BOT_TOKEN);ok('BOT_USERNAME set',!!E.BOT_USERNAME);
 if(bot)try{const m=await bot.api.getMe();ok('Telegram bot reachable',true,'@'+m.username);const w=await bot.api.getWebhookInfo();ok('webhook set',w.url.startsWith(PUBLIC),w.last_error_message||w.url)}catch(e){ok('Telegram bot reachable',false,e.message)}
 ok('ad postback secret',(E.AD_POSTBACK_SECRET||'').length>=8);ok('enabled ad exists',(await q('SELECT 1 FROM advertisements WHERE enabled')).rowCount>0);ok('permanent storage (Cloudinary)',storage.enabled(),storage.enabled()?'':'files are lost on redeploy');
 res.json(out)}));
app.use('/uploads',express.static(path.join(__dirname,'../uploads')));
app.get(['/admin','/admin/'],(r,x)=>x.sendFile(path.join(__dirname,'../public/index.html')));app.use(express.static(path.join(__dirname,'../public')));
(async()=>{for(const f of fs.readdirSync(path.join(__dirname,'../migrations')).filter(f=>f.endsWith('.sql')).sort())await q(fs.readFileSync(path.join(__dirname,'../migrations',f),'utf8'));
 if(E.ADMIN_USER&&E.ADMIN_PASS&&E.ADMIN_PASS.length>=10&&!(await q('SELECT 1 FROM admins')).rowCount){await q('INSERT INTO admins(username,password_hash) VALUES($1,$2)',[E.ADMIN_USER,await bcrypt.hash(E.ADMIN_PASS,12)]);console.log('first admin created')}else if(!(await q('SELECT 1 FROM admins')).rowCount)console.warn('NO ADMIN: set ADMIN_USER and ADMIN_PASS (10+ chars) and redeploy')
 if(E.BOT_TOKEN){bot=require('./bot')(q,unlocked,PUBLIC);const sec=crypto.createHash('sha256').update(E.BOT_TOKEN).digest('hex').slice(0,32),p='/tg/'+crypto.createHash('sha256').update('p'+E.BOT_TOKEN).digest('hex').slice(0,24);
  app.use(p,require('grammy').webhookCallback(bot,'express',{secretToken:sec}));if(PUBLIC.startsWith('https://'))bot.api.setWebhook(PUBLIC+p,{secret_token:sec}).catch(e=>console.error('setWebhook',e.message))}
 app.listen(E.PORT||3000,()=>console.log('AniVerse running'))})().catch(e=>{console.error('startup failed',e);process.exit(1)});
