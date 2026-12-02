import { Decoder, Stream } from '@garmin/fitsdk';
import type { SessionMesg, TimeInZoneMesg } from '@garmin/fitsdk';

import type { FitSessionData, SessionMetrics } from './session.ts';

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function roundedNumber(value: unknown, decimals = 0): number | null {
  const parsed = finiteNumber(value);
  if (parsed === null) return null;

  const factor = 10 ** decimals;
  return Math.round(parsed * factor) / factor;
}

function zoneSeconds(zones: TimeInZoneMesg['timeInHrZone'], index: number): number | null {
  return roundedNumber(zones?.[index]);
}

function caloriesResting(session: SessionMesg): number | null {
  return finiteNumber(Reflect.get(session, 'metabolicCalories'));
}

function sweatMilliliters(session: SessionMesg): number | null {
  return finiteNumber(Reflect.get(session, '178'));
}

export function mapFitSession(session: SessionMesg, sessionZoneTimes?: TimeInZoneMesg['timeInHrZone']): FitSessionData {
  const startedAt =
    session.startTime instanceof Date && Number.isFinite(session.startTime.getTime())
      ? session.startTime.toISOString()
      : null;
  const caloriesTotal = roundedNumber(session.totalCalories);
  const caloriesRest = caloriesResting(session);
  const distanceMeters = finiteNumber(session.totalDistance);
  const maximumSpeedMetersPerSecond = finiteNumber(session.enhancedMaxSpeed);
  const heartRateZones = session.timeInHrZone ?? sessionZoneTimes;
  const metrics: SessionMetrics = {
    started_at: startedAt,
    duration_s: roundedNumber(session.totalTimerTime),
    hr_avg: roundedNumber(session.avgHeartRate),
    hr_max: roundedNumber(session.maxHeartRate),
    te_aerobic: finiteNumber(session.totalTrainingEffect),
    te_anaerobic: finiteNumber(session.totalAnaerobicTrainingEffect),
    load: roundedNumber(session.trainingLoadPeak),
    calories_total: caloriesTotal,
    calories_resting: caloriesRest,
    calories_active: caloriesTotal !== null && caloriesRest !== null ? caloriesTotal - caloriesRest : null,
    sweat_ml: sweatMilliliters(session),
    below_zone1_s: zoneSeconds(heartRateZones, 0),
    zone1_s: zoneSeconds(heartRateZones, 1),
    zone2_s: zoneSeconds(heartRateZones, 2),
    zone3_s: zoneSeconds(heartRateZones, 3),
    zone4_s: zoneSeconds(heartRateZones, 4),
    zone5_s: zoneSeconds(heartRateZones, 5),
    distance_km: distanceMeters === null ? null : roundedNumber(distanceMeters / 1000, 2),
    speed_max_kmh: maximumSpeedMetersPerSecond === null ? null : roundedNumber(maximumSpeedMetersPerSecond * 3.6, 1),
  };

  return { started_at: startedAt, metrics };
}

export function readFitSession(data: ArrayBuffer | Uint8Array): FitSessionData {
  const stream = data instanceof Uint8Array ? Stream.fromByteArray(data) : Stream.fromArrayBuffer(data);
  const decoder = new Decoder(stream);

  if (!decoder.isFIT()) {
    throw new Error('Il file selezionato non è un file FIT.');
  }
  if (!decoder.checkIntegrity()) {
    throw new Error('Il file FIT è incompleto o non supera il controllo CRC.');
  }

  const { messages, errors } = decoder.read({
    convertDateTimesToDates: true,
    includeUnknownData: true,
    legacyArrayMode: false,
  });
  if (errors.length > 0) {
    throw new Error(`Errore durante la lettura FIT: ${errors.map(({ message }) => message).join('; ')}`);
  }

  const sessions = messages.sessionMesgs ?? [];
  if (sessions.length !== 1) {
    throw new Error(`Il file FIT deve contenere una sola sessione; trovate: ${sessions.length}.`);
  }

  const session = sessions[0];
  const sessionZoneRecord = (messages.timeInZoneMesgs ?? []).find(
    (record) => record.referenceMesg === 'session' && record.referenceIndex === session.messageIndex,
  );

  return mapFitSession(session, sessionZoneRecord?.timeInHrZone);
}
