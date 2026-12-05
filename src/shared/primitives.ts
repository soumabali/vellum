import { z } from "zod";

export const str = (max: number) => z.string().max(max);

export const BulletSchema = z.object({
  text: str(240),
  detail: str(400).optional(),
  icon: str(80).optional(), // asset id, e.g. "rocket", "ph:rocket", "lu:rocket", "ua:activity"
  label: str(40).optional(),
});
export const ColumnSchema = z.object({
  title: str(120),
  body: str(500).optional(),
  icon: str(80).optional(),
  bullets: z.array(str(200)).max(6).optional(),
});
export const StatSchema = z.object({
  value: str(24),
  label: str(120),
  detail: str(240).optional(),
  icon: str(80).optional(),
  trend: z.enum(["up", "down", "flat"]).optional(),
});
export const ChartSchema = z.object({
  type: z.enum(["bar", "hbar", "line", "area", "donut"]),
  labels: z.array(str(40)).min(1).max(24),
  series: z.array(z.object({ name: str(60), values: z.array(z.number()).max(24) })).min(1).max(5),
  unit: str(12).optional(),
  caption: str(200).optional(),
  highlight: z.number().int().min(0).optional(),
});
export const SideSchema = z.object({ title: str(80), points: z.array(str(200)).max(6), tone: z.enum(["positive", "negative", "neutral"]).optional() });

