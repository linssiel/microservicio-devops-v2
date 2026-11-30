'use strict';

const request = require('supertest');
const app = require('../src/app');

describe('Observabilidad', () => {
  describe('GET /metrics', () => {
    it('expone métricas en formato Prometheus', async () => {
      const res = await request(app).get('/metrics');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/plain/);
      expect(res.text).toContain('http_requests_total');
      expect(res.text).toContain('process_cpu_user_seconds_total');
      expect(res.text).toContain('app_info');
    });

    it('cuenta las peticiones por ruta y código de estado', async () => {
      await request(app).get('/health');
      await request(app).post('/api/discount').send({ amount: 'x', tier: 'VIP' });
      const res = await request(app).get('/metrics');
      expect(res.text).toMatch(/http_requests_total\{method="GET",route="\/health",status_code="200"\} \d+/);
      expect(res.text).toMatch(/http_requests_total\{method="POST",route="\/api\/discount",status_code="400"\} \d+/);
    });

    it('agrupa rutas inexistentes como "unmatched" (evita explosión de series)', async () => {
      await request(app).get('/no-existe-123');
      const res = await request(app).get('/metrics');
      expect(res.text).toMatch(/route="unmatched",status_code="404"/);
      expect(res.text).not.toContain('no-existe-123');
    });
  });

  describe('Manejo de errores', () => {
    it('responde 400 en JSON si el cuerpo está mal formado', async () => {
      const res = await request(app)
        .post('/api/discount')
        .set('Content-Type', 'application/json')
        .send('{"amount": ');
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('error');
    });
  });

  describe('Logs estructurados', () => {
    afterEach(() => {
      delete process.env.LOG_LEVEL;
      jest.restoreAllMocks();
    });

    it('escribe una línea JSON por petición con método, ruta, status y duración', async () => {
      process.env.LOG_LEVEL = 'info';
      const spy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await request(app).get('/health');
      const lines = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('http_request'));
      expect(lines.length).toBeGreaterThan(0);
      const entry = JSON.parse(lines[0]);
      expect(entry).toMatchObject({ level: 'info', message: 'http_request', method: 'GET', path: '/health', status: 200 });
      expect(typeof entry.duration_ms).toBe('number');
      expect(entry).toHaveProperty('timestamp');
    });

    it('no registra el scrape de /metrics', async () => {
      process.env.LOG_LEVEL = 'info';
      const spy = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
      await request(app).get('/metrics');
      const lines = spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('/metrics'));
      expect(lines).toHaveLength(0);
    });
  });
});
