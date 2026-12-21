'use strict';
const express=require('express');
const crypto=require('crypto');
const path=require('path');
const nodemailer=require('nodemailer');
const {pool,migrate}=require('./db');
const {STORES,EQUIP,D,DM,PLANS,PHOTOS,PLAN_INTERVAL}=require('./data');
const {buildMenu}=require('./menu');

const PORT=+process.env.PORT||3000;
const PUBLIC_URL=(process.env.PUBLIC_URL||`http://localhost:${PORT}`).replace(/\/$/,'');
const SECURE=PUBLIC_URL.startsWith('https://');
const YK_SHOP=process.env.YOOKASSA_SHOP_ID||'';
const YK_KEY=process.env.YOOKASSA_SECRET_KEY||'';
const YK_RECEIPTS=process.env.YOOKASSA_RECEIPTS==='1';
const FAKE_PAY=process.env.DEV_FAKE_PAY==='1';
const SESSION_DAYS=90;

const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const app=express();
app.set('trust proxy',1);
app.use(express.json({limit:'20kb'}));

// ---------- простое ограничение частоты запросов ----------
const hits=new Map();
function limit(key,max,ms){
  const now=Date.now(),h=(hits.get(key)||[]).filter(t=>now-t<ms);
  h.push(now);hits.set(key,h);return h.length>max;
}
setInterval(()=>{const now=Date.now();for(const [k,v] of hits)if(!v.some(t=>now-t<3600e3))hits.delete(k)},600e3).unref();

// ---------- почта ----------
const mailer=process.env.SMTP_HOST?nodemailer.createTransport({
  host:process.env.SMTP_HOST,port:+process.env.SMTP_PORT||465,secure:(+process.env.SMTP_PORT||465)===465,
  auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASS}}):null;
async function sendCode(email,code){
  if(!mailer){console.log(`[DEV] Код входа для ${email}: ${code} (SMTP не настроен)`);return}
  await mailer.sendMail({from:process.env.MAIL_FROM||process.env.SMTP_USER,to:email,
    subject:`Код входа в Сытно: ${code}`,text:`Ваш код входа: ${code}\nОн действует 10 минут. Если вы не запрашивали код, просто проигнорируйте письмо.`});
}

// ---------- сессии ----------
function readCookie(req,name){
  const m=(req.headers.cookie||'').split(/;\s*/).find(c=>c.startsWith(name+'='));
  return m?decodeURIComponent(m.slice(name.length+1)):null;
}
async function auth(req,res,next){
  const t=readCookie(req,'sid');
  if(t){
    const {rows}=await pool.query(
      `select u.id,u.email,u.profile,u.sub_until from sessions s join users u on u.id=s.user_id
       where s.token_hash=$1 and s.expires_at>now()`,[sha(t)]);
    req.user=rows[0]||null;
  }
  next();
}
const need=(req,res,next)=>req.user?next():res.status(401).json({error:'Нужно войти'});
const active=u=>!!(u&&u.sub_until&&new Date(u.sub_until)>new Date());
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);

app.use(wrap(auth));

// ---------- каталог (без рецептов) ----------
app.get('/api/catalog',(req,res)=>{
  res.json({
    stores:STORES,equip:EQUIP,plans:PLANS.map(([id,name,price,label,months])=>({id,name,price,label,months:months||null})),
    dishes:D.map(({id,name,meal,eq,time,col,cost})=>({id,name,meal,eq,time,col,cost,photo:PHOTOS[id]||null}))
  });
});

// ---------- вход по коду из письма ----------
const EMAIL_RE=/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
app.post('/api/auth/request',wrap(async(req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase();
  if(!EMAIL_RE.test(email))return res.status(400).json({error:'Проверьте адрес почты'});
  if(limit('ip:'+req.ip,10,15*60e3)||limit('em:'+email,3,10*60e3))
    return res.status(429).json({error:'Слишком много попыток. Попробуйте через несколько минут'});
  const code=String(crypto.randomInt(0,1e6)).padStart(6,'0');
  await pool.query(`update login_codes set used=true where email=$1 and not used`,[email]);
  await pool.query(`insert into login_codes(email,code_hash,expires_at) values($1,$2,now()+interval '10 minutes')`,[email,sha(email+':'+code)]);
  await sendCode(email,code);
  res.json({ok:true});
}));

