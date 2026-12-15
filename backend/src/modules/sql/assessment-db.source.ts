import {
  Injectable,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { existsSync } from 'fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'path';

/**
 * Read-only connections to data/assessments.db (built by `npm run db:seed`).
 * get() is one shared connection for the app's own small lookups. Claude's
 * queries run in worker threads with their own connections (query-runner.ts).
 * Nothing is opened until first use, so the app starts without the file.
 */
@Injectable()
export class AssessmentDbSource implements OnModuleDestroy {
  private db?: DatabaseSync;
  private readonly file: string;

  constructor(config: ConfigService) {
    this.file = resolve(
      config.get<string>('ASSESSMENT_DATABASE_PATH') ?? 'data/assessments.db',
    );
  }

  get(): DatabaseSync {
    this.db ??= new DatabaseSync(this.path(), { readOnly: true });
    return this.db;
  }

  /** The database file; query workers open their own connections to it. */
  path(): string {
    if (!existsSync(this.file)) {
      throw new ServiceUnavailableException(
        'Assessment database not found. Run "npm run db:seed" in backend.',
      );
    }
    return this.file;
  }

  onModuleDestroy() {
    this.db?.close();
  }
}
