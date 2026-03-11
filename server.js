const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const compression = require('compression');
const nodemailer = require('nodemailer');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
require('dotenv').config();

const app = express();
app.disable('x-powered-by');
// So `req.ip` and rate limiting work correctly behind reverse proxies (Vercel, Nginx, etc.).
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;
const NODE_ENV = process.env.NODE_ENV || 'development';
const SITE_URL = process.env.SITE_URL || (NODE_ENV === 'production' ? 'https://orbsurv.com' : `http://localhost:${PORT}`);
const PUBLIC_DIR = NODE_ENV === 'production' ? path.join(__dirname, 'dist') : path.join(__dirname, 'public');
const SOURCE_PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'newsletter.db');
const UNSUBSCRIBE_SECRET = process.env.UNSUBSCRIBE_SECRET || '';
const UNSUBSCRIBE_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 30;
let unsubscribeFallbackSecret = null;

function getEmailTransportConfig() {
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

function getMailFromAddress() {
    return process.env.MAIL_FROM || process.env.EMAIL_USER || process.env.SMTP_USER || '';
}

// ============================================================================
// CONFIGURATION & VALIDATION
// ============================================================================

/**
 * Validate environment variables and provide helpful error messages
 */
function validateEnvironment() {
    const warnings = [];
    const errors = [];

    if (NODE_ENV === 'production') {
        if (!process.env.SITE_URL) {
            warnings.push('SITE_URL not set - using default production URL');
        }
        if (!process.env.UNSUBSCRIBE_SECRET) {
            errors.push('UNSUBSCRIBE_SECRET not set - required in production for secure unsubscribe links');
        }
    }

    if (!getEmailTransportConfig()) {
        warnings.push('Email credentials not set - email functionality will be disabled');
    }

    if (!process.env.UNSUBSCRIBE_SECRET && NODE_ENV !== 'production') {
        warnings.push('UNSUBSCRIBE_SECRET not set - using an ephemeral key (links expire on restart)');
    }

    if (warnings.length > 0) {
        console.warn('Environment warnings:');
        warnings.forEach(w => console.warn(`  - ${w}`));
    }

    if (errors.length > 0) {
        console.error('Environment errors:');
        errors.forEach(e => console.error(`  - ${e}`));
        process.exit(1);
    }
}

validateEnvironment();

// ============================================================================
// MIDDLEWARE SETUP
// ============================================================================

// Security headers
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://fonts.cdnfonts.com"],
            fontSrc: ["'self'", "https://fonts.gstatic.com", "https://fonts.cdnfonts.com"],
            // 'wasm-unsafe-eval' allows WebAssembly compilation (TF.js / ONNX Runtime) without full eval access
            scriptSrc: ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", "https://unpkg.com", "https://cdnjs.cloudflare.com", "https://cdn.jsdelivr.net", "https://docs.opencv.org", "https://esm.sh", "blob:"],
            workerSrc: ["'self'", "blob:"],
            imgSrc: ["'self'", "data:", "https:", "blob:"],
            connectSrc: ["'self'", "https://storage.googleapis.com", "https://tfhub.dev", "https://cdn.jsdelivr.net", "https://huggingface.co", ...(NODE_ENV === 'development' ? ["ws://localhost:*"] : [])],
            mediaSrc: ["'self'", "blob:", "data:"],
        },
    },
    crossOriginEmbedderPolicy: false,
}));

// Compression
app.use(compression());

// CORS configuration
const corsOptions = {
    origin: function (origin, callback) {
        if (NODE_ENV === 'development') {
            // Allow all origins in development
            callback(null, true);
        } else {
            // In production, allow specific origins
            const normalizeOrigin = (value) => String(value || '').trim().replace(/\/$/, '');
            const allowedOrigins = process.env.ALLOWED_ORIGINS
                ? process.env.ALLOWED_ORIGINS.split(',').map(normalizeOrigin).filter(Boolean)
                : [normalizeOrigin(SITE_URL)];

            const normalizedOrigin = normalizeOrigin(origin);
            if (!origin || allowedOrigins.includes(normalizedOrigin)) {
                callback(null, true);
            } else {
                callback(new Error('Not allowed by CORS'));
            }
        }
    },
    credentials: true,
    optionsSuccessStatus: 200
};
app.use(cors(corsOptions));