app.post('/api/auth/verify',wrap(async(req,res)=>{
  const email=String(req.body.email||'').trim().toLowerCase(),code=String(req.body.code||'').trim();
  if(limit('v:'+req.ip,20,15*60e3))return res.status(429).json({error:'Слишком много попыток'});
  const {rows}=await pool.query(
    `select id,code_hash,attempts from login_codes where email=$1 and not used and expires_at>now() order by created_at desc limit 1`,[email]);
  const c=rows[0];
  if(!c)return res.status(400).json({error:'Код устарел. Запросите новый'});
  if(c.attempts>=5){await pool.query(`update login_codes set used=true where id=$1`,[c.id]);return res.status(400).json({error:'Слишком много ошибок. Запросите новый код'})}
  const ok=crypto.timingSafeEqual(Buffer.from(c.code_hash),Buffer.from(sha(email+':'+code)));
  if(!ok){await pool.query(`update login_codes set attempts=attempts+1 where id=$1`,[c.id]);return res.status(400).json({error:'Неверный код'})}
  await pool.query(`update login_codes set used=true where id=$1`,[c.id]);
  const {rows:[u]}=await pool.query(
    `insert into users(email) values($1) on conflict(email) do update set email=excluded.email returning id`,[email]);
  const token=crypto.randomBytes(32).toString('base64url');
  await pool.query(`insert into sessions(token_hash,user_id,expires_at) values($1,$2,now()+interval '${SESSION_DAYS} days')`,[sha(token),u.id]);
  res.setHeader('Set-Cookie',`sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS*86400}${SECURE?'; Secure':''}`);
  res.json({ok:true});
}));

app.post('/api/auth/logout',wrap(async(req,res)=>{
  const t=readCookie(req,'sid');if(t)await pool.query(`delete from sessions where token_hash=$1`,[sha(t)]);
  res.setHeader('Set-Cookie',`sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${SECURE?'; Secure':''}`);
  res.json({ok:true});
}));

// ---------- профиль ----------
app.get('/api/me',(req,res)=>{
  if(!req.user)return res.json({user:null});
  const u=req.user;res.json({user:{email:u.email,profile:u.profile,subUntil:u.sub_until,active:active(u)}});
});

const storeIds=new Set(STORES.map(s=>s[0])),eqIds=new Set(EQUIP.map(e=>e[0])),dishIds=new Set(D.map(d=>d.id));
function cleanProfile(b){
  const arr=(v,set)=>Array.isArray(v)?[...new Set(v.filter(x=>set.has(x)))]:[];
  const num=(v,lo,hi,def)=>{v=Math.round(+v);return Number.isFinite(v)?Math.min(hi,Math.max(lo,v)):def};
  return{stores:arr(b.stores,storeIds),likes:arr(b.likes,dishIds),dis:arr(b.dis,dishIds),equip:arr(b.equip,eqIds),
    budget:num(b.budget,1000,50000,3000),people:num(b.people,1,8,1)};
}
app.put('/api/profile',need,wrap(async(req,res)=>{
  const p=cleanProfile(req.body||{});
  await pool.query(`update users set profile=$1 where id=$2`,[p,req.user.id]);
  res.json({profile:p});
}));

// ---------- меню и рецепты: полностью только по подписке ----------
app.get('/api/menu',need,wrap(async(req,res)=>{
  const p=cleanProfile(req.user.profile||{});
  if(!p.stores.length||!p.equip.length)return res.status(400).json({error:'Сначала пройдите вопросы'});
  const m=buildMenu(p,Math.abs(+req.query.seed|0)%1000);
  if(!m)return res.json({empty:true});
  if(active(req.user))return res.json({...m,locked:false});
  res.json({locked:true,total:m.total,days:m.days.slice(0,1)});
}));

app.get('/api/dish/:id',need,(req,res)=>{
  const d=DM[req.params.id];
  if(!d)return res.status(404).json({error:'Нет такого блюда'});
  if(!active(req.user))return res.status(402).json({error:'Рецепты доступны по подписке'});
  res.json({id:d.id,ing:d.ing,steps:d.steps});
});

// ---------- оплата через ЮKassa ----------
const ykAuth='Basic '+Buffer.from(`${YK_SHOP}:${YK_KEY}`).toString('base64');
async function yk(pathname,opts={}){
  const r=await fetch('https://api.yookassa.ru/v3'+pathname,{...opts,headers:{Authorization:ykAuth,'Content-Type':'application/json',...(opts.headers||{})}});
  const j=await r.json().catch(()=>({}));
  if(!r.ok)throw new Error(`ЮKassa ${r.status}: ${j.description||JSON.stringify(j)}`);
  return j;
}

