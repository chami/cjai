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
 * get() is one shared connection for the app's own small lookups; open()
 * gives each question a fresh connection to lock down (see scoped-db.ts).
 * Nothing is opened until first use, so the app starts without the file.
 */
@Injectable()
export class AssessmentDbSource implements OnModuleDestroy {
  private db?: DatabaseSync;
  private readonly path: string;

  constructor(config: ConfigService) {
    this.path = resolve(
      config.get<string>('ASSESSMENT_DATABASE_PATH') ?? 'data/assessments.db',
    );
  }

  get(): DatabaseSync {
    this.db ??= this.open();
    return this.db;
  }

  /** A new read-only connection. The caller closes it. */
  open(): DatabaseSync {
    if (!existsSync(this.path)) {
      throw new ServiceUnavailableException(
        'Assessment database not found. Run "npm run db:seed" in backend.',
      );
    }
    return new DatabaseSync(this.path, { readOnly: true });
  }

  onModuleDestroy() {
    this.db?.close();
  }
}
