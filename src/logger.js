'use strict';

/**
 * Logger estructurado (una línea JSON por evento, a stdout).
 * Formato apto para CloudWatch Logs, Loki o cualquier agregador.
 *
 * Nivel configurable con LOG_LEVEL (debug | info | warn | error).
 * En tests (NODE_ENV=test) queda en silencio salvo que se defina LOG_LEVEL.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function currentThreshold() {
  const configured = process.env.LOG_LEVEL;
  if (configured && LEVELS[configured]) {
    return LEVELS[configured];
  }
  return process.env.NODE_ENV === 'test' ? Infinity : LEVELS.info;
}

function log(level, message, fields = {}) {
  if (LEVELS[level] < currentThreshold()) {
    return;
  }
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message,
    service: 'nodejs-app',
    version: process.env.APP_VERSION || 'local',
    ...fields,
  };
  process.stdout.write(`${JSON.stringify(entry)}\n`);
}

const logger = {
  debug: (message, fields) => log('debug', message, fields),
  info: (message, fields) => log('info', message, fields),
  warn: (message, fields) => log('warn', message, fields),
  error: (message, fields) => log('error', message, fields),
};

/** Middleware: registra cada request con método, ruta, status y duración. */
function requestLogger(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    if (req.path === '/metrics') {
      return; // el scrape de Prometheus no aporta valor en los logs
    }
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    log(level, 'http_request', {
      method: req.method,
      path: req.originalUrl,
      status: res.statusCode,
      duration_ms: Math.round(durationMs * 100) / 100,
    });
  });
  next();
}

module.exports = { logger, requestLogger };
