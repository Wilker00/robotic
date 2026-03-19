const crypto = require('crypto');
const net = require('net');
const nodemailer = require('nodemailer');
const { createClient } = require('@supabase/supabase-js');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UNSUBSCRIBE_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30;
const SITE_NAME = 'Orbsurv';
const SITE_URL = String(process.env.SITE_URL || 'https://orbsurv.com').replace(/\/$/, '');
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || process.env.LEAD_NOTIFICATION_EMAIL || process.env.ZOHO_SMTP_USER || process.env.SMTP_USER || process.env.EMAIL_USER || '';
const HEALTHCHECK_TOKEN = process.env.HEALTHCHECK_TOKEN || '';
const LEAD_NOTIFICATION_EMAIL = process.env.LEAD_NOTIFICATION_EMAIL || CONTACT_EMAIL;
const LEADS_TABLE = process.env.SUPABASE_LEADS_TABLE || 'leads';
const RATE_LIMIT_EVENTS_TABLE = process.env.SUPABASE_RATE_LIMIT_TABLE || 'lead_rate_limit_events';

function getHeaderValue(req, headerName) {
    const value = req.headers[headerName];

    if (typeof value === 'string') return value;
    if (Array.isArray(value) && value.length > 0) return String(value[0]);
    return '';
}

function normalizeIpCandidate(value) {
    const candidate = String(value || '').trim();
    if (!candidate) return '';

    const withoutPort = candidate.startsWith('[')
        ? candidate.replace(/^\[([^\]]+)\](?::\d+)?$/, '$1')
        : candidate.replace(/:\d+$/, '');

    return net.isIP(withoutPort) ? withoutPort : '';
}

function getClientIp(req) {
    const directHeaders = [
        'x-vercel-forwarded-for',
        'cf-connecting-ip',
        'fastly-client-ip',
        'true-client-ip',
        'fly-client-ip',
        'x-real-ip'
    ];

    for (const headerName of directHeaders) {
        const ip = normalizeIpCandidate(getHeaderValue(req, headerName));
        if (ip) return ip;
    }

    const forwardedFor = getHeaderValue(req, 'x-forwarded-for');

    if (typeof forwardedFor === 'string' && forwardedFor.length > 0) {
        const ip = forwardedFor
            .split(',')
            .map(normalizeIpCandidate)
            .find(Boolean);
        if (ip) return ip;
    }

    return normalizeIpCandidate(req.socket && req.socket.remoteAddress) || 'unknown';
}

function hasValidHealthcheckToken(req) {
    if (!HEALTHCHECK_TOKEN) return false;

    const bearer = getHeaderValue(req, 'authorization').match(/^Bearer\s+(.+)$/i);
    const presentedToken =
        (bearer && bearer[1]) ||
        getHeaderValue(req, 'x-health-token') ||
        (req.query && typeof req.query.token === 'string' ? req.query.token : '');

    if (!presentedToken || presentedToken.length !== HEALTHCHECK_TOKEN.length) {
        return false;
    }

    return crypto.timingSafeEqual(Buffer.from(presentedToken), Buffer.from(HEALTHCHECK_TOKEN));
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
    const parseJsonString = (value) => {
        try {
            return JSON.parse(value);
        } catch {
            return {};
        }
    };

    if (Buffer.isBuffer(req.body)) {
        return parseJsonString(req.body.toString('utf8'));
    }

    if (ArrayBuffer.isView(req.body)) {
        return parseJsonString(Buffer.from(req.body.buffer, req.body.byteOffset, req.body.byteLength).toString('utf8'));
    }

    if (req.body && typeof req.body === 'object') return req.body;

    if (typeof req.body === 'string') {
        return parseJsonString(req.body);
    }

    if (typeof req.rawBody === 'string') {
        return parseJsonString(req.rawBody);
    }

    if (Buffer.isBuffer(req.rawBody)) {
        return parseJsonString(req.rawBody.toString('utf8'));
    }

    if (ArrayBuffer.isView(req.rawBody)) {
        return parseJsonString(Buffer.from(req.rawBody.buffer, req.rawBody.byteOffset, req.rawBody.byteLength).toString('utf8'));
    }

    if (typeof req.on !== 'function') {
        return {};
    }

    const raw = await new Promise((resolve, reject) => {
        let data = '';
        let ended = false;

        req.on('data', (chunk) => {
            if (ended) return;
            data += chunk;

            if (data.length > maxBytes) {
                ended = true;
                const error = new Error('Request body too large');
                error.statusCode = 413;
                reject(error);
            }
        });

        req.on('end', () => {
            if (ended) return;
            ended = true;
            resolve(data);
        });
        req.on('error', reject);
    });

    if (!raw) return {};

    return parseJsonString(raw);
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
    HEALTHCHECK_TOKEN,
    LEAD_NOTIFICATION_EMAIL,
    LEADS_TABLE,
    RATE_LIMIT_EVENTS_TABLE,
    SITE_NAME,
    SITE_URL,
    buildUnsubscribeUrl,
    createTransporter,
    escapeHtml,
    getClientIp,
    getHeaderValue,
    getMailFromAddress,
    getSupabaseClient,
    getSupabaseConfig,
    getTransportConfig,
    hasValidHealthcheckToken,
    isValidEmail,
    isValidUnsubscribeToken,
    parseBody,
    renderUnsubscribeResponse,
    sendErrorResponse,
    sendSuccessResponse
};
