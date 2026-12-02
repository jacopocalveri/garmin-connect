import { unzipSync } from 'fflate';

import { readFitSession } from '../../../src/app/domain/fit-reader.ts';
import type { FitSessionData } from '../../../src/app/domain/session.ts';

export const GARMIN_BASE_URL = 'https://personal.connectapi.garmin.com';
export const ACTIVITY_PAGE_SIZE = 50;

export type GarminApiErrorKind =
  'authentication' | 'rate_limit' | 'request' | 'invalid_response' | 'invalid_file' | 'network';

export class GarminApiError extends Error {
  constructor(
    readonly kind: GarminApiErrorKind,
    message: string,
    readonly statusCode?: number,
    readonly retryAfter?: string,
  ) {
    super(message);
    this.name = 'GarminApiError';
  }
}

export interface GarminActivity {
  activityId: string;
  activityType: {
    typeKey: string;
  };
}

export interface ParsedActivityFile {
  fitBytes: Uint8Array;
  session: FitSessionData;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseActivityId(value: unknown): string | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
    return value;
  }
  return null;
}

function parseActivities(payload: unknown): GarminActivity[] {
  if (!Array.isArray(payload)) {
    throw new GarminApiError(
      'invalid_response',
      'Risposta Garmin inattesa: verificare il formato e i campi activityId e activityType.typeKey.',
    );
  }

  return payload.map((item) => {
    if (!isRecord(item) || !isRecord(item['activityType'])) {
      throw new GarminApiError(
        'invalid_response',
        'Risposta Garmin inattesa: verificare il formato e i campi activityId e activityType.typeKey.',
      );
    }

    const activityId = parseActivityId(item['activityId']);
    const typeKey = item['activityType']['typeKey'];
    if (activityId === null || typeof typeKey !== 'string') {
      throw new GarminApiError(
        'invalid_response',
        'Risposta Garmin inattesa: verificare il formato e i campi activityId e activityType.typeKey.',
      );
    }

    return { activityId, activityType: { typeKey } };
  });
}

async function request(fetcher: typeof fetch, url: string, init: RequestInit, operation: string): Promise<Response> {
  try {
    return await fetcher(url, init);
  } catch {
    throw new GarminApiError('network', `Connessione a Garmin non riuscita durante ${operation}.`);
  }
}

function throwForGarminResponse(response: Response, operation: string): never {
  if (response.status === 401 || response.status === 403) {
    throw new GarminApiError(
      'authentication',
      'La chiave Garmin o il token non sono validi o sono scaduti.',
      response.status,
    );
  }
  if (response.status === 429) {
    throw new GarminApiError(
      'rate_limit',
      'Garmin ha limitato le richieste. Riprova più tardi.',
      response.status,
      response.headers.get('Retry-After') ?? undefined,
    );
  }
  throw new GarminApiError(
    'request',
    `La richiesta Garmin ${operation} è fallita (HTTP ${response.status}).`,
    response.status,
  );
}

export function getTokenExpiration(token: string): number | null {
  const payload = token.split('.')[1];
  if (!payload) return null;

  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=');
    const claims: unknown = JSON.parse(atob(padded));
    if (!isRecord(claims) || typeof claims['exp'] !== 'number') return null;
    return Number.isFinite(claims['exp']) ? claims['exp'] : null;
  } catch {
    return null;
  }
}

export async function requestGarminToken(
  apiKey: string,
  fetcher: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<string> {
  const response = await request(
    fetcher,
    `${GARMIN_BASE_URL}/personalapitoken-service/personal-api/personal-api-key/token`,
    {
      method: 'POST',
      headers: {
        Accept: '*/*',
        Authorization: `ApiKey ${apiKey}`,
      },
    },
    'autenticazione',
  );

  if (!response.ok) throwForGarminResponse(response, 'del token');

  const token = (await response.text()).trim();
  const expiresAt = getTokenExpiration(token);
  if (expiresAt === null || expiresAt <= Math.floor(now.getTime() / 1000)) {
    throw new GarminApiError(
      'authentication',
      'Garmin non ha restituito un token valido. Verifica la chiave personale.',
    );
  }

  return token;
}

export async function listGarminActivities(
  token: string,
  startDate: string,
  fetcher: typeof fetch = fetch,
): Promise<GarminActivity[]> {
  const activities: GarminActivity[] = [];
  const seenIds = new Set<string>();

  for (let start = 0; ; start += ACTIVITY_PAGE_SIZE) {
    const url = new URL('/activitylist-service/activities/search/activities', GARMIN_BASE_URL);
    url.searchParams.set('start', String(start));
    url.searchParams.set('limit', String(ACTIVITY_PAGE_SIZE));
    url.searchParams.set('startDate', startDate);

    const response = await request(
      fetcher,
      url.toString(),
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${token}`,
        },
      },
      'dell’elenco attività',
    );
    if (!response.ok) throwForGarminResponse(response, 'dell’elenco attività');

    const body = await response.text();
    if (body.trim() === '') break;

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new GarminApiError('invalid_response', 'Garmin ha restituito una risposta JSON non valida.');
    }

    const page = parseActivities(payload);
    if (page.length === 0) break;

    const newActivities = page.filter((activity) => !seenIds.has(activity.activityId));
    if (page.length === ACTIVITY_PAGE_SIZE && newActivities.length === 0) {
      throw new GarminApiError('invalid_response', 'La paginazione Garmin non avanza; sincronizzazione interrotta.');
    }

    for (const activity of newActivities) {
      seenIds.add(activity.activityId);
      activities.push(activity);
    }
    if (page.length < ACTIVITY_PAGE_SIZE) break;
  }

  return activities;
}

export async function downloadActivityFit(
  token: string,
  activityId: string,
  fetcher: typeof fetch = fetch,
): Promise<ParsedActivityFile> {
  const response = await request(
    fetcher,
    `${GARMIN_BASE_URL}/download-service/files/activity/${activityId}`,
    {
      method: 'GET',
      headers: {
        Accept: 'application/zip, application/x-zip-compressed, application/octet-stream',
        Authorization: `Bearer ${token}`,
      },
    },
    'del download dell’attività',
  );
  if (!response.ok) throwForGarminResponse(response, 'del download dell’attività');

  let archive: Record<string, Uint8Array>;
  try {
    archive = unzipSync(new Uint8Array(await response.arrayBuffer()));
  } catch {
    throw new GarminApiError('invalid_file', 'Il download Garmin non contiene un archivio ZIP valido.');
  }

  const fitFiles = Object.entries(archive).filter(([name]) => name.toLowerCase().endsWith('.fit'));
  if (fitFiles.length !== 1) {
    throw new GarminApiError(
      'invalid_file',
      `L’archivio Garmin deve contenere un solo file FIT; trovati: ${fitFiles.length}.`,
    );
  }

  const fitBytes = fitFiles[0][1];
  let session: FitSessionData;
  try {
    session = readFitSession(fitBytes);
  } catch {
    throw new GarminApiError('invalid_file', 'Il file FIT scaricato da Garmin non è leggibile.');
  }
  if (session.started_at === null) {
    throw new GarminApiError('invalid_file', 'Il file FIT non contiene la data di inizio della sessione.');
  }

  return { fitBytes, session };
}
