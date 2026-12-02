import { zipSync } from 'fflate';

import { ACTIVITY_PAGE_SIZE, GarminApiError, listGarminActivities, requestGarminToken } from './garmin-api.ts';
import { createSyncGarminHandler } from './sync-handler.ts';
import type { SessionMetrics } from '../../../src/app/domain/session.ts';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertEquals<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message}: expected ${String(expected)}, got ${String(actual)}`);
  }
}

function assertDeepEquals(actual: unknown, expected: unknown, message: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${message}: values differ`);
  }
}

function makeJwt(expiration: number): string {
  const payload = btoa(JSON.stringify({ exp: expiration }))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  return `header.${payload}.signature`;
}

let fixtureBytes: Uint8Array | null = null;
try {
  fixtureBytes = await Deno.readFile(new URL('../../../test/fixtures/calcio-2026-12-01.fit', import.meta.url));
} catch (error) {
  if (!(error instanceof Deno.errors.NotFound)) throw error;
}

Deno.test('richiede un token Garmin come testo e usa il percorso ufficiale', async () => {
  const now = new Date('2026-12-02T12:00:00Z');
  const token = makeJwt(Math.floor(now.getTime() / 1000) + 3600);
  let requests = 0;
  const fetcher: typeof fetch = (input, init) => {
    requests += 1;
    const url = new URL(input instanceof Request ? input.url : String(input));
    assertEquals(url.pathname, '/personalapitoken-service/personal-api/personal-api-key/token', 'percorso token');
    assertEquals(init?.method, 'POST', 'metodo token');
    assertEquals(new Headers(init?.headers).get('Authorization'), 'ApiKey fake-key-for-test-only', 'header token');
    return Promise.resolve(new Response(token));
  };

  assertEquals(await requestGarminToken('fake-key-for-test-only', fetcher, now), token, 'token restituito');
  assertEquals(requests, 1, 'numero richieste token');
});

