import {z} from 'zod';
import type {TaskStore} from '../../platform/store.js';
import {issueId} from './issue-id.js';

export type ScreenshotBlob={id:string;mime:'image/png'|'image/jpeg'|'image/webp';data:Buffer};
const previewId=z.uuidv4();
export const screenshotItem=z.object({
 state:z.enum(['recognized','failed','skipped']),reason:z.string().optional(),previewId:previewId.optional()
});
export type ScreenshotItem=z.infer<typeof screenshotItem>;

export class ScreenshotStore {
 constructor(private readonly store:TaskStore){
  store.db.exec(`
   CREATE TABLE IF NOT EXISTS issue_screenshots(
    id TEXT PRIMARY KEY, ticket TEXT NOT NULL,
    mime TEXT NOT NULL CHECK(mime IN ('image/png','image/jpeg','image/webp')),
    data BLOB NOT NULL CHECK(length(data) BETWEEN 1 AND 5242880)
   ) STRICT;
   CREATE TABLE IF NOT EXISTS issue_screenshot_refs(
    domain TEXT NOT NULL CHECK(domain IN ('issue-data','issue-fix-input')),
    owner TEXT NOT NULL, image TEXT NOT NULL REFERENCES issue_screenshots(id),
    PRIMARY KEY(domain,owner,image),
    FOREIGN KEY(domain,owner) REFERENCES domain_records(domain,id) ON DELETE CASCADE
   ) STRICT;
   CREATE INDEX IF NOT EXISTS issue_screenshot_owners ON issue_screenshot_refs(image);
   CREATE TRIGGER IF NOT EXISTS issue_screenshot_cleanup AFTER DELETE ON issue_screenshot_refs
   WHEN NOT EXISTS(SELECT 1 FROM issue_screenshot_refs WHERE image=OLD.image)
   BEGIN DELETE FROM issue_screenshots WHERE id=OLD.image; END;
  `);
 }
 replace(id:string,images:ScreenshotBlob[],retain:readonly string[]=[]):void{
  issueId.parse(id);
  const db=this.store.db;
  // A preview may still exist for a historical run after the user removed
  // it. Only a current reference on this ticket may survive an edit.
  if(retain.length){
   const current=db.prepare("SELECT 1 FROM issue_screenshot_refs WHERE domain='issue-data' AND owner=? AND image=?");
   if(!retain.every(key=>current.get(id,key)))
    throw Object.assign(Error('截图已变更，请重新打开问题单'),{statusCode:409});
  }
  if(!images.length&&!retain.length){
   db.prepare("DELETE FROM issue_screenshot_refs WHERE domain='issue-data' AND owner=?").run(id);
   return;
  }
  db.exec('SAVEPOINT replace_screenshots');
  try{
   const insert=db.prepare('INSERT INTO issue_screenshots(id,ticket,mime,data) VALUES (?,?,?,?) ON CONFLICT(id) DO NOTHING');
   const same=db.prepare('SELECT 1 FROM issue_screenshots WHERE id=? AND ticket=? AND mime=? AND data=?');
   const attach=db.prepare("INSERT INTO issue_screenshot_refs VALUES ('issue-data',?,?) ON CONFLICT DO NOTHING");
   for(const image of images){
    const key=previewId.parse(image.id);
    // A UUID already used by a historical input must never acquire different bytes.
    if(!insert.run(key,id,image.mime,image.data).changes&&!same.get(key,id,image.mime,image.data))throw Error('截图编号冲突');
    attach.run(id,key);
   }
   db.prepare(`DELETE FROM issue_screenshot_refs WHERE domain='issue-data' AND owner=?
    AND image NOT IN (SELECT value FROM json_each(?))`).run(id,JSON.stringify([...retain,...images.map(image=>image.id)]));
   db.exec('RELEASE replace_screenshots');
  }catch(error){
   if(db.isTransaction)db.exec('ROLLBACK TO replace_screenshots; RELEASE replace_screenshots');
   throw error;
  }
 }
 // Called once in the launch transaction, after saving the run's input.
 capture(id:string,seq:string,previewIds:string[]):void{
  if(!previewIds.length)return;
  this.store.db.prepare(`INSERT INTO issue_screenshot_refs(domain,owner,image)
   SELECT 'issue-fix-input',?,image FROM issue_screenshot_refs WHERE domain='issue-data' AND owner=?
   AND image IN (SELECT value FROM json_each(?)) ON CONFLICT DO NOTHING`)
   .run(seq,issueId.parse(id),JSON.stringify(previewIds));
 }
 read(id:string,preview:string):{mime:string;data:Buffer}|undefined{
  if(!issueId.safeParse(id).success||!previewId.safeParse(preview).success)return;
  const row=this.store.db.prepare('SELECT mime,data FROM issue_screenshots WHERE ticket=? AND id=?').get(id,preview);
  if(row?.data instanceof Uint8Array&&typeof row.mime==='string')return {mime:row.mime,data:Buffer.from(row.data)};
 }
}
