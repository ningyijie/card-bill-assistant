import {empty,today,cents,currency,describe,stamp,nextBatch,mergeSnapshot,conflicts,ref} from './model.js';
import {derive,seal,unlock,load,persist} from './vault.js';
import * as remote from './remote.js';

const $=id=>document.getElementById(id);
const root=$('app'),sheet=$('sheet');
const standalone=window.navigator.standalone===true || matchMedia('(display-mode: standalone)').matches;
const onNAS=location.pathname.startsWith('/kaxu/');
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths={
 share:'M12 15V2m-4 4 4-4 4 4 M7 9H4v12h16V9h-3',
 home:'M3 10 12 3l9 7v11h-6v-7H9v7H3z',
 bill:'M6 2h8l5 5v15H5V2h1 M14 2v6h5 M9 12h6 M9 16h5',
 plan:'M2 4h3l3 12h11l3-9H6 M10 20h.2 M18 20h.2',
 receipt:'M19 9v10H5V9 M12 2v12 m-4-4 4 4 4-4',
 credit:'M4 5h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V7q0-2 2-2z M2 10h20 M6 15h4',
 user:'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0 M4 21a8 7 0 0 1 16 0z',
 lock:'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
 eye:'M1 12q11-16 22 0-11 16-22 0z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
 hide:'M3 3l18 18 M10 5q5-2 12 7l-3 4 M5 7l-4 5q7 10 15 6',
 backup:'M4 5h5l2 3h9v12H3V5h1 M12 11v6m-3-3 3 3 3-3',
 plus:'M4 12h16 M12 4v16',
 close:'M6 6l12 12 M6 18 18 6',
 paid:'M4 12l5 5L20 6'
};
const svg=k=>`<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[k]}"/></svg>`;
const glyph=k=>`<span class="glyph ${k}">${svg(k)}</span>`;
const wave=`<svg class="wave" viewBox="0 0 360 160" preserveAspectRatio="none" aria-hidden="true">${Array.from({length:21},(_,i)=>`<path d="M${10*i-30} 190C140 ${90+i*3},320 ${137-i*3},400 ${-65+i*7}"/>`).join('')}</svg>`;
const art=`<svg class="mark" viewBox="0 0 120 106" stroke="none" aria-hidden="true"><g stroke="none"><rect x="13" y="8" rx="11" width="93" height="62" fill="#88dfce"/><rect x="6" y="20" rx="11" width="99" height="65" fill="#16717e" transform="rotate(6 46 30)"/><g transform="rotate(12 40 43)"><rect x="8" y="35" width="100" height="64" rx="11" fill="#f1fdfa"/><rect x="20" y="50" width="27" height="6" rx="3" fill="#14506b"/><rect x="20" y="63" width="53" height="6" rx="3" fill="#14506b"/><rect x="20" y="76" width="43" height="6" rx="3" fill="#14506b"/><circle cx="93" cy="50" r="6" fill="#08817f"/></g></g></svg>`;
const btn=(action,label,cl='plain',attr='')=>`<button type="button" class="${cl}" data-act="${action}" ${attr}>${label}</button>`;
const slot=(a,k,l)=>btn(a,svg(k)+l,'slot');
const info=s=>`<p class="note">${s}</p>`;
const pages={home:'首页',bill:'账单',plan:'回款',credit:'卡片',user:'我的'};
const names={card:'添加卡片',bill:'记账单',plan:'记消费',receipt:'记到账',paid:'登记已还'};
const icon=k=>k==='card'?'credit':k;
const dayAfter=(day,n)=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
let db={},v=null,page='home',masked=false,busy=false,hiddenAt=0,epoch=0,shell='正在检查离线界面…',timer,preview,rawFile;
const modeKey='kaxu-mode-v1';
let useNAS=localStorage.getItem(modeKey)==='nas';
let address=localStorage.getItem('kaxu-site')||'';
const requestedSite=onNAS?new URLSearchParams(location.hash.slice(1)).get('access'):null;
const modeLabel=()=>useNAS?'本地 + NAS':'本地模式';
function modeBlock(){
 return `<section class="card mode"><h2>使用模式</h2><div class="switch" role="group" aria-label="使用模式">
 ${btn('mode:local','本地模式','','aria-pressed="'+(!useNAS)+'"')}
 ${btn('mode:nas','本地 + NAS','','aria-pressed="'+useNAS+'"')}</div>
 ${info(useNAS?'先存本机。你确认后才会上传并读取 NAS 的变化。':'只在这台设备记账，随时可以接入 NAS。切换模式保留所有本机数据。')}</section>`;
}
function setMode(next){
 localStorage.setItem(modeKey,next?'nas':'local');
 if(!next)remote.end();
 useNAS=next;
 if(v){render();return}
 const old=root.querySelector('.mode');
 if(old)old.outerHTML=modeBlock();
 const status=$('modeLabel');
 if(status)status.textContent=modeLabel();
 const nasRestore=$('nasRestore');
 if(nasRestore)nasRestore.hidden=!next;
}
function nasBox(){
 if(!useNAS)return '';
 const n=v.book.nas,count=v.book.pending.length;
 return `<section class="card"><h2>手动同步</h2>${!remote.active()?
 info('连接自己的 NAS 后，先读取账单，再核对需要提交的记录。')+btn('configure','连接 NAS','primary'):
 `${info((onNAS?'本站 NAS':esc(address)+' · 临时连接')+'<br>'+(n?'上次读取 '+esc(stamp(n.time)):'首次连接请先读取数据'))}
 ${onNAS?'<a class="slot" href="/" target="_blank" rel="noopener">登录或管理 NAS 网页</a>':''}
 ${slot('pull','receipt','只读取 NAS 最新数据')}
 ${n?slot('sync','share','手动双向同步'+(count?'（'+count+' 笔待提交）':'')):''}
 ${slot('upload','backup','备份到 NAS')+slot('history','bill','读取 NAS 备份列表')}
 ${onNAS?'':btn('unlink','断开连接','plain wide')}`}
 ${info('读取保留本机登记。双向同步每批最多 100 笔，写入后读回最新账目。')}</section>`;
}
function setupNAS(){
 modal('连接自己的 NAS',info('需要支持卡序配对的 NAS 版本。仅填写你信任的 HTTPS 根地址。')+
 `<form data-submit="host">${input('NAS 地址','root',address,'url','required placeholder="https://你的域名:端口" autocapitalize="none" autocorrect="off"')}${go('下一步')}</form>`);
}
function codeEntry(){
 const href=address+'/kaxu/#access='+encodeURIComponent(location.origin);
 modal('配对 NAS',`<p class="note">在 NAS 登录，核对授权站点为 <b>${esc(location.origin)}</b>。复制连接码后回到这里粘贴。</p>
 <a class="secondary" href="${esc(href)}" target="_blank" rel="noopener noreferrer">在 NAS 获取连接码</a>
 <form data-submit="pair"><label>一次性连接码<input required name="code" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="请勿输入管理员密码"></label>
 ${info('本次连接最长 30 分钟，锁定后需重新连接。')}${go('确认连接')}</form>
 ${btn('configure','更改 NAS 地址','plain wide')}`);
}
function consent(){
 if(!requestedSite||!/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.chatgpt\.site$/.test(requestedSite))return;
 modal('授权手机连接',`<p>仅当你刚刚在自己的卡序中发起配对，并确认下面的网址完全一致时继续。</p>
 <p class="gap grow"><b>${esc(requestedSite)}</b></p>
 <p class="note gap">该页面将在 30 分钟内有权读取账本、提交登记、上传及读取加密备份。不会授权删除备份或管理 NAS。请勿将连接码交给他人。</p>
 <a class="slot" href="/" target="_blank" rel="noopener">先登录 NAS 管理员账号</a>
 ${btn('issue','确认授权并生成连接码','primary')}${btn('cancel','取消','plain wide')}`);
}
async function createCode(){
 const result=await remote.issue(requestedSite);
 if(!sheet.open)return;
 modal('复制连接码',info('仅限本次配对，两分钟内有效。复制后回到刚才的卡序页面。')+
 `<input readonly id="pairValue" value="${esc(result.code)}" aria-label="连接码">${btn('copy','复制连接码','primary')}`);
 setTimeout(()=>{if($('pairValue')?.value===result.code)close()},120000);
}
function importMail(){
 if(!choices('bill').length)return modal('先添加卡片',info('导入前需要一张出账卡片。')+btn('add:card','添加卡片','primary'));
 modal('从邮件导入',`<form data-submit="mail">${info('从邮件 App 复制人民币信用卡账单的相关文字，包含尾号、出账日、到期还款日和本期应还金额。请勿粘贴密码、验证码或完整卡号。')}
 <label>账单文字<textarea name="mail" required rows="6" autocomplete="off" spellcheck="false" maxlength="80000" placeholder="尾号 1234，出账日 2026-12-16，到期还款日 2027-01-05，本期应还金额 520.80 元"></textarea></label>
 ${info('仅在本机识别，不保留原文。请核对后再保存。')}${go('识别并核对')}</form>`);
}
function reviewMail(source){
 const s=source.normalize('NFKC').replace(/\s+/g,'');
 const date=tag=>{
  const m=new RegExp('(?:'+tag+')[^0-9]{0,10}(20[0-9]{2})[-./年]([0-9]{1,2})[-./月]([0-9]{1,2})').exec(s);
  if(!m)return '';
  const value=m[1]+'-'+m[2].padStart(2,'0')+'-'+m[3].padStart(2,'0');
  return Number.isFinite(Date.parse(value))&&new Date(value).toISOString().startsWith(value)?value:'';
 };
 const tail=s.match(/(?:尾号|末四位|末4位)[^\d]{0,6}(\d{4})(?!\d)/)?.[1];
 const matches=choices('bill').filter(a=>tail&&a[1].endsWith(tail));
 const found=s.match(/(?:本期应还(?:款)?(?:金额|总额)?|本期账单金额|本期还款总额|人民币应还款额|全部应还款额)(?:[:为是¥元]|人民币|CNY|\(人民币\)){0,8}([0-9,]+(?:\.[0-9]{1,2})?)(?![\d.])/i);
 const dateBill=date('出账日|账单日'),due=date('到期还款日|最后还款日|还款截止日|还款日');
 const value=found&&!/(美元|USD|港币|EUR)/i.test(s)?cents(found[1].replaceAll(',','')):undefined;
 ensure(value||dateBill||due||tail,'未识别到账单字段，请检查粘贴内容或手动记账。');
 edit('bill',{data:{date:dateBill,due,amount:value},target:matches.length===1?matches[0][0]:undefined});
 $('sheetname').textContent='核对邮件账单';
 const form=sheet.querySelector('form');
 form.insertAdjacentHTML('afterbegin',info('已识别'+(tail?'尾号 '+esc(tail):'部分信息')+'，请核对卡片、币种、金额与日期。未识别的字段请补填。'));
 form.elements.date.value=dateBill;
 form.elements.due.value=due;
 if(matches.length!==1)form.elements.target.selectedIndex=-1;
}

