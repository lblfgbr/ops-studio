import {z} from 'zod';

export const maxProducts=64;
// Names also become directories when a customer extracts the bundle on Windows.
export const productName=z.string().regex(/^[a-zA-Z0-9\u3400-\u9fff_-][a-zA-Z0-9\u3400-\u9fff._-]{0,63}$/)
  .refine(name=>!name.endsWith('.')&&!/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|diagnostic\.txt)(?:\.|$)/i.test(name));
export const productList=z.array(productName).max(maxProducts)
  .refine(names=>new Set(names.map(name=>name.toLowerCase())).size===names.length);
