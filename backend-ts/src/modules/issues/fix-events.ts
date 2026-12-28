import {agentMessage} from '../../infrastructure/agent-display.js';
import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {redactDiagnostic} from '../autout/diagnostics.js';
import type {PiActivity} from './fix-pi.js';

type Activity=PiActivity|{kind:'stage'|'result'|'error';title:string;body:string};
const payload=z.object({
 version:z.number().int().positive(),time:z.iso.datetime(),
 kind:z.enum(['stage','text','tool','result','error']),title:z.string().max(120),
 body:z.string().max(4000),tool:z.string().max(32).optional()
});
const retained=512;
const pageSize=128;

// Only call this for validated, public plan fields. Neither the original
// assistant message nor the edit proposal belongs in the replay history.
export function publicSummary(value:string){
 const text=redactDiagnostic(value);
 if(/\[REDACTED\]|["'](?:edits|before|after)["']\s*:|\b(?:password|access[_-]?token|api[_-]?key|secret|credential|cookie|authorization)\b\s*[:=：]|(?:密码|密钥|口令|令牌)\s*[:=：]|[a-z]:[\\/]|(?:^|\s)\/(?:Users|home|root|private|var|tmp|etc)\//i.test(text))
  return '详情已隐藏，请在方案中核对。';
 return text.length<=4000?text:Array.from(text).slice(0,4000).join('');
}

export function fixEvents(store:TaskStore){
 const db=store.db;
 db.exec(`
  CREATE TABLE IF NOT EXISTS issue_fix_events(
   domain TEXT NOT NULL DEFAULT 'issue-fix' CHECK(domain='issue-fix'),
   run TEXT NOT NULL, sequence INTEGER NOT NULL, payload TEXT NOT NULL,
   PRIMARY KEY(run,sequence),
   FOREIGN KEY(domain,run) REFERENCES domain_records(domain,id) ON DELETE CASCADE
  ) STRICT;
  CREATE TRIGGER IF NOT EXISTS issue_fix_events_trim AFTER INSERT ON issue_fix_events
  WHEN NEW.sequence>${retained} BEGIN
   DELETE FROM issue_fix_events WHERE run=NEW.run AND sequence<=NEW.sequence-${retained};
  END;
 `);
 const insert=db.prepare(`INSERT INTO issue_fix_events(run,sequence,payload)
  SELECT ?,COALESCE(MAX(sequence),0)+1,? FROM issue_fix_events WHERE run=?`);
 const last=db.prepare('SELECT COALESCE(MAX(sequence),0) AS cursor FROM issue_fix_events WHERE run=?');
 const select=db.prepare('SELECT sequence,payload FROM issue_fix_events WHERE run=? AND sequence>? ORDER BY sequence LIMIT ?');
 function append(seq:string,version:number,entry:Activity){
  try{
   const body=entry.kind==='result'?publicSummary(entry.body):entry.body;
   const value=payload.parse({...entry,body,time:new Date().toISOString(),version});
   insert.run(seq,JSON.stringify(value),seq);
  }catch{
   // A progress sink failure must never throw inside a child stdout callback
   // or cause a successful external write to be treated as retryable.
   process.stderr.write('[issues] 解决任务进度保存失败。\n');
  }
 }
 function page(seq:string,cursor:number){
  const rows=select.all(seq,cursor,pageSize+1);
  const more=rows.length>pageSize;
  if(more)rows.pop();
  const events=rows.map(row=>{
   const entry=payload.parse(JSON.parse(String(row.payload)));
   if(entry.kind==='stage'||entry.kind==='error'){
    entry.title=agentMessage(entry.title);
    entry.body=agentMessage(entry.body);
   }
   return {sequence:Number(row.sequence),...entry};
  });
  return {events,more};
 }
 return {append,page,latest:(seq:string)=>Number(last.get(seq)?.cursor??0),after:(seq:string,cursor:number)=>page(seq,cursor).events};
}
