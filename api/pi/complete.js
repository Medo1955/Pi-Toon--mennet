// Route: POST /api/pi/complete
// Env:
//   PI_SECRET_KEY (this app's Pi API key)
//   SUPABASE_URL (e.g. https://valmvuperfpsftqoptbp.supabase.co)
//   SUPABASE_SERVICE_ROLE_KEY (server-only; no anon fallback)
// Recording a payment must never fail the payment itself: if Supabase is
// unreachable or misconfigured, the Pi completion is still returned as done
// and the recording error is only returned in `recording`.

import {
  completePiPayment,
  fetchPiPayment,
  getPaymentTerms,
  getPiSecretKey,
  isValidPaymentId,
  isValidTxid,
  readJsonBody,
} from '../../lib/pi.js';

async function recordInSupabase({ username, amount, plan, paymentId, txid, status }) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return { skipped: true, reason: 'Supabase env vars not configured' };

  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Prefer: 'return=minimal',
  };

  // txid is tried first; if the table has no txid column Supabase rejects it
  // and we retry without txid instead of losing the whole record.
  const paymentRow = { username, amount, payment_id: paymentId, status, txid };
  let r = await fetch(`${url}/rest/v1/payments`, {
    method: 'POST',
    headers,
    body: JSON.stringify(paymentRow),
  });
  if (!r.ok) {
    const errText = await r.text().catch(() => '');
    if (errText.includes('txid')) {
      delete paymentRow.txid;
      r = await fetch(`${url}/rest/v1/payments`, {
        method: 'POST',
        headers,
        body: JSON.stringify(paymentRow),
      });
    }
    if (!r.ok) {
      return { skipped: false, ok: false, table: 'payments', status: r.status, detail: errText.slice(0, 300) };
    }
  }

  const expiry = new Date();
  expiry.setDate(expiry.getDate() + 30);
  const profileRow = {
    username,
    plan_type: plan,
    subscription_expiry: expiry.toISOString(),
  };
  const p = await fetch(`${url}/rest/v1/user_profiles?on_conflict=username`, {
    method: 'POST',
    headers: { ...headers, Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify(profileRow),
  });
  if (!p.ok) {
    return { skipped: false, ok: false, table: 'user_profiles', status: p.status, detail: (await p.text().catch(() => '')).slice(0, 300) };
  }

  return { skipped: false, ok: true };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const body = readJsonBody(req);
  if (!body) {
    return res.status(400).json({ error: 'Invalid request body' });
  }
  const { paymentId, txid } = body;
  if (!isValidPaymentId(paymentId) || !isValidTxid(txid)) {
    return res.status(400).json({ error: 'Missing or invalid paymentId or txid' });
  }

  const secretKey = getPiSecretKey();
  if (!secretKey) {
    return res.status(500).json({ error: 'PI_SECRET_KEY is not configured' });
  }

  try {
    const lookup = await fetchPiPayment(paymentId, secretKey);
    if (!lookup.ok) {
      const isNotFound = lookup.status === 404;
      return res.status(isNotFound ? 404 : 502).json({
        error: isNotFound ? 'Payment not found for this app' : 'Could not verify payment with Pi',
        detail: lookup.error,
      });
    }

    const { payment } = lookup;
    const status = payment.status ?? {};
    if (status.cancelled || status.user_cancelled) {
      return res.status(409).json({ error: 'Payment was cancelled' });
    }
    if (status.developer_completed) {
      return res.status(409).json({ error: 'Payment is already completed' });
    }
    if (!status.developer_approved) {
      return res.status(409).json({ error: 'Payment has not been approved' });
    }

    const terms = getPaymentTerms(payment);
    if (terms.error) {
      return res.status(400).json({ error: terms.error });
    }
    if (!terms.username) {
      return res.status(400).json({ error: 'Payment metadata has no username' });
    }

    const completion = await completePiPayment(paymentId, txid, secretKey);
    if (!completion.ok) {
      return res.status(completion.status).json({ error: completion.error });
    }

    const recording = await recordInSupabase({
      username: terms.username,
      amount: terms.amount,
      plan: terms.plan,
      paymentId,
      txid,
      status: 'Success',
    }).catch((e) => ({ skipped: false, ok: false, detail: e.message }));

    return res.status(200).json({ completed: true, data: completion.data, recording });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
