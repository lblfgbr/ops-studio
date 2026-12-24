import timers from 'node:timers/promises';
import type {Page} from 'playwright-core';

const collectionTimes='input.eui-datepicker-input:visible';
const calendarIcons='.eui-datepicker-icon-calendar:visible';
const datePanel='.eui-date-picker-panel:visible';
type Interval={start:string;end:string};
export type TimeEditCode='time_end_first'|'time_keyboard'|'time_panel'|'not_editable'|'time_rejected'|'time_fields_missing';

// Keep seconds, AM/PM and explicit zone markers significant.
export const wallTime=(value:string)=>value.trim().replace(/(\d{4})[-./年](\d{2})[-./月](\d{2})日?[T\s]+/g,'$1-$2-$3 ');

async function timeValues(page:Page){
 // EUI keeps the initial value even after confirming changes. Only the title
 // represents its committed model. Never fall back to matching display text.
 const icons=await page.locator(calendarIcons).count();
 if(icons!==0&&icons!==2)return [];
 return page.locator(collectionTimes).evaluateAll((els,panel)=>els.map(el=>{
  if(!(el instanceof HTMLInputElement))return '';
  if(panel||/^\d{4}[-./年]/.test(el.title.trim()))return el.title;
  if(el===document.activeElement)return '';
  const value=el.value;
  return el.type==='datetime-local'&&value.length===16?value+':00':value;
 }),icons===2);
}

// Only operate on the currently expanded picker. EUI leaves collapsed copies
// of the other endpoint's calendar and time columns in the document.
async function pickDateTime(page:Page,index:number,value:string,signal:AbortSignal,unattended=false){
 if(!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value))return false;
 const day=value.slice(0,10),month=day.slice(0,7);
 const panel=page.locator(datePanel);
 const timeout=3000;
 const pause=(ms:number)=>timers.setTimeout(ms,undefined,{signal});
 signal.throwIfAborted();
 if(await panel.count()||await page.locator(calendarIcons).count()!==2)return false;
 await page.locator(calendarIcons).nth(index).click({timeout});
 try{
  await panel.waitFor({state:'visible',timeout});
  if(unattended)await pause(800);
  const enabled=':visible:not(.disabled):not([aria-disabled=true]):not([disabled])';
  const cell=panel.locator('.eui-picker-inner-cell[title="'+day+'"]'+enabled);
  const current=panel.locator('.eui-picker-inner-cell.current[title]:visible').first();
  for(let turns=0;;turns++){
   signal.throwIfAborted();
   await panel.locator('.eui-picker-inner-cell[title]:visible').first().waitFor({timeout});
   if(await cell.count())break;
   if(turns>=18)return false;
   const first=await current.getAttribute('title',{timeout});
   if(!first||!/^\d{4}-\d\d-\d\d$/.test(first)||month===first.slice(0,7))return false;
   const direction=month<first.slice(0,7)?'prev':'next';
   await panel.locator('.eui-datepicker-btn-month-'+direction+enabled).click({timeout});
   // Wait for the month to change before another click, even on slow pages.
   await panel.locator('.eui-picker-inner-cell.current[title="'+first+'"]:visible').waitFor({state:'hidden',timeout});
  }
  await cell.click({timeout});
  await pause(500);
  const columns=panel.locator('.eui-time-panel-column:visible');
  await columns.nth(2).waitFor({timeout});
  if(await columns.count()!==3)return false;
  for(const [column,part] of value.slice(11).split(':').entries()){
   signal.throwIfAborted();
   await columns.nth(column).locator('li'+enabled).filter({hasText:new RegExp('^\\s*'+part+'\\s*$')}).click({timeout});
   await pause(200);
  }
  signal.throwIfAborted();
  await panel.locator('.eui-datetime-picker-footer-right button:visible').click({timeout});
  await panel.waitFor({state:'hidden',timeout});
  await pause(800);
  return wallTime((await timeValues(page))[index]??'')===value;
 }finally{
  if(!signal.aborted&&!page.isClosed()&&await panel.count()===1)await page.keyboard.press('Escape');
 }
}

// Some OSMU installations initialize both pickers to the same UTC clock
// reading. Use only this fresh default, never a requested or historical range,
// to distinguish UTC from the backend's local display time.
async function initialTimes(page:Page){
 // Prefer the calendar's own titles when available. An old HTML value
 // must not override a local interval committed by the platform.
 const initial=await page.locator(collectionTimes).evaluateAll(els=>els.map(el=>
  el instanceof HTMLInputElement?el.title||el.defaultValue||el.value:''));
 return initial.map(wallTime);
}

