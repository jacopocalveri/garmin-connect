import { EVALUATION_RULES } from './evaluation-rules';
import type { SessionGoal, SessionMetrics } from './session';

type CriterionBreakdown = {
  value: number | null;
  points: number | null;
  weight: number;
};

export interface EvaluationBreakdown {
  te_aerobic: CriterionBreakdown;
  zones2_and_3_percent: CriterionBreakdown;
  below_zone2_percent: CriterionBreakdown;
  missing_fields: string[];
}

export interface SessionEvaluation {
  score: number | null;
  breakdown: EvaluationBreakdown;
  warnings: string[];
  comment: string;
  rules_version: string;
  session_rpe_load: number | null;
}

export interface EvaluateSessionInput {
  goal: SessionGoal | null;
  rpe: number | null;
  metrics: SessionMetrics;
}

const clamp = (value: number): number => Math.min(10, Math.max(0, value));

const isValidRpe = (rpe: number): boolean =>
  Number.isInteger(rpe) && rpe >= 1 && rpe <= 10;

const percentOfDuration = (
  numerator: number | null,
  duration: number | null,
): number | null =>
  numerator !== null && duration !== null && duration > 0
    ? (numerator / duration) * 100
    : null;

export function evaluateSession({
  goal,
  rpe,
  metrics,
}: EvaluateSessionInput): SessionEvaluation {
  if (rpe !== null && !isValidRpe(rpe)) {
    throw new RangeError('RPE deve essere un numero intero da 1 a 10.');
  }

  const { aerobic } = EVALUATION_RULES;
  const duration = metrics.duration_s;
  const zones2And3Seconds =
    metrics.zone2_s !== null && metrics.zone3_s !== null
      ? metrics.zone2_s + metrics.zone3_s
      : null;
  const belowZone2Seconds =
    metrics.below_zone1_s !== null && metrics.zone1_s !== null
      ? metrics.below_zone1_s + metrics.zone1_s
      : null;
  const zones2And3Percent = percentOfDuration(zones2And3Seconds, duration);
  const belowZone2Percent = percentOfDuration(belowZone2Seconds, duration);
  const trainingEffectPoints =
    metrics.te_aerobic === null
      ? null
      : clamp(
          10 -
            (aerobic.trainingEffect.reference - metrics.te_aerobic) *
              aerobic.trainingEffect.multiplier,
        );
  const zones2And3Points =
    zones2And3Percent === null
      ? null
      : clamp(
          10 -
            (aerobic.zones2And3.referencePercent - zones2And3Percent) *
              aerobic.zones2And3.multiplier,
        );
  const belowZone2Points =
    belowZone2Percent === null
      ? null
      : clamp(
          10 -
            (belowZone2Percent - aerobic.belowZone2.referencePercent) *
              aerobic.belowZone2.multiplier,
        );

  const missingFields = [
    ...(metrics.te_aerobic === null ? ['te_aerobic'] : []),
    ...(duration === null || duration <= 0 ? ['duration_s'] : []),
    ...(metrics.zone2_s === null ? ['zone2_s'] : []),
    ...(metrics.zone3_s === null ? ['zone3_s'] : []),
    ...(metrics.below_zone1_s === null ? ['below_zone1_s'] : []),
    ...(metrics.zone1_s === null ? ['zone1_s'] : []),
  ];
  const scoreAvailable = missingFields.length === 0;
  const score =
    goal === 'aerobico' && scoreAvailable
      ? Math.max(
          1,
          Math.round(
            trainingEffectPoints! * aerobic.weights.trainingEffect +
              zones2And3Points! * aerobic.weights.zones2And3 +
              belowZone2Points! * aerobic.weights.belowZone2,
          ),
        )
      : null;

  const warnings =
    metrics.te_aerobic !== null &&
    metrics.te_aerobic >= aerobic.trainingEffect.excessiveLoadThreshold
      ? ['carico eccessivo']
      : [];
  const sessionRpeLoad =
    rpe !== null && duration !== null && duration > 0
      ? Math.round((rpe * duration) / 60)
      : null;
  const breakdown: EvaluationBreakdown = {
    te_aerobic: {
      value: metrics.te_aerobic,
      points: trainingEffectPoints,
      weight: aerobic.weights.trainingEffect,
    },
    zones2_and_3_percent: {
      value: zones2And3Percent,
      points: zones2And3Points,
      weight: aerobic.weights.zones2And3,
    },
    below_zone2_percent: {
      value: belowZone2Percent,
      points: belowZone2Points,
      weight: aerobic.weights.belowZone2,
    },
    missing_fields: goal === 'aerobico' ? missingFields : [],
  };

  let comment: string;
  if (goal === null) {
    comment = 'Seleziona un obiettivo per calcolare il voto.';
  } else if (goal !== 'aerobico') {
    comment = `Regole di voto non ancora definite per l’obiettivo ${goal}.`;
  } else if (!scoreAvailable) {
    comment = `Voto non calcolabile: mancano ${missingFields.join(', ')}.`;
  } else {
    comment =
      `Voto ${score}/10: effetto aerobico ${trainingEffectPoints!.toFixed(1)} punti, ` +
      `tempo in zona 2-3 ${zones2And3Percent!.toFixed(1)}% ` +
      `(${zones2And3Points!.toFixed(1)} punti), ` +
      `tempo sotto la zona 2 ${belowZone2Percent!.toFixed(1)}% ` +
      `(${belowZone2Points!.toFixed(1)} punti).`;
  }

  return {
    score,
    breakdown,
    warnings,
    comment,
    rules_version: EVALUATION_RULES.version,
    session_rpe_load: sessionRpeLoad,
  };
}
