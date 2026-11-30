'use strict';

const express = require('express');
const { calculateDiscount, validateOrder } = require('./index');
const { logger, requestLogger } = require('./logger');
const { metricsMiddleware, metricsHandler } = require('./metrics');

const app = express();

// Observabilidad: logs estructurados y métricas de cada petición
app.use(requestLogger);
app.use(metricsMiddleware);

app.use(express.json());

app.get('/health', (req, res) => {
  res.status(200).json({
    status: 'UP',
    message: 'Application is running and healthy',
    // Trazabilidad: commit (GIT_SHA) con el que se construyó la imagen desplegada
    version: process.env.APP_VERSION || 'local'
  });
});

// Endpoint que Prometheus consulta (scrape)
app.get('/metrics', metricsHandler);

app.post('/api/discount', (req, res) => {
  try {
    const { amount, tier, isFirstPurchase, couponCode } = req.body;
    const result = calculateDiscount({ amount, tier, isFirstPurchase, couponCode });
    res.json(result);
  } catch (error) {
    if (error instanceof TypeError || error instanceof RangeError) {
      res.status(400).json({ error: error.message });
    } else {
      logger.error('discount_unexpected_error', { error: error.message });
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

app.post('/api/validate-order', (req, res) => {
  // express.json() might parse empty body to {}, so we pass req.body directly to validateOrder
  const result = validateOrder(req.body);
  res.json(result);
});

// Manejo de errores (por ejemplo JSON mal formado): responde JSON y deja registro
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  logger.error('request_error', { error: err.message, status });
  res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message });
});

module.exports = app;
