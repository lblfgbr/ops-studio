import {z} from 'zod';

export const versionScope=z.enum(['current','all']);
export type VersionScope=z.infer<typeof versionScope>;
