const {
    CONTACT_EMAIL,
    LEAD_NOTIFICATION_EMAIL,
    createTransporter,
    getSupabaseClient,
    getSupabaseConfig,
    LEADS_TABLE,
    getTransportConfig
} = require('./_lib/shared');

module.exports = async function handler(req, res) {
    res.setHeader('Cache-Control', 'no-store');

    if (req.method !== 'GET') {
        return res.status(405).json({
            success: false,
            error: 'Method not allowed',
            timestamp: new Date().toISOString()
        });
    }

    const health = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        environment: process.env.VERCEL_ENV || process.env.NODE_ENV || 'production',
        services: {
            api: { status: 'ok', message: 'Serverless routes are reachable' },
            storage: { status: 'disabled', message: 'Supabase lead storage is not configured' },
            email: { status: 'disabled', message: 'Mail transport is not configured' },
            contact: { status: CONTACT_EMAIL ? 'ok' : 'degraded', message: CONTACT_EMAIL ? 'Contact inbox configured' : 'CONTACT_EMAIL is not configured' },
            leadNotifications: {
                status: LEAD_NOTIFICATION_EMAIL ? 'ok' : 'degraded',
                message: LEAD_NOTIFICATION_EMAIL ? 'Lead notification inbox configured' : 'LEAD_NOTIFICATION_EMAIL is not configured'
            },
            unsubscribe: { status: process.env.UNSUBSCRIBE_SECRET ? 'ok' : 'degraded', message: process.env.UNSUBSCRIBE_SECRET ? 'Unsubscribe signing is configured' : 'UNSUBSCRIBE_SECRET is not configured' }
        }
    };

    const supabase = getSupabaseClient();
    const supabaseConfig = getSupabaseConfig();
    if (supabase && supabaseConfig) {
        try {
            const { error } = await supabase.from(LEADS_TABLE).select('id', { head: true, count: 'exact' });
            if (error) throw error;
            health.services.storage = { status: 'ok', message: `Supabase lead storage verified (${LEADS_TABLE})` };
        } catch (error) {
            health.status = 'degraded';
            health.services.storage = { status: 'error', message: error.message };
        }
    } else {
        health.status = 'degraded';
    }

    const transporter = createTransporter();

    if (transporter && getTransportConfig()) {
        try {
            await transporter.verify();
            health.services.email = { status: 'ok', message: 'Mail transport verified' };
        } catch (error) {
            health.status = 'degraded';
            health.services.email = { status: 'error', message: error.message };
        }
    } else {
        health.status = 'degraded';
    }

    if (!CONTACT_EMAIL || !process.env.UNSUBSCRIBE_SECRET || !LEAD_NOTIFICATION_EMAIL || !supabaseConfig) {
        health.status = 'degraded';
    }

    return res.status(200).json(health);
};
