import {createHash} from 'node:crypto';
import {isIP} from 'node:net';
import type {TaskStore} from '../../platform/store.js';
import type {InformationAssessment} from './issue-information.js';

type Evidence={title:string;detail:string;comments:string;warnings?:string[];manualEnvironmentId?:number};
type Match='名称'|'后台地址'|'业务面地址'|'管理面地址'|'手动关联';
type Environment={id:number;name:string;type:string};
export type EnvironmentLink={state:'unknown'|'missing'|'ambiguous';id?:never}|({state:'matched';match:Match}&Environment);
const normalize=(s:string)=>s.trim().toLowerCase().replace(/\s+/g,' ');
const host=(s:string)=>{
 const value=s.trim().replace(/^\[([a-f\d:]+)\]$/i,'$1');
 return isIP(value)||/^[a-z\d][a-z\d.-]*$/i.test(value)?value.toLowerCase():'';
};
function webHost(value:unknown){
 const url=typeof value==='string'&&URL.parse(value);
 return url&&['https:','http:'].includes(url.protocol)&&!url.username&&!url.password?host(url.hostname):'';
}
const label=/(?:发生环境|发送环境|复现环境|问题环境|故障环境|运行环境|测试环境|环境名称|^环境|(?:前台|后台|业务面|管理面)(?:登录)?(?:地址|主机|IP)?)\s*[：:＝=】为是]\s*/i;
const infoHeading=/^环境信息\s*(?:】\s*[：:＝=]?|[：:＝=])\s*/;
const endpoint=/(?:^|[\s、（(])(?:osmu|mae|om|(?:前台|后台|业务面|管理面)(?:登录)?(?:地址|主机|ip)?)(?:\s*[：:＝=为是]\s*|\s+)/;
// A service field can stand alone in free text. Do not treat a status like
// "OM 查询失败" as an address just because the service name is present.
const serviceAddress=/^(?:osmu|mae|om)(?:\s*[：:＝=]\s*|\s+)(?=https?:\/\/|\[|[a-z\d.-]+\.)/;
const nextSection=/(?:^|\s)(?:问题描述|详细描述|问题现象|操作步骤|复现步骤|实际结果|预期结果|参考资料|参考链接|参考环境|对照环境|备注)\s*[:：]/;
const placeholder=/^(?:未知|无|暂无|未提供|待补充|待填写|不详|不涉及|n\/a)$/;
const symptom=/报错|异常|故障|失败|超时|无响应|无法|崩溃|卡顿|闪退|丢失|复现|中断|不可用/;
const negative=/未复现|未发生|未出现|未报错|无异常|并非|不是|未在|无法确定|另一次|不同批次/;

// Compare locally against a narrow projection. Never pass connection details
// to a recognizer, use an address from the ticket for I/O, or pick the first hit.
export function issueEnvironments(store:TaskStore){
 const rows=store.db.prepare('SELECT e.id,e.type,e.name,e.host,r.code,e.business_plane_url,e.management_plane_url FROM environments e JOIN release_versions r ON r.id=e.release_version_id ORDER BY e.id').all();
 const names=new Map<string,Map<number,Match>>(),hosts=new Map<string,Map<number,Match>>();
 function add(index:typeof names,value:string,id:number,match:Match){
  if(!value)return;
  const entries=index.get(value)??new Map<number,Match>();
  entries.set(id,match);
  index.set(value,entries);
 }
 const items=rows.map(row=>{
  const id=Number(row.id),name=String(row.name),backend=host(String(row.host));
  add(names,normalize(name),id,'名称');
  add(hosts,backend,id,'后台地址');
  add(hosts,webHost(row.business_plane_url),id,'业务面地址');
  add(hosts,webHost(row.management_plane_url),id,'管理面地址');
  return {id,name,type:String(row.type),host:backend,version:String(row.code)};
 });
 const revision=createHash('sha256').update(JSON.stringify([items,[...hosts].map(([key,values])=>[key,[...values]])])).digest('hex');
 const byId=new Map(items.map(e=>[e.id,e]));
 function matched({id,name,type}:Environment,match:Match):EnvironmentLink{
  return {state:'matched',id,name,type,match};
 }
 function resolve(ticket:Evidence,assessment:InformationAssessment|undefined,notes:string[]):EnvironmentLink{
  const manual=ticket.manualEnvironmentId&&byId.get(ticket.manualEnvironmentId);
  if(manual)return matched(manual,'手动关联');
  if(ticket.warnings?.includes('详情未更新'))return {state:'unknown'};
  const fact=assessment?.发生环境;
  if(fact?.状态==='待核实')return {state:'ambiguous'};
  const hits=new Set<Map<number,Match>>();
  let provided=fact?.状态==='已提供';
  function record(entries:Map<number,Match>|undefined){
   if(entries)hits.add(entries);
  }
  function address(value:string){
   if(value.includes('@'))return;
   const key=/^https?:\/\//.test(value)?webHost(value):host(value.replace(/^(\[[\da-f:]+\]|[a-z\d.-]+):\d+$/,'$1'));
   if(key)record(hosts.get(key));
  }
  if(fact?.状态==='已提供')record(names.get(normalize(fact.说明.replace(/^.+? · /,''))));
  for(const source of [ticket.title,ticket.detail,...notes,ticket.comments]){
   let section:'plain'|'info'|'other'='plain';
   for(const part of (source||'').split(/[\n\r，,。；;|]|(?=【)| +(?=(?:[\u4e00-\u9fff]{0,6}(?:时间|环境|版本|描述|地址|前台|后台|IP))[：:=为])/i)){
    const clause=normalize(part.replace(/^【/,''));
    const heading=infoHeading.exec(clause);
    if(heading)section='info';
    else if(part.startsWith('【'))section='other';
    // DTS can flatten several sections onto one line. End the address block
    // before the next heading, even if it is only separated by a space.
    const end=clause.search(nextSection);
    const structured=section==='info'||section==='plain'&&serviceAddress.test(clause);
    if(end>=0)section='other';
    if(!clause||negative.test(clause))continue;
    if(structured&&end!==0){
     const body=clause.slice(heading?.[0].length??0,end<0?undefined:end);
     const fields=body.split(endpoint);
     if(heading||fields.length>1&&!fields[0]){
      for(const field of fields){
       const tag=label.exec(field);
       const text=(tag?.index===0?field.slice(tag[0].length):field).trim();
       if(!text||placeholder.test(text))continue;
       provided=true;
       record(names.get(text));
       address(text.split(/[\s、（）()【】]+/,1)[0]!);
      }
      continue;
     }
    }
    const tag=label.exec(clause);
    if(!tag&&!symptom.test(clause))continue;
    const text=tag?clause.slice(tag.index+tag[0].length):clause;
    if(tag&&text&&!placeholder.test(text))provided=true;
    // An unlabelled mention must be in the same clause as a failure.
    record(names.get(text));
    for(const token of text.split(/[\s、（）()【】]+/)){
     if(!token||token.includes('@'))continue;
     const value=token.replace(/^在/,'');
     if(!tag||text===token)record(names.get(value));
     address(value);
    }
   }
  }
  if(!hits.size)return {state:provided?'missing':'unknown'};
  // A shared address can be disambiguated by a unique name, but inconsistent
  // sources must not silently select an unrelated log target.
  const [first,...others]=hits;
  const matches=[...first!].filter(([id])=>others.every(group=>group.has(id)));
  if(matches.length!==1)return {state:'ambiguous'};
  const [id,match]=matches[0]!;
  return matched(byId.get(id)!,match);
 }
 return {items,revision,resolve};
}
