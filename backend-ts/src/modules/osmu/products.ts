import timers from 'node:timers/promises';
import type {Page} from 'playwright-core';
import {productList,productName} from './product-name.js';

// EUI uses the same component for the page-size selector below the transfer list.
const product='.eui_selectCom:visible:not(.eui_paging .eui_selectCom)';
const option='.eui_popup_option:visible';
const pause=(ms:number,signal:AbortSignal)=>timers.setTimeout(ms,undefined,{signal});

export class ProductMismatch extends Error {
 constructor(){super('无法唯一核对 OSMU 产品，请重新确认产品和采集范围。');}
}

async function currentProduct(page:Page){
 const select=page.locator(product),count=await select.count();
 if(!count)return;
 if(count!==1)throw new ProductMismatch();
 const name=(await select.innerText()).trim();
 if(!productName.safeParse(name).success)throw new ProductMismatch();
 return name;
}

export async function verifyProduct(page:Page,name:string|undefined,history=false){
 const current=await currentProduct(page);
 // Some deployments replace the entire form with the history table.
 if(history&&current===undefined)return;
 if(current!==name)throw new ProductMismatch();
}

// Some versions omit the current product from the popup. Read the visible
// value separately, and never accept a stale popup from another selector.
export async function readProducts(page:Page,signal:AbortSignal){
 const current=await currentProduct(page);
 if(current===undefined)return [];
 const select=page.locator(product),options=page.locator(option);
 if(await options.count())throw new ProductMismatch();
 if(!await select.isEnabled())return [current];
 signal.throwIfAborted();
 await select.click();
 let names:string[];
 try{
  await options.first().waitFor({timeout:5000});
  await pause(500,signal);
  names=(await options.allInnerTexts()).map(name=>name.trim());
 }finally{await page.keyboard.press('Escape');}
 await options.first().waitFor({state:'hidden',timeout:5000});
 await verifyProduct(page,current);
 if(!names.length||!productList.safeParse(names).success)throw new ProductMismatch();
 const available=[current,...names.filter(name=>name!==current)];
 if(!productList.safeParse(available).success)throw new ProductMismatch();
 return available;
}

export function sameProducts(before:string[],after:string[]){
 return before.length===after.length&&before.every(name=>after.includes(name));
}

export async function chooseProduct(page:Page,name:string|undefined,signal:AbortSignal){
 if(await currentProduct(page)===name)return;
 if(!name||!productName.safeParse(name).success||await page.locator(option).count())throw new ProductMismatch();
 const select=page.locator(product);
 if(await select.count()!==1||!await select.isEnabled())throw new ProductMismatch();
 signal.throwIfAborted();
 await select.click();
 // The URL parameter is case-sensitive. OSMU silently falls back to its
 // default product for invalid names, so only trust an exact UI readback.
 const wanted=page.locator(option).filter({hasText:new RegExp('^\\s*'+name.replace(/\./g,'\\.')+'\\s*$')});
 await wanted.first().waitFor({timeout:5000});
 if(await wanted.count()!==1||!await wanted.isEnabled())throw new ProductMismatch();
 signal.throwIfAborted();
 await wanted.click();
 await pause(3000,signal);
 if(await page.locator(option).count())throw new ProductMismatch();
 await verifyProduct(page,name);
}