// Body parsing with size limits - Increased for base64 images
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// Static files
app.use(express.static(PUBLIC_DIR, {
    maxAge: NODE_ENV === 'production' ? '1d' : '0',
    etag: true,
    index: 'index.html',
    dotfiles: 'ignore'
}));

// ============================================================================
// RATE LIMITING
// ============================================================================

const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100, // Limit each IP to 100 requests per windowMs
    message: 'Too many requests from this IP, please try again later.',
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res, _next, options) => {
        return res.status(options.statusCode || 429).json({
            success: false,
            error: options.message,
            timestamp: new Date().toISOString(),
            requestId: req.requestId || null
        });
    },
});

const subscribeLimiter = rateLimit({
    windowMs: 60 * 60 * 1000, // 1 hour
    max: 5, // Limit each IP to 5 subscription attempts per hour
    message: 'Too many subscription attempts, please try again later.',
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res, _next, options) => {
        return res.status(options.statusCode || 429).json({
            success: false,
            error: options.message,
            timestamp: new Date().toISOString(),
            requestId: req.requestId || null
        });
    },
});

app.use('/api/', apiLimiter);
app.use('/api/subscribe', subscribeLimiter);

// ============================================================================
// REQUEST LOGGING
// ============================================================================

const requestLogger = (req, res, next) => {
    const start = Date.now();
    const requestId = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    req.requestId = requestId;

    res.on('finish', () => {
        const duration = Date.now() - start;
        const logEntry = {
            requestId,
            method: req.method,
            path: req.path,
            status: res.statusCode,
            duration: `${duration}ms`,
            ip: req.ip || req.connection.remoteAddress,
            timestamp: new Date().toISOString()
        };

        if (NODE_ENV === 'development') {
            console.log(`[${logEntry.timestamp}] ${logEntry.method} ${logEntry.path} ${logEntry.status} - ${logEntry.duration}`);
        } else {
            // In production, you might want to log to a file or service
            console.log(JSON.stringify(logEntry));
        }
    });

    next();
};

app.use(requestLogger);

// ============================================================================
// DATABASE SETUP
// ============================================================================

let db;
let dbReady = false;

function initDatabase() {
    return new Promise((resolve, reject) => {
        try {
            fs.mkdirSync(DATA_DIR, { recursive: true });
        } catch (error) {
            console.error('Error creating data directory:', error);
            reject(error);
            return;
        }

        db = new sqlite3.Database(DB_PATH, (err) => {
            if (err) {
                console.error('Error opening database:', err);
                reject(err);
                return;
            }

            // Enable WAL mode for better concurrency
            db.run('PRAGMA journal_mode = WAL;', (err) => {
                if (err) {
                    console.warn('Could not enable WAL mode:', err);
                }
            });

            // Create table if it doesn't exist
            db.run(`CREATE TABLE IF NOT EXISTS subscribers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                email TEXT UNIQUE NOT NULL,
                subscribed_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                active INTEGER DEFAULT 1
            )`, (err) => {
                if (err) {
                    console.error('Error creating table:', err);
                    reject(err);
                    return;
                }
                console.log('Connected to SQLite database');
                dbReady = true;
                resolve();
            });
        });
    });
}

// Database helper functions with async/await
function dbGet(query, params = []) {
    return new Promise((resolve, reject) => {
        db.get(query, params, (err, row) => {
            if (err) reject(err);
            else resolve(row);
        });
    });
}

