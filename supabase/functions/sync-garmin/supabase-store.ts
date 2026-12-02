import type { SupabaseClient } from '@supabase/supabase-js';

import type { ParsedActivityFile } from './garmin-api.ts';
import { SyncStoreError } from './sync-handler.ts';
import type { SyncStore } from './sync-handler.ts';

export class SupabaseActivityStore implements SyncStore {
  constructor(
    private readonly client: SupabaseClient,
    private readonly ownerId: string,
  ) {}

  async hasActivity(activityId: string): Promise<boolean> {
    const { data, error } = await this.client
      .from('sessions')
      .select('id')
      .eq('user_id', this.ownerId)
      .eq('garmin_activity_id', activityId)
      .maybeSingle();

    if (error) {
      throw new SyncStoreError('Impossibile controllare le attività già importate.');
    }
    return data !== null;
  }

  async saveActivity(activityId: string, parsedFile: ParsedActivityFile): Promise<'saved' | 'duplicate'> {
    const sessionId = crypto.randomUUID();
    const fitPath = `${this.ownerId}/${sessionId}.fit`;
    const storage = this.client.storage.from('fit-files');
    let uploaded = false;
    let sessionInserted = false;

    try {
      const { error: uploadError } = await storage.upload(fitPath, parsedFile.fitBytes, {
        contentType: 'application/octet-stream',
        upsert: false,
      });
      if (uploadError) {
        throw new SyncStoreError('Impossibile salvare il file FIT nello Storage.');
      }
      uploaded = true;

      const { error: sessionError } = await this.client.from('sessions').insert({
        id: sessionId,
        user_id: this.ownerId,
        garmin_activity_id: activityId,
        started_at: parsedFile.session.started_at,
        source: 'sync',
        status: 'to_complete',
        fit_path: fitPath,
      });
      if (sessionError?.code === '23505') {
        await this.cleanup(fitPath, sessionId, false);
        uploaded = false;
        return 'duplicate';
      }
      if (sessionError) {
        throw new SyncStoreError('Impossibile salvare la sessione nel database.');
      }
      sessionInserted = true;

      const { started_at: _startedAt, ...metrics } = parsedFile.session.metrics;
      const { error: metricsError } = await this.client.from('metrics').insert({ session_id: sessionId, ...metrics });
      if (metricsError) {
        throw new SyncStoreError('Impossibile salvare le metriche della sessione.');
      }

      return 'saved';
    } catch (error) {
      if (uploaded) {
        await this.cleanup(fitPath, sessionId, sessionInserted);
      }
      if (error instanceof SyncStoreError) throw error;
      throw new SyncStoreError('Errore durante il salvataggio della sessione.');
    }
  }

  private async cleanup(fitPath: string, sessionId: string, sessionInserted: boolean): Promise<void> {
    if (sessionInserted) {
      const { error } = await this.client.from('sessions').delete().eq('id', sessionId);
      if (error) {
        throw new SyncStoreError('Salvataggio fallito e rollback del database incompleto.');
      }
    }

    const { error } = await this.client.storage.from('fit-files').remove([fitPath]);
    if (error) {
      throw new SyncStoreError('Salvataggio fallito e rimozione del file temporaneo incompleta.');
    }
  }
}
