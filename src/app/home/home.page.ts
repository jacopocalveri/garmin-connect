import { Component, computed, inject, signal } from '@angular/core';
import type { OnDestroy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import {
  IonButton,
  IonCard,
  IonCardContent,
  IonContent,
  IonFooter,
  IonInput,
  IonItem,
  IonNote,
  IonSpinner,
  IonTextarea,
} from '@ionic/angular';
import type { User } from '@supabase/supabase-js';

import { evaluateSession } from '../domain/evaluate-session';
import type { SessionEvaluation } from '../domain/evaluate-session';
import { SESSION_GOALS } from '../domain/session';
import type { SessionGoal } from '../domain/session';
import { SupabaseService } from '../services/supabase.service';
import type { SessionView, SyncSummary } from '../services/supabase.service';

type SessionTab = 'pending' | 'history';
type Operation = 'auth' | 'sync' | 'upload' | 'save' | null;
type CriterionKey = 'te_aerobic' | 'zones2_and_3_percent' | 'below_zone2_percent';
type CriterionValue = 'value' | 'points';

type CalendarDay = {
  key: string;
  number: number;
  inCurrentMonth: boolean;
  isSelected: boolean;
  isToday: boolean;
  activityCount: number;
};

const calendarKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const calendarDateFromKey = (key: string): Date => {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
};

const localDateKey = (value: string | Date): string => {
  const date = value instanceof Date ? value : new Date(value);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
};

const todayKey = localDateKey(new Date());

@Component({
  selector: 'app-home',
  templateUrl: 'home.page.html',
  imports: [
    FormsModule,
    IonButton,
    IonCard,
    IonCardContent,
    IonContent,
    IonFooter,
    IonInput,
    IonItem,
    IonNote,
    IonSpinner,
    IonTextarea,
  ],
})
export class HomePage implements OnDestroy {
  readonly user = signal<User | null>(null);
  readonly authReady = signal(false);
  readonly sessions = signal<SessionView[]>([]);
  readonly selectedTab = signal<SessionTab>('pending');
  readonly calendarMonth = signal(calendarDateFromKey(todayKey));
  readonly selectedCalendarDate = signal(todayKey);
  readonly editingSessionId = signal<string | null>(null);
  readonly detailsSessionId = signal<string | null>(null);
  readonly activeSession = computed(() => {
    const activeId = this.editingSessionId() ?? this.detailsSessionId();
    return this.sessions().find((session) => session.id === activeId) ?? null;
  });
  readonly operation = signal<Operation>(null);
  readonly loadingSessions = signal(false);
  readonly errorMessage = signal('');
  readonly noticeMessage = signal('');
  readonly syncFailures = signal<SyncSummary['failures']>([]);
  readonly goalDraft = signal<SessionGoal | null>(null);
  readonly rpeDraft = signal<number | null>(null);
  readonly notesDraft = signal('');
  readonly evaluationPreview = signal<SessionEvaluation | null>(null);
  readonly visibleSessions = computed(() =>
    this.sessions().filter((session) =>
      this.selectedTab() === 'pending' ? session.status === 'to_complete' : session.status === 'completed',
    ),
  );
  readonly selectedDaySessions = computed(() =>
    this.sessions().filter(
      (session) => session.status === 'completed' && localDateKey(session.started_at) === this.selectedCalendarDate(),
    ),
  );
  readonly displayedSessions = computed(() =>
    this.selectedTab() === 'pending' ? this.visibleSessions() : this.selectedDaySessions(),
  );
  readonly calendarMonthLabel = computed(() =>
    new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' }).format(this.calendarMonth()),
  );
  readonly selectedCalendarDateLabel = computed(() =>
    new Intl.DateTimeFormat('it-IT', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(calendarDateFromKey(this.selectedCalendarDate())),
  );
  readonly calendarDays = computed(() => {
    const month = this.calendarMonth();
    const firstOfMonth = new Date(month.getFullYear(), month.getMonth(), 1, 12);
    const mondayOffset = (firstOfMonth.getDay() + 6) % 7;
    const gridStart = new Date(month.getFullYear(), month.getMonth(), 1 - mondayOffset, 12);
    const activityCounts = new Map<string, number>();

    for (const session of this.sessions()) {
      if (session.status !== 'completed') continue;
      const key = localDateKey(session.started_at);
      activityCounts.set(key, (activityCounts.get(key) ?? 0) + 1);
    }

    return Array.from({ length: 42 }, (_, index): CalendarDay => {
      const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + index, 12);
      const key = calendarKey(date);
      return {
        key,
        number: date.getDate(),
        inCurrentMonth: date.getMonth() === month.getMonth(),
        isSelected: key === this.selectedCalendarDate(),
        isToday: key === todayKey,
        activityCount: activityCounts.get(key) ?? 0,
      };
    });
  });
  readonly pendingCount = computed(() => this.sessions().filter((session) => session.status === 'to_complete').length);
  readonly historyCount = computed(() => this.sessions().filter((session) => session.status === 'completed').length);
  readonly ratedCount = computed(
    () => this.sessions().filter((session) => session.evaluation?.score !== null && session.evaluation !== null).length,
  );
  readonly averageScore = computed(() => {
    const scores = this.sessions()
      .map((session) => session.evaluation?.score)
      .filter((score): score is number => score !== null && score !== undefined);
    if (scores.length === 0) return null;
    return Math.round((scores.reduce((total, score) => total + score, 0) / scores.length) * 10) / 10;
  });
  readonly goals = SESSION_GOALS;
  readonly rpeOptions = Array.from({ length: 10 }, (_, index) => index + 1);
  readonly isSupabaseConfigured: boolean;

  email = '';
  password = '';
  isSignUp = false;

  private readonly supabase = inject(SupabaseService);
  private readonly client: SupabaseService['client'];
  private authSubscription: { unsubscribe: () => void } | null = null;
  private activeUserId: string | null = null;

  constructor() {
    this.client = this.supabase.client;
    this.isSupabaseConfigured = this.client !== null;
    if (!this.client) {
      this.authReady.set(true);
      return;
    }

    this.authSubscription = this.client.auth.onAuthStateChange((_event, session) => {
      queueMicrotask(() => this.applyUser(session?.user ?? null));
    }).data.subscription;

    void this.restoreSession();
  }

  ngOnDestroy(): void {
    this.authSubscription?.unsubscribe();
  }

  async authenticate(): Promise<void> {
    if (!this.client) return;
    this.errorMessage.set('');
    this.noticeMessage.set('');

    const email = this.email.trim();
    if (!email || !this.password) {
      this.errorMessage.set('Inserisci email e password.');
      return;
    }

    this.operation.set('auth');
    try {
      if (this.isSignUp) {
        const { data, error } = await this.client.auth.signUp({ email, password: this.password });
        if (error) throw new Error(error.message);
        if (!data.session) {
          this.noticeMessage.set('Account creato. Completa la verifica email e poi accedi.');
        }
      } else {
        const { error } = await this.client.auth.signInWithPassword({ email, password: this.password });
        if (error) throw new Error(error.message);
      }
    } catch (error) {
      this.errorMessage.set(this.messageFor(error, 'Accesso non riuscito.'));
    } finally {
      this.operation.set(null);
    }
  }

  async signOut(): Promise<void> {
    if (!this.client) return;
    this.errorMessage.set('');
    this.operation.set('auth');
    try {
      const { error } = await this.client.auth.signOut();
      if (error) throw new Error(error.message);
    } catch (error) {
      this.errorMessage.set(this.messageFor(error, 'Disconnessione non riuscita.'));
    } finally {
      this.operation.set(null);
    }
  }

  async refreshSessions(): Promise<void> {
    const user = this.user();
    if (!user || this.loadingSessions()) return;
    this.errorMessage.set('');
    await this.loadSessions(user.id);
  }

  async syncGarmin(): Promise<void> {
    const user = this.user();
    if (!user) return;
    this.errorMessage.set('');
    this.noticeMessage.set('');
    this.syncFailures.set([]);
    this.operation.set('sync');

    try {
      const result = await this.supabase.syncGarmin();
      this.noticeMessage.set(
        `${result.message} Importate: ${result.imported}; saltate: ${result.skipped}; errori: ${result.failed}.`,
      );
      this.syncFailures.set(result.failures);
      await this.loadSessions(user.id);
    } catch (error) {
      this.errorMessage.set(this.messageFor(error, 'Sincronizzazione Garmin non riuscita.'));
    } finally {
      this.operation.set(null);
    }
  }

  async onFileSelected(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const user = this.user();
    if (!file || !user) return;

    this.errorMessage.set('');
    this.noticeMessage.set('');
    this.operation.set('upload');
    try {
      await this.supabase.uploadFitFile(user.id, file);
      this.noticeMessage.set('Seduta caricata. Ora puoi completare la valutazione.');
      this.selectedTab.set('pending');
      await this.loadSessions(user.id);
    } catch (error) {
      this.errorMessage.set(this.messageFor(error, 'Caricamento FIT non riuscito.'));
    } finally {
      this.operation.set(null);
    }
  }

  openEvaluation(session: SessionView): void {
    this.errorMessage.set('');
    this.detailsSessionId.set(null);
    this.editingSessionId.set(session.id);
    this.goalDraft.set(session.goal);
    this.rpeDraft.set(session.rpe);
    this.notesDraft.set(session.notes ?? '');
    this.updateEvaluationPreview(session);
  }

  cancelEvaluation(): void {
    this.editingSessionId.set(null);
  }

  setGoal(value: unknown): void {
    if (typeof value !== 'string' || !this.goals.some((goal) => goal === value)) {
      this.goalDraft.set(null);
    } else {
      this.goalDraft.set(value as SessionGoal);
    }
    this.refreshEvaluationPreview();
  }

  setRpe(value: unknown): void {
    const parsed = typeof value === 'number' ? value : Number(value);
    this.rpeDraft.set(Number.isInteger(parsed) && parsed >= 1 && parsed <= 10 ? parsed : null);
    this.refreshEvaluationPreview();
  }

  setNotes(value: unknown): void {
    this.notesDraft.set(typeof value === 'string' ? value : '');
  }

  setTab(value: unknown): void {
    if (value === 'pending' || value === 'history') {
      this.selectedTab.set(value);
      this.detailsSessionId.set(null);
      if (value === 'history' && this.selectedDaySessions().length === 0) {
        const latestSession = this.sessions().find((session) => session.status === 'completed');
        if (latestSession) this.selectCalendarDay(localDateKey(latestSession.started_at));
      }
    }
    this.editingSessionId.set(null);
  }

  changeCalendarMonth(offset: number): void {
    const currentMonth = this.calendarMonth();
    const nextMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + offset, 1, 12);
    const nextMonthKey = calendarKey(nextMonth).slice(0, 7);
    const latestSessionInMonth = this.sessions().find(
      (session) => session.status === 'completed' && localDateKey(session.started_at).startsWith(nextMonthKey),
    );

    this.calendarMonth.set(nextMonth);
    this.selectCalendarDay(
      latestSessionInMonth ? localDateKey(latestSessionInMonth.started_at) : calendarKey(nextMonth),
    );
  }

  selectCalendarDay(key: string): void {
    this.selectedCalendarDate.set(key);
    const selectedDate = calendarDateFromKey(key);
    this.calendarMonth.set(new Date(selectedDate.getFullYear(), selectedDate.getMonth(), 1, 12));
  }

  goToCurrentMonth(): void {
    this.calendarMonth.set(calendarDateFromKey(todayKey));
    this.selectedCalendarDate.set(todayKey);
  }

  calendarDayLabel(day: CalendarDay): string {
    const date = calendarDateFromKey(day.key);
    const label = new Intl.DateTimeFormat('it-IT', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(date);
    const activityLabel = day.activityCount === 0 ? 'nessuna attività' : `${day.activityCount} attività`;
    return `${label}, ${activityLabel}`;
  }

  toggleDetails(sessionId: string): void {
    this.detailsSessionId.set(this.detailsSessionId() === sessionId ? null : sessionId);
  }

  closeDetails(): void {
    this.detailsSessionId.set(null);
  }

  formatCompactDate(value: string): string {
    return new Intl.DateTimeFormat('it-IT', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'Europe/Rome',
    }).format(new Date(value));
  }

  formatTime(value: string): string {
    return new Intl.DateTimeFormat('it-IT', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/Rome',
    }).format(new Date(value));
  }

  breakdownMetric(session: SessionView, criterion: CriterionKey, value: CriterionValue): number | null {
    const breakdown = session.evaluation?.breakdown;
    if (breakdown === null || typeof breakdown !== 'object' || Array.isArray(breakdown)) return null;
    const metric = breakdown[criterion];
    if (metric === null || typeof metric !== 'object' || Array.isArray(metric)) return null;
    const result = metric[value];
    return typeof result === 'number' ? result : null;
  }

  isWeakestCriterion(session: SessionView, criterion: CriterionKey): boolean {
    const criteria: CriterionKey[] = ['te_aerobic', 'zones2_and_3_percent', 'below_zone2_percent'];
    const values = criteria
      .map((key) => this.breakdownMetric(session, key, 'points'))
      .filter((value): value is number => value !== null);
    const score = this.breakdownMetric(session, criterion, 'points');
    return score !== null && values.length > 0 && score === Math.min(...values);
  }

  zoneWidth(session: SessionView, seconds: number | null): number {
    const duration = session.metrics.duration_s;
    if (duration === null || duration <= 0 || seconds === null) return 0;
    return Math.max(0, Math.min(100, (seconds / duration) * 100));
  }

  async saveEvaluation(session: SessionView): Promise<void> {
    const goal = this.goalDraft();
    const rpe = this.rpeDraft();
    const user = this.user();
    if (!user || !goal || rpe === null) {
      this.errorMessage.set('Seleziona un obiettivo e una fatica percepita da 1 a 10.');
      return;
    }

    this.errorMessage.set('');
    this.operation.set('save');
    try {
      const evaluation = evaluateSession({ goal, rpe, metrics: session.metrics });
      await this.supabase.saveEvaluation(session.id, goal, rpe, this.notesDraft(), evaluation);
      this.editingSessionId.set(null);
      this.noticeMessage.set('Valutazione salvata.');
      await this.loadSessions(user.id);
    } catch (error) {
      this.errorMessage.set(this.messageFor(error, 'Impossibile salvare la valutazione.'));
    } finally {
      this.operation.set(null);
    }
  }

  formatDate(value: string): string {
    return new Intl.DateTimeFormat('it-IT', {
      dateStyle: 'long',
      timeStyle: 'short',
      timeZone: 'Europe/Rome',
    }).format(new Date(value));
  }

  formatDuration(seconds: number | null): string {
    if (seconds === null) return '—';
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return hours > 0 ? `${hours} h ${minutes} min` : `${minutes} min`;
  }

  formatNumber(value: number | null, decimals = 0): string {
    if (value === null) return '—';
    return new Intl.NumberFormat('it-IT', { maximumFractionDigits: decimals }).format(value);
  }

  goalLabel(goal: SessionGoal | null): string {
    if (!goal) return 'Non indicato';
    return goal[0].toLocaleUpperCase('it-IT') + goal.slice(1);
  }

  warningLabels(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  }

  private async restoreSession(): Promise<void> {
    if (!this.client) return;
    try {
      const { data, error } = await this.client.auth.getSession();
      if (error) throw new Error(error.message);
      this.applyUser(data.session?.user ?? null);
    } catch (error) {
      this.errorMessage.set(this.messageFor(error, 'Impossibile ripristinare la sessione.'));
    } finally {
      this.authReady.set(true);
    }
  }

  private applyUser(user: User | null): void {
    const userId = user?.id ?? null;
    if (this.activeUserId === userId) return;
    this.activeUserId = userId;
    this.user.set(user);
    this.sessions.set([]);
    this.editingSessionId.set(null);
    if (userId) void this.loadSessions(userId);
  }

  private async loadSessions(userId: string): Promise<void> {
    this.loadingSessions.set(true);
    try {
      this.sessions.set(await this.supabase.loadSessions(userId));
    } catch (error) {
      this.errorMessage.set(this.messageFor(error, 'Impossibile caricare le sedute.'));
    } finally {
      this.loadingSessions.set(false);
    }
  }

  private refreshEvaluationPreview(): void {
    const sessionId = this.editingSessionId();
    const session = this.sessions().find((item) => item.id === sessionId);
    if (session) this.updateEvaluationPreview(session);
  }

  private updateEvaluationPreview(session: SessionView): void {
    this.evaluationPreview.set(
      evaluateSession({
        goal: this.goalDraft(),
        rpe: this.rpeDraft(),
        metrics: session.metrics,
      }),
    );
  }

  private messageFor(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }
}
