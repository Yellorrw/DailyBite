// Собирает демо-версию в один HTML без сервера: API работает прямо в браузере, оплата не настоящая.
// Запуск: node tools/build-demo.js  → dist-demo/index.html и dist-demo/img/
'use strict';
const fs=require('fs'),path=require('path');
const root=path.join(__dirname,'..','app');
const read=f=>fs.readFileSync(path.join(root,f),'utf8');
const mod=(name,file)=>`(function(module,exports){${read(file)}\n;__m[${JSON.stringify(name)}]=module.exports})({exports:{}},{});`;
const demo=`<script>
{const __m={};const require=n=>__m[n];
${mod('./data','src/data.js')}
${mod('./menu','src/menu.js')}
const {DM,PLANS}=__m['./data'],{buildMenu,cleanProfile,publicCatalog}=__m['./menu'];
const K='kusok-demo-user',load=()=>{try{return JSON.parse(localStorage.getItem(K))}catch(e){return null}},store=u=>{try{localStorage.setItem(K,JSON.stringify(u))}catch(e){}};
let U=load();
const active=()=>!!(U&&U.subUntil&&new Date(U.subUntil)>new Date());
const fail=(status,error)=>{throw Object.assign(new Error(error),{status})};
const DAYS={w:7,m:30,q:91,h:182,y:365};
window.DEMO_API=async(url,opts={})=>{
  const [p,q]=url.split('?'),body=opts.body?JSON.parse(opts.body):{};
  if(p==='/api/catalog')return publicCatalog();
  if(p==='/api/me')return{user:U?{email:U.email,profile:U.profile,subUntil:U.subUntil,active:active()}:null};
  if(p==='/api/auth/request'){if(!/^\\S+@\\S+\\.\\S+$/.test(body.email||''))fail(400,'Проверьте адрес почты');return{ok:true,demo:true}}
  if(p==='/api/auth/verify'){if(!/^\\d{6}$/.test(String(body.code||'').trim()))fail(400,'Введите 6 цифр');U=U&&U.email===body.email?U:{email:body.email,profile:{},subUntil:null};store(U);return{ok:true}}
  if(p==='/api/auth/logout'){U=null;store(null);return{ok:true}}
  if(!U)fail(401,'Нужно войти');
  if(p==='/api/profile'){U.profile=cleanProfile(body);store(U);return{profile:U.profile}}
  if(p==='/api/menu'){const m=buildMenu(cleanProfile(U.profile),+(new URLSearchParams(q).get('seed'))||0);if(!m)return{empty:true};
    return active()?{...m,locked:false}:{locked:true,total:m.total,days:m.days.slice(0,1)}}
  if(p.startsWith('/api/dish/')){const d=DM[p.slice(10)];if(!d)fail(404,'Нет такого блюда');if(!active())fail(402,'Рецепты доступны по подписке');return{id:d.id,ing:d.ing,steps:d.steps}}
  if(p==='/api/pay'){const base=Math.max(Date.now(),U.subUntil?+new Date(U.subUntil):0);U.subUntil=new Date(base+DAYS[body.plan]*864e5).toISOString();store(U);return{done:true}}
  if(p==='/api/pay/check')return{subUntil:U.subUntil,active:active()};
  fail(404,'Нет такого адреса');
};}
</script>
`;
let html=read('public/index.html');
const at=html.indexOf('<script>\n{');
html=html.slice(0,at)+demo+html.slice(at);
html=html.replace('<title>Ежедневный кусок</title>','<title>Ежедневный кусок</title>\n<meta name="claude:search" content="Демо сервиса «Ежедневный кусок»: меню на неделю под бюджет, цель питания, запреты и кухонную технику. Пользователь выбирает магазины, цель, продукты, которые не ест, свайпает блюда, задаёт бюджет и технику, входит по почте и оформляет подписку. Тёплый светлый интерфейс с енотом-помощником и списком покупок в виде чека.">');
const out=path.join(__dirname,'..','dist-demo');
fs.mkdirSync(path.join(out,'img'),{recursive:true});
fs.writeFileSync(path.join(out,'index.html'),html);
for(const f of fs.readdirSync(path.join(root,'public','img')))fs.copyFileSync(path.join(root,'public','img',f),path.join(out,'img',f));
console.log('Готово: dist-demo/index.html');
