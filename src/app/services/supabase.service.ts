import { Injectable } from '@angular/core';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { unzipSync } from 'fflate';

import { environment } from '../../environments/environment';
import type { SessionEvaluation } from '../domain/evaluate-session';
import { readFitHeartRateSamples, readFitSession } from '../domain/fit-reader';
import type { HeartRateSample } from '../domain/fit-reader';
import type { FitSessionData, SessionGoal, SessionMetrics } from '../domain/session';

type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

function toJson(value: unknown): Json {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, toJson(entry)])) as {
      [key: string]: Json;
    };
  }
  throw new Error('Il contenuto della valutazione non è serializzabile.');
}

export type SessionRow = {
  id: string;
  user_id: string;
  garmin_activity_id: number | null;
  started_at: string;
  source: 'sync' | 'upload';
  goal: SessionGoal | null;
  rpe: number | null;
  notes: string | null;
  status: 'to_complete' | 'completed';
  fit_path: string | null;
  created_at: string;
};

type MetricRow = Omit<SessionMetrics, 'started_at'> & {
  session_id: string;
};

export type EvaluationRow = {
  id: string;
  session_id: string;
  score: number | null;
  breakdown: Json;
  warnings: Json;
  comment: string | null;
  rules_version: string | null;
  session_rpe_load: number | null;
  created_at: string;
};

type Table<Row, Insert, Update> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

