'use strict';

/**
 * Métricas Prometheus del microservicio.
 *
 * - Métricas por defecto de Node (CPU, memoria, event loop, GC...): process_* y nodejs_*
 * - http_requests_total: peticiones por método, ruta y código de estado
 *   (los errores son las series con status_code 4xx / 5xx)
 * - http_request_duration_seconds: histograma de latencia
 * - app_info: versión (SHA del commit) desplegada, para trazabilidad
 */

const client = require('prom-client');

const register = new client.Registry();
client.collectDefaultMetrics({ register });

const httpRequestsTotal = new client.Counter({
  name: 'http_requests_total',
  help: 'Total de peticiones HTTP',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

const httpRequestDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'Duración de las peticiones HTTP en segundos',
  labelNames: ['method', 'route', 'status_code'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  registers: [register],
});

new client.Gauge({
  name: 'app_info',
  help: 'Información de la versión desplegada (valor siempre 1)',
  labelNames: ['version'],
  registers: [register],
}).set({ version: process.env.APP_VERSION || 'local' }, 1);

/** Usa la ruta declarada (/api/discount) y no la URL real, para no multiplicar series. */
function routeLabel(req) {
  return req.route ? `${req.baseUrl || ''}${req.route.path}` : 'unmatched';
}

function metricsMiddleware(req, res, next) {
  const end = httpRequestDuration.startTimer();
  res.on('finish', () => {
    const labels = {
      method: req.method,
      route: routeLabel(req),
      status_code: String(res.statusCode),
    };
    httpRequestsTotal.inc(labels);
    end(labels);
  });
  next();
}

async function metricsHandler(req, res) {
  res.set('Content-Type', register.contentType);
  res.end(await register.metrics());
}

module.exports = { register, metricsMiddleware, metricsHandler };
