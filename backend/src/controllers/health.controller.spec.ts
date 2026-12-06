import { HealthController } from './health.controller';

describe('HealthController', () => {
  it('returns ok', () => {
    expect(new HealthController().check().status).toBe('ok');
  });
});
