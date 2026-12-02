export const SESSION_GOALS = [
  'aerobico',
  'anaerobico',
  'scarico',
  'tecnico',
  'partita',
] as const;

export type SessionGoal = (typeof SESSION_GOALS)[number];

export interface SessionMetrics {
  started_at: string | null;
  duration_s: number | null;
  hr_avg: number | null;
  hr_max: number | null;
  te_aerobic: number | null;
  te_anaerobic: number | null;
  load: number | null;
  calories_total: number | null;
  calories_resting: number | null;
  calories_active: number | null;
  sweat_ml: number | null;
  below_zone1_s: number | null;
  zone1_s: number | null;
  zone2_s: number | null;
  zone3_s: number | null;
  zone4_s: number | null;
  zone5_s: number | null;
  distance_km: number | null;
  speed_max_kmh: number | null;
}

export interface FitSessionData {
  started_at: string | null;
  metrics: SessionMetrics;
}
