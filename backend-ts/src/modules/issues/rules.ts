export function version(b:string,c:string,active='',today=new Date()){
 const raw=b.trim()||c.trim(),source=b.trim()?'sProdBNoName':raw?'sProdCNoName':'';
 const m=/^([a-z][\w-]*?)\s*(V\d{3})(R\d{3})(C\d{2,3})(SPC\d+)?(B\d{2,3})?$/i.exec(raw.toUpperCase());
 if(!m)return {raw,source,code:'',branch:'',stage:raw?'格式待确认':'版本缺失',inDev:null};
 const [,product,v='',r='',line='',spc='',build='']=m;
 const n=Number(r.slice(1)),year=2000+n,isB=Number(line.slice(1))>=10,code=n+(isB?'B':'A');
 const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit'}).format(today);
 const inDev=active?code===active:isB?date>=year-1+'-07'&&date<=year+'-06':date>=year-1+'-01'&&date<=year-1+'-06';
 const stages:Record<string,string>={SPC010:'TR5 Beta',SPC100:'TR6 Beta',SPC150:'GA 后中国区',SPC160:'GA 后海外',SPC210:'GA 后全球收编'};
 const stage=/^B0[1-4][1-9]$/.test(build)?'TR4A 第'+build[2]+'迭代第'+build[3]+'次转测':
  [spc?stages[spc]||'里程碑待确认':'',build?'维护构建 '+build:''].filter(Boolean).join(' · ')||'C 版本';
 return {raw,source,code,product,v,r,line,spc,build,stage,year,inDev,basis:active?'指定在研版本':'按日期推断',branch:inDev?'master':'br_MAE'+v+r+line+'_release'};
}

type Card={name:string;group:string;owner:string;repos:string[];words:string[]};
const words=(s:string)=>s.split(/[、；;,，/]/).map(w=>w.replace(/（[^）]*）/g,'').trim()).filter(Boolean);
const repos=(s:string)=>Array.from(s.matchAll(/ssh:\/\/[^\s（）()\[\]【】]+\/([\w.-]+)\.git/gi),m=>m[1]||'');
export function compile(sources:string[]){
 const cards:Card[]=[],levels=new Map<string,string>();
 for(const raw of sources){
  const index=new Map<string,Card>();
  let card:Card|undefined,section='';
  for(const row of raw.split(/\r?\n/)){
   const line=row.trim(),head=/^###\s+(\d+)\.\s+(.+)/.exec(line);
   if(/^#{1,3}\s/.test(line)){card=undefined;}
   if(head){
    const name=head[2]!.replace(/（Excel\s*登记名：[^）]*）/,'').trim();
    if(!name||index.has(head[1]!)||cards.some(c=>c.name===name))throw Error('模块名称或文档内编号重复，请检查业务卡片');
    card={name,group:'',owner:'',repos:[],words:[]};cards.push(card);index.set(head[1]!,card);
   }
   if(card){
    card.repos.push(...repos(line));
    const kw=/^-\s*\*\*典型关键词\*\*[：:]\s*(.+)/.exec(line);
    if(kw)card.words.push(...words(kw[1]!));
    if(line.includes('**责任人**'))card.owner=/现网问题[^；;]*?([\u4e00-\u9fa5]{2,4}\s*\d{8})/.exec(line)?.[1]||'';
   }
  }
  if(!index.size)throw Error('未识别到业务卡片，请使用 ### 1. 模块名称');
  for(const row of raw.split(/\r?\n/)){
   const line=row.trim();
   if(/^#{1,3}\s/.test(line))section=/^#+\s*(3\.[12])\b/.exec(line)?.[1]||'';
   if(line.includes('按 Excel 业务模块分组'))for(const group of line.matchAll(/([\w\u4e00-\u9fa5&/]+)（([^）]*)）/g)){
    for(const id of group[2]!.match(/\d+/g)??[]){const c=index.get(id);if(c)c.group=group[1]!;}
   }
   if(!line.startsWith('|'))continue;
   const [,key='',value='',,terms='']=line.split('|').map(v=>v.trim().replaceAll('**',''));
   index.get(key)?.repos.push(...repos(line));
   if(section==='3.1'&&/^P[013]$/.test(key))for(const w of words(terms))levels.set(w.toLowerCase(),key);
   if(section==='3.2')for(const c of index.values())if([c.name,...c.name.split(/[（）]/)].includes(key)&&key)c.words.push(...words(value));
  }
 }
 for(const c of cards){
  c.repos=[...new Set(c.repos)];c.words=[...new Set([...c.words,...c.repos])];
  for(const r of c.repos)levels.set(r.toLowerCase(),'P0');
 }
 const count=cards.reduce((n,c)=>n+c.words.length,0);
 if(!count||count>5000||cards.some(c=>c.words.some(w=>w.length>128)))throw Error('请提供 1 至 5000 个关键词或仓库名，单词最长 128 字符');
 return {cards,levels,count};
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