export async function usesUtcClock(page:Page){
 const initial=await initialTimes(page);
 const [start,end]=initial;
 if(initial.length!==2||!end||start!==end||!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(end))return false;
 const now=Date.now(),stamp=end.replace(' ','T');
 return Math.abs(Date.parse(stamp+'Z')-now)<=90000&&Math.abs(Date.parse(stamp)-now)>90000;
}

// Compare displayed wall clocks on one numeric scale, without parsing the
// requested log interval or applying the backend's timezone to platform text.
export function wallStamp(value:string){
 const stamp=wallTime(value);
 if(!/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp))return NaN;
 const date=new Date(stamp.replace(' ','T')+'Z');
 if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,19).replace('T',' ')!==stamp)return NaN;
 return date.getTime();
}
export type InitialClock={first:number;observed:number;start:number;end:number};
export async function initialClock(page:Page,first:number):Promise<InitialClock>{
 await page.locator(collectionTimes).nth(1).waitFor({state:'visible'});
 const pair=await initialTimes(page);
 return {first,observed:Date.now(),start:pair.length===2?wallStamp(pair[0]!):NaN,end:wallStamp(pair[1]??'')};
}
export type ClockCode='history_clock_calendar'|'history_clock_local'|'history_clock_drift';

// Only the default same-time or two-hour picker is a clock sample. The
// resulting creation window is frozen at receipt, never widened during polling.
export function creationWindow(initial:InitialClock,before:number,after:number,offsets:number[]){
 const stable=offsets.length>0&&Math.max(...offsets)-Math.min(...offsets)<=2000;
 const mean=stable?offsets.reduce((sum,n)=>sum+n,0)/offsets.length:0;
 // HTTP Date drops fractional seconds. Estimate the centre of that second.
 const http=mean===0?0:Math.round((mean+500)/1000)*1000;
 const second=(n:number)=>Math.floor(n/1000)*1000;
 const window=(offset:number,source:ClockCode)=>({from:second(before+offset),to:second(after+offset+5000),source});
 const {first,observed,start,end}=initial;
 const elapsed=observed-first,span=end-start,delta=end-observed;
 if((span===0||span===7200000)&&elapsed>=0&&elapsed<=30000){
  const zone=Math.round((delta-http)/900000)*900000;
  const drift=delta-zone-http;
  if(zone>=-12*3600000&&zone<=14*3600000&&Math.abs(drift)<=180000){
   // An EUI default can be rendered by either the client or the server.
   const near=(n:number)=>n>=-Math.max(3000,elapsed+2000)&&n<=2000;
   if(near(drift)||stable&&near(delta-zone))return window(zone+http,'history_clock_calendar');
   return {from:second(end+before-observed),to:second(end+after-first+6000),source:'history_clock_drift' as const};
  }
 }
 return window(http-new Date(before).getTimezoneOffset()*60000,'history_clock_local');
}

export async function timeMatches(page:Page,range:Interval){
 if(await page.locator(datePanel).count())return false;
 const actual=await timeValues(page);
 return actual.length===2&&wallTime(actual[0]!)===range.start&&wallTime(actual[1]!)===range.end;
}

export async function fillCollectionTime(page:Page,range:Interval&{signal:AbortSignal;unattended?:boolean},report:(code:TimeEditCode)=>void){
 const fields=page.locator(collectionTimes);
 const target=[range.start,range.end];
 const pause=(ms:number)=>timers.setTimeout(ms,undefined,{signal:range.signal});
 const accepted=async()=>{
  if(!await timeMatches(page,range))return false;
  await pause(300);
  return timeMatches(page,range);
 };
 const icons=await page.locator(calendarIcons).count();
 if(icons){
  const values=(await timeValues(page)).map(wallTime);
  if(icons!==2||values.length!==2){
   report('time_fields_missing');
   return false;
  }
  report('time_panel');
  const endFirst=!!values[1]&&range.start>=values[1];
  if(endFirst)report('time_end_first');
  for(const index of endFirst?[1,0]:[0,1]){
   if(!await pickDateTime(page,index,target[index]!,range.signal,range.unattended)){
    report('time_rejected');
    return false;
   }
  }
  if(await accepted())return true;
  report('time_rejected');
  return false;
 }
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
  if(await accepted())return true;
 }
 report('time_rejected');
 return false;
}
