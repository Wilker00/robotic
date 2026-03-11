// Application Constants
// Centralized configuration for the Orbsurv website

export const APP_CONFIG = {
    // Retry configuration
    RETRY: {
        MAX_RETRIES: 3,
        INIT_RETRY_DELAY: 100,
        MAX_INIT_RETRIES: 10,
        BACKOFF_MULTIPLIER: 1000
    },

    // Timeout configuration (in milliseconds)
    TIMEOUT: {
        SUBSCRIPTION: 10000,
        UPDATES_API: 5000,
        MODAL_FOCUS_DELAY: 100,
        PROGRESS_BAR_DELAY: 100
    },

    // Animation intervals (in milliseconds)
    INTERVALS: {
        MISSION_CLOCK: 1000,
        ORBSURV_AUTO_MODE: 10000
    },

    // Default values
    DEFAULTS: {
        AGENT_COUNT: 3,
        SIMULATION_STEP: 10,
        PROGRESS_ANIMATION_DURATION: 1000
    },

    // Environment detection
    IS_PRODUCTION: window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1',

    // Logging configuration
    LOGGING: {
        ENABLED: !(window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1'),
        LEVEL: 'warn' // 'log', 'warn', 'error', 'none'
    }
};

// Logger utility
export const Logger = {
    log: (...args) => {
        if (APP_CONFIG.LOGGING.ENABLED && ['log', 'warn', 'error'].includes(APP_CONFIG.LOGGING.LEVEL)) {
            console.log(...args);
        }
    },
    warn: (...args) => {
        if (APP_CONFIG.LOGGING.ENABLED && ['warn', 'error'].includes(APP_CONFIG.LOGGING.LEVEL)) {
            console.warn(...args);
        }
    },
    error: (...args) => {
        if (APP_CONFIG.LOGGING.ENABLED && APP_CONFIG.LOGGING.LEVEL !== 'none') {
            console.error(...args);
        }
    }
};
