'use strict';
const {Pool}=require('pg');

const pool=new Pool({connectionString:process.env.DATABASE_URL});

const SCHEMA=`
create table if not exists users(
  id serial primary key,
  email text unique not null,
  profile jsonb not null default '{}',
  sub_until timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists login_codes(
  id serial primary key,
  email text not null,
  code_hash text not null,
  expires_at timestamptz not null,
  attempts int not null default 0,
  used boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists login_codes_email on login_codes(email, created_at desc);
create table if not exists sessions(
  token_hash text primary key,
  user_id int not null references users(id) on delete cascade,
  expires_at timestamptz not null
);
create table if not exists payments(
  id text primary key,
  user_id int not null references users(id),
  plan text not null,
  amount int not null,
  status text not null,
  created_at timestamptz not null default now(),
  applied_at timestamptz
);
`;

async function migrate(){
  for(let i=0;i<30;i++){
    try{await pool.query(SCHEMA);return}
    catch(e){if(i===29)throw e;console.log('Жду базу данных…',e.code||e.message);await new Promise(r=>setTimeout(r,2000))}
  }
}
module.exports={pool,migrate};
