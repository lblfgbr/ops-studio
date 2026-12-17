export {version} from '../../../../shared/issue-version.js';

export type Dependency={name:string;url:string;role:string;shared:boolean};
type Card={name:string;source:number;aliases:string[];contrasts:string[];group:string;owner:string;repos:string[];dependencies:Dependency[];words:string[]};
// 规则和单据都是外部输入。仓库地址只用于本地解析，不能作为关键词、消歧提示或模型上下文。
export function withoutAddresses(value=''){
 return value.replace(/(?<![\w.+-])(?:(?:[a-z][\w+.-]*:\/\/|git@)[^\s）)\]】>、，；。]+|[\w.+-]+@[\w.-]+)/gi,'')
  .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g,'')
  .replace(/\b(?:token|password|api[_-]?key|authorization)\s*[:=]\s*(?:Bearer\s+)?[^\s，,；;]+/gi,'')
  .replace(/\[([^\[\]\n]+)\]\(\)/g,'$1').trim();
}
const words=(s:string)=>withoutAddresses(s).split(/[、；;,，/]/).map(w=>w.replace(/（[^）]*）/g,'').trim()).filter(Boolean);
const registered=/[（(]Excel\s*登记名[：:]([^）)]+)[）)]/i;
function addAliases(card:Card,label:string){
 label=withoutAddresses(label);
 const name=label.replace(registered,'').trim();
 for(const alias of [name,...name.split(/[（）()]/),registered.exec(label)?.[1]||'']){
  const value=alias.trim();
  if(value&&value!==card.name&&!card.aliases.includes(value))card.aliases.push(value);
 }
}
export function findCard(kb:ReturnType<typeof compile>|undefined,name:string){
 const value=name.trim(),key=value.toLowerCase();
 if(!kb||!key)return;
 const exact=kb.cards.find(c=>c.name===value);
 if(exact)return exact;
 const matches=kb.cards.filter(c=>[c.name,...c.aliases].some(a=>a.toLowerCase()===key));
 return matches.length===1?matches[0]:undefined;
}

