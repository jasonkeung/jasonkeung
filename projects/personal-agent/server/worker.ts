import type { CommitmentService } from './commitments.js';
import { isBackgroundRun, type Run } from '../shared/domain.js';
import type { RunService } from './runs.js';

const isLegacy = (run: Run) => !run.triggerMessageId && !isBackgroundRun(run) && run.purpose !== 'worker_return';

export class Worker {
  private scanning?: Promise<Promise<void>[]>;
  private readonly processing = new Map<string, Promise<void>>();
  private legacy?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;

  constructor(private readonly runs: RunService, private readonly interval = 100, private readonly commitments?: CommitmentService) {}

  async tick() {
    this.scanning ??= this.schedule().finally(() => { this.scanning = undefined; });
    await Promise.all(await this.scanning);
  }

  private async schedule() {
    await this.commitments?.processDue();
    const active = await this.runs.activeRuns();
    const legacy = active.filter(isLegacy);
    if (legacy.length && !this.legacy) {
      this.legacy = (async () => {
        for (const run of legacy) await this.process(run);
      })().finally(() => { this.legacy = undefined; });
    }
    const jobs = this.legacy ? [this.legacy] : [];
    for (const run of active) {
      if (isLegacy(run)) continue;
      let job = this.processing.get(run.id);
      if (!job) {
        job = this.process(run).finally(() => { this.processing.delete(run.id); });
        this.processing.set(run.id, job);
      }
      jobs.push(job);
    }
    return jobs;
  }

  private async process(run: Run) {
    try {
      await this.runs.processRun(run);
    } catch (error) {
      console.error(`Run ${run.id} worker error:`, error);
    }
  }

  start() {
    this.timer ??= setInterval(() => {
      void this.tick().catch(error => console.error('Personal agent worker error:', error));
    }, this.interval);
    this.timer.unref();
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    const scheduled = await this.scanning;
    await Promise.all(scheduled ?? [...this.processing.values(), this.legacy]);
    await this.runs.drainProcessing();
  }
}
