import express from 'express';
import pg from 'pg';
import session from 'express-session';
import connectPg from 'connect-pg-simple';
import crypto from 'node:crypto';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const e=process.env;
for(const k of ['DATABASE_URL','SESSION_SECRET','DISCORD_CLIENT_ID','DISCORD_CLIENT_SECRET','DISCORD_REDIRECT_URI','DISCORD_GUILD_ID','DISCORD_MASTER_ROLE_ID','DISCORD_PLAYER_ROLE_ID']) if(!e[k]) throw Error('Missing '+k);
if(e.SESSION_SECRET.length<32) throw Error('SESSION_SECRET too short');
const origin=new URL(e.DISCORD_REDIRECT_URI).origin;
const file=n=>fileURLToPath(new URL(n,import.meta.url));
const original=readFileSync(file('./index.html'),'utf8');
const fields=new Set([...original.matchAll(/<(?:input|textarea|select)\b[^>]*\bid="([^"]+)"/g)].map(m=>m[1]).filter(x=>x!=='importFile'));
for(let i=1;i<=4;i++)for(const p of ['arma','bonus','dano','tipo','obs'])fields.add('arma_'+i+'_'+p);
const pool=new pg.Pool({connectionString:e.DATABASE_URL});
await pool.query("CREATE TABLE IF NOT EXISTS characters (id uuid PRIMARY KEY, owner text NOT NULL, owner_name text NOT NULL, data jsonb NOT NULL, status text NOT NULL DEFAULT 'draft', feedback text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now(), revision integer NOT NULL DEFAULT 1)");
await pool.query('CREATE INDEX IF NOT EXISTS characters_owner_idx ON characters(owner)');
await pool.query('CREATE TABLE IF NOT EXISTS discord_role_cache (user_id text PRIMARY KEY, role text, checked_at timestamptz NOT NULL)');
await pool.query("CREATE TABLE IF NOT EXISTS rpg_campaign (id integer PRIMARY KEY CHECK (id=1), title text NOT NULL DEFAULT 'Minha campanha', description text NOT NULL DEFAULT '', level integer NOT NULL DEFAULT 1, method text NOT NULL DEFAULT 'Livre')");
await pool.query('INSERT INTO rpg_campaign(id) VALUES(1) ON CONFLICT DO NOTHING');
await pool.query('CREATE TABLE IF NOT EXISTS rpg_sessions (id uuid PRIMARY KEY, title text NOT NULL, notes text NOT NULL, played_on date NOT NULL, created_at timestamptz DEFAULT now())');
const app=express();app.set('trust proxy',1);app.disable('x-powered-by');
app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Cache-Control':'no-store'});next()});
app.use(express.json({limit:'512kb'}));
app.use(session({name:'rpg.sid',store:new (connectPg(session))({pool,createTableIfMissing:true}),secret:e.SESSION_SECRET,resave:false,saveUninitialized:false,cookie:{httpOnly:true,secure:true,sameSite:'lax',maxAge:86400000}}));
app.use((req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.get('origin')!==origin)return res.sendStatus(403);next()});
const api='https://discord.com/api/v10';
const roleChecks=new Map();
const ROLE_TTL=60000;
let memberCooldown=0;
function upstreamError(status,stage,retry=0){const err=Error('Discord unavailable');err.status=status;err.stage=stage;err.retry=retry;return err}
async function discord(route,token){
  const stage=route.includes('/guilds/')?'member':'identity';
  if(stage==='member'&&Date.now()<memberCooldown)throw upstreamError(429,stage,Math.ceil((memberCooldown-Date.now())/1000));
  const r=await fetch(api+route,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});
  if(r.ok)return r.json();
  let retry=0;
  if(r.status===429){const body=await r.json().catch(()=>({}));retry=Math.max(1,Number(body.retry_after)||Number(r.headers.get('retry-after'))||60);if(stage==='member')memberCooldown=Date.now()+Math.ceil(retry*1000)+500;}
  throw upstreamError(r.status,stage,retry);
}
async function role(req){
  const token=req.session.token,key=req.session.user?.id;if(!token||!key)return null;
  const existing=roleChecks.get(key);
  if(existing?.pending)return existing.pending;
  if(existing&&existing.until>Date.now())return existing.value;
  const saved=await pool.query('SELECT role,checked_at FROM discord_role_cache WHERE user_id=$1 AND checked_at > now() - interval \'60 seconds\'',[key]);
  const concurrent=roleChecks.get(key);
  if(concurrent?.pending)return concurrent.pending;
  if(concurrent&&concurrent.until>Date.now())return concurrent.value;
  if(saved.rowCount){const row=saved.rows[0];roleChecks.set(key,{value:row.role,until:new Date(row.checked_at).getTime()+ROLE_TTL});return row.role;}
  const pending=(async()=>{let value;try{const m=await discord('/users/@me/guilds/'+e.DISCORD_GUILD_ID+'/member',token);value=m.roles.includes(e.DISCORD_MASTER_ROLE_ID)?'master':m.roles.includes(e.DISCORD_PLAYER_ROLE_ID)?'player':null}catch(err){if([403,404].includes(err.status))value=null;else throw err}await pool.query('INSERT INTO discord_role_cache(user_id,role,checked_at) VALUES($1,$2,now()) ON CONFLICT(user_id) DO UPDATE SET role=excluded.role,checked_at=excluded.checked_at',[key,value]);return value})();
  roleChecks.set(key,{pending});
  try{const value=await pending;roleChecks.set(key,{value,until:Date.now()+ROLE_TTL});return value}catch(err){roleChecks.delete(key);throw err}
}
setInterval(()=>{for(const [k,v] of roleChecks)if(!v.pending&&v.until<Date.now())roleChecks.delete(k)},30000).unref();
async function auth(req,res,next){
  if(!req.session.user)return res.status(401).json({error:'Entre com Discord.'});
  try{req.role=await role(req);if(!req.role)return res.status(403).json({error:'Cargo necessário no Discord.'});next()}
  catch(err){console.warn('Discord access check:',err.stage||'network',err.status||err.name,err.retry||'');if(err.status===401)return res.status(401).json({error:'Sessão expirada. Entre novamente.'});const retry=Math.ceil(err.retry||15);res.set('Retry-After',String(retry));res.status(503).json({error:'Discord temporariamente indisponível. Tente novamente após a pausa indicada.',retry})}
}
app.get('/health',async(req,res)=>{await pool.query('SELECT 1');res.json({ok:true})});
app.get('/auth/discord',(req,res)=>{req.session.state=crypto.randomBytes(32).toString('hex');req.session.stateTime=Date.now();const q=new URLSearchParams({client_id:e.DISCORD_CLIENT_ID,redirect_uri:e.DISCORD_REDIRECT_URI,response_type:'code',scope:'identify guilds.members.read',state:req.session.state});req.session.save(err=>err?res.sendStatus(500):res.redirect('https://discord.com/oauth2/authorize?'+q))});
function loginError(res,message,status=400){return res.status(status).type('html').send('<!doctype html><html lang="pt-BR"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>RPG System — Login</title><body style="font:16px system-ui;padding:24px"><h1>RPG System</h1><p>'+message+'</p><p><a href="/portal">Voltar ao portal</a></p></body></html>')}
app.get('/auth/discord/callback',async(req,res)=>{
  if(!req.session.state||req.query.state!==req.session.state||Date.now()-req.session.stateTime>600000||typeof req.query.code!=='string')return loginError(res,'Login cancelado ou expirado. Inicie um novo login.');
  delete req.session.state;delete req.session.stateTime;
  try{
    const r=await fetch(api+'/oauth2/token',{method:'POST',body:new URLSearchParams({client_id:e.DISCORD_CLIENT_ID,client_secret:e.DISCORD_CLIENT_SECRET,grant_type:'authorization_code',code:req.query.code,redirect_uri:e.DISCORD_REDIRECT_URI}),signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw upstreamError(r.status,'token');
    const t=await r.json();const u=await discord('/users/@me',t.access_token);
    await new Promise((resolve,reject)=>req.session.regenerate(err=>err?reject(err):resolve()));
    req.session.token=t.access_token;req.session.user={id:u.id,name:u.global_name||u.username};
    await new Promise((resolve,reject)=>req.session.save(err=>err?reject(err):resolve()));
    let access;try{access=await role(req)}catch(err){if(err.status===429||!err.status||err.status>=500){console.warn('Discord login role delayed:',err.status||err.name,err.retry||'');return res.redirect('/portal')}throw err}
    if(!access){await new Promise(resolve=>req.session.destroy(resolve));res.clearCookie('rpg.sid',{secure:true,httpOnly:true,sameSite:'lax',path:'/'});return loginError(res,'Você precisa do cargo Mestre ou Jogadores no servidor.',403)}
    await new Promise((resolve,reject)=>req.session.save(err=>err?reject(err):resolve()));return res.redirect('/portal');
  }catch(err){
    console.warn('Discord login:',err.stage||'network/session',err.status||err.name);
    if(req.session?.user)await new Promise(resolve=>req.session.destroy(()=>resolve()));
    res.clearCookie('rpg.sid',{secure:true,httpOnly:true,sameSite:'lax',path:'/'});
    return loginError(res,'Não foi possível concluir a autenticação. Se o Discord estiver limitando as tentativas, aguarde alguns segundos e inicie um novo login.',503);
  }
});
app.get('/api/me',auth,(req,res)=>res.json({...req.session.user,role:req.role}));
app.post('/auth/logout',(req,res)=>{req.session.destroy(err=>{if(err)return res.sendStatus(500);res.clearCookie('rpg.sid',{secure:true,httpOnly:true,sameSite:'lax',path:'/'});res.sendStatus(204)})});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function valid(d){return d&&typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).length<=fields.size&&Object.entries(d).every(([k,v])=>fields.has(k)&&typeof v==='string'&&v.length<=30000)&&typeof d.nome==='string'&&d.nome.trim().length>0&&d.nome.length<=150}
app.get('/api/characters',auth,async(req,res)=>{const r=await pool.query("SELECT id,owner,owner_name,data->>'nome' AS name,data->>'classe' AS class,status,feedback,updated_at,revision FROM characters WHERE owner=$1 OR $2 ORDER BY updated_at DESC",[req.session.user.id,req.role==='master']);res.json(r.rows)});
app.get('/api/characters/:id',auth,async(req,res)=>{if(!uuid.test(req.params.id))return res.sendStatus(400);const r=await pool.query('SELECT * FROM characters WHERE id=$1 AND (owner=$2 OR $3)',[req.params.id,req.session.user.id,req.role==='master']);if(!r.rowCount)return res.sendStatus(404);res.json(r.rows[0])});
app.post('/api/characters',auth,async(req,res)=>{if(!valid(req.body))return res.status(400).json({error:'Preencha o nome e verifique os campos.'});const r=await pool.query('INSERT INTO characters(id,owner,owner_name,data) VALUES($1,$2,$3,$4) RETURNING *',[crypto.randomUUID(),req.session.user.id,req.session.user.name,JSON.stringify(req.body)]);res.status(201).json(r.rows[0])});
app.put('/api/characters/:id',auth,async(req,res)=>{const {data,revision}=req.body||{};if(!valid(data)||!uuid.test(req.params.id)||!Number.isInteger(revision))return res.sendStatus(400);const r=await pool.query("UPDATE characters SET data=$1,updated_at=now(),revision=revision+1,status=CASE WHEN $4 THEN status ELSE 'draft' END WHERE id=$2 AND (owner=$3 OR $4) AND revision=$5 RETURNING *",[JSON.stringify(data),req.params.id,req.session.user.id,req.role==='master',revision]);if(!r.rowCount)return res.status(409).json({error:'Ficha alterada em outra sessão ou acesso indisponível. Reabra a ficha.'});res.json(r.rows[0])});
app.post('/api/characters/:id/review',auth,async(req,res)=>{const {status,feedback='',revision}=req.body||{};if(!uuid.test(req.params.id)||!Number.isInteger(revision)||typeof feedback!=='string'||feedback.length>2000)return res.sendStatus(400);const master=req.role==='master';if(!['pending','approved','changes'].includes(status)||(!master&&status!=='pending'))return res.sendStatus(403);const r=await pool.query("UPDATE characters SET status=$1,feedback=CASE WHEN $4 THEN $5 ELSE '' END,revision=revision+1,updated_at=now() WHERE id=$2 AND (owner=$3 OR $4) AND revision=$6 RETURNING *",[status,req.params.id,req.session.user.id,master,feedback,revision]);if(!r.rowCount)return res.sendStatus(409);res.json(r.rows[0])});
function master(req,res,next){if(req.role!=='master')return res.sendStatus(403);next()}
app.get('/api/campaign',auth,async(req,res)=>{res.json((await pool.query('SELECT title,description,level,method FROM rpg_campaign WHERE id=1')).rows[0])});
app.put('/api/campaign',auth,master,async(req,res)=>{const {title,description='',level,method}=req.body||{};if(typeof title!=='string'||!title.trim()||title.length>100||typeof description!=='string'||description.length>8000||!Number.isInteger(level)||level<1||level>20||!['Livre','Distribuição padrão','Compra de pontos','Rolagem 4d6'].includes(method))return res.sendStatus(400);res.json((await pool.query('UPDATE rpg_campaign SET title=$1,description=$2,level=$3,method=$4 WHERE id=1 RETURNING title,description,level,method',[title,description,level,method])).rows[0])});
app.get('/api/sessions',auth,async(req,res)=>res.json((await pool.query('SELECT id,title,notes,played_on::text FROM rpg_sessions ORDER BY played_on DESC,created_at DESC LIMIT 200')).rows));
app.post('/api/sessions',auth,master,async(req,res)=>{const {title,notes='',date}=req.body||{};if(typeof title!=='string'||!title.trim()||title.length>150||typeof notes!=='string'||notes.length>12000||typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)return res.sendStatus(400);res.status(201).json((await pool.query('INSERT INTO rpg_sessions(id,title,notes,played_on) VALUES($1,$2,$3,$4) RETURNING id,title,notes,played_on::text',[crypto.randomUUID(),title,notes,date])).rows[0])});
app.get(['/','/portal'],(req,res)=>res.sendFile(file('./portal.html')));
app.get('/sheet',(req,res,next)=>req.session.user?next():res.redirect('/portal'),auth,(req,res)=>{let html=original.replace(/const fields = \[\.\.\.document\.querySelectorAll\('input, textarea, select'\)\];/,"const fields = [...document.querySelectorAll('input:not([type=file]), textarea, select')];").replace(/function save\(\)\{[\s\S]*?\n\}/,"function save(){statusEl.textContent='Alterações locais — salve online para guardar.';}").replace(/function load\(\)\{[\s\S]*?\n\}/,"function load(){}").replace('localStorage.removeItem(storageKey);','').replace('O preenchimento é salvo automaticamente neste aparelho.','Salve online para manter o personagem na sua conta.').replace('Salvamento automático ativado.','Carregando ficha...').replace('</body>','<script src="/guide.js"></script><script src="/sheet.js"></script></body>');res.type('html').send(html)});
app.get('/guide.js',(req,res)=>res.sendFile(file('./guide.js')));
app.get('/sheet.js',(req,res)=>res.sendFile(file('./sheet.js')));
app.get('/offline',(req,res)=>res.redirect('/portal'));
app.use((err,req,res,next)=>{console.error('Request failed:',err.code||err.name);res.status(500).json({error:'Erro interno. Tente novamente.'})});
app.listen(Number(e.PORT||8080),'0.0.0.0');
