// Route: POST /api/pi/approve
// Env: PI_SECRET_KEY (this app's Pi API key)

import {
  approvePiPayment,
  fetchPiPayment,
  getPaymentTerms,
  getPiSecretKey,
  isValidPaymentId,
  readJsonBody,
} from '../../lib/pi.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const body = readJsonBody(req);
  if (!body) {
    return res.status(400).json({ error: 'Invalid request body' });
  }
  const { paymentId } = body;
  if (!isValidPaymentId(paymentId)) {
    return res.status(400).json({ error: 'Missing or invalid paymentId' });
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
    const terms = getPaymentTerms(payment);
    if (terms.error) {
      return res.status(400).json({ error: terms.error });
    }
    if (status.developer_approved) {
      return res.status(200).json({ approved: true, alreadyApproved: true });
    }

    const approval = await approvePiPayment(paymentId, secretKey);
    if (!approval.ok) {
      return res.status(approval.status).json({ error: approval.error });
    }
    return res.status(200).json({ approved: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
