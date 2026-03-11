/**
 * Orbsurv // Professional Proxy Function
 * (c) 2026 Orbsurv Labs
 * 
 * This serverless function acts as a secure intermediary between 
 * the ORBSURV front-end and the Google Form database.
 * 
 * WHY:
 * 1. Hides the Google Form URL and Entry IDs from the client.
 * 2. Provides a "Honeypot" layer to auto-block standard bots.
 * 3. Sanitizes and validates inputs on the server before submission.
 */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_WINDOW_MS = 60 * 60 * 1000; // 1 hour
const RATE_MAX = 5;

function getClientIp(req) {
    const xf = req.headers['x-forwarded-for'];
    if (typeof xf === 'string' && xf.length > 0) return xf.split(',')[0].trim();
    if (Array.isArray(xf) && xf.length > 0) return String(xf[0]).trim();
    return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function isValidEmail(email) {
    if (!email || typeof email !== 'string') return false;
    if (email.length > 254) return false;
    return EMAIL_REGEX.test(email);
}

function isRateLimited(key) {
    const now = Date.now();
    const store = globalThis.__orbsurvSubscribeRateLimit || (globalThis.__orbsurvSubscribeRateLimit = new Map());
    const entry = store.get(key);

    if (!entry || now - entry.start > RATE_WINDOW_MS) {
        store.set(key, { start: now, count: 1 });
        return false;
    }

    entry.count += 1;
    store.set(key, entry);
    return entry.count > RATE_MAX;
}

async function parseBody(req) {
    if (req.body && typeof req.body === 'object') return req.body;

    if (typeof req.body === 'string') {
        try {
            return JSON.parse(req.body);
        } catch {
            return {};
        }
    }

    // Fallback for runtimes that don't pre-parse JSON.
    const raw = await new Promise((resolve, reject) => {
        let data = '';
        req.on('data', (chunk) => {
            data += chunk;
            if (data.length > 1024 * 1024) { // 1MB safety cap
                reject(new Error('Body too large'));
            }
        });
        req.on('end', () => resolve(data));
        req.on('error', reject);
    });

    if (!raw) return {};
    try {
        return JSON.parse(raw);
    } catch {
        return {};
    }
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');

    // 1. Filter Methods
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    let body;
    try {
        body = await parseBody(req);
    } catch (error) {
        return res.status(413).json({ success: false, error: 'Request body too large' });
    }

    const { email, _hp_field } = body || {};

    // 2. HONEYPOT: If the hidden field is filled, it's a bot.
    if (_hp_field && _hp_field.length > 0) {
        console.warn('Bot detected via Honeypot. Submission silently rejected.');
        return res.status(200).json({ success: true, message: 'Protocol established.' }); // Return fake success
    }

    // 3. SERVER-SIDE VALIDATION
    const sanitizedEmail = String(email || '').trim().toLowerCase();
    if (!isValidEmail(sanitizedEmail)) {
        return res.status(400).json({ success: false, error: 'Invalid email address' });
    }

    const ip = getClientIp(req);
    if (isRateLimited(ip)) {
        return res.status(429).json({ success: false, error: 'Too many subscription attempts, please try again later.' });
    }

    // INTERNAL PLUMBING (Hidden from client)
    const GOOGLE_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSe0y2GrLuMw37cCZeJRn3GmorYs4ZjmDRPiQQ8XeyZdoMKGFg/formResponse';
    const EMAIL_ENTRY_ID = 'entry.1964758303';

    // 4. FORWARD TO GOOGLE
    const formData = new URLSearchParams();
    formData.append(EMAIL_ENTRY_ID, sanitizedEmail);

    try {
        const response = await fetch(GOOGLE_FORM_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            },
            body: formData.toString()
        });

        // Google Returns 200 even on standard form response 
        if (response.ok) {
            return res.status(200).json({
                success: true,
                message: 'Lead captured successfully.'
            });
        } else {
            throw new Error('Upstream communication failed');
        }

    } catch (error) {
        console.error('Proxy Error:', error);
        return res.status(500).json({ success: false, error: 'Internal system error' });
    }
}
