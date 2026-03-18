const {
    CONTACT_EMAIL,
    SITE_NAME,
    createTransporter,
    escapeHtml,
    getClientIp,
    getMailFromAddress,
    isValidEmail,
    isValidUnsubscribeToken,
    parseBody,
    renderUnsubscribeResponse,
    sendErrorResponse,
    sendSuccessResponse
} = require('./_lib/shared');

const FALLBACK_CONTACT_EMAIL = CONTACT_EMAIL || 'kiffsimon@orbsurv.com';

function buildUnsubscribeNotification({ email, ip, userAgent, requestId }) {
    const submittedAt = new Date().toISOString();
    const safeEmail = escapeHtml(email);
    const safeIp = escapeHtml(ip);
    const safeUserAgent = escapeHtml(userAgent || 'unknown');
    const safeRequestId = escapeHtml(requestId);

    return {
        subject: `[${SITE_NAME}] Unsubscribe request`,
        text: [
            'A subscriber asked to stop receiving outreach.',
            '',
            `Email: ${email}`,
            `Submitted: ${submittedAt}`,
            `IP: ${ip}`,
            `User-Agent: ${userAgent || 'unknown'}`,
            `Request ID: ${requestId}`
        ].join('\n'),
        html: `
            <div style="font-family:Inter,Arial,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#111;">
                <h1 style="margin:0 0 16px;font-size:24px;">Unsubscribe request</h1>
                <p style="margin:0 0 20px;color:#444;">A subscriber asked to stop receiving future outreach.</p>
                <table style="width:100%;border-collapse:collapse;">
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Email</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeEmail}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Submitted</td><td style="padding:10px 0;border-top:1px solid #ddd;">${submittedAt}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">IP</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeIp}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">User-Agent</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeUserAgent}</td></tr>
                    <tr><td style="padding:10px 0;border-top:1px solid #ddd;font-weight:600;">Request ID</td><td style="padding:10px 0;border-top:1px solid #ddd;">${safeRequestId}</td></tr>
                </table>
            </div>
        `
    };
}

async function sendUnsubscribeNotification({ email, ip, userAgent, requestId }) {
    const transporter = createTransporter();

    if (!transporter || !CONTACT_EMAIL) {
        return {
            ok: false,
            statusCode: 503,
            message: `We could not process the request automatically. Please email ${FALLBACK_CONTACT_EMAIL} from the address you want removed.`
        };
    }

    const notification = buildUnsubscribeNotification({
        email,
        ip,
        userAgent,
        requestId
    });

    try {
        await transporter.sendMail({
            from: getMailFromAddress(),
            to: CONTACT_EMAIL,
            replyTo: email,
            subject: notification.subject,
            text: notification.text,
            html: notification.html
        });

        return {
            ok: true,
            message: 'Your unsubscribe request has been received and will be applied to future outreach.'
        };
    } catch (error) {
        console.error(`Unsubscribe delivery failed [${requestId}]`, error);

        return {
            ok: false,
            statusCode: 500,
            message: `We could not process the request automatically. Please email ${FALLBACK_CONTACT_EMAIL} from the address you want removed.`
        };
    }
}

async function handleUnsubscribe({ email, ts, token, req, res, requestId, wantsHtml }) {
    const sanitizedEmail = String(email || '').trim().toLowerCase();
    const genericMessage = 'If this email exists in our system, the unsubscribe request has been recorded.';
    const isTokenValid = isValidEmail(sanitizedEmail) && isValidUnsubscribeToken(sanitizedEmail, ts, token);

    if (!isTokenValid) {
        if (wantsHtml) {
            return res.status(400).send(renderUnsubscribeResponse('Invalid or expired unsubscribe link. Please contact us if you need help.'));
        }

        return sendSuccessResponse(res, {}, genericMessage);
    }

    const result = await sendUnsubscribeNotification({
        email: sanitizedEmail,
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || 'unknown',
        requestId
    });

    if (wantsHtml) {
        return res.status(result.ok ? 200 : result.statusCode).send(renderUnsubscribeResponse(result.message));
    }

    if (result.ok) {
        return sendSuccessResponse(res, {}, genericMessage);
    }

    return sendErrorResponse(res, result.statusCode, result.message, requestId);
}

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');

    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    if (req.method === 'GET') {
        const { email, ts, sig, token } = req.query || {};

        return handleUnsubscribe({
            email,
            ts,
            token: sig || token,
            req,
            res,
            requestId,
            wantsHtml: true
        });
    }

    if (req.method === 'POST') {
        let body;

        try {
            body = await parseBody(req);
        } catch (error) {
            if (error && error.statusCode === 413) {
                return sendErrorResponse(res, 413, 'Request body too large', requestId);
            }

            return sendErrorResponse(res, 400, 'Invalid request body', requestId);
        }

        const { email, ts, sig, token } = body || {};

        return handleUnsubscribe({
            email,
            ts,
            token: sig || token,
            req,
            res,
            requestId,
            wantsHtml: false
        });
    }

    return sendErrorResponse(res, 405, 'Method not allowed', requestId);
};
