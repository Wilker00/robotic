require('dotenv').config();

const required = [
    'SITE_URL',
    'CONTACT_EMAIL',
    'UNSUBSCRIBE_SECRET'
];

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

const hasMailA = mailOptionA.every(isSet);
const hasMailB = mailOptionB.every(isSet);

status(
    'mail_transport',
    hasMailA || hasMailB,
    hasMailA ? 'using EMAIL_USER/EMAIL_PASS' : hasMailB ? 'using SMTP_*' : 'set EMAIL_USER/EMAIL_PASS or SMTP_HOST/SMTP_PORT/SMTP_USER/SMTP_PASS'
);

if (!(hasMailA || hasMailB)) {
    hasErrors = true;
}

const optional = ['MAIL_FROM', 'ALLOWED_ORIGINS', 'SMTP_SECURE'];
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
