import timers from 'node:timers/promises';
import type {Page} from 'playwright-core';

const collectionTimes='input.eui-datepicker-input:visible';
type Interval={start:string;end:string};
export type TimeEditCode='time_end_first'|'time_keyboard'|'not_editable'|'time_rejected'|'time_fields_missing';

// Keep seconds, AM/PM and explicit zone markers significant.
export const wallTime=(value:string)=>value.trim().replace(/(\d{4})[-./年](\d{2})[-./月](\d{2})日?[T\s]+/g,'$1-$2-$3 ');

async function timeValues(page:Page){
 // A picker's HTML value attribute can retain the initial default. A field
 // still being edited is not a confirmed value, even if its text matches.
 return page.locator(collectionTimes).evaluateAll(els=>els.map(el=>{
  if(!(el instanceof HTMLInputElement)||el===document.activeElement)return '';
  const value=el.value;
  return el.type==='datetime-local'&&value.length===16?value+':00':value;
 }));
}
export async function timeMatches(page:Page,range:Interval){
 const actual=await timeValues(page);
 return actual.length===2&&wallTime(actual[0]!)===range.start&&wallTime(actual[1]!)===range.end;
}

export async function fillCollectionTime(page:Page,range:Interval&{signal:AbortSignal},report:(code:TimeEditCode)=>void){
 const fields=page.locator(collectionTimes);
 const target=[range.start,range.end];
 const pause=(ms:number)=>timers.setTimeout(ms,undefined,{signal:range.signal});
 // Some EUI controls validate each endpoint on blur. Keep the intermediate
 // interval valid when moving forward past the previous end.
 for(const keyboard of [false,true]){
  const values=(await timeValues(page)).map(wallTime);
  if(values.length!==2){
   report('time_fields_missing');
   return false;
  }
  const endFirst=!!values[1]&&range.start>=values[1];
  if(keyboard)report('time_keyboard');
  if(endFirst&&!keyboard)report('time_end_first');
  for(const index of endFirst?[1,0]:[0,1]){
   range.signal.throwIfAborted();
   if(values[index]===target[index])continue;
   if(await fields.count()!==2){
    report('time_fields_missing');
    return false;
   }
   const field=fields.nth(index);
   if(!await field.isEditable()){
    // Some pickers only enable their input when the user focuses it.
    if(await field.isEnabled()){
     await field.click({timeout:2000});
     await pause(250);
    }
    if(await fields.count()!==2||!await field.isEditable()){
     report('not_editable');
     return false;
    }
   }
   const native=await field.evaluate(el=>el instanceof HTMLInputElement&&el.type==='datetime-local');
   const value=target[index]!;
   if(keyboard&&!native){
    // Masked inputs can discard a single paste but accept real keystrokes.
    // Never press Enter here: a form can bind it to Start Collection.
    await field.click({timeout:2000});
    await field.selectText({timeout:2000});
    await field.pressSequentially(value,{delay:35,timeout:4000});
   }else if(!keyboard){
    try{await field.fill(native?value.replace(' ','T').replace(/:00$/,''):value,{timeout:3000});}
    catch(error){
     if(native||range.signal.aborted||page.isClosed())throw error;
     break;
    }
   }else continue;
   await field.press('Tab',{timeout:2000});
   await pause(200);
  }
  // With end-first order the last Tab may have focused the end again.
  await fields.evaluateAll(els=>{
   for(const el of els)if(el instanceof HTMLInputElement&&el===document.activeElement)el.blur();
  });
  await pause(700);
  if(await timeMatches(page,range)){
   await pause(300);
   if(await timeMatches(page,range))return true;
  }
 }
 report('time_rejected');
 return false;
}