Deno.test('pagine l’elenco attività e valida activityId e activityType.typeKey', async () => {
  const firstPage = Array.from({ length: ACTIVITY_PAGE_SIZE }, (_, index) => ({
    activityId: index + 1,
    activityType: { typeKey: index === 0 ? 'soccer' : 'running' },
  }));
  const secondPage = [{ activityId: 51, activityType: { typeKey: 'indoor_soccer' } }];
  const starts: string[] = [];
  const fetcher: typeof fetch = (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    starts.push(url.searchParams.get('start') ?? '');
    assertEquals(url.searchParams.get('limit'), String(ACTIVITY_PAGE_SIZE), 'limite pagina');
    assertEquals(url.searchParams.get('startDate'), '2026-11-18', 'data inizio');
    return Promise.resolve(
      new Response(JSON.stringify(starts.length === 1 ? firstPage : secondPage), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };

  const activities = await listGarminActivities('fake-bearer-token', '2026-11-18', fetcher);

  assertEquals(activities.length, 51, 'attività raccolte su due pagine');
  assertDeepEquals(starts, ['0', '50'], 'offset paginazione');
  assertEquals(activities[0].activityType.typeKey, 'soccer', 'tipo calcio');
});

Deno.test('non riprova dopo un limite Garmin e restituisce un errore chiaro', async () => {
  let requests = 0;
  const fetcher: typeof fetch = () => {
    requests += 1;
    return Promise.resolve(
      new Response('', {
        status: 429,
        headers: { 'Retry-After': '60' },
      }),
    );
  };

  let error: unknown;
  try {
    await requestGarminToken('fake-key-for-test-only', fetcher);
  } catch (caught) {
    error = caught;
  }

  assert(error instanceof GarminApiError, 'errore Garmin tipizzato');
  assertEquals(error.kind, 'rate_limit', 'categoria limite');
  assertEquals(error.retryAfter, '60', 'Retry-After conservato');
  assertEquals(requests, 1, 'nessun tentativo ripetuto');
});

Deno.test('rifiuta una risposta attività che non corrisponde allo schema atteso', async () => {
  const fetcher: typeof fetch = () =>
    Promise.resolve(
      new Response(JSON.stringify([{ id: 1, type: 'soccer' }]), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );

  let error: unknown;
  try {
    await listGarminActivities('fake-bearer-token', '2026-11-18', fetcher);
  } catch (caught) {
    error = caught;
  }

  assert(error instanceof GarminApiError, 'errore schema Garmin');
  assertEquals(error.kind, 'invalid_response', 'categoria schema');
  assert(error.message.includes('activityId'), 'messaggio indica i campi da verificare');
});

Deno.test({
  name: 'sincronizza con risposte Garmin simulate e analizza il FIT reale',
  ignore: fixtureBytes === null,
  fn: async () => {
    assert(fixtureBytes !== null, 'fixture disponibile');
    const now = new Date('2026-12-02T12:00:00Z');
    const garminToken = makeJwt(Math.floor(now.getTime() / 1000) + 3600);
    const archive = zipSync({ 'activity.fit': fixtureBytes });
    const requests: string[] = [];
    let savedActivityId: string | null = null;
    const savedMetrics: SessionMetrics[] = [];

    const handler = createSyncGarminHandler({
      getSecret: (name) =>
        name === 'GARMIN_OWNER_USER_ID'
          ? 'owner-user-id'
          : name === 'GARMIN_PERSONAL_API_KEY'
            ? 'fake-key-for-test-only'
            : undefined,
      getAuthenticatedUserId: (jwt) => Promise.resolve(jwt === 'valid-supabase-jwt' ? 'owner-user-id' : null),
      createStore: () =>
        Promise.resolve({
          hasActivity: () => Promise.resolve(false),
          saveActivity: (activityId, parsedFile) => {
            savedActivityId = activityId;
            savedMetrics.push(parsedFile.session.metrics);
            return Promise.resolve('saved' as const);
          },
        }),
      fetcher: (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
        if (url.pathname.endsWith('/personal-api-key/token')) {
          return Promise.resolve(new Response(garminToken));
        }
        if (url.pathname.endsWith('/search/activities')) {
          assertEquals(url.searchParams.get('startDate'), '2026-11-18', 'data iniziale ultimi 14 giorni');
          return Promise.resolve(
            new Response(
              JSON.stringify([
                {
                  activityId: 123456789,
                  activityType: { typeKey: 'soccer' },
                },
              ]),
              { headers: { 'Content-Type': 'application/json' } },
            ),
          );
        }
        if (url.pathname.endsWith('/activity/123456789')) {
          return Promise.resolve(
            new Response(archive, {
              headers: { 'Content-Type': 'application/zip' },
            }),
          );
        }
        throw new Error(`Richiesta inattesa: ${url.pathname}`);
      },
      now: () => now,
    });

    const response = await handler(
      new Request('http://localhost/sync-garmin', {
        method: 'POST',
        headers: { Authorization: 'Bearer valid-supabase-jwt' },
      }),
    );
    const result = await response.json();

    assertEquals(response.status, 200, 'stato HTTP');
    assertEquals(result.imported, 1, 'attività importate');
    assertEquals(result.skipped, 0, 'attività saltate');
    assertEquals(result.failed, 0, 'attività fallite');
    assertEquals(savedActivityId, '123456789', 'ID salvato');
    assertEquals(savedMetrics[0]?.duration_s, 5018, 'durata FIT estratta');
    assertDeepEquals(
      requests,
      [
        'POST /personalapitoken-service/personal-api/personal-api-key/token',
        'GET /activitylist-service/activities/search/activities',
        'GET /download-service/files/activity/123456789',
      ],
      'chiamate Garmin effettuate',
    );
  },
});

Deno.test('rifiuta utenti diversi dal proprietario prima di chiamare Garmin', async () => {
  let requests = 0;
  const handler = createSyncGarminHandler({
    getSecret: (name) => (name === 'GARMIN_OWNER_USER_ID' ? 'owner-user-id' : 'fake-key-for-test-only'),
    getAuthenticatedUserId: () => Promise.resolve('different-user-id'),
    createStore: () => Promise.reject(new Error('Lo store non deve essere creato.')),
    fetcher: () => {
      requests += 1;
      return Promise.resolve(new Response());
    },
  });

  const response = await handler(
    new Request('http://localhost/sync-garmin', {
      method: 'POST',
      headers: { Authorization: 'Bearer valid-supabase-jwt' },
    }),
  );
  const result = await response.json();

  assertEquals(response.status, 403, 'stato utente non autorizzato');
  assertEquals(requests, 0, 'nessuna richiesta Garmin');
  assertEquals(result.error, 'Utente non autorizzato a sincronizzare i dati Garmin.', 'messaggio di autorizzazione');
});
