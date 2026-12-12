(()=>{'use strict';
const $=id=>document.getElementById(id);
const toolbar=document.querySelector('.toolbar');
const panel=document.createElement('div');panel.className='toolbar';
const mk=(label,fn)=>{const b=document.createElement('button');b.type='button';b.textContent=label;b.onclick=fn;panel.append(b);return b};
const msg=document.createElement('span');msg.className='status';msg.setAttribute('role','status');
let current=null,me=null,busy=false,dirty=false,ready=false;
const id=new URLSearchParams(location.search).get('id');
const back=mk('Voltar ao portal',()=>location.assign('/portal'));const online=mk('Salvar ficha online',()=>persist(false));const submit=mk('Enviar para aprovação',()=>persist(true));const approve=mk('Aprovar ficha',()=>review('approved'));const changes=mk('Solicitar revisão',()=>review('changes'));approve.hidden=changes.hidden=true;panel.append(msg);toolbar.before(panel);
const style=document.createElement('style');style.textContent='.toolbar [hidden]{display:none!important}';document.head.append(style);
const data=()=>Object.fromEntries(fields.filter(el=>el.type!=='file').map(el=>[el.id,el.value]));
async function request(url,opts={}){const r=await fetch(url,{...opts,headers:{'Content-Type':'application/json',...opts.headers}});if(!r.ok){let m;try{m=(await r.json()).error}catch{}throw Error(m||'Erro '+r.status)}return r.status===204?null:r.json()}
function display(){const labels={draft:'Rascunho',pending:'Aguardando aprovação',approved:'Aprovada',changes:'Revisão solicitada'};msg.textContent=current?(labels[current.status]||current.status)+(current.feedback?' — '+current.feedback:''):'Nova ficha';approve.hidden=changes.hidden=!(me?.role==='master'&&current);submit.hidden=!!current&&current.owner!==me?.id}
function lock(v){busy=v;[online,submit,approve,changes].forEach(b=>b.disabled=v||!ready)}
async function persist(send){if(busy||!ready)return;lock(true);try{if(!$('nome').value.trim())throw Error('Preencha o nome do personagem.');current=await request('/api/characters'+(current?'/'+current.id:''),{method:current?'PUT':'POST',body:JSON.stringify(current?{data:data(),revision:current.revision}:data())});history.replaceState(null,'','/sheet?id='+current.id);dirty=false;if(send)current=await request('/api/characters/'+current.id+'/review',{method:'POST',body:JSON.stringify({status:'pending',revision:current.revision})});display();statusEl.textContent='Ficha salva no servidor.'}catch(e){msg.textContent=e.message}finally{lock(false)}}
async function review(s){if(!current||busy)return;if(dirty){msg.textContent='Salve as alterações antes de avaliar.';return}const feedback=s==='changes'?prompt('O que precisa mudar?'):'';if(feedback===null)return;lock(true);try{current=await request('/api/characters/'+current.id+'/review',{method:'POST',body:JSON.stringify({status:s,feedback,revision:current.revision})});display()}catch(e){msg.textContent=e.message}finally{lock(false)}}
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=''}});
document.addEventListener('input',e=>{if(fields.includes(e.target))dirty=true});
const prevSave=save;save=function(){if(ready)dirty=true;prevSave()};
const prevClear=clearForm;clearForm=function(){prevClear();if(ready)dirty=true};
const prevImport=importData;importData=function(event){prevImport(event)};
window.addEventListener('focus',async()=>{if(!ready)return;try{me=await request('/api/me');display()}catch(e){approve.hidden=changes.hidden=true;msg.textContent=e.message}});
(async()=>{lock(true);try{me=await request('/api/me');if(id){current=await request('/api/characters/'+encodeURIComponent(id));for(const el of fields)if(el.type!=='file')el.value=current.data[el.id]??''}else $('jogador').value=me.name;window.refreshGuide?.();ready=true;dirty=false;display();statusEl.textContent='Pronto para editar.'}catch(e){msg.textContent=e.message;for(const el of fields)el.disabled=true}finally{lock(false)}})();
})();