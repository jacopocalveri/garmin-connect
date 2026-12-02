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
import type { HeartRateSample } from '../domain/fit-reader';
import { SESSION_GOALS } from '../domain/session';
import type { SessionGoal } from '../domain/session';
import { SupabaseService } from '../services/supabase.service';
import type { SessionView, SyncSummary } from '../services/supabase.service';

type SessionTab = 'pending' | 'history';
type Operation = 'auth' | 'sync' | 'upload' | 'save' | null;
type CriterionKey = 'te_aerobic' | 'zones2_and_3_percent' | 'below_zone2_percent';
type CriterionValue = 'value' | 'points';
type AnalyticsRange = 30 | 90;

type CalendarDay = {
  key: string;
  number: number;
  inCurrentMonth: boolean;
  isSelected: boolean;
  isToday: boolean;
  activityCount: number;
};

type WeeklyLoadBar = {
  key: string;
  label: string;
  value: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

type ScoreDot = {
  x: number;
  y: number;
  score: number;
  key: string;
};

type ZoneTotal = {
  label: string;
  key: 'below_zone1_s' | 'zone1_s' | 'zone2_s' | 'zone3_s' | 'zone4_s' | 'zone5_s';
  className: string;
  seconds: number;
  percentage: number;
};

const HEART_RATE_ZONES = [
  { label: 'Sotto Z1', key: 'below_zone1_s', className: 'zone-below' },
  { label: 'Zona 1', key: 'zone1_s', className: 'zone1' },
  { label: 'Zona 2', key: 'zone2_s', className: 'zone2' },
  { label: 'Zona 3', key: 'zone3_s', className: 'zone3' },
  { label: 'Zona 4', key: 'zone4_s', className: 'zone4' },
  { label: 'Zona 5', key: 'zone5_s', className: 'zone5' },
] as const;

const calendarKey = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const calendarDateFromKey = (key: string): Date => {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
};

const weekStartKey = (key: string): string => {
  const date = calendarDateFromKey(key);
  date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  return calendarKey(date);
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
  readonly analyticsRangeDays = signal<AnalyticsRange>(30);
  readonly calendarMonth = signal(calendarDateFromKey(todayKey));
  readonly selectedCalendarDate = signal(todayKey);
  readonly editingSessionId = signal<string | null>(null);
  readonly detailsSessionId = signal<string | null>(null);
  readonly heartRateSamples = signal<HeartRateSample[]>([]);
  readonly loadingHeartRate = signal(false);
  readonly heartRateError = signal('');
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
  readonly analysisSessions = computed(() => {
    const cutoff = Date.now() - this.analyticsRangeDays() * 24 * 60 * 60 * 1000;
    return this.sessions().filter((session) => new Date(session.started_at).getTime() >= cutoff);
  });
  readonly analyticsSessionCount = computed(() => this.analysisSessions().length);
  readonly analyticsTotalLoad = computed(() => {
    const loads = this.analysisSessions()
      .map((session) => session.metrics.load)
      .filter((load): load is number => load !== null);
    return loads.length === 0 ? null : loads.reduce((total, load) => total + load, 0);
  });
  readonly analyticsAverageScore = computed(() => {
    const scores = this.analysisSessions()
      .map((session) => session.evaluation?.score)
      .filter((score): score is number => score !== null && score !== undefined);
    if (scores.length === 0) return null;
    return Math.round((scores.reduce((total, score) => total + score, 0) / scores.length) * 10) / 10;
  });
  readonly trainingInsight = computed(() => {
    const now = Date.now();
    const week = 7 * 24 * 60 * 60 * 1000;
    const recentSessions = this.sessions().filter((session) => {
      const startedAt = new Date(session.started_at).getTime();
      return startedAt >= now - week && startedAt <= now;
    });
    const previousSessions = this.sessions().filter((session) => {
      const startedAt = new Date(session.started_at).getTime();
      return startedAt >= now - week * 2 && startedAt < now - week;
    });
    if (recentSessions.length === 0) return 'Nessun allenamento registrato negli ultimi 7 giorni.';

    const recentLoads = recentSessions
      .map((session) => session.metrics.load)
      .filter((load): load is number => load !== null);
    if (recentLoads.length === 0) {
      return `${recentSessions.length} ${recentSessions.length === 1 ? 'seduta' : 'sedute'} negli ultimi 7 giorni; carico non disponibile.`;
    }

    const recentLoad = recentLoads.reduce((total, load) => total + load, 0);
    const previousLoads = previousSessions
      .map((session) => session.metrics.load)
      .filter((load): load is number => load !== null);
    const loadLabel = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 0 }).format(recentLoad);
    if (previousLoads.length === 0) {
      return `${recentSessions.length} ${recentSessions.length === 1 ? 'seduta' : 'sedute'} negli ultimi 7 giorni, carico totale ${loadLabel}. Confronto con la settimana precedente non disponibile.`;
    }

    const previousLoad = previousLoads.reduce((total, load) => total + load, 0);
    if (previousLoad === 0) {
      return `${recentSessions.length} ${recentSessions.length === 1 ? 'seduta' : 'sedute'} negli ultimi 7 giorni, carico totale ${loadLabel}. La settimana precedente non ha carico registrato.`;
    }

    const change = Math.round(((recentLoad - previousLoad) / previousLoad) * 100);
    const trend =
      change > 0 ? `in aumento del ${change}%` : change < 0 ? `in diminuzione del ${Math.abs(change)}%` : 'in linea';
    return `${recentSessions.length} ${recentSessions.length === 1 ? 'seduta' : 'sedute'} negli ultimi 7 giorni, carico totale ${loadLabel}: ${trend} rispetto ai 7 giorni precedenti.`;
  });
  readonly weeklyLoadBars = computed(() => {
    const weekCount = Math.ceil(this.analyticsRangeDays() / 7);
    const thisWeek = calendarDateFromKey(weekStartKey(todayKey));
    const weeks = Array.from({ length: weekCount }, (_, index) => {
      const offset = weekCount - index - 1;
      const date = new Date(thisWeek.getFullYear(), thisWeek.getMonth(), thisWeek.getDate() - offset * 7, 12);
      return calendarKey(date);
    });
    const loadByWeek = new Map(weeks.map((week) => [week, 0]));

    for (const session of this.analysisSessions()) {
      const week = weekStartKey(localDateKey(session.started_at));
      const currentLoad = loadByWeek.get(week);
      if (currentLoad !== undefined && session.metrics.load !== null) {
        loadByWeek.set(week, currentLoad + session.metrics.load);
      }
    }

    const maximum = Math.max(0, ...loadByWeek.values());
    const slot = 320 / weekCount;
    return weeks.map((key, index): WeeklyLoadBar => {
      const value = loadByWeek.get(key) ?? 0;
      const width = Math.min(22, slot * 0.56);
      const height = maximum > 0 && value > 0 ? Math.max(3, (value / maximum) * 106) : 0;
      const shouldShowLabel = weekCount <= 6 || index % 2 === 0 || index === weekCount - 1;
      return {
        key,
        label: shouldShowLabel ? this.formatMonthDay(key) : '',
        value,
        x: 20 + index * slot + (slot - width) / 2,
        y: 132 - height,
        width,
        height,
      };
    });
  });
  readonly scoreTrend = computed(() => {
    const scores = this.analysisSessions()
      .map((session) => ({ session, score: session.evaluation?.score }))
      .filter(
        (entry): entry is { session: SessionView; score: number } => entry.score !== null && entry.score !== undefined,
      )
      .sort((left, right) => left.session.started_at.localeCompare(right.session.started_at));
    if (scores.length === 0) return null;

    const dots = scores.map(({ session, score }, index): ScoreDot => ({
      key: session.id,
      score,
      x: scores.length === 1 ? 180 : 20 + (index / (scores.length - 1)) * 320,
      y: 132 - (score / 10) * 112,
    }));

    return {
      dots,
      points: dots.map(({ x, y }) => `${x},${y}`).join(' '),
      startLabel: this.formatCompactDate(scores[0].session.started_at),
      endLabel: this.formatCompactDate(scores[scores.length - 1].session.started_at),
    };
  });
  readonly zoneDistribution = computed(() => {
    let hasData = false;
    const zones = HEART_RATE_ZONES.map((zone) => {
      const seconds = this.analysisSessions().reduce((total, session) => {
        const zoneSeconds = session.metrics[zone.key];
        if (zoneSeconds === null) return total;
        hasData = true;
        return total + zoneSeconds;
      }, 0);
      return { ...zone, seconds };
    });
    const totalSeconds = zones.reduce((total, zone) => total + zone.seconds, 0);

    return {
      hasData,
      zones: zones.map((zone): ZoneTotal => ({
        ...zone,
        percentage: totalSeconds === 0 ? 0 : (zone.seconds / totalSeconds) * 100,
      })),
    };
  });
  readonly heartRateChart = computed(() => {
    const samples = this.heartRateSamples();
    if (samples.length < 2) return null;
    const sessionDuration = this.activeSession()?.metrics.duration_s;
    const duration = Math.max(sessionDuration ?? 0, samples[samples.length - 1].elapsed_s);
    if (duration <= 0) return null;

    const sampleStep = Math.max(1, Math.ceil(samples.length / 300));
    const sampled = samples.filter((_, index) => index % sampleStep === 0);
    if (sampled[sampled.length - 1] !== samples[samples.length - 1]) {
      sampled.push(samples[samples.length - 1]);
    }

    let minimum = Math.floor(Math.min(...sampled.map((sample) => sample.heart_rate_bpm)) / 5) * 5;
    let maximum = Math.ceil(Math.max(...sampled.map((sample) => sample.heart_rate_bpm)) / 5) * 5;
    if (minimum === maximum) {
      minimum = Math.max(0, minimum - 5);
      maximum += 5;
    }

    const points = sampled
      .map((sample) => {
        const x = 10 + (Math.min(sample.elapsed_s, duration) / duration) * 340;
        const y = 10 + ((maximum - sample.heart_rate_bpm) / (maximum - minimum)) * 118;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');

    return { points, minimum, maximum, duration, sampleCount: samples.length };
  });
  readonly goals = SESSION_GOALS;
  readonly rpeOptions = Array.from({ length: 10 }, (_, index) => index + 1);
  readonly isSupabaseConfigured: boolean;

  email = '';
  password = '';

  private readonly supabase = inject(SupabaseService);
  private readonly client: SupabaseService['client'];
  private authSubscription: { unsubscribe: () => void } | null = null;
  private activeUserId: string | null = null;
  private heartRateRequestId = 0;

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
      const { error } = await this.client.auth.signInWithPassword({ email, password: this.password });
      if (error) throw new Error(error.message);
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
    this.closeDetails();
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
      this.closeDetails();
      if (value === 'history' && this.selectedDaySessions().length === 0) {
        const latestSession = this.sessions().find((session) => session.status === 'completed');
        if (latestSession) this.selectCalendarDay(localDateKey(latestSession.started_at));
      }
    }
    this.editingSessionId.set(null);
  }

  setAnalyticsRange(value: unknown): void {
    if (value === 30 || value === 90) this.analyticsRangeDays.set(value);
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
    if (this.detailsSessionId() === sessionId) {
      this.closeDetails();
      return;
    }

    const session = this.sessions().find((item) => item.id === sessionId);
    this.closeDetails();
    this.detailsSessionId.set(sessionId);
    if (session) void this.loadHeartRate(session);
  }

  closeDetails(): void {
    this.heartRateRequestId += 1;
    this.detailsSessionId.set(null);
    this.heartRateSamples.set([]);
    this.heartRateError.set('');
    this.loadingHeartRate.set(false);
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

  formatMonthDay(key: string): string {
    return new Intl.DateTimeFormat('it-IT', {
      day: 'numeric',
      month: 'short',
      timeZone: 'Europe/Rome',
    }).format(calendarDateFromKey(key));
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
    this.closeDetails();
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

  private async loadHeartRate(session: SessionView): Promise<void> {
    if (!session.fit_path) return;
    const requestId = ++this.heartRateRequestId;
    this.loadingHeartRate.set(true);

    try {
      const samples = await this.supabase.loadHeartRateSamples(session.fit_path);
      if (requestId === this.heartRateRequestId) this.heartRateSamples.set(samples);
    } catch (error) {
      if (requestId === this.heartRateRequestId) {
        this.heartRateError.set(this.messageFor(error, 'Impossibile leggere i dati cardiaci del file FIT.'));
      }
    } finally {
      if (requestId === this.heartRateRequestId) this.loadingHeartRate.set(false);
    }
  }

  private messageFor(error: unknown, fallback: string): string {
    return error instanceof Error ? error.message : fallback;
  }
}
