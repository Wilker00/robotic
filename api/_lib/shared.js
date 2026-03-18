const crypto = require('crypto');
const nodemailer = require('nodemailer');
const { createClient } = require('@supabase/supabase-js');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UNSUBSCRIBE_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30;
const SITE_NAME = 'Orbsurv';
const SITE_URL = String(process.env.SITE_URL || 'https://orbsurv.com').replace(/\/$/, '');
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || process.env.LEAD_NOTIFICATION_EMAIL || process.env.ZOHO_SMTP_USER || process.env.SMTP_USER || process.env.EMAIL_USER || '';
const LEAD_NOTIFICATION_EMAIL = process.env.LEAD_NOTIFICATION_EMAIL || CONTACT_EMAIL;
const LEADS_TABLE = process.env.SUPABASE_LEADS_TABLE || 'leads';

function getClientIp(req) {
    const forwardedFor = req.headers['x-forwarded-for'];

    if (typeof forwardedFor === 'string' && forwardedFor.length > 0) {
        return forwardedFor.split(',')[0].trim();
    }

    if (Array.isArray(forwardedFor) && forwardedFor.length > 0) {
        return String(forwardedFor[0]).trim();
    }

    return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function isValidEmail(email) {
    if (!email || typeof email !== 'string') return false;
    if (email.length > 254) return false;
    return EMAIL_REGEX.test(email);
}

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function getMailFromAddress() {
    return process.env.MAIL_FROM || process.env.ZOHO_SMTP_USER || process.env.SMTP_USER || process.env.EMAIL_USER || '';
}

function getTransportConfig() {
    if (process.env.ZOHO_SMTP_USER && process.env.ZOHO_SMTP_PASS) {
        const port = Number(process.env.ZOHO_SMTP_PORT || 465);

        return {
            host: process.env.ZOHO_SMTP_HOST || 'smtp.zoho.com',
            port,
            secure: String(process.env.ZOHO_SMTP_SECURE || '').toLowerCase() === 'true' || port === 465,
            auth: {
                user: process.env.ZOHO_SMTP_USER,
                pass: process.env.ZOHO_SMTP_PASS
            }
        };
    }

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

function getSupabaseConfig() {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
        return null;
    }

    return {
        url: process.env.SUPABASE_URL,
        serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
        table: LEADS_TABLE
    };
}

function getSupabaseClient() {
    const config = getSupabaseConfig();
    if (!config) return null;

    const cached = globalThis.__orbsurvSupabase;
    if (cached && cached.url === config.url && cached.key === config.serviceRoleKey) {
        return cached.client;
    }

    const client = createClient(config.url, config.serviceRoleKey, {
        auth: {
            persistSession: false,
            autoRefreshToken: false
        }
    });

    globalThis.__orbsurvSupabase = {
        url: config.url,
        key: config.serviceRoleKey,
        client
    };

    return client;
}

function getUnsubscribeSecret() {
    return process.env.UNSUBSCRIBE_SECRET || '';
}

function createUnsubscribeToken(email, timestamp) {
    const secret = getUnsubscribeSecret();
    if (!secret) return null;

    return crypto
        .createHmac('sha256', secret)
        .update(`${email}|${timestamp}`)
        .digest('hex');
}

function isValidUnsubscribeToken(email, timestamp, token) {
    if (!email || !timestamp || !token) return false;

    const ts = Number(timestamp);
    if (!Number.isFinite(ts)) return false;

    const age = Date.now() - ts;
    if (age < -300000 || age > UNSUBSCRIBE_TOKEN_TTL_MS) return false;

    const expected = createUnsubscribeToken(email, ts);
    if (!expected || expected.length !== token.length) return false;

    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(token));
}

function buildUnsubscribeUrl(email) {
    if (!isValidEmail(email)) return null;

    const ts = Date.now();
    const sig = createUnsubscribeToken(email, ts);
    if (!sig) return null;

    const params = new URLSearchParams({
        email,
        ts: String(ts),
        sig
    });

    return `${SITE_URL}/unsubscribe?${params.toString()}`;
}

function renderUnsubscribeResponse(message) {
    const safeMessage = escapeHtml(message);

    return `
        <!DOCTYPE html>
        <html lang="en">
        <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <title>Unsubscribe - Orbsurv</title>
            <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
            <style>
                body {
                    font-family: 'Inter', sans-serif;
                    padding: 40px;
                    text-align: center;
                    background: #050505;
                    color: #e0e0e0;
                    display: flex;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    min-height: 80vh;
                    margin: 0;
                }
                .container {
                    max-width: 500px;
                    padding: 32px;
                    border: 1px solid #222;
                    border-radius: 8px;
                    background: #0a0a0a;
                }
                h1 {
                    font-size: 1.5rem;
                    letter-spacing: -0.02em;
                    margin-bottom: 16px;
                    color: #fff;
                }
                p {
                    line-height: 1.6;
                    color: #b3b3b3;
                    margin-bottom: 32px;
                }
                .btn {
                    display: inline-block;
                    padding: 12px 24px;
                    background: #fff;
                    color: #000;
                    text-decoration: none;
                    font-weight: 600;
                    font-size: 0.9rem;
                    border-radius: 4px;
                }
            </style>
        </head>
        <body>
            <div class="container">
                <h1>${SITE_NAME}</h1>
                <p>${safeMessage}</p>
                <a href="/" class="btn">Return to Site</a>
            </div>
        </body>
        </html>
    `;
}

async function parseBody(req, maxBytes = 1024 * 1024) {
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

            if (data.length > maxBytes) {
                const error = new Error('Request body too large');
                error.statusCode = 413;
                reject(error);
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

function sendErrorResponse(res, statusCode, message, requestId = null) {
    const payload = {
        success: false,
        error: message,
        timestamp: new Date().toISOString()
    };

    if (requestId) payload.requestId = requestId;
    return res.status(statusCode).json(payload);
}

function sendSuccessResponse(res, data = {}, message = null, statusCode = 200) {
    const payload = {
        success: true,
        ...data,
        timestamp: new Date().toISOString()
    };

    if (message) payload.message = message;
    return res.status(statusCode).json(payload);
}

module.exports = {
    CONTACT_EMAIL,
    LEAD_NOTIFICATION_EMAIL,
    LEADS_TABLE,
    SITE_NAME,
    SITE_URL,
    buildUnsubscribeUrl,
    createTransporter,
    escapeHtml,
    getClientIp,
    getMailFromAddress,
    getSupabaseClient,
    getSupabaseConfig,
    getTransportConfig,
    isValidEmail,
    isValidUnsubscribeToken,
    parseBody,
    renderUnsubscribeResponse,
    sendErrorResponse,
    sendSuccessResponse
};
