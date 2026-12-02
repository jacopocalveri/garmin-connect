export const EVALUATION_RULES = {
  version: 'aerobic-v1',
  aerobic: {
    weights: {
      trainingEffect: 0.5,
      zones2And3: 0.3,
      belowZone2: 0.2,
    },
    trainingEffect: {
      reference: 3,
      multiplier: 10,
      excessiveLoadThreshold: 5,
    },
    zones2And3: {
      referencePercent: 60,
      multiplier: 0.8,
    },
    belowZone2: {
      referencePercent: 20,
      multiplier: 0.32,
    },
  },
} as const;
