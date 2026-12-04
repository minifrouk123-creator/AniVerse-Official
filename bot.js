const {Bot,InlineKeyboard}=require('grammy');
module.exports=(q,unlocked,PUBLIC)=>{const bot=new Bot(process.env.BOT_TOKEN);
bot.command('start',async ctx=>{const m=String(ctx.match||'');
 const app=(p='')=>new InlineKeyboard().webApp('Open AniVerse',PUBLIC+'/'+p);
 const s=(await q('SELECT welcome_text FROM telegram_settings WHERE id=1')).rows[0];
 const ep=/^ep_(\d+)$/.exec(m);
 if(ep){ // send authorized video file to a user who has unlocked it
  const u=(await q('SELECT id,blocked FROM users WHERE tg_id=$1',[ctx.from.id])).rows[0];
  if(!u||u.blocked)return ctx.reply('Age Mini App open korun.',{reply_markup:app()});
  const st=await unlocked(u.id,Number(ep[1]));
  if(!st.ok)return ctx.reply(`Locked ${st.done}/${st.need}. Mini App-e ad dekhe unlock korun.`,{reply_markup:app()});
  const v=(await q('SELECT url,tg_file_id FROM video_sources WHERE episode_id=$1 ORDER BY id LIMIT 1',[ep[1]])).rows[0];
  if(!v)return ctx.reply('Video paoa jayni.');
  const src=v.tg_file_id||(v.url&&v.url.startsWith('/')?PUBLIC+v.url:v.url);try{await ctx.replyWithVideo(src,{protect_content:true})}catch(e){console.error('sendVideo',e.message);await ctx.reply('Video pathano gelo na. Mini App-e dekhun.',{reply_markup:app()})}
  return}
 const ref=/^ref_(\d+)$/.exec(m);
 await ctx.reply((s&&s.welcome_text)||'Welcome to AniVerse!',{reply_markup:app(ref?'?ref='+ref[1]:'')})});
bot.catch(e=>console.error('bot error',e.message));
return bot};