// Продлевает подписку один раз на платёж (повторные уведомления ничего не меняют)
async function applyPayment(paymentId){
  const c=await pool.connect();
  try{
    await c.query('begin');
    const {rows:[p]}=await c.query(`select * from payments where id=$1 for update`,[paymentId]);
    if(!p||p.applied_at){await c.query('rollback');return false}
    await c.query(`update users set sub_until=greatest(coalesce(sub_until,now()),now())+$1::interval where id=$2`,[PLAN_INTERVAL[p.plan],p.user_id]);
    await c.query(`update payments set status='succeeded',applied_at=now() where id=$1`,[paymentId]);
    await c.query('commit');return true;
  }catch(e){await c.query('rollback');throw e}finally{c.release()}
}

app.post('/api/pay',need,wrap(async(req,res)=>{
  const plan=PLANS.find(p=>p[0]===req.body.plan);
  if(!plan)return res.status(400).json({error:'Нет такого тарифа'});
  const [id,name,price]=plan;
  if(FAKE_PAY){ // только для локальной проверки
    const pid='fake_'+crypto.randomUUID();
    await pool.query(`insert into payments(id,user_id,plan,amount,status) values($1,$2,$3,$4,'pending')`,[pid,req.user.id,id,price]);
    await applyPayment(pid);
    return res.json({url:PUBLIC_URL+'/?paid=1'});
  }
  if(!YK_SHOP||!YK_KEY)return res.status(503).json({error:'Оплата ещё не подключена'});
  const value=price.toFixed(2);
  const body={
    amount:{value,currency:'RUB'},capture:true,
    confirmation:{type:'redirect',return_url:PUBLIC_URL+'/?paid=1'},
    description:`Подписка Сытно: ${name}`,
    metadata:{user_id:String(req.user.id),plan:id}
  };
  if(YK_RECEIPTS)body.receipt={customer:{email:req.user.email},items:[{description:`Подписка Сытно: ${name}`,quantity:'1.00',
    amount:{value,currency:'RUB'},vat_code:1,payment_mode:'full_payment',payment_subject:'service'}]};
  const p=await yk('/payments',{method:'POST',headers:{'Idempotence-Key':crypto.randomUUID()},body:JSON.stringify(body)});
  await pool.query(`insert into payments(id,user_id,plan,amount,status) values($1,$2,$3,$4,$5)`,[p.id,req.user.id,id,price,p.status]);
  res.json({url:p.confirmation.confirmation_url});
}));

// Уведомление от ЮKassa. Данным из запроса не доверяем: перепроверяем платёж через API.
app.post('/api/yookassa/webhook',wrap(async(req,res)=>{
  const id=req.body?.object?.id;
  if(typeof id!=='string'||!/^[\w-]{10,60}$/.test(id))return res.sendStatus(200);
  const {rows:[known]}=await pool.query(`select id from payments where id=$1`,[id]);
  if(!known)return res.sendStatus(200);
  const p=await yk('/payments/'+id);
  if(p.status==='succeeded'&&p.paid)await applyPayment(id);
  else await pool.query(`update payments set status=$1 where id=$2 and applied_at is null`,[p.status,id]);
  res.sendStatus(200);
}));

// Если уведомление задержалось, пользователь может сам проверить свои платежи после возврата
app.post('/api/pay/check',need,wrap(async(req,res)=>{
  if(YK_SHOP&&YK_KEY){
    const {rows}=await pool.query(`select id from payments where user_id=$1 and applied_at is null and status in ('pending','waiting_for_capture') and created_at>now()-interval '1 day'`,[req.user.id]);
    for(const {id} of rows){const p=await yk('/payments/'+id);if(p.status==='succeeded'&&p.paid)await applyPayment(id);
      else if(p.status==='canceled')await pool.query(`update payments set status='canceled' where id=$1`,[id])}
  }
  const {rows:[u]}=await pool.query(`select sub_until from users where id=$1`,[req.user.id]);
  res.json({subUntil:u.sub_until,active:active(u)});
}));

app.use(express.static(path.join(__dirname,'..','public'),{maxAge:'1h'}));
app.use((err,req,res,next)=>{console.error(err);res.status(500).json({error:'Ошибка сервера'})});

migrate().then(()=>app.listen(PORT,()=>{
  console.log(`Сытно запущено на порту ${PORT}, адрес ${PUBLIC_URL}`);
  if(!mailer)console.log('Внимание: SMTP не настроен, коды входа пишутся в лог');
  if(FAKE_PAY)console.log('Внимание: DEV_FAKE_PAY=1, оплата не настоящая');
}));
