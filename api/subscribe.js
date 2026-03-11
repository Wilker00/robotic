const nodemailer = require('nodemailer');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = 5;
const SITE_URL = process.env.SITE_URL || 'https://orbsurv.com';
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || process.env.EMAIL_USER || '';
const SITE_NAME = 'Orbsurv';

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

    const raw = await new Promise((resolve, reject) => {
        let data = '';
        req.on('data', (chunk) => {
            data += chunk;
            if (data.length > 1024 * 1024) {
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

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function getTransportConfig() {
    if (process.env.SMTP_HOST && process.env.SMTP_PORT && process.env.SMTP_USER && process.env.SMTP_PASS) {
        return {
            host: process.env.SMTP_HOST,
            port: Number(process.env.SMTP_PORT),
            secure: String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || Number(process.env.SMTP_PORT) === 465,
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            }
        };
    }

    if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
        return {
            service: 'gmail',
            auth: {
                user: process.env.EMAIL_USER,
                pass: process.env.EMAIL_PASS
            }
        };
    }

    return null;
}

function createTransporter() {
    const config = getTransportConfig();
    if (!config) return null;
    return nodemailer.createTransport(config);
}

function buildLeadNotification({ email, ip, userAgent, requestId }) {
    const submittedAt = new Date().toISOString();
    const safeEmail = escapeHtml(email);
    const safeIp = escapeHtml(ip);
    const safeAgent = escapeHtml(userAgent || 'unknown');
    const safeRequestId = escapeHtml(requestId);

    return {
        subject: `[${SITE_NAME}] New early access lead`,
        text: [
            'New early access signup received.',
            '',
            `Email: ${email}`,
            `Submitted: ${submittedAt}`,
            `IP: ${ip}`,
            `User-Agent: ${userAgent || 'unknown'}`,
            `Request ID: ${requestId}`,
            '',
            `Site: ${SITE_URL}`
        ].join('\n'),
        html: `
            <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#111;">
                <h1 style="margin:0 0 16px;font-size:24px;">New early access lead</h1>
                <p style="margin:0 0 20px;color:#444;">A visitor joined the ${SITE_NAME} early access list.</p>
                <table style="width:100%;border-collapse:collapse;">
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Email</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeEmail}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Submitted</td><td style="padding:10px 0;border-top:1px solid #ddd;">${submittedAt}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">IP</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeIp}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">User-Agent</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeAgent}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Request ID</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeRequestId}</td></tr>
                </table>
                <p style="margin:20px 0 0;"><a href="${SITE_URL}" style="color:#0a66ff;text-decoration:none;">Open site</a></p>
            </div>
        `
    };
}

function buildSubscriberConfirmation(email) {
    const safeEmail = escapeHtml(email);
    return {
        subject: `${SITE_NAME} early access request received`,
        text: [
            `We received your early access request for ${SITE_NAME}.`,
            '',
            'We will use this address for product updates, pilot availability, and launch news.',
            '',
            `Submitted email: ${email}`,
            `Site: ${SITE_URL}`
        ].join('\n'),
        html: `
            <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#111;">
                <h1 style="margin:0 0 16px;font-size:24px;">You are on the Orbsurv list</h1>
                <p style="margin:0 0 12px;color:#444;">We received your early access request and will use this address for product updates, pilot availability, and launch news.</p>
                <p style="margin:0 0 24px;color:#444;"><strong>Submitted email:</strong> ${safeEmail}</p>
                <a href="${SITE_URL}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;border-radius:6px;">Visit Orbsurv</a>
            </div>
        `
    };
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');

    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    let body;
    try {
        body = await parseBody(req);
    } catch {
        return res.status(413).json({ success: false, error: 'Request body too large' });
    }

    const { email, _hp_field } = body || {};
    const sanitizedEmail = String(email || '').trim().toLowerCase();
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    if (_hp_field && String(_hp_field).length > 0) {
        return res.status(200).json({ success: true, message: 'Request received.' });
    }

    if (!isValidEmail(sanitizedEmail)) {
        return res.status(400).json({ success: false, error: 'Invalid email address' });
    }

    const ip = getClientIp(req);
    if (isRateLimited(ip)) {
        return res.status(429).json({ success: false, error: 'Too many signup attempts. Please try again later.' });
    }

    const transporter = createTransporter();
    if (!transporter || !CONTACT_EMAIL) {
        console.error(`Subscribe misconfigured [${requestId}]`);
        return res.status(503).json({
            success: false,
            error: 'Lead capture is not configured yet. Set EMAIL_USER and EMAIL_PASS on the deployment.'
        });
    }

    const userAgent = req.headers['user-agent'] || 'unknown';
    const notification = buildLeadNotification({
        email: sanitizedEmail,
        ip,
        userAgent,
        requestId
    });
    const confirmation = buildSubscriberConfirmation(sanitizedEmail);

    try {
        await transporter.sendMail({
            from: process.env.MAIL_FROM || process.env.EMAIL_USER || process.env.SMTP_USER,
            to: CONTACT_EMAIL,
            replyTo: sanitizedEmail,
            subject: notification.subject,
            text: notification.text,
            html: notification.html
        });

        try {
            await transporter.sendMail({
                from: process.env.MAIL_FROM || process.env.EMAIL_USER || process.env.SMTP_USER,
                to: sanitizedEmail,
                subject: confirmation.subject,
                text: confirmation.text,
                html: confirmation.html
            });
        } catch (confirmationError) {
            console.warn(`Subscriber confirmation failed [${requestId}]`, confirmationError);
        }

        return res.status(200).json({
            success: true,
            message: 'Request received. We will contact you with early access updates.'
        });
    } catch (error) {
        console.error(`Subscribe delivery failed [${requestId}]`, error);
        return res.status(500).json({ success: false, error: 'Unable to record your request right now. Please try again shortly.' });
    }
};
