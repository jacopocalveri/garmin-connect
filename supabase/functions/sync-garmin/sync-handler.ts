import { GarminApiError, downloadActivityFit, listGarminActivities, requestGarminToken } from './garmin-api.ts';
import type { ParsedActivityFile } from './garmin-api.ts';

export class SyncStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncStoreError';
  }
}

export interface SyncStore {
  hasActivity(activityId: string): Promise<boolean>;
  saveActivity(activityId: string, parsedFile: ParsedActivityFile): Promise<'saved' | 'duplicate'>;
}

export interface SyncDependencies {
  getSecret(name: string): string | undefined;
  getAuthenticatedUserId(jwt: string): Promise<string | null>;
  createStore(ownerId: string): Promise<SyncStore>;
  fetcher?: typeof fetch;
  now?: () => Date;
}

interface ActivityFailure {
  activityId: string;
  reason: string;
}

interface SyncSummary {
  imported: number;
  skipped: number;
  failed: number;
  failures: ActivityFailure[];
  message: string;
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

function defaultStartDate(now: Date): string {
  const start = new Date(now.getTime());
  start.setUTCDate(start.getUTCDate() - 14);
  return start.toISOString().slice(0, 10);
}

function getBearerToken(request: Request): string | null {
  const authorization = request.headers.get('Authorization');
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  return match?.[1] ?? null;
}

function isRateLimitedOrUnauthorized(error: unknown): boolean {
  return error instanceof GarminApiError && (error.kind === 'rate_limit' || error.kind === 'authentication');
}

function failureReason(error: unknown): string {
  if (error instanceof GarminApiError || error instanceof SyncStoreError) {
    return error.message;
  }
  return 'Errore durante l’importazione dell’attività.';
}

export function createSyncGarminHandler(dependencies: SyncDependencies) {
  const fetcher = dependencies.fetcher ?? fetch;
  const now = dependencies.now ?? (() => new Date());

  return async (request: Request): Promise<Response> => {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }
    if (request.method !== 'POST') {
      return jsonResponse({ error: 'Metodo non supportato.' }, 405);
    }

    const jwt = getBearerToken(request);
    if (jwt === null) {
      return jsonResponse({ error: 'È richiesto un JWT Supabase valido.' }, 401);
    }

    let userId: string | null;
    try {
      userId = await dependencies.getAuthenticatedUserId(jwt);
    } catch {
      return jsonResponse({ error: 'Non è stato possibile verificare la sessione Supabase.' }, 401);
    }
    if (userId === null) {
      return jsonResponse({ error: 'JWT Supabase non valido o scaduto.' }, 401);
    }

    const ownerId = dependencies.getSecret('GARMIN_OWNER_USER_ID');
    if (!ownerId) {
      return jsonResponse({ error: 'Configurazione Garmin incompleta: manca il proprietario autorizzato.' }, 500);
    }
    if (userId !== ownerId) {
      return jsonResponse({ error: 'Utente non autorizzato a sincronizzare i dati Garmin.' }, 403);
    }

    const apiKey = dependencies.getSecret('GARMIN_PERSONAL_API_KEY');
    if (!apiKey) {
      return jsonResponse({ error: 'Chiave Garmin non configurata nei secret del progetto.' }, 500);
    }

    try {
      const token = await requestGarminToken(apiKey, fetcher, now());
      const activities = await listGarminActivities(token, defaultStartDate(now()), fetcher);
      const soccerActivities = activities.filter((activity) =>
        activity.activityType.typeKey.toLowerCase().includes('soccer'),
      );
      const summary: SyncSummary = {
        imported: 0,
        skipped: activities.length - soccerActivities.length,
        failed: 0,
        failures: [],
        message: '',
      };

      const store = await dependencies.createStore(ownerId);
      let stoppedEarly = false;
      for (const activity of soccerActivities) {
        try {
          if (await store.hasActivity(activity.activityId)) {
            summary.skipped += 1;
            continue;
          }

          const parsedFile = await downloadActivityFit(token, activity.activityId, fetcher);
          const result = await store.saveActivity(activity.activityId, parsedFile);
          if (result === 'saved') {
            summary.imported += 1;
          } else {
            summary.skipped += 1;
          }
        } catch (error) {
          summary.failed += 1;
          summary.failures.push({
            activityId: activity.activityId,
            reason: failureReason(error),
          });
          if (isRateLimitedOrUnauthorized(error) || error instanceof SyncStoreError) {
            stoppedEarly = true;
            break;
          }
        }
      }

      if (stoppedEarly) {
        summary.message =
          'Sincronizzazione interrotta per un errore Garmin o del database. Controlla i dettagli e riprova più tardi.';
      } else if (summary.imported === 0 && summary.failed === 0) {
        summary.message =
          'Nessuna nuova attività di calcio. Assicurati che l’allenamento sia già arrivato da Cirqa a Garmin Connect tramite il telefono.';
      } else {
        summary.message = 'Sincronizzazione completata.';
      }

      return jsonResponse(summary);
    } catch (error) {
      if (error instanceof GarminApiError) {
        const status = error.kind === 'rate_limit' ? 429 : 502;
        return jsonResponse({ error: error.message }, status);
      }
      if (error instanceof SyncStoreError) {
        return jsonResponse({ error: error.message }, 500);
      }
      console.error('sync-garmin internal error', error instanceof Error ? error.name : 'UnknownError');
      return jsonResponse({ error: 'Errore interno durante la sincronizzazione Garmin.' }, 500);
    }
  };
}
