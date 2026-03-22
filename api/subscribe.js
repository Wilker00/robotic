const crypto = require('crypto');

const {
    escapeHtml,
    LEAD_NOTIFICATION_EMAIL,
    LEADS_TABLE,
    RATE_LIMIT_EVENTS_TABLE,
    SITE_NAME,
    SITE_URL,
    createTransporter,
    getClientIp,
    getMailFromAddress,
    getSupabaseClient,
    isValidEmail,
    parseBody,
    sendErrorResponse,
    sendSuccessResponse
} = require('./_lib/shared');

const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX_PER_IP = 5;
const EMAIL_RATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const RATE_MAX_PER_EMAIL = 8;
const MAX_NAME_LENGTH = 120;
const MAX_MESSAGE_LENGTH = 2000;
const MAX_SOURCE_LENGTH = 80;
const MIN_FORM_SUBMIT_MS = 2500;
const MAX_FORM_AGE_MS = 1000 * 60 * 60 * 24 * 7;
const RATE_LIMIT_SALT = process.env.RATE_LIMIT_SALT || process.env.UNSUBSCRIBE_SECRET || 'orbsurv-rate-limit';

function isRateLimited(scope, key, windowMs, max) {
    const now = Date.now();
    const stores = globalThis.__orbsurvSubscribeRateLimit || (globalThis.__orbsurvSubscribeRateLimit = new Map());
    const store = stores.get(scope) || new Map();
    const entry = store.get(key);

    if (!entry || now - entry.start > windowMs) {
        store.set(key, { start: now, count: 1 });
        stores.set(scope, store);
        return false;
    }

    entry.count += 1;
    store.set(key, entry);
    stores.set(scope, store);
    return entry.count > max;
}

function hashEmailForRateLimit(email) {
    return crypto.createHmac('sha256', RATE_LIMIT_SALT).update(email).digest('hex');
}

function hashIpForRateLimit(ip) {
    return crypto.createHmac('sha256', RATE_LIMIT_SALT).update(ip).digest('hex');
}

async function isDurablyRateLimited(supabase, scope, key, windowMs, max) {
    const bucketKey = scope === 'email' ? hashEmailForRateLimit(key) : hashIpForRateLimit(key);
    const threshold = new Date(Date.now() - windowMs).toISOString();

    const { count, error: countError } = await supabase
        .from(RATE_LIMIT_EVENTS_TABLE)
        .select('id', { count: 'exact', head: true })
        .eq('scope', scope)
        .eq('bucket_key', bucketKey)
        .gte('created_at', threshold);

    if (countError) {
        console.warn(`Durable rate-limit count failed [${scope}]`, countError);
        return null;
    }

    if ((count || 0) >= max) {
        return true;
    }

    const { error: insertError } = await supabase
        .from(RATE_LIMIT_EVENTS_TABLE)
        .insert([{ scope, bucket_key: bucketKey }]);

    if (insertError) {
        console.warn(`Durable rate-limit insert failed [${scope}]`, insertError);
        return null;
    }

    return false;
}

function normalizeText(value, maxLength) {
    const sanitized = String(value || '').trim().replace(/\s+/g, ' ');
    if (!sanitized) return '';
    return sanitized.slice(0, maxLength);
}

function isSingleTokenGibberish(value) {
    const token = String(value || '').trim();
    if (!token || /\s/.test(token) || token.length < 18) {
        return false;
    }

    const uppercase = (token.match(/[A-Z]/g) || []).length;
    const lowercase = (token.match(/[a-z]/g) || []).length;

    if (uppercase < 4 || lowercase < 4) {
        return false;
    }

    let transitions = 0;
    for (let index = 1; index < token.length; index += 1) {
        const prev = token[index - 1];
        const current = token[index];
        if ((/[a-z]/.test(prev) && /[A-Z]/.test(current)) || (/[A-Z]/.test(prev) && /[a-z]/.test(current))) {
            transitions += 1;
        }
    }

    return transitions >= 5;
}

function containsSpamLink(value) {
    return /(https?:\/\/|www\.|bit\.ly|tinyurl|t\.me|wa\.me)/i.test(String(value || ''));
}

function isLikelySpamLead({ name, message }) {
    return containsSpamLink(name)
        || containsSpamLink(message)
        || isSingleTokenGibberish(name)
        || isSingleTokenGibberish(message);
}

function hasValidFormTiming(startedAt, client) {
    if (client !== 'site-js') {
        return false;
    }

    const parsedStart = Number(startedAt);
    if (!Number.isFinite(parsedStart) || parsedStart <= 0) {
        return false;
    }

    const age = Date.now() - parsedStart;
    return age >= MIN_FORM_SUBMIT_MS && age <= MAX_FORM_AGE_MS;
}