interface Database {
  public: {
    Tables: {
      sessions: Table<
        SessionRow,
        Omit<SessionRow, 'created_at'> & { created_at?: string },
        Partial<Omit<SessionRow, 'id' | 'user_id' | 'created_at'>>
      >;
      metrics: Table<MetricRow, MetricRow, Partial<Omit<MetricRow, 'session_id'>>>;
      evaluations: Table<
        EvaluationRow,
        Omit<EvaluationRow, 'id' | 'created_at'> & { id?: string; created_at?: string },
        Partial<Omit<EvaluationRow, 'id' | 'session_id' | 'created_at'>>
      >;
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}

export type SessionView = SessionRow & {
  metrics: SessionMetrics;
  evaluation: EvaluationRow | null;
};

export type SyncSummary = {
  imported: number;
  skipped: number;
  failed: number;
  failures: { activityId: string; reason: string }[];
  message: string;
};

@Injectable({ providedIn: 'root' })
export class SupabaseService {
  readonly client: SupabaseClient<Database> | null =
    environment.supabaseUrl && environment.supabaseKey
      ? createClient<Database>(environment.supabaseUrl, environment.supabaseKey, {
          auth: {
            autoRefreshToken: true,
            persistSession: true,
            detectSessionInUrl: true,
          },
        })
      : null;

  async loadSessions(userId: string): Promise<SessionView[]> {
    const client = this.requireClient();
    const { data: sessions, error: sessionsError } = await client
      .from('sessions')
      .select('*')
      .eq('user_id', userId)
      .order('started_at', { ascending: false });

    if (sessionsError) throw new Error(`Impossibile caricare le sedute: ${sessionsError.message}`);
    if (sessions.length === 0) return [];

    const sessionIds = sessions.map(({ id }) => id);
    const [metricsResult, evaluationsResult] = await Promise.all([
      client.from('metrics').select('*').in('session_id', sessionIds),
      client.from('evaluations').select('*').in('session_id', sessionIds).order('created_at', { ascending: false }),
    ]);

    if (metricsResult.error) {
      throw new Error(`Impossibile caricare le metriche: ${metricsResult.error.message}`);
    }
    if (evaluationsResult.error) {
      throw new Error(`Impossibile caricare le valutazioni: ${evaluationsResult.error.message}`);
    }

    const metricsBySession = new Map(metricsResult.data.map((metric) => [metric.session_id, metric]));
    const latestEvaluationBySession = new Map<string, EvaluationRow>();
    for (const evaluation of evaluationsResult.data) {
      if (!latestEvaluationBySession.has(evaluation.session_id)) {
        latestEvaluationBySession.set(evaluation.session_id, evaluation);
      }
    }

    return sessions.map((session) => {
      const metric = metricsBySession.get(session.id);
      const metrics: SessionMetrics = {
        started_at: session.started_at,
        duration_s: metric?.duration_s ?? null,
        hr_avg: metric?.hr_avg ?? null,
        hr_max: metric?.hr_max ?? null,
        te_aerobic: metric?.te_aerobic ?? null,
        te_anaerobic: metric?.te_anaerobic ?? null,
        load: metric?.load ?? null,
        calories_total: metric?.calories_total ?? null,
        calories_resting: metric?.calories_resting ?? null,
        calories_active: metric?.calories_active ?? null,
        sweat_ml: metric?.sweat_ml ?? null,
        below_zone1_s: metric?.below_zone1_s ?? null,
        zone1_s: metric?.zone1_s ?? null,
        zone2_s: metric?.zone2_s ?? null,
        zone3_s: metric?.zone3_s ?? null,
        zone4_s: metric?.zone4_s ?? null,
        zone5_s: metric?.zone5_s ?? null,
        distance_km: metric?.distance_km ?? null,
        speed_max_kmh: metric?.speed_max_kmh ?? null,
      };

      return {
        ...session,
        metrics,
        evaluation: latestEvaluationBySession.get(session.id) ?? null,
      };
    });
  }

  async loadHeartRateSamples(fitPath: string): Promise<HeartRateSample[]> {
    const { data, error } = await this.requireClient().storage.from('fit-files').download(fitPath);
    if (error) throw new Error(`Impossibile leggere il file FIT della seduta: ${error.message}`);
    return readFitHeartRateSamples(await data.arrayBuffer());
  }

  async syncGarmin(): Promise<SyncSummary> {
    const { data, error } = await this.requireClient().functions.invoke<SyncSummary>('sync-garmin');
    if (error) throw new Error(`Sincronizzazione non riuscita: ${error.message}`);
    if (!data) throw new Error('La funzione Garmin non ha restituito un risultato.');
    return data;
  }

  async saveEvaluation(
    sessionId: string,
    goal: SessionGoal,
    rpe: number,
    notes: string,
    evaluation: SessionEvaluation,
  ): Promise<void> {
    const client = this.requireClient();
    const { data: inserted, error: evaluationError } = await client
      .from('evaluations')
      .insert({
        session_id: sessionId,
        score: evaluation.score,
        breakdown: toJson(evaluation.breakdown),
        warnings: evaluation.warnings,
        comment: evaluation.comment,
        rules_version: evaluation.rules_version,
        session_rpe_load: evaluation.session_rpe_load,
      })
      .select('id')
      .single();

    if (evaluationError) {
      throw new Error(`Impossibile salvare la valutazione: ${evaluationError.message}`);
    }

    const { error: sessionError } = await client
      .from('sessions')
      .update({
        goal,
        rpe,
        notes: notes.trim() || null,
        status: 'completed',
      })
      .eq('id', sessionId);

    if (sessionError) {
      const { error: rollbackError } = await client.from('evaluations').delete().eq('id', inserted.id);
      if (rollbackError) {
        throw new Error(
          `Aggiornamento seduta fallito e rollback valutazione incompleto: ${sessionError.message}; ${rollbackError.message}`,
        );
      }
      throw new Error(`Impossibile completare la seduta: ${sessionError.message}`);
    }
  }

  async uploadFitFile(userId: string, file: File): Promise<void> {
    const client = this.requireClient();
    const parsed = await parseFitUpload(file);
    const sessionId = crypto.randomUUID();
    const fitPath = `${userId}/${sessionId}.fit`;
    const storage = client.storage.from('fit-files');

    const { error: uploadError } = await storage.upload(fitPath, parsed.fitBytes, {
      contentType: 'application/octet-stream',
      upsert: false,
    });
    if (uploadError) throw new Error(`Impossibile caricare il file FIT: ${uploadError.message}`);

    const { error: sessionError } = await client.from('sessions').insert({
      id: sessionId,
      user_id: userId,
      garmin_activity_id: null,
      started_at: parsed.session.started_at,
      source: 'upload',
      goal: null,
      rpe: null,
      notes: null,
      status: 'to_complete',
      fit_path: fitPath,
    });

    if (sessionError) {
      const { error: cleanupError } = await storage.remove([fitPath]);
      if (cleanupError) {
        throw new Error(
          `Salvataggio seduta fallito e rimozione del FIT incompleta: ${sessionError.message}; ${cleanupError.message}`,
        );
      }
      if (sessionError.code === '23505') {
        throw new Error('Questa seduta è già presente nell’elenco.');
      }
      throw new Error(`Impossibile salvare la seduta: ${sessionError.message}`);
    }

    const { started_at: _startedAt, ...metrics } = parsed.session.metrics;
    const { error: metricsError } = await client.from('metrics').insert({ session_id: sessionId, ...metrics });

    if (metricsError) {
      const { error: deleteSessionError } = await client.from('sessions').delete().eq('id', sessionId);
      const { error: deleteFileError } = await storage.remove([fitPath]);
      if (deleteSessionError || deleteFileError) {
        throw new Error(
          `Salvataggio metriche fallito e rollback incompleto: ${metricsError.message}; ${deleteSessionError?.message ?? ''}; ${deleteFileError?.message ?? ''}`,
        );
      }
      throw new Error(`Impossibile salvare le metriche: ${metricsError.message}`);
    }
  }

  private requireClient(): SupabaseClient<Database> {
    if (!this.client) {
      throw new Error('Supabase non è configurato. Imposta URL e chiave pubblica nell’ambiente.');
    }
    return this.client;
  }
}

async function parseFitUpload(
  file: File,
): Promise<{ fitBytes: Uint8Array; session: FitSessionData & { started_at: string } }> {
  const fileName = file.name.toLowerCase();
  let fitBytes: Uint8Array<ArrayBufferLike> = new Uint8Array(await file.arrayBuffer());

  if (fileName.endsWith('.zip')) {
    let archive: Record<string, Uint8Array>;
    try {
      archive = unzipSync(fitBytes);
    } catch {
      throw new Error('Il file ZIP non è valido o non è leggibile.');
    }

    const fitFiles = Object.entries(archive).filter(([name]) => name.toLowerCase().endsWith('.fit'));
    if (fitFiles.length !== 1) {
      throw new Error(`Lo ZIP deve contenere un solo file FIT; trovati: ${fitFiles.length}.`);
    }
    fitBytes = fitFiles[0][1];
  } else if (!fileName.endsWith('.fit')) {
    throw new Error('Seleziona un file .fit o .zip.');
  }

  const session = readFitSession(fitBytes);
  const startedAt = session.started_at;
  if (startedAt === null) {
    throw new Error('Il file FIT non contiene la data di inizio della seduta.');
  }
  return { fitBytes, session: { ...session, started_at: startedAt } };
}