function cloneLink(raw:string){
 if(raw.includes('..')||/[\\%?#]/.test(raw))return;
 const value=raw.replace(/^git@([\w.-]+):/i,'ssh://git@$1/');
 if(!/^(?:ssh:\/\/(?:git@)?|https:\/\/)[\w.-]+(?::\d+)?\/(?:[\w.-]+\/)*[a-z0-9][\w.-]{0,119}\.git$/i.test(value)||value.includes('/./'))return;
 const url=URL.parse(value);
 if(!url)return;
 const name=url.pathname.split('/').pop()!.slice(0,-4);
 if(!name.endsWith('.'))return {name,url:url.href};
}
function repositoryRole(name:string,note:string){
 if(/后端|服务端|客户端管理服务/.test(note))return '后端';
 if(/前端|展示层/.test(note))return '前端';
 if(/客户端/.test(note))return '客户端';
 if(/构建插件/.test(note))return '构建';
 if(/配置仓/.test(note))return '配置';
 if(/(?:Website|Frontend|Web|UI)$/i.test(name))return '前端';
 if(/(?:Service|Backend|Server)$/i.test(name))return '后端';
 return '';
}

function repositoryIndex(){
 const byName=new Map<string,Dependency|null>();
 const references:{card:Card;name:string;role:string}[]=[];
 function read(card:Card,line:string,sharedSection=false){
  if(/易混淆|区分点|(?:^|\s)vs[.：:\s]/i.test(line))return;
  const links=/(?<![\w/@.=~-])(?:(?:ssh|https):\/\/|git@)[^\s（）()\[\]【】<>\x60、，,；;|]+?\.git(?=$|[\s（）()\[\]【】<>\x60、，,；;|。])/gi;
  for(const match of line.matchAll(links)){
   const link=cloneLink(match[0]);
   if(!link)continue;
   const prefix=line.slice(Math.max(0,match.index-150),match.index);
   const label=/\[([^\]]+)\]\(\s*$/.exec(prefix)?.[1]||'';
   const after=line.slice(match.index+match[0].length);
   const note=/^[)\x60*]*\s*[（(]([^）)；;]*)/.exec(after)?.[1];
   const declaration=prefix.replace(/\[[^\]]+\]\(\s*$/,'').replace(/[*\x60]/g,'').trim();
   const role=repositoryRole(link.name,note||label+' '+declaration.split(/[，；、|>]/).pop());
   const shared=sharedSection||/(?:依赖|共用|共享)仓库[：:]|(?:位于|复用|依赖|代码在|展示层在)$/.test(declaration);
   let entry=card.dependencies.find(d=>d.url===link.url);
   if(!entry){
    entry={...link,role,shared};
    card.dependencies.push(entry);
   }else{
    entry.role||=role;
    entry.shared&&=shared;
   }
   if(shared)continue;
   for(const alias of [link.name,label]){
    if(!/^[\w.-]+$/.test(alias))continue;
    const key=alias.toLowerCase(),known=byName.get(key);
    byName.set(key,known===undefined||known?.url===entry.url?entry:null);
   }
  }
  // Only explicit location statements can introduce cross-module dependencies.
  const location=/(前端|后端|客户端|展示层|服务端)(?:页面|展示层|代码|仓库|模块)*\s*(?:位于|在|复用|依赖)\s*[\x60*\[]*([a-z0-9][\w.-]{0,119})(?![\w./:])/gi;
  for(const m of line.matchAll(location)){
   references.push({card,name:m[2]!.replace(/\.git$/i,'').toLowerCase(),role:repositoryRole('',m[1]!)});
  }
 }
 function resolve(){
  for(const {card,name,role} of references){
   const target=byName.get(name);
   if(target&&!card.dependencies.some(d=>d.url===target.url))card.dependencies.push({...target,role,shared:true});
  }
 }
 return {read,resolve};
}
export function compile(sources:string[]){
 const cards:Card[]=[],levels=new Map<string,string>();
 const repositories=repositoryIndex();
 for(const [source,raw] of sources.entries()){
  const index=new Map<string,Card>();
  let card:Card|undefined,section='',contrast=false,shared=false;
  for(const row of raw.split(/\r?\n/)){
   const line=row.trim(),head=/^###\s+(\d+)\.\s+(.+)/.exec(line);
   if(/^#{1,3}\s/.test(line)){card=undefined;}
   if(head){
    const name=withoutAddresses(head[2]!.replace(registered,''));
    if(!name||index.has(head[1]!)||cards.some(c=>c.name===name))throw Error('模块名称或文档内编号重复，请检查业务卡片');
    card={name,source,aliases:[],contrasts:[],group:'',owner:'',repos:[],dependencies:[],words:[]};cards.push(card);index.set(head[1]!,card);
    addAliases(card,head[2]!);
    contrast=false;shared=false;
   }
   if(card){
    const field=/^-\s*\*\*([^*]+)\*\*\s*[：:]?\s*(.*)/.exec(row);
    if(field){
     contrast=/易混淆|区分点/.test(field[1]!);
     shared=/^-\s*\*\*(?:依赖|共享|共用)仓库\*\*/.test(line);
    }
    if(contrast&&card.contrasts.length<4){
     const note=field?.[2]??/^\s*[-*]\s+(.+)/.exec(row)?.[1];
     const text=withoutAddresses(note||'').slice(0,160);
     if(text)card.contrasts.push(text);
    }
    if(!contrast&&!line.startsWith('|'))repositories.read(card,line,shared);
    const title=/^-\s*\*\*业务名称\*\*[：:]\s*([^｜|]+)/.exec(line);
    if(title)addAliases(card,title[1]!);
    if(field&&/^(?:业务|模块)?别名$/.test(field[1]!))for(const alias of words(field[2]!))addAliases(card,alias);
    const kw=/^-\s*\*\*典型关键词\*\*[：:]\s*(.+)/.exec(line);
    if(kw)card.words.push(...words(kw[1]!));
    if(line.includes('**责任人**'))card.owner=/现网问题[^；;]*?([\u4e00-\u9fa5]{2,4}\s*\d{8})/.exec(line)?.[1]||'';
   }
  }
  if(!index.size)throw Error('未识别到业务卡片，请使用 ### 1. 模块名称');
  let repoColumn=-1;
  for(const row of raw.split(/\r?\n/)){
   const line=row.trim();
   if(/^#{1,3}\s/.test(line))section=/^#+\s*(3\.[12])\b/.exec(line)?.[1]||'';
   if(line.includes('按 Excel 业务模块分组'))for(const group of line.matchAll(/([\w\u4e00-\u9fa5&/]+)（([^）]*)）/g)){
    for(const id of group[2]!.match(/\d+/g)??[]){const c=index.get(id);if(c)c.group=group[1]!;}
   }
   if(!line.startsWith('|')){repoColumn=-1;continue;}
   const cells=line.split('|').map(v=>v.trim().replaceAll('**',''));
   const [,key='',value='',,terms='']=cells;
   if(!index.has(key)&&!/^[\s|:-]+$/.test(line))repoColumn=cells.findIndex(v=>/^(?:git\s*)?(?:代码)?仓库(?:链接|地址)?$/i.test(v));
   const target=index.get(key);
   const links=repoColumn<0?line:cells[repoColumn]||'';
   if(target&&/\.git\b/i.test(links)){
    repositories.read(target,links);
    if(value&&!/\.git\b/i.test(value))addAliases(target,value);
   }
   if(section==='3.1'&&/^P[0123]$/.test(key))for(const w of words(terms))levels.set(w.toLowerCase(),key);
   if(section==='3.2')for(const c of index.values())if([c.name,...c.name.split(/[（）]/)].includes(key)&&key)c.words.push(...words(value));
  }
 }
 repositories.resolve();
 for(const c of cards){
  c.repos=[...new Set(c.dependencies.filter(d=>!d.shared).map(d=>d.name))];
  const shared=new Set(c.dependencies.filter(d=>d.shared).map(d=>d.name.toLowerCase()));
  c.words=[...new Set([...c.words.filter(w=>!shared.has(w.toLowerCase())),...c.repos])];
  for(const r of c.repos)levels.set(r.toLowerCase(),'P0');
 }
 const count=cards.reduce((n,c)=>n+c.words.length,0);
 if(!count||count>5000||cards.some(c=>c.words.some(w=>w.length>128)))throw Error('请提供 1 至 5000 个关键词或仓库名，单词最长 128 字符');
 // 按等级合并关键词，所属仓库单列。依赖仓、责任人、地址和正文不参与模型识别。
 const rules=cards.map(({name,aliases,contrasts,repos,words,dependencies})=>{
  const repositories=new Set(dependencies.map(d=>d.name.toLowerCase()));
  const keywords:Record<string,string[]>={};
  for(const word of words){
   const key=word.toLowerCase();
   if(!repositories.has(key))(keywords[levels.get(key)||'辅助']??=[]).push(word);
  }
  return {name,aliases,keywords,contrasts,repositories:repos};
 });
 // fullText 仅用于升级前的签名比对与旧待审方案校验。
 return {cards,levels,count,rules,fullText:sources.join('\n\n')};
}

export function identify(kb:ReturnType<typeof compile>|undefined,fields:Record<string,string>,projects:string[]){
 const candidates=[];const hints:string[]=[];
 for(const card of kb?.cards??[]){
  const evidence=card.repos.filter(r=>projects.some(p=>p.toLowerCase()===r.toLowerCase())).map(r=>'MR 仓库 · '+r);
  for(const word of card.words){
   const level=kb?.levels.get(word.toLowerCase())||'普通词';
   const pattern=/^[!-~]+$/.test(word)?new RegExp('(?<![a-z0-9_])'+word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?![a-z0-9_])','i'):null;
   const source=Object.keys(fields).find(k=>pattern?pattern.test(fields[k]!):fields[k]!.toLowerCase().includes(word.toLowerCase()));
   if(!source)continue;
   if(level==='P0'||level==='P1')evidence.push(source+' · '+level+' '+word);
   else if(hints.length<10)hints.push(card.name+' · '+word);
  }
  if(evidence.length)candidates.push({name:card.name,group:card.group,owner:card.owner,evidence:evidence.slice(0,8)});
 }
 return {name:candidates.length===1?candidates[0]!.name:'',reason:!kb?'未启用知识注入':candidates.length===1?'唯一强匹配':candidates.length?'多个模块命中':'缺少强特征',candidates,hints};
}
