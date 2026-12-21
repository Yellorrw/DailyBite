'use strict';
const {STORES,D}=require('./data');

const DAYS=['Понедельник','Вторник','Среда','Четверг','Пятница','Суббота','Воскресенье'];

function rnd(seed){let x=0;for(const c of String(seed))x=(x*31+c.charCodeAt(0))|0;return()=>{x=(x*1103515245+12345)&0x7fffffff;return x/0x7fffffff}}

function factor(stores){const f=stores.map(id=>STORES.find(s=>s[0]===id)?.[2]).filter(Boolean);return f.length?Math.min(...f):1}

// Собирает меню на неделю: завтрак, обед (остатки вчерашнего ужина) и ужин.
// Если не укладываемся в бюджет, заменяет самые дорогие блюда на более дешёвые, сначала из понравившихся.
function buildMenu(p,seed=0){
  const ok=d=>d.eq.some(e=>p.equip.includes(e));
  const pool=D.filter(ok),f=factor(p.stores),ppl=p.people,r=rnd('s'+seed);
  const cand=m=>{let a=pool.filter(d=>d.meal===m&&p.likes.includes(d.id));if(!a.length)a=pool.filter(d=>d.meal===m&&!p.dis.includes(d.id));if(!a.length)a=pool.filter(d=>d.meal===m);return a.sort(()=>r()-.5)};
  const B=cand('b'),M=cand('m');
  if(!B.length||!M.length)return null;
  const days=DAYS.map((n,i)=>({n,b:B[i%B.length],d:M[(i+1)%M.length]}));
  const lunch0=M[0];
  const cost=()=>(days.reduce((s,x)=>s+x.b.cost+x.d.cost*2,0)-days[6].d.cost+lunch0.cost)*ppl*f;
  const sorted=m=>{const a=pool.filter(d=>d.meal===m&&!p.dis.includes(d.id)).sort((a,b)=>a.cost-b.cost);return a.length?a:pool.filter(d=>d.meal===m).sort((a,b)=>a.cost-b.cost)};
  const allB=sorted('b'),allM=sorted('m');
  let guard=0;
  while(cost()>p.budget&&guard++<40){
    let worst=null,wv=0;
    days.forEach((x,i)=>{
      if(x.d.cost>allM[0].cost&&x.d.cost*2>wv){wv=x.d.cost*2;worst=[i,'d']}
      if(x.b.cost>allB[0].cost&&x.b.cost>wv){wv=x.b.cost;worst=[i,'b']}});
    if(!worst)break;
    const [i,k]=worst,list=k==='b'?allB:allM,cur=days[i][k];
    const fit=d=>d.cost<cur.cost&&!(i>0&&days[i-1][k]===d);
    days[i][k]=list.find(d=>p.likes.includes(d.id)&&fit(d))||list.find(fit)||list[0];
  }
  const eaten=[];days.forEach((x,i)=>{eaten.push(x.b);eaten.push(i?days[i-1].d:lunch0);eaten.push(x.d)});
  const shop={};
  eaten.forEach(d=>d.ing.forEach(([n,q,c,u])=>{const s=shop[n]||(shop[n]={n,q:0,c:0,u:u||null});s.q+=q*ppl;s.c+=c*ppl*f}));
  const base=cost()/f;
  return{
    days:days.map((x,i)=>({n:x.n,b:x.b.id,l:i?days[i-1].d.id:lunch0.id,d:x.d.id})),
    total:Math.round(cost()),
    min:Math.round((allB[0].cost*7+allM[0].cost*7)*ppl*f),
    stores:p.stores.map(id=>STORES.find(s=>s[0]===id)).filter(Boolean).sort((a,b)=>a[2]-b[2]).map(s=>({id:s[0],name:s[1],total:Math.round(base*s[2])})),
    shop:Object.values(shop).sort((a,b)=>b.c-a.c).map(s=>({...s,c:Math.round(s.c)}))
  };
}
module.exports={buildMenu};
