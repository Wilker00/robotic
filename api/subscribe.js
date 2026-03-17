const {
    CONTACT_EMAIL,
    SITE_NAME,
    SITE_URL,
    buildUnsubscribeUrl,
    createTransporter,
    escapeHtml,
    getClientIp,
    getMailFromAddress,
    isValidEmail,
    parseBody,
    sendErrorResponse,
    sendSuccessResponse
} = require('./_lib/shared');

const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = 5;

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

function buildSubscriberConfirmation(email, unsubscribeUrl) {
    const safeEmail = escapeHtml(email);
    const unsubscribeText = unsubscribeUrl
        ? `Manage email preferences: ${unsubscribeUrl}`
        : `To stop future updates, email ${CONTACT_EMAIL || 'contact@orbsurv.com'}.`;
    const unsubscribeHtml = unsubscribeUrl
        ? `<p style="margin:20px 0 0;color:#444;">If you no longer want updates, <a href="${escapeHtml(unsubscribeUrl)}" style="color:#0a66ff;text-decoration:none;">unsubscribe here</a>.</p>`
        : `<p style="margin:20px 0 0;color:#444;">To stop future updates, email <a href="mailto:${escapeHtml(CONTACT_EMAIL || 'contact@orbsurv.com')}" style="color:#0a66ff;text-decoration:none;">${escapeHtml(CONTACT_EMAIL || 'contact@orbsurv.com')}</a>.</p>`;

    return {
        subject: `${SITE_NAME} early access request received`,
        text: [
            `We received your early access request for ${SITE_NAME}.`,
            '',
            'We will use this address for product updates, pilot availability, and launch news.',
            '',
            `Submitted email: ${email}`,
            unsubscribeText,
            `Site: ${SITE_URL}`
        ].join('\n'),
        html: `
            <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#111;">
                <h1 style="margin:0 0 16px;font-size:24px;">You are on the Orbsurv list</h1>
                <p style="margin:0 0 12px;color:#444;">We received your early access request and will use this address for product updates, pilot availability, and launch news.</p>
                <p style="margin:0 0 24px;color:#444;"><strong>Submitted email:</strong> ${safeEmail}</p>
                <a href="${SITE_URL}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;border-radius:6px;">Visit Orbsurv</a>
                ${unsubscribeHtml}
            </div>
        `
    };
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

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

    const { email, _hp_field } = body || {};
    const sanitizedEmail = String(email || '').trim().toLowerCase();

    if (_hp_field && String(_hp_field).length > 0) {
        return sendSuccessResponse(res, {}, 'Request received.');
    }

    if (!isValidEmail(sanitizedEmail)) {
        return sendErrorResponse(res, 400, 'Invalid email address', requestId);
    }

    const ip = getClientIp(req);
    if (isRateLimited(ip)) {
        return sendErrorResponse(res, 429, 'Too many signup attempts. Please try again later.', requestId);
    }

    const transporter = createTransporter();
    if (!transporter || !CONTACT_EMAIL) {
        console.error(`Subscribe misconfigured [${requestId}]`);
        return sendErrorResponse(
            res,
            503,
            'Lead capture is not configured yet. Set CONTACT_EMAIL plus either EMAIL_USER/EMAIL_PASS or SMTP_* on the deployment.',
            requestId
        );
    }

    const userAgent = req.headers['user-agent'] || 'unknown';
    const notification = buildLeadNotification({
        email: sanitizedEmail,
        ip,
        userAgent,
        requestId
    });
    const unsubscribeUrl = buildUnsubscribeUrl(sanitizedEmail);
    const confirmation = buildSubscriberConfirmation(sanitizedEmail, unsubscribeUrl);

    try {
        await transporter.sendMail({
            from: getMailFromAddress(),
            to: CONTACT_EMAIL,
            replyTo: sanitizedEmail,
            subject: notification.subject,
            text: notification.text,
            html: notification.html
        });

        try {
            await transporter.sendMail({
                from: getMailFromAddress(),
                to: sanitizedEmail,
                subject: confirmation.subject,
                text: confirmation.text,
                html: confirmation.html
            });
        } catch (confirmationError) {
            console.warn(`Subscriber confirmation failed [${requestId}]`, confirmationError);
        }

        return sendSuccessResponse(res, {}, 'Request received. We will contact you with early access updates.');
    } catch (error) {
        console.error(`Subscribe delivery failed [${requestId}]`, error);
        return sendErrorResponse(res, 500, 'Unable to record your request right now. Please try again shortly.', requestId);
    }
};
