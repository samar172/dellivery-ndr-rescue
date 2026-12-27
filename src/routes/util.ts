import type { NextFunction, Request, Response } from 'express';

/** Express 4 does not catch rejected promises by itself. */
export const wrap = (h: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction): void => {
  h(req, res).catch(next);
};

/** Small in-memory limit per IP, for public endpoints that cost us TMS calls or LLM money. */
export function perIp(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    const ip = req.ip ?? 'unknown';
    const recent = (hits.get(ip) ?? []).filter((t) => t > now - windowMs);
    if (recent.length >= max) return void res.status(429).json({ error: 'Too many requests. Please wait a minute.' });
    recent.push(now);
    hits.set(ip, recent);
    if (hits.size > 5000) for (const [k, v] of hits) if (v[v.length - 1]! < now - windowMs) hits.delete(k);
    next();
  };
}
