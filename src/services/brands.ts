import { z } from 'zod';
import { LANGS } from '../agent/language.js';
import { db } from '../db.js';

/** What a brand may decide for its own customers. */
export const brandSchema = z.object({
  tone: z.enum(['friendly', 'formal']),
  allowedActions: z.object({ reattempt: z.boolean(), address: z.boolean(), prepaid: z.boolean(), rto: z.boolean() }),
  languages: z.array(z.enum(LANGS)).min(1),
});
export type BrandConfig = z.infer<typeof brandSchema>;

export const DEFAULT_BRAND: BrandConfig = {
  tone: 'friendly',
  allowedActions: { reattempt: true, address: true, prepaid: true, rto: true },
  languages: [...LANGS],
};

export function getBrand(brand: string): BrandConfig {
  const row = db.prepare('SELECT config_json FROM brands WHERE brand = ?').get(brand) as { config_json: string } | undefined;
  return row ? brandSchema.parse(JSON.parse(row.config_json)) : DEFAULT_BRAND;
}

export function saveBrand(brand: string, value: BrandConfig): void {
  db.prepare(
    `INSERT INTO brands VALUES (@brand, @json, @at)
     ON CONFLICT(brand) DO UPDATE SET config_json = @json, updated_at = @at`,
  ).run({ brand, json: JSON.stringify(value), at: new Date().toISOString() });
}

export function listBrands(): { brand: string; config: BrandConfig }[] {
  const names = db.prepare('SELECT DISTINCT brand FROM shipments UNION SELECT brand FROM brands ORDER BY 1').all() as { brand: string }[];
  return names.map(({ brand }) => ({ brand, config: getBrand(brand) }));
}