function dbRun(query, params = []) {
    return new Promise((resolve, reject) => {
        db.run(query, params, function (err) {
            if (err) reject(err);
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
}

// Initialize database
initDatabase().catch(err => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
});

// ============================================================================
// EMAIL SETUP
// ============================================================================

let transporter;
const emailTransportConfig = getEmailTransportConfig();
if (emailTransportConfig) {
    transporter = nodemailer.createTransport(emailTransportConfig);

    // Verify connection
    transporter.verify((error, success) => {
        if (error) {
            console.warn('Email transporter verification failed:', error);
        } else {
            console.log('Email transporter ready');
        }
    });
} else {
    console.warn('Email credentials not set. Email functionality will be disabled.');
}

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Validate email format
 */
function isValidEmail(email) {
    if (!email || typeof email !== 'string') return false;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email.trim()) && email.length <= 254;
}

/**
 * Sanitize email input
 */
function sanitizeEmail(email) {
    if (!email || typeof email !== 'string') return '';
    return email.trim().toLowerCase();
}

function getUnsubscribeSecret() {
    if (UNSUBSCRIBE_SECRET) return UNSUBSCRIBE_SECRET;
    if (!unsubscribeFallbackSecret) {
        unsubscribeFallbackSecret = crypto.randomBytes(32).toString('hex');
    }
    return unsubscribeFallbackSecret;
}

function createUnsubscribeToken(email, timestamp) {
    return crypto
        .createHmac('sha256', getUnsubscribeSecret())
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
    if (expected.length !== token.length) return false;
    return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(token));
}

function buildUnsubscribeUrl(email) {
    const ts = Date.now();
    const sig = createUnsubscribeToken(email, ts);
    const params = new URLSearchParams({
        email,
        ts: String(ts),
        sig
    });
    return `${SITE_URL}/unsubscribe?${params.toString()}`;
}

function escapeHtml(str) {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function renderUnsubscribeResponse(message) {
    const safe = escapeHtml(message);
    return `
        <!DOCTYPE html>
        <html>
        <head>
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
                }
                .container {
                    max-width: 500px;
                    padding: 32px;
                    border: 1px solid #222;
                    border-radius: 8px;
                    background: #0a0a0a;
                }
                .logo { margin-bottom: 24px; height: 32px; }
                h1 { font-size: 1.5rem; letter-spacing: -0.02em; margin-bottom: 16px; color: #fff; }
                p { line-height: 1.6; color: #888; margin-bottom: 32px; }
                .btn {
                    display: inline-block;
                    padding: 12px 24px;
                    background: #fff;
                    color: #000;
                    text-decoration: none;
                    font-weight: 600;
                    font-size: 0.9rem;
                    border-radius: 4px;
                    transition: opacity 0.2s;
                }
                .btn:hover { opacity: 0.9; }
            </style>
        </head>
        <body>
            <div class="container">
                <h1>Orbsurv</h1>
                <p>${safe}</p>
                <a href="/" class="btn">Return to Site</a>
            </div>
        </body>
        </html>
    `;
}

function resolveStaticAsset(...parts) {
    const relativePath = path.join(...parts);
    const candidates = [
        path.join(PUBLIC_DIR, relativePath),
        path.join(SOURCE_PUBLIC_DIR, relativePath)
    ];

    for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }

    return null;
}

/**
 * Generate dynamic email content
 */
function generateEmailContent() {
    const currentDate = new Date().toLocaleDateString('en-US', {
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });

    const siteUrl = SITE_URL;

    return {
        subject: `Orbsurv Field Log - ${currentDate}`,
        html: `
            <!DOCTYPE html>
            <html>
            <head>
                <style>
                    body { font-family: 'Inter', sans-serif; line-height: 1.6; color: #111; margin: 0; padding: 0; }
                    .container { max-width: 600px; margin: 0 auto; padding: 20px; }
                    .header { background: #050505; color: #e0e0e0; padding: 30px 20px; text-align: center; }
                    .content { background: #f4f4f4; padding: 30px; }
                    .project-update { background: white; padding: 20px; margin: 20px 0; border-left: 3px solid #0066ff; }
                    .footer { text-align: center; padding: 20px; color: #777; font-size: 0.8rem; background: #050505; color: #777; }
                    h1 { margin: 0; font-size: 1.5rem; }
                    h2 { color: #0066ff; margin-top: 0; }
                    h3 { color: #0066ff; margin-top: 0; }
                    p { margin: 10px 0; }
                    a { color: #0066ff; text-decoration: none; }
                    .btn { background: #0066ff; color: white; padding: 12px 24px; text-decoration: none; display: inline-block; margin-top: 20px; border-radius: 4px; }
                </style>
            </head>
            <body>
                <div class="container">
                    <div class="header">
                        <h1>ORBSURV</h1>
                        <p style="margin: 10px 0 0 0; font-size: 0.9rem;">Field Operations Update</p>
                    </div>
                    <div class="content">
                        <h2>Latest Developments</h2>
                        
                        <div class="project-update">
                            <h3>ORBSURV ULTRA</h3>
                            <p><strong>Status:</strong> Field Trials (42% complete)</p>
                            <p>Stationary perception node focused on low-power endurance. Current focus is refining the wake-on-sense cascade and store-forward telemetry for multi-month deployments.</p>
                        </div>
                        
                        <p style="margin-top: 30px;">
                            <a href="${siteUrl}" class="btn">View Full Updates</a>
                        </p>
                    </div>
                    <div class="footer">
                        <p style="margin: 5px 0;">Orbsurv | Est. 2026</p>
                        <p style="margin: 5px 0;">You're receiving this because you subscribed to Field Logs.</p>
                        <p style="margin: 5px 0;"><a href="{{unsubscribe_url}}">Unsubscribe</a></p>
                    </div>
                </div>
            </body>
            </html>
        `
    };
}

/**
 * Standard error response format
 */
function sendErrorResponse(res, statusCode, message, requestId = null) {
    const response = {
        success: false,
        error: message,
        timestamp: new Date().toISOString()
    };
    if (requestId) response.requestId = requestId;
    return res.status(statusCode).json(response);
}

/**
 * Standard success response format
 */
function sendSuccessResponse(res, data = {}, message = null, statusCode = 200) {
    const response = {
        success: true,
        ...data,
        timestamp: new Date().toISOString()
    };
    if (message) response.message = message;
    return res.status(statusCode).json(response);
}

// ============================================================================
// API ROUTES
// ============================================================================

/**
 * POST /api/subscribe
 * Subscribe an email to the newsletter
 */
app.post('/api/subscribe', async (req, res) => {
    const { email, _hp_field } = req.body || {};
    const requestId = req.requestId;

    // Honeypot: silently accept "bot" submissions.
    if (_hp_field && String(_hp_field).length > 0) {
        console.warn(`Bot detected via honeypot [${requestId}]`);
        return sendSuccessResponse(res, {}, 'Protocol established.');
    }

    if (!dbReady) {
        return sendErrorResponse(res, 503, 'Service is initializing. Please try again shortly.', requestId);
    }

    // Validate email
    if (!email) {
        return sendErrorResponse(res, 400, 'Email is required', requestId);
    }

    const sanitizedEmail = sanitizeEmail(email);

    if (!isValidEmail(sanitizedEmail)) {
        return sendErrorResponse(res, 400, 'Invalid email format', requestId);
    }

    try {
        // Check if email already exists
        const existing = await dbGet('SELECT * FROM subscribers WHERE email = ?', [sanitizedEmail]);

        if (existing) {
            if (existing.active === 1) {
                // Idempotent success prevents email enumeration and avoids spamming repeat emails.
                return sendSuccessResponse(res, {}, 'Subscription successful!');
            } else {
                // Reactivate subscription
                await dbRun('UPDATE subscribers SET active = 1, subscribed_at = CURRENT_TIMESTAMP WHERE email = ?', [sanitizedEmail]);
            }
        } else {
            // Insert new subscriber
            await dbRun('INSERT INTO subscribers (email) VALUES (?)', [sanitizedEmail]);
        }

        // Send welcome email
        if (transporter) {
            try {
                const emailContent = generateEmailContent();
                const unsubscribeUrl = buildUnsubscribeUrl(sanitizedEmail);
                await transporter.sendMail({
                    from: getMailFromAddress(),
                    to: sanitizedEmail,
                    subject: emailContent.subject,
                    html: emailContent.html.replace(/\{\{unsubscribe_url\}\}/g, unsubscribeUrl)
                });

                console.log(`Welcome email sent to ${sanitizedEmail} [${requestId}]`);
                return sendSuccessResponse(res, {}, 'Subscription successful! Check your email for updates.');
            } catch (error) {
                console.error(`Email error [${requestId}]:`, error);
                // Still return success if email fails but subscription is saved
                return sendSuccessResponse(res, {}, 'Subscription successful! (Email service temporarily unavailable)');
            }
        } else {
            // No email configured, just save subscription
            return sendSuccessResponse(res, {}, 'Subscription successful! (Email service not configured)');
        }
    } catch (error) {
        console.error(`Database error [${requestId}]:`, error);
        return sendErrorResponse(res, 500, 'Database error. Please try again later.', requestId);
    }
});

/**
 * GET /api/updates
 * Get recent project updates for dynamic content
 */
app.get('/api/updates', (req, res) => {
    const updates = {
        projects: [
            {
                id: 'orbsurv_ultra',
                name: 'ORBSURV ULTRA',
                status: 'Field Trials',
                progress: 42,
                latestUpdate: 'Validating wake-on-sense thresholds and store-forward telemetry in long-duration tests'
            }
        ],
        recentEssays: [
            { id: 'fn_004', title: 'The Silence Budget', date: '2026.03.05' },
            { id: 'fn_003', title: 'The Wake Line', date: '2026.02.05' },
            { id: 'fn_002', title: 'Cold Start Discipline', date: '2026.01.22' }
        ],
        timestamp: new Date().toISOString()
    };

    return sendSuccessResponse(res, updates);
});


/**
 * POST /api/unsubscribe
 * Unsubscribe an email from the newsletter
 */
app.post('/api/unsubscribe', async (req, res) => {
    const { email, ts, sig, token } = req.body || {};
    const requestId = req.requestId;
    const responseMessage = 'If this email exists in our system, it has been unsubscribed.';

    if (!dbReady) {
        return sendSuccessResponse(res, {}, responseMessage);
    }

    const sanitizedEmail = sanitizeEmail(email);
    const providedToken = sig || token;
    const isTokenValid = isValidEmail(sanitizedEmail)
        && isValidUnsubscribeToken(sanitizedEmail, ts, providedToken);

    if (isTokenValid) {
        try {
            await dbRun('UPDATE subscribers SET active = 0 WHERE email = ?', [sanitizedEmail]);
        } catch (error) {
            console.error(`Unsubscribe error [${requestId}]:`, error);
        }
    } else if (email) {
        console.warn(`Unsubscribe token invalid [${requestId}]`);
    }

    return sendSuccessResponse(res, {}, responseMessage);
});

/**
 * GET /unsubscribe
 * Unsubscribe page (for email links)
 */
app.get('/unsubscribe', async (req, res) => {
    const { email, ts, sig } = req.query || {};
    const requestId = req.requestId;
    const sanitizedEmail = sanitizeEmail(email);
    const isTokenValid = isValidEmail(sanitizedEmail)
        && isValidUnsubscribeToken(sanitizedEmail, ts, sig);

    if (!dbReady) {
        return res.status(503).send(renderUnsubscribeResponse('Service is initializing. Please try again shortly.'));
    }

    if (isTokenValid) {
        try {
            await dbRun('UPDATE subscribers SET active = 0 WHERE email = ?', [sanitizedEmail]);
        } catch (error) {
            console.error(`Unsubscribe error [${requestId}]:`, error);
        }
        return res.send(renderUnsubscribeResponse('You have been unsubscribed.'));
    }

    if (email) {
        console.warn(`Unsubscribe token invalid [${requestId}]`);
    }
    return res.status(400).send(renderUnsubscribeResponse('Invalid or expired unsubscribe link. Please contact us if you need help.'));
});

/**
 * GET /api/health
 * Enhanced health check endpoint
 */
app.get('/api/health', async (req, res) => {
    const health = {
        status: 'ok',
        timestamp: new Date().toISOString(),
        environment: NODE_ENV,
        services: {}
    };

    // Check database
    try {
        await dbGet('SELECT 1');
        health.services.database = { status: 'ok', message: 'Connected' };
    } catch (error) {
        health.services.database = { status: 'error', message: error.message };
        health.status = 'degraded';
    }

    // Check email service
    if (transporter) {
        try {
            await transporter.verify();
            health.services.email = { status: 'ok', message: 'Ready' };
        } catch (error) {
            health.services.email = { status: 'error', message: error.message };
            health.status = 'degraded';
        }
    } else {
        health.services.email = { status: 'disabled', message: 'Not configured' };
    }

    // Check disk space (for SQLite)
    try {
        const stats = fs.statSync(DB_PATH);
        const fileSizeMB = stats.size / (1024 * 1024);
        health.services.disk = {
            status: 'ok',
            message: `Database file size: ${fileSizeMB.toFixed(2)} MB`
        };
    } catch (error) {
        health.services.disk = { status: 'warning', message: 'Could not check disk space' };
    }

    // Memory usage
    const memUsage = process.memoryUsage();
    health.services.memory = {
        status: 'ok',
        message: `Heap used: ${(memUsage.heapUsed / 1024 / 1024).toFixed(2)} MB`
    };

    const statusCode = health.status === 'ok' ? 200 : 503;
    return res.status(statusCode).json(health);
});

['robots.txt', 'sitemap.xml'].forEach((assetName) => {
    app.get(`/${assetName}`, (req, res, next) => {
        const assetPath = resolveStaticAsset(assetName);
        if (!assetPath) {
            return next();
        }
        return res.sendFile(assetPath);
    });
});

// ============================================================================
// ERROR HANDLING
// ============================================================================

// 404 handler - HTML for browser requests, JSON for API clients
app.use((req, res) => {
    const acceptsHtml = req.headers.accept && req.headers.accept.includes('text/html');
    if (acceptsHtml && !req.path.startsWith('/api/')) {
        const notFoundPage = resolveStaticAsset('404.html');
        if (notFoundPage) {
            return res.status(404).sendFile(notFoundPage);
        }
    }
    sendErrorResponse(res, 404, 'Endpoint not found', req.requestId);
});

// Global error handler
app.use((err, req, res, next) => {
    console.error(`Unhandled error [${req.requestId || 'unknown'}]:`, err);

    if (err.type === 'entity.parse.failed') {
        return sendErrorResponse(res, 400, 'Invalid JSON in request body', req.requestId);
    }

    if (err.message === 'Not allowed by CORS') {
        return sendErrorResponse(res, 403, 'CORS policy violation', req.requestId);
    }

    // Don't leak error details in production
    const message = NODE_ENV === 'production'
        ? 'Internal server error'
        : err.message;

    sendErrorResponse(res, 500, message, req.requestId);
});

// ============================================================================
// SERVER STARTUP
// ============================================================================

// Graceful shutdown
function gracefulShutdown(signal) {
    console.log(`${signal} received, shutting down gracefully...`);
    if (db) {
        db.close((err) => {
            if (err) console.error('Error closing database:', err);
            else console.log('Database connection closed');
            process.exit(0);
        });
    } else {
        process.exit(0);
    }
}

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Start server
app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`Environment: ${NODE_ENV}`);
    console.log(`Site URL: ${SITE_URL}`);
    if (!getEmailTransportConfig()) {
        console.warn('Email credentials not set - email functionality disabled');
    }
});

