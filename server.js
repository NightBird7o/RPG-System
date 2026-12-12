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
const app=express();app.set('trust proxy',1);app.disable('x-powered-by');
app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Cache-Control':'no-store'});next()});
app.use(express.json({limit:'512kb'}));
app.use(session({name:'rpg.sid',store:new (connectPg(session))({pool,createTableIfMissing:true}),secret:e.SESSION_SECRET,resave:false,saveUninitialized:false,cookie:{httpOnly:true,secure:true,sameSite:'lax',maxAge:86400000}}));
app.use((req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.get('origin')!==origin)return res.sendStatus(403);next()});
const api='https://discord.com/api/v10';
async function discord(route,token){const r=await fetch(api+route,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(10000)});if(!r.ok){const err=Error('Discord request failed');err.status=r.status;throw err}return r.json()}
async function role(req){if(!req.session.token)return null;try{const m=await discord('/users/@me/guilds/'+e.DISCORD_GUILD_ID+'/member',req.session.token);return m.roles.includes(e.DISCORD_MASTER_ROLE_ID)?'master':m.roles.includes(e.DISCORD_PLAYER_ROLE_ID)?'player':null}catch(err){if([403,404].includes(err.status))return null;throw err}}
async function auth(req,res,next){if(!req.session.user)return res.status(401).json({error:'Entre com Discord.'});try{req.role=await role(req);if(!req.role)return res.status(403).json({error:'Cargo necessário no Discord.'});next()}catch(err){res.status(err.status===401?401:503).json({error:'Não foi possível verificar seu acesso. Entre novamente ou tente mais tarde.'})}}
app.get('/health',async(req,res)=>{await pool.query('SELECT 1');res.json({ok:true})});
app.get('/auth/discord',(req,res)=>{req.session.state=crypto.randomBytes(32).toString('hex');req.session.stateTime=Date.now();const q=new URLSearchParams({client_id:e.DISCORD_CLIENT_ID,redirect_uri:e.DISCORD_REDIRECT_URI,response_type:'code',scope:'identify guilds.members.read',state:req.session.state});req.session.save(err=>err?res.sendStatus(500):res.redirect('https://discord.com/oauth2/authorize?'+q))});
app.get('/auth/discord/callback',async(req,res)=>{if(!req.session.state||req.query.state!==req.session.state||Date.now()-req.session.stateTime>600000||typeof req.query.code!=='string')return res.status(400).send('Login cancelado ou expirado. Volte ao portal.');delete req.session.state;delete req.session.stateTime;const r=await fetch(api+'/oauth2/token',{method:'POST',body:new URLSearchParams({client_id:e.DISCORD_CLIENT_ID,client_secret:e.DISCORD_CLIENT_SECRET,grant_type:'authorization_code',code:req.query.code,redirect_uri:e.DISCORD_REDIRECT_URI}),signal:AbortSignal.timeout(10000)});if(!r.ok)return res.status(401).send('Falha no login do Discord.');const t=await r.json();const u=await discord('/users/@me',t.access_token);await new Promise((resolve,reject)=>req.session.regenerate(err=>err?reject(err):resolve()));req.session.token=t.access_token;req.session.user={id:u.id,name:u.global_name||u.username};if(!await role(req)){await new Promise(resolve=>req.session.destroy(resolve));return res.status(403).send('Você precisa do cargo Mestre ou Jogadores no servidor.')}req.session.save(err=>err?res.sendStatus(500):res.redirect('/portal'))});
app.get('/api/me',auth,(req,res)=>res.json({...req.session.user,role:req.role}));
app.post('/auth/logout',(req,res)=>req.session.destroy(err=>{if(err)return res.sendStatus(500);res.clearCookie('rpg.sid',{secure:true,httpOnly:true,sameSite:'lax'});res.sendStatus(204)}));
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function valid(d){return d&&typeof d==='object'&&!Array.isArray(d)&&Object.keys(d).length<=fields.size&&Object.entries(d).every(([k,v])=>fields.has(k)&&typeof v==='string'&&v.length<=30000)&&typeof d.nome==='string'&&d.nome.trim().length>0&&d.nome.length<=150}
app.get('/api/characters',auth,async(req,res)=>{const r=await pool.query("SELECT id,owner,owner_name,data->>'nome' AS name,data->>'classe' AS class,status,feedback,updated_at,revision FROM characters WHERE owner=$1 OR $2 ORDER BY updated_at DESC",[req.session.user.id,req.role==='master']);res.json(r.rows)});
app.get('/api/characters/:id',auth,async(req,res)=>{if(!uuid.test(req.params.id))return res.sendStatus(400);const r=await pool.query('SELECT * FROM characters WHERE id=$1 AND (owner=$2 OR $3)',[req.params.id,req.session.user.id,req.role==='master']);if(!r.rowCount)return res.sendStatus(404);res.json(r.rows[0])});
app.post('/api/characters',auth,async(req,res)=>{if(!valid(req.body))return res.status(400).json({error:'Preencha o nome e verifique os campos.'});const r=await pool.query('INSERT INTO characters(id,owner,owner_name,data) VALUES($1,$2,$3,$4) RETURNING *',[crypto.randomUUID(),req.session.user.id,req.session.user.name,JSON.stringify(req.body)]);res.status(201).json(r.rows[0])});
app.put('/api/characters/:id',auth,async(req,res)=>{const {data,revision}=req.body||{};if(!valid(data)||!uuid.test(req.params.id)||!Number.isInteger(revision))return res.sendStatus(400);const r=await pool.query("UPDATE characters SET data=$1,updated_at=now(),revision=revision+1,status=CASE WHEN $4 THEN status ELSE 'draft' END WHERE id=$2 AND (owner=$3 OR $4) AND revision=$5 RETURNING *",[JSON.stringify(data),req.params.id,req.session.user.id,req.role==='master',revision]);if(!r.rowCount)return res.status(409).json({error:'Ficha alterada em outra sessão ou acesso indisponível. Reabra a ficha.'});res.json(r.rows[0])});
app.post('/api/characters/:id/review',auth,async(req,res)=>{const {status,feedback='',revision}=req.body||{};if(!uuid.test(req.params.id)||!Number.isInteger(revision)||typeof feedback!=='string'||feedback.length>2000)return res.sendStatus(400);const master=req.role==='master';if(!['pending','approved','changes'].includes(status)||(!master&&status!=='pending'))return res.sendStatus(403);const r=await pool.query("UPDATE characters SET status=$1,feedback=CASE WHEN $4 THEN $5 ELSE '' END,revision=revision+1,updated_at=now() WHERE id=$2 AND (owner=$3 OR $4) AND revision=$6 RETURNING *",[status,req.params.id,req.session.user.id,master,feedback,revision]);if(!r.rowCount)return res.sendStatus(409);res.json(r.rows[0])});
app.get(['/','/portal'],(req,res)=>res.sendFile(file('./portal.html')));
app.get('/sheet',auth,(req,res)=>{let html=original.replace(/const fields = \[\.\.\.document\.querySelectorAll\('input, textarea, select'\)\];/,"const fields = [...document.querySelectorAll('input:not([type=file]), textarea, select')];").replace(/function save\(\)\{[\s\S]*?\n\}/,"function save(){statusEl.textContent='Alterações locais — salve online para guardar.';}").replace(/function load\(\)\{[\s\S]*?\n\}/,"function load(){}").replace('localStorage.removeItem(storageKey);','').replace('O preenchimento é salvo automaticamente neste aparelho.','Salve online para manter o personagem na sua conta.').replace('Salvamento automático ativado.','Carregando ficha...').replace('</body>','<script src="/guide.js"></script><script src="/sheet.js"></script></body>');res.type('html').send(html)});
app.get('/guide.js',(req,res)=>res.sendFile(file('./guide.js')));
app.get('/sheet.js',(req,res)=>res.sendFile(file('./sheet.js')));
app.get('/offline',(req,res)=>res.sendFile(file('./index.html')));
app.use((err,req,res,next)=>{console.error('Request failed:',err.code||err.name);res.status(500).json({error:'Erro interno. Tente novamente.'})});
app.listen(Number(e.PORT||8080),'0.0.0.0');
