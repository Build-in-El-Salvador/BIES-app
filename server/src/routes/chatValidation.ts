import type { Request, Response } from 'express';
import { z } from 'zod';

export const hex = z.string().regex(/^[a-f0-9]{64}$/);
export const wrapSchema = z.object({ kind: z.number().int(), pubkey: hex, id: hex, sig: z.string().regex(/^[a-f0-9]{128}$/),
    tags: z.array(z.array(z.string().max(256)).max(6)).max(8), content: z.string().max(42000), created_at:z.number().int() });
export const base = { nonce:z.string().uuid(), ms:z.number().int().positive().max(Number.MAX_SAFE_INTEGER) };
export function route(fn:(req:Request,res:Response)=>Promise<void>) {
    return (req:Request,res:Response,next:import('express').NextFunction) => fn(req,res).catch(next);
}