function toast(msg){
 $('toast').textContent=msg;$('toast').hidden=false;clearTimeout(timer);
 timer=setTimeout(()=>$('toast').hidden=true,3600);
}
function modal(title,body){
 sheet.innerHTML=`<div class="title"><h2 id="sheetname">${title}</h2>${btn('cancel',svg('close'),'plain','aria-label="关闭"')}</div>${body}<p class="error" role="alert"></p>`;
 sheet.setAttribute('aria-labelledby','sheetname');
 if(!sheet.open)sheet.showModal();
 sheet.scrollTop=0;
}
function close(){sheet.close();sheet.innerHTML='';preview=null;rawFile=null}
function lock(){remote.end();epoch++;v=null;page='home';masked=false;close();$('toast').hidden=true;render()}
function offline(){const n=$('offline');if(n)n.textContent=shell}
const pin=(label,name='pass',creating=false)=>`<label>${label}<input type="password" autocomplete="${creating?'new-password':'current-password'}" name="${name}" required placeholder="${creating?'至少 10 个字符':'请输入本机口令'}"></label>`;
const go=t=>`<button class="primary" type="submit">${t}</button>`;
function install(){
 return standalone?'':`<div class="install">${svg('share')}<div><b>添加到 iPhone 主屏幕</b><p>用 Safari 打开，点「分享」→「添加到主屏幕」→「添加」。从卡序图标打开后再创建账本，避免两处数据分开。</p></div></div>`;
}
function welcome(){
 const fresh=!db.current;
 return `<section class="hero">${wave}${art}<h2>${fresh?'管好每一张卡<br>记清每一笔账':'欢迎回来<br>解锁本机账本'}</h2><p>本机加密 · 可离线使用</p></section>
 ${fresh?install():''}${modeBlock()}
 <section class="card"><h2>${fresh?'创建本机账本':'解锁卡序'}</h2>
 <form data-submit="open">${pin(fresh?'设置本机口令':'本机口令','pass',fresh)}
 ${fresh?pin('再次输入口令','repeat',true)+info('请单独保管口令。遗忘后无法解密账本或备份。'):''}
 ${go(fresh?'创建账本':'解锁')}</form>
 ${fresh?btn('import',svg('backup')+'从备份恢复','plain wide'):''}
 ${fresh&&onNAS?'<div id="nasRestore" '+(useNAS?'':'hidden')+'>'+btn('history','读取 NAS 备份','plain wide')+'</div>':''}</section>
 <p class="note center" id="offline"></p>`;
}
function render(){
 const heading=page==='home'?'卡序':pages[page];
 const right=v?btn('lock',svg('lock'),'plain','aria-label="锁定账本"'):'<small><span class="dot"></span><span id="modeLabel">' +modeLabel()+'</span></small>';
 root.innerHTML=`<header><div class="line"><img src="touch.png" alt=""><h1>${heading}</h1></div>${right}</header>`+
 (v?((page==='home'?home():page==='user'?settings():records())+
 '<nav>'+Object.entries(pages).map(([k,t])=>btn('tab:'+k,svg(k)+t,'',page===k?'aria-current="page"':'')).join('')+'</nav>'):welcome());
 offline();
}
function totals(){
 const {nas,pending:p}=v.book;
 const unpaid=(nas?.bills||[]).filter(b=>!b.paid&&!p.some(c=>c.kind==='paid'&&c.target.id===b.id&&!conflicts(c,nas)));
 const bills=unpaid.filter(b=>b.currency==='CNY'&&b.left>0).map(b=>b.left).concat(p.filter(c=>c.kind==='bill'&&!c.data.paid).map(c=>c.data.amount));
 let left=(nas?.plans||[]).filter(a=>!a.closed).reduce((n,b)=>n+b.left,0);
 for(const c of p){
  if(c.kind==='plan')left+=c.data.expected;
  if(c.kind==='receipt'&&c.target&&!conflicts(c,nas))left-=c.data.amount;
 }
 return {due:bills.reduce((a,b)=>a+b,0),n:bills.length,left:Math.max(0,left),other:unpaid.filter(b=>b.currency!=='CNY'||b.left==null).length};
}
const amount=(n,unit='CNY')=>masked?'••••':n==null?'待核对':esc(currency(n,unit));
function home(){
 const t=totals(),p=v.book.pending;
 return `<section class="hero">${wave}<div class="between">人民币待还${btn('mask',svg(masked?'hide':'eye'),'','aria-label="显示或隐藏金额"')}</div>
 <div class="money">${amount(t.due)}</div><div class="between moneyline"><span>待还 ${t.n} 笔</span><b>待收　${amount(t.left)}</b></div>
 ${t.other?'<p>另有 '+t.other+' 笔外币或金额未定账单</p>':''}</section>
 <section class="card shortcuts">${['plan','receipt','bill','card'].map(k=>btn('add:'+k,glyph(icon(k))+(k==='card'?'加卡片':names[k]),'')).join('')}</section>
 <section class="card modebar">${btn('tab:user',svg(useNAS?'share':'lock')+modeLabel()+' · '+(useNAS?(remote.active()?p.length+' 笔待同步':'连接 NAS'):'备份与设置'),'plain wide')}</section>
 <section class="card"><div class="title"><h2>最近登记</h2>${btn('tab:user',svg('backup')+'备份')}</div>
 ${p.length?p.slice(-5).reverse().map(localRow).join(''):blank('暂无本机登记','从上方添加卡片，或记下第一笔消费。')}</section>
 ${info('账本在当前设备保存。请定期导出加密备份，避免清理网站数据或更换设备时丢失。')}`;
}
const blank=(t,s)=>`<div class="empty">${glyph('credit')}<h3>${t}</h3>${info(s)}</div>`;
function row(k,title,sub,price='',actions=''){
 return `<div class="row">${glyph(icon(k))}<div class="grow"><b>${esc(title)}</b><small>${esc(sub)}</small></div><div class="amt"><b>${price}</b><div class="line">${actions}</div></div></div>`;
}
function localRow(c){
 const d=c.data||{},k=c.kind;
 const title=k==='card'?d.bankName+' '+d.cardLast4:k==='paid'||k==='bill'?c.label:d.description;
 const sub={card:'每月 '+d.statementDay+' 日出账 · '+d.dueDay+' 日还款',plan:'应回 '+amount(d.expected)+' · '+d.due,receipt:d.date+(c.target?' · 已关联':' · 未匹配'),bill:d.paid?c.period+' · 已还清':d.due+' 到期',paid:c.period+' · 登记已还'}[k];
 const actions=(k==='paid'?'':btn('edit:'+c.uid,'编辑'))+btn('remove:'+c.uid,'移除','red');
 return row(k,title,conflicts(c,v.book.nas)?'NAS 已变更，请核对':sub,k==='card'?'':amount(d.amount??c.amount,c.currency),actions);
}
function records(){
 const {nas,pending}=v.book;
 const groups=page==='bill'?['bill','paid']:page==='credit'?['card']:['plan','receipt'];
 const list=pending.filter(c=>groups.includes(c.kind)).reverse();
 const actions=groups.filter(k=>k!=='paid').map(k=>btn('add:'+k,svg('plus')+names[k],'secondary')).join('');
 let saved='';
 if(nas){
  if(page==='credit')saved=nas.cards.map(c=>row('card',c.name,'每月 '+c.statementDay+' 日出账'+(c.dueDay?' · '+c.dueDay+' 日还款':''))).join('');
  if(page==='bill')saved=nas.bills.map(b=>row('bill',b.name+' · '+b.period,b.paid?'已还清':b.due+' 到期',amount(b.paid?b.amount:b.left,b.currency),!b.paid&&b.left>0&&!pending.some(c=>c.kind==='paid'&&c.target.id===b.id)?btn('paid:'+b.id,'标记已还'):'')).join('');
  if(page==='plan')saved=nas.plans.map(p=>row('plan',p.description,p.closed?'已结束':'待收 · '+p.due,amount(p.closed?0:p.left))).join('')+nas.receipts.map(r=>row('receipt',r.description,r.date+' 到账',amount(r.amount))).join('');
 }
 return `<div class="card"><div class="line">${actions}</div>${page==='bill'?slot('mail','bill','从邮件导入账单'):''}${list.map(localRow).join('')||(!saved?blank('暂无记录','点上方按钮新增记录。'):'')}</div>${saved?'<section class="card"><h2>NAS 副本</h2>'+saved+'</section>':''}`;
}
function input(title,key,value='',type='text',more='required'){
 return `<label>${title}<input name="${key}" value="${esc(value)}" type="${type}" ${more}></label>`;
}
function choices(k,c){
 const {pending,nas}=v.book;
 const result=[],isBill=k==='bill';
 const current=pending.findIndex(x=>x.uid===c?.uid);
 for(const item of pending.slice(0,current<0?pending.length:current)){
  const d=item.data;
  if(isBill&&item.kind==='card')result.push([item.uid,d.bankName+' '+d.cardLast4]);
  if(!isBill&&item.kind==='plan')result.push([item.uid,d.description+' · '+d.date,d.expected,d.date]);
 }
 if(isBill){
  for(const a of nas?.cards||[])if(a.canBill&&a.version)result.push([ref(a),a.name]);
 }else{
  for(const a of nas?.plans||[])if(a.left>0&&!a.closed)result.push([ref(a),a.description+' · '+a.date,a.left,a.date]);
 }
 return result.filter(([target])=>isBill||!pending.some(x=>x.uid!==c?.uid&&x.kind==='receipt'&&sameRef(x.target,target)));
}
const sameRef=(a,b)=>typeof a==='object'&&a&&typeof b==='object'&&b?a.id===b.id&&a.version===b.version:a===b;
function edit(k,c){
 const d=c?.data||{};
 const when=d.date||today(),money=n=>n?(n/100).toFixed(2):'';
 let form='';
 if(k==='card'){
  form=input('银行名称','bankName',d.bankName,'text','required maxlength="60" placeholder="例如 招商银行"')+
   input('卡号尾四位','cardLast4',d.cardLast4,'text','required inputmode="numeric" maxlength="4" pattern="[0-9]{4}"')+
   '<div class="pair">'+input('每月出账日','statementDay',d.statementDay||10,'number','required inputmode="numeric" min="1" max="31"')+
   input('每月还款日','dueDay',d.dueDay||28,'number','required inputmode="numeric" min="1" max="31"')+'</div>';
 }else{
  const isBill=k==='bill';
  if(isBill||k==='receipt'){
   const pick=choices(k,c);
   if(isBill&&!pick.length)return modal('先添加卡片',info('记账单前请先添加一张独立出账的卡片。')+btn('add:card','添加卡片','primary'));
   const missing=c?.target&&!pick.some(([t])=>sameRef(t,c.target));
   form=`<label>${isBill?'出账卡片':'关联回款消费'}<select name="target" required>${missing?'<option selected disabled value="">原记录已变更，请重新选择</option>':''}${isBill?'':'<option value="none">暂不关联</option>'}${pick.map(([t,name,left],index)=>`<option value="${index}" ${sameRef(t,c?.target)?'selected':''}>${esc(name)}${left?' · '+amount(left):''}</option>`).join('')}</select></label>`;
  }
  if(!isBill)form+=input('商户或摘要','description',d.description,'text','required maxlength="120"');
  form+=input((isBill?'应还':k==='plan'?'实付':'到账')+'金额（元）','amount',money(d.amount),'text','required inputmode="decimal" placeholder="0.00"');
  if(k==='plan')form+=input('应回金额（元）','expected',money(d.expected),'text','inputmode="decimal" placeholder="留空按实付金额"');
  form+='<div class="pair">'+input(isBill?'出账日':k==='plan'?'消费日':'到账日','date',when,'date','required min="1970-01-01" max="'+today()+'"');
  if(k!=='receipt')form+=input(isBill?'还款日':'预计回款日','due',d.due||dayAfter(when,isBill?20:7),'date','required max="2200-12-31"');
  form+='</div>';
  if(isBill)form+=`<label>还款状态<select name="paid"><option value="no">待还</option><option value="yes" ${d.paid?'selected':''}>已还清</option></select></label>`;
  if(k==='plan')form+=input('付款卡简称（可选）','source',d.source,'text','maxlength="80"');
  if(!isBill)form+=input('收款卡简称（可选）','destination',d.destination,'text','maxlength="80"');
 }
 modal(c?'修改登记':names[k],`<form data-submit="entry" data-id="${esc(c?.uid)}" data-kind="${k}">${form}${info('只填尾号或简称，请勿填写卡号、密码或验证码。')}${go('保存到本机')}</form>`);
}
function ensure(ok,msg){if(!ok)throw Error(msg)}
function fromEntry(f,d){
 const k=f.dataset.kind,c=v.book.pending.find(x=>x.uid===f.dataset.id);
 const item={kind:k,uid:c?.uid||crypto.randomUUID()};
 for(const x of ['description','source','destination','bankName'])ensure(!/\d{12,}/.test((d[x]||'').replace(/[\s-]/g,'')),'请勿输入完整卡号');
 const other=v.book.pending.filter(t=>t.uid!==c?.uid);
 if(k==='card'){
  const {bankName,cardLast4}=d;
  ensure(bankName&&/^\d{4}$/.test(cardLast4),'请核对银行名称和四位尾号');
  ensure(!other.some(t=>t.kind==='card'&&t.data.bankName===bankName&&t.data.cardLast4===cardLast4)&&!v.book.nas?.cards.some(t=>t.name===bankName+' '+cardLast4),'已存在同银行、同尾号的卡片');
  item.data={bankName,cardLast4,statementDay:Number(d.statementDay),dueDay:Number(d.dueDay)};
 }else{
  const {date,due,description,destination,source}=d;
  const value=cents(d.amount);
  if(due)ensure(due>=date,'到期日不能早于登记日期');
  if(k!=='bill')ensure(description,'请输入摘要');
  if(k==='bill'||(k==='receipt'&&d.target!=='none')){
   const pick=choices(k,c)[Number(d.target)];
   ensure(pick,'请重新选择关联记录');
   item.target=pick[0];
   if(k==='receipt')ensure(value<=pick[2]&&date>=pick[3],'请核对到账日期和剩余待收金额');
   if(k==='bill'){
    item.period=date.slice(0,7);item.label=pick[1];
    ensure(!v.book.nas?.bills.some(b=>b.name===item.label&&b.period===item.period&&b.currency==='CNY'),'NAS 已有这张卡当月的账单，请先核对');
    ensure(!other.some(t=>t.kind==='bill'&&sameRef(t.target,item.target)&&t.period===item.period),'这张卡本月已有本机账单');
   }
  }
  if(k==='bill')item.data={date,due,amount:value,paid:d.paid==='yes'};
  else if(k==='plan')item.data={date,description,amount:value,destination,source,due,expected:d.expected?cents(d.expected):value};
  else item.data={date,description,amount:value,destination};
 }
 return item;
}
function settings(){
 const p=v.book.pending,n=v.book.nas;
 const host=nasBox();
 return `${modeBlock()}${host}<section class="card"><h2>本机账本</h2>${info('本机登记 '+p.length+' 笔 · '+esc(stamp(v.book.changed)))}
 ${slot('mail','bill','从邮件导入账单')}${slot('export','backup','导出加密备份')+(navigator.canShare?slot('share','share','分享或存储到「文件」'):'')+slot('import','backup','从文件恢复')+(db.previous?slot('previous','bill','查看恢复前副本'):'')+slot('lock','lock','锁定账本')}
 ${info('备份包含本机登记和最近读取的 NAS 副本。请将备份和口令分开保管。')}</section>
 ${install()}<section class="card"><h2>卡序 · 手机版</h2><p class="note gap" id="offline"></p>${slot('update','receipt','检查更新')}${info('升级前请先导出备份。移除图标、清除网站数据或设备存储不足都可能导致本机数据丢失。')}</section>`;
}
async function save(book,restore=false){
 const before=v,id=epoch;
 const after=await seal({...book,changed:new Date().toISOString()},before.secret);
 ensure(id===epoch,'已锁定');
 db=await persist(before.raw,after.raw,restore);
 if(id===epoch){v=after;close();render()}
}
async function record(item,remove=false){
 let p=v.book.pending;
 if(remove)p=p.filter(a=>a.uid!==item.uid);
 else if(p.some(a=>a.uid===item.uid))p=p.map(a=>a.uid===item.uid?item:a);
 else p=[...p,item];
 await save({...v.book,pending:p});toast(remove?'已移除本机登记':'已加密保存到本机');
}
function requestRestore(raw){
 rawFile=raw;
 modal('验证备份',`<form data-submit="check">${pin('备份时的本机口令')}${go('验证并预览')}</form>`);
}
async function exportBackup(){
 const f=new File([v.raw],'卡序-'+today()+'.json',{type:'application/json'});
 if(navigator.canShare?.({files:[f]})){
  try{await navigator.share({files:[f]});return}catch(e){if(e.name==='AbortError')return}
 }
 remote.download(v.raw);
}
async function submit(f){
 const id=epoch;
 const data=Object.fromEntries(new FormData(f));
 if(f.dataset.submit==='host'){
  const url=new URL(data.root.trim());
  ensure(url.protocol==='https:'&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash,'请填写 NAS 的 HTTPS 根网址，不带路径和账号');
  address=url.origin;codeEntry();
 }else if(f.dataset.submit==='pair'){
  await remote.pair(address,data.code.trim());
  if(id!==epoch){remote.end();return}
  localStorage.setItem('kaxu-site',address);
  close();render();toast('已连接。请先读取 NAS 核对数据。');
 }else if(f.dataset.submit==='mail'){
  reviewMail(data.mail);
 }else if(f.dataset.submit==='open'){
  const fresh=!db.current;
  if(fresh){
   ensure(data.pass.trim().length>=10,'口令至少 10 个字符');
   ensure(data.pass===data.repeat,'两次输入的口令不一致');
  }
  const opened=fresh?await seal(empty(),await derive(data.pass)):await unlock(db.current,data.pass);
  if(id!==epoch)return;
  if(fresh)db=await persist(undefined,opened.raw);
  if(id===epoch){v=opened;if(useNAS&&fresh)page='user';render();scrollTo(0,0);navigator.storage?.persist?.().catch(()=>{})}
 }else if(f.dataset.submit==='entry'){
  for(const key of Object.keys(data))data[key]=data[key].trim();
  await record(fromEntry(f,data));
 }else if(f.dataset.submit==='check'){
  const opened=await unlock(rawFile,data.pass);
  if(id!==epoch)return;
  preview=opened;
  const b=preview.book;
  modal('核对备份',`<p>${esc(stamp(b.changed))}</p><p>本机登记 ${b.pending.length} 笔</p><p>NAS 副本含 ${b.nas?.cards.length||0} 张卡、${b.nas?.bills.length||0} 笔账单</p>${info(v?'将替换当前账本并保留恢复前副本，本机口令不变。不会改动 NAS。':'恢复后使用备份口令解锁。不会改动 NAS。')}${btn('restore','确认恢复到本机','primary')}${btn('cancel','取消','plain wide')}`);
 }
}
async function nasal(action,key){
 const current=v,id=epoch;
 if(action==='history'){
  const rows=await remote.backups();
  if(id===epoch)modal('NAS 备份',rows.length?rows.map(r=>btn('fetch:'+esc(encodeURIComponent(r.id)),esc(stamp(r.createdAt)),'slot')).join(''):info('NAS 还没有备份。'));
 }else if(action==='fetch'){
  const raw=await remote.readBackup(decodeURIComponent(key));
  if(id===epoch)requestRestore(raw);
 }else if(action==='upload'){
  if(current.book.nas)mergeSnapshot(current.book,await remote.pull());
  ensure(id===epoch&&(await load()).current===current.raw,'本机已变化，请重新解锁');
  await remote.uploadBackup(current.raw);toast('加密副本已备份到 NAS');
 }else if(action==='sync'){
  if(!current.book.nas||!current.book.pending.length)return nasal('pull');
  const batch=nextBatch(current.book.pending);
  ensure(batch.length,'关联记录超过 100 笔，请先减少关联账单');
  modal('核对同步清单',info('仅提交以下本机记录，提交后读取最新数据。')+batch.map(c=>`<p class="gap">${esc(describe(c))}　${c.kind==='card'?'':amount(c.data?.amount??c.amount,c.currency)}</p>`).join('')+btn('push','确认同步 '+batch.length+' 笔','primary'));
 }else if(action==='pull'||action==='push'){
  let pending=current.book.pending;
  let ack;
  if(action==='push'){
   const batch=nextBatch(pending);
   ensure((await load()).current===current.raw&&id===epoch,'本机记录已变化，请重新打开');
   ack=await remote.push({...current.book,pending:batch});
   pending=pending.filter(c=>!batch.includes(c));
  }
  try{
   const snapshot=await remote.pull();
   if(id!==epoch)return;
   await save(mergeSnapshot({...current.book,pending},snapshot));
   toast(ack?'已写入 '+ack.applied+' 笔，跳过 '+ack.skipped+' 笔':'已更新 NAS 副本');
  }catch(e){
   if(ack)throw Error('NAS 已确认写入，刷新未完成。请保留原记录重试，不要重复新增。');
   throw e;
  }
 }
}
async function act(action){
 const [a,key]=action.split(':');
 const item=v?.book.pending.find(t=>t.uid===key);
 switch(a){
  case 'mode':setMode(key==='nas');break;
  case 'configure':if(useNAS)setupNAS();break;
  case 'mail':importMail();break;
  case 'issue':if(onNAS)await createCode();break;
  case 'copy':{
   const field=$('pairValue');
   try{await navigator.clipboard.writeText(field.value);close();toast('已复制，请返回卡序粘贴')}
   catch{field.select();sheet.querySelector('.error').textContent='请长按选中的连接码并复制。'}
   break;
  }
  case 'unlink':remote.end();render();toast('已断开，账本保留在本机');break;
  case 'tab':page=key;render();scrollTo(0,0);break;
  case 'cancel':close();break;
  case 'lock':lock();db=await load();render();break;
  case 'mask':masked=!masked;render();break;
  case 'add':edit(key);break;
  case 'edit':
  case 'remove':
   ensure(!v.book.pending.some(t=>t.target===key),'请先处理已关联的本机账单或到账');
   if(a==='edit')edit(item.kind,item);
   else modal('移除本机登记？',info(esc(describe(item))+'。已同步至 NAS 的内容不受影响。')+btn('delete:'+key,'确认移除','primary')+btn('cancel','取消','plain wide'));
   break;
  case 'delete':await record(item,true);break;
  case 'paid':modal('已全额还清？',info('只登记已还状态，不会发起扣款。')+btn('settle:'+key,'确认已还清','primary'));break;
  case 'settle':{
   const b=v.book.nas.bills.find(x=>x.id===Number(key));
   await record({uid:crypto.randomUUID(),kind:'paid',target:ref(b),label:b.name,period:b.period,amount:b.left,currency:b.currency});break;
  }
  case 'import':modal('选择加密备份',info('选择卡序或小管家本机账本导出的 JSON 文件。')+'<label>备份文件<input type="file" id="backup" accept=".json,application/json"></label>');break;
  case 'previous':requestRestore(db.previous);break;
  case 'restore':{
   if(v)await save(preview.book,true);
   else{
    const id=epoch,opened=preview;
    db=await persist(undefined,opened.raw);
    if(id===epoch){v=opened;close();render()}
   }
   toast('已恢复本机账本');break;
  }
  case 'export':remote.download(v.raw);break;
  case 'share':await exportBackup();break;
  case 'update':{
   let reg=await navigator.serviceWorker?.getRegistration();
   ensure(reg,'离线界面暂不可用，请联网后重新打开');
   await reg.update();
   toast(reg.waiting||reg.installing?'新版正在准备，请关闭所有卡序窗口后重开':'已经是最新版本');break;
  }
  default:
   if(useNAS){
    if(!remote.active()){close();render();setupNAS();return}
    await nasal(a,key);
   }
 }
}
async function run(fn){
 if(busy)return;
 busy=true;document.body.setAttribute('aria-busy','true');
 const id=epoch;
 try{await fn()}catch(e){
  if(id!==epoch)return;
  if(e instanceof remote.LoginRequired&&v)render();
  const text=e.message||'操作未完成，请稍后再试';
  if(sheet.open)sheet.querySelector('.error').textContent=text;
  else toast(text);
 }finally{busy=false;document.body.removeAttribute('aria-busy')}
}
document.addEventListener('submit',e=>{e.preventDefault();run(()=>submit(e.target))});
document.addEventListener('click',e=>{const b=e.target.closest('[data-act]');if(b)run(()=>act(b.dataset.act))});
document.addEventListener('change',e=>{
 if(e.target.id==='backup')run(async()=>{
  const file=e.target.files?.[0],id=epoch;
  if(file){ensure(file.size<=64*1024*1024,'备份文件过大');const raw=await file.text();if(id===epoch)requestRestore(raw)}
 });
});
sheet.addEventListener('cancel',e=>{e.preventDefault();if(!busy)close()});
document.addEventListener('visibilitychange',()=>{
 if(document.hidden){hiddenAt=Date.now();document.body.classList.add('covered')}
 else{
  if(hiddenAt&&Date.now()-hiddenAt>=180000){lock();load().then(data=>{db=data;render()})}
  hiddenAt=0;document.body.classList.remove('covered');
 }
});
window.addEventListener('pagehide',()=>{if(v)lock()});
window.addEventListener('storage',e=>{if(e.key===modeKey&&useNAS!==(e.newValue==='nas')){useNAS=e.newValue==='nas';lock()}});
window.addEventListener('pageshow',e=>{if(e.persisted)document.body.classList.remove('covered')});
async function start(){
 try{
  ensure(crypto.subtle&&crypto.randomUUID,'请通过 Safari 访问 HTTPS 地址');
  db=await load();render();consent();
 }catch(e){
  root.innerHTML=`<section class="card"><h2>无法打开本机存储</h2>${info(esc(e.message))}</section>`;return;
 }
 try{
  ensure('serviceWorker' in navigator,'当前浏览器不支持离线界面');
  const reg=await navigator.serviceWorker.register('./sw.js',{scope:'./',updateViaCache:'none'});
  await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(Error('准备离线界面超时')),16000))]);
  shell=reg.waiting?'新版已就绪，关闭所有卡序窗口后重开':'离线界面已就绪';
 }catch{shell='离线界面未就绪，请联网后用 Safari 重开。请定期导出备份。'}
 offline();
}
start();
