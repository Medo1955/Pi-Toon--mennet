// Shared helpers for the Pi Platform API routes in api/pi/.

const PI_API_BASE = 'https://api.minepi.com/v2';

// Pi amount expected for each plan name. A payment for a plan missing here, or
// paid with a different amount, is refused. Keep this the only place prices live.
export const PLAN_PRICES = {};

const PAYMENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const TXID_PATTERN = /^[A-Za-z0-9]{1,128}$/;
const AMOUNT_TOLERANCE = 1e-9;

export function readJsonBody(req) {
  let body = req.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      return null;
    }
  }
  return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
}

// Strips invisible characters that copy-paste can leave in the secret.
export function getPiSecretKey() {
  return (process.env.PI_SECRET_KEY || '').replace(/[^\x20-\x7E]/g, '').trim();
}

export function isValidPaymentId(value) {
  return typeof value === 'string' && PAYMENT_ID_PATTERN.test(value);
}

export function isValidTxid(value) {
  return typeof value === 'string' && TXID_PATTERN.test(value);
}

async function readPiError(response) {
  return response.json().catch(() => ({ message: 'Pi API error' }));
}

// Pi returns only payments created with this app's API key, so a payment that
// comes back with a matching identifier is known to belong to this app.
export async function fetchPiPayment(paymentId, secretKey) {
  const response = await fetch(`${PI_API_BASE}/payments/${paymentId}`, {
    headers: { Authorization: `Key ${secretKey}` },
  });
  if (!response.ok) {
    return { ok: false, status: response.status, error: await readPiError(response) };
  }
  const payment = await response.json();
  if (!payment || payment.identifier !== paymentId) {
    return { ok: false, status: 404, error: { message: 'Payment not found for this app' } };
  }
  return { ok: true, payment };
}

// Reads plan, amount and username from the payment record Pi holds. The browser
// is never consulted for these values.
export function getPaymentTerms(payment) {
  const metadata = payment.metadata && typeof payment.metadata === 'object' ? payment.metadata : {};
  const plan = typeof metadata.plan === 'string' ? metadata.plan : null;
  const username = typeof metadata.username === 'string' ? metadata.username.trim() : '';

  if (!plan || !Object.hasOwn(PLAN_PRICES, plan)) {
    return { error: 'Payment plan is not recognized' };
  }
  if (typeof payment.amount !== 'number' || Math.abs(payment.amount - PLAN_PRICES[plan]) > AMOUNT_TOLERANCE) {
    return { error: 'Payment amount does not match the plan price' };
  }
  return { plan, username, amount: payment.amount };
}

export async function approvePiPayment(paymentId, secretKey) {
  const response = await fetch(`${PI_API_BASE}/payments/${paymentId}/approve`, {
    method: 'POST',
    headers: { Authorization: `Key ${secretKey}`, 'Content-Type': 'application/json' },
  });
  if (!response.ok) {
    return { ok: false, status: response.status, error: await readPiError(response) };
  }
  return { ok: true };
}

export async function completePiPayment(paymentId, txid, secretKey) {
  const response = await fetch(`${PI_API_BASE}/payments/${paymentId}/complete`, {
    method: 'POST',
    headers: { Authorization: `Key ${secretKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ txid }),
  });
  if (!response.ok) {
    return { ok: false, status: response.status, error: await readPiError(response) };
  }
  const data = await response.json().catch(() => ({}));
  return { ok: true, data };
}
