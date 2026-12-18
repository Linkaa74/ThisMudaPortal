/* Vercel entry. Any failure (boot, sync or async) is logged and returned as readable JSON
   instead of an opaque FUNCTION_INVOCATION_FAILED. Safe to keep in production. */
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason && reason.stack ? reason.stack : reason);
});
process.on('uncaughtException', (err) => {
  console.error('[uncaughtException]', err && err.stack ? err.stack : err);
});

function fail(req, res, stage, err) {
  console.error('[' + stage + ']', req && req.url, err && err.stack ? err.stack : err);
  if (res.headersSent) return;
  res.statusCode = 500;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({
    error: stage,
    message: String((err && err.message) || err).slice(0, 400),
    url: String((req && req.url) || ''),
    node: process.version,
  }));
}

let app;
let bootError = null;
try {
  app = require('../server.js');
} catch (err) {
  bootError = err;
}

module.exports = (req, res) => {
  if (bootError) return fail(req, res, 'boot_failed', bootError);
  try {
    const out = app(req, res);
    if (out && typeof out.catch === 'function') out.catch((e) => fail(req, res, 'request_failed', e));
  } catch (e) {
    fail(req, res, 'request_failed', e);
  }
};
