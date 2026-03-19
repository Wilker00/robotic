require('dotenv').config();

const required = [
    'SITE_URL',
    'CONTACT_EMAIL',
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'UNSUBSCRIBE_SECRET'
];

const mailOptionZoho = ['ZOHO_SMTP_USER', 'ZOHO_SMTP_PASS'];
const mailOptionA = ['EMAIL_USER', 'EMAIL_PASS'];
const mailOptionB = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS'];

function isSet(key) {
    const value = process.env[key];
    return typeof value === 'string' && value.trim().length > 0;
}

function status(label, ok, detail = '') {
    const mark = ok ? 'OK' : 'MISSING';
    console.log(`${mark} ${label}${detail ? ` - ${detail}` : ''}`);
}

let hasErrors = false;

console.log('Orbsurv deploy env check');
console.log('');

for (const key of required) {
    const ok = isSet(key);
    status(key, ok);
    if (!ok) hasErrors = true;
}

const hasMailZoho = mailOptionZoho.every(isSet);
const hasMailA = mailOptionA.every(isSet);
const hasMailB = mailOptionB.every(isSet);

status(
    'mail_transport',
    hasMailZoho || hasMailA || hasMailB,
    hasMailZoho
        ? 'using ZOHO_SMTP_*'
        : hasMailA
            ? 'using EMAIL_USER/EMAIL_PASS'
            : hasMailB
                ? 'using SMTP_*'
                : 'set ZOHO_SMTP_USER/ZOHO_SMTP_PASS or EMAIL_USER/EMAIL_PASS or SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS'
);

if (!(hasMailZoho || hasMailA || hasMailB)) {
    hasErrors = true;
}

const optional = ['HEALTHCHECK_TOKEN', 'RATE_LIMIT_SALT', 'LEAD_NOTIFICATION_EMAIL', 'MAIL_FROM', 'ALLOWED_ORIGINS', 'ZOHO_SMTP_HOST', 'ZOHO_SMTP_PORT', 'ZOHO_SMTP_SECURE', 'SMTP_SECURE', 'SUPABASE_LEADS_TABLE', 'SUPABASE_RATE_LIMIT_TABLE'];
console.log('');
console.log('Optional');
for (const key of optional) {
    status(key, isSet(key), isSet(key) ? 'set' : 'not set');
}

if (hasErrors) {
    console.log('');
    console.log('Deploy config is incomplete.');
    process.exit(1);
}

console.log('');
console.log('Deploy config looks ready.');