function buildLeadNotification({ name, email, message, source, ip, userAgent, requestId, createdAt }) {
    const safeName = escapeHtml(name || 'N/A');
    const safeEmail = escapeHtml(email);
    const safeMessage = escapeHtml(message || 'N/A').replace(/\n/g, '<br>');
    const safeSource = escapeHtml(source);
    const safeIp = escapeHtml(ip);
    const safeAgent = escapeHtml(userAgent || 'unknown');
    const safeRequestId = escapeHtml(requestId);
    const safeCreatedAt = escapeHtml(createdAt);

    return {
        subject: `[${SITE_NAME}] New early access lead`,
        text: [
            'New early access lead received.',
            '',
            `Name: ${name || 'N/A'}`,
            `Email: ${email}`,
            `Message: ${message || 'N/A'}`,
            `Source: ${source}`,
            `Submitted: ${createdAt}`,
            `IP: ${ip}`,
            `User-Agent: ${userAgent || 'unknown'}`,
            `Request ID: ${requestId}`,
            '',
            `Site: ${SITE_URL}`
        ].join('\n'),
        html: `
            <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#111;">
                <h1 style="margin:0 0 16px;font-size:24px;">New early access lead</h1>
                <p style="margin:0 0 20px;color:#444;">A visitor submitted the ${SITE_NAME} lead form.</p>
                <table style="width:100%;border-collapse:collapse;">
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Name</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeName}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Email</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeEmail}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Message</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeMessage}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Source</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeSource}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Submitted</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeCreatedAt}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">IP</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeIp}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">User-Agent</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeAgent}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Request ID</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeRequestId}</td></tr>
                </table>
                <p style="margin:20px 0 0;"><a href="${SITE_URL}" style="color:#0a66ff;text-decoration:none;">Open site</a></p>
            </div>
        `
    };
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const requestId = req.requestId || `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    if (req.method !== 'POST') {
        return sendErrorResponse(res, 405, 'Method not allowed', requestId);
    }

    let body;
    try {
        body = await parseBody(req);
    } catch (error) {
        if (error && error.statusCode === 413) {
            return sendErrorResponse(res, 413, 'Request body too large', requestId);
        }

        return sendErrorResponse(res, 400, 'Invalid request body', requestId);
    }

    const { name, email, message, source, _hp_field, _form_started_at, _form_client } = body || {};
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const normalizedName = normalizeText(name, MAX_NAME_LENGTH);
    const normalizedMessage = normalizeText(message, MAX_MESSAGE_LENGTH);
    const normalizedSource = normalizeText(source, MAX_SOURCE_LENGTH) || 'website';

    if (_hp_field && String(_hp_field).length > 0) {
        return sendSuccessResponse(res, {}, 'Request received.');
    }

    if (!hasValidFormTiming(_form_started_at, _form_client)) {
        console.warn(`Discarded suspicious lead [${requestId}] invalid form timing`, { source: normalizedSource });
        return sendSuccessResponse(res, {}, 'Request received.');
    }

    if (!isValidEmail(normalizedEmail)) {
        return sendErrorResponse(res, 400, 'Invalid email address', requestId);
    }

    if (String(name || '').trim().length > MAX_NAME_LENGTH) {
        return sendErrorResponse(res, 400, `Name must be ${MAX_NAME_LENGTH} characters or fewer.`, requestId);
    }

    if (String(message || '').trim().length > MAX_MESSAGE_LENGTH) {
        return sendErrorResponse(res, 400, `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`, requestId);
    }

    if (isLikelySpamLead({ name: normalizedName, message: normalizedMessage })) {
        console.warn(`Discarded suspicious lead [${requestId}] spam heuristic`, { source: normalizedSource });
        return sendSuccessResponse(res, {}, 'Request received.');
    }

    const ip = getClientIp(req);
    const supabase = getSupabaseClient();
    if (!supabase) {
        console.error(`Subscribe storage misconfigured [${requestId}]`);
        return sendErrorResponse(
            res,
            503,
            'Lead storage is not configured yet. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on the deployment.',
            requestId
        );
    }

    const durableIpLimit = ip !== 'unknown'
        ? await isDurablyRateLimited(supabase, 'ip', ip, RATE_WINDOW_MS, RATE_MAX_PER_IP)
        : null;
    if (durableIpLimit === true || (durableIpLimit === null && ip !== 'unknown' && isRateLimited('ip', ip, RATE_WINDOW_MS, RATE_MAX_PER_IP))) {
        return sendErrorResponse(res, 429, 'Too many signup attempts. Please try again later.', requestId);
    }

    const durableEmailLimit = await isDurablyRateLimited(supabase, 'email', normalizedEmail, EMAIL_RATE_WINDOW_MS, RATE_MAX_PER_EMAIL);
    if (durableEmailLimit === true || (durableEmailLimit === null && isRateLimited('email', hashEmailForRateLimit(normalizedEmail), EMAIL_RATE_WINDOW_MS, RATE_MAX_PER_EMAIL))) {
        return sendErrorResponse(res, 429, 'Too many requests for this address. Please try again later.', requestId);
    }

    const createdAt = new Date().toISOString();
    const lead = {
        name: normalizedName || null,
        email: normalizedEmail,
        message: normalizedMessage || null,
        source: normalizedSource
    };

    const { error: dbError } = await supabase.from(LEADS_TABLE).insert([lead]);

    if (dbError) {
        console.error(`Lead insert failed [${requestId}]`, dbError);
        return sendErrorResponse(res, 500, 'Unable to save your request right now. Please try again shortly.', requestId);
    }

    const transporter = createTransporter();
    if (transporter && LEAD_NOTIFICATION_EMAIL) {
        const userAgent = req.headers['user-agent'] || 'unknown';
        const notification = buildLeadNotification({
            name: normalizedName,
            email: normalizedEmail,
            message: normalizedMessage,
            source: normalizedSource,
            ip,
            userAgent,
            requestId,
            createdAt
        });

        try {
            await transporter.sendMail({
                from: getMailFromAddress(),
                to: LEAD_NOTIFICATION_EMAIL,
                replyTo: normalizedEmail,
                subject: notification.subject,
                text: notification.text,
                html: notification.html
            });
        } catch (error) {
            console.error(`Lead notification failed [${requestId}]`, error);
        }
    } else {
        console.warn(`Lead notification skipped [${requestId}]`);
    }

    return sendSuccessResponse(res, {}, 'Request received. We will contact you with early access updates.');
};
