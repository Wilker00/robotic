import { projectData, researchData } from './data.js';
import { APP_CONFIG, Logger } from './constants.js';
import OrbsurvSimulation from './orbsurv-simulation.js';
import { mountOrbIcons } from './orbsurv-visuals.js';
import ROUTES from './routes.json';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Global compatibility layer
window.projectData = projectData;
window.researchData = researchData;
window.APP_CONFIG = APP_CONFIG;
window.Logger = Logger;

const app = {
    state: {
        currentView: 'home',
        currentPaperId: null,
        currentProjectId: null,
        homeDemoInstance: null,
        heroMotionFrame: null,
        heroMotionInit: false,
        scrollPositions: {},
        navScrollHandler: null,
        isHandlingHashChange: false
    },

    // Reference data from data.js
    get projectData() { return projectData; },
    get researchData() { return researchData; },
    getDefaultProjectId() {
        const ids = Object.keys(this.projectData || {});
        return ids.length ? ids[0] : null;
    },

    /**
     * Initialize the application
     * Sets up theme, clock, calendar, event listeners, and loads dynamic updates
     */
    init() {
        this.initRangeProgress();
        this.initRailStory();
        this.initEventListeners();
        this.initHashRouting();
        this.initNavScroll();
        this.initR1Story();
        mountOrbIcons();
        this.initPilotEstimate();
        this.applyInitialRoute();
    },

    initRangeProgress() {
        const syncRange = (input) => {
            const min = Number(input.min || 0);
            const max = Number(input.max || 100);
            const value = Number(input.value || min);
            const progress = max > min ? ((value - min) / (max - min)) * 100 : 0;
            const clampedProgress = Math.min(100, Math.max(0, progress));

            input.style.setProperty('--range-progress', `${clampedProgress}%`);
        };

        document.querySelectorAll('input[type="range"]').forEach((input) => {
            syncRange(input);
            input.addEventListener('input', () => syncRange(input), { passive: true });
        });
    },

    initRailStory() {
        const story = document.querySelector('[data-rail-story]');
        const steps = Array.from(document.querySelectorAll('[data-rail-story-step]'));
        if (!story || !steps.length) return;

        const activate = (step) => {
            const index = steps.indexOf(step);
            if (index < 0) return;
            story.dataset.activeStep = String(index);
            steps.forEach((candidate, candidateIndex) => {
                const isActive = candidateIndex === index;
                candidate.classList.toggle('is-active', isActive);
                if (isActive) candidate.setAttribute('aria-current', 'step');
                else candidate.removeAttribute('aria-current');
            });
        };

        steps.forEach((step) => {
            step.addEventListener('mouseenter', () => activate(step));
            step.addEventListener('focus', () => activate(step));
        });

        activate(steps[0]);

        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
            !window.matchMedia('(max-width: 760px)').matches ||
            !('IntersectionObserver' in window)) return;

        const observer = new IntersectionObserver((entries) => {
            const visible = entries
                .filter(entry => entry.isIntersecting)
                .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
            if (visible[0]) activate(visible[0].target);
        }, { rootMargin: '-34% 0px -48%', threshold: [0.15, 0.45, 0.75] });

        steps.forEach(step => observer.observe(step));
    },


    initEventListeners() {
        this.seedNewsletterForms();

        // Navigation links
        document.querySelectorAll('[data-view]').forEach(el => {
            el.addEventListener('click', (e) => {
                e.preventDefault();
                const view = el.getAttribute('data-view');
                const scrollTarget = el.getAttribute('data-scroll-target');
                if (view) this.switchView(view, { scrollTarget });
            });
        });

        // Research cards
        document.querySelectorAll('[data-research]').forEach(el => {
            el.addEventListener('click', () => {
                const research = el.getAttribute('data-research');
                if (research) this.openPaper(research);
            });
        });

        // Newsletter forms (footer + early access)
        document.querySelectorAll('[data-newsletter-form]').forEach(form => {
            form.addEventListener('submit', (e) => {
                e.preventDefault();
                this.handleSubscribe(e);
            });
        });

        // Project tab buttons
        document.querySelectorAll('[data-project-tab]').forEach(el => {
            el.addEventListener('click', () => {
                const tab = el.getAttribute('data-project-tab');
                if (tab) this.switchProjectTab(tab);
            });
        });

        document.querySelectorAll('[data-mailto-link]').forEach(el => {
            el.addEventListener('click', (e) => {
                const link = e.currentTarget;
                const email = link.getAttribute('data-mailto-email') || '';
                const feedbackId = link.getAttribute('data-mailto-feedback');
                const revealFormId = link.getAttribute('data-reveal-form');
                const feedbackEl = feedbackId ? document.getElementById(feedbackId) : null;
                const revealForm = revealFormId ? document.getElementById(revealFormId) : null;

                if (feedbackEl) {
                    feedbackEl.textContent = `If your mail app did not open, leave your email below and we will reach out.`;
                }

                if (revealForm) {
                    revealForm.hidden = false;
                    const emailField = revealForm.querySelector('[name="email"]');
                    if (emailField) {
                        window.setTimeout(() => emailField.focus(), 60);
                    }
                }

                if (navigator.clipboard?.writeText && email) {
                    navigator.clipboard.writeText(email).catch(() => { });
                }
            });
        });
    },

    seedNewsletterForms() {
        document.querySelectorAll('[data-newsletter-form]').forEach(form => {
            if (!form.querySelector('[name="_form_started_at"]')) {
                const startedAt = document.createElement('input');
                startedAt.type = 'hidden';
                startedAt.name = '_form_started_at';
                startedAt.value = String(Date.now());
                form.appendChild(startedAt);
            }

            if (!form.querySelector('[name="_form_client"]')) {
                const clientField = document.createElement('input');
                clientField.type = 'hidden';
                clientField.name = '_form_client';
                clientField.value = 'site-js';
                form.appendChild(clientField);
            }
        });
    },

    updateNavState(viewName) {
        const setCurrent = (el, isActive) => {
            if (!el) return;
            if (isActive) {
                el.classList.add('active');
                el.setAttribute('aria-current', 'page');
            } else {
                el.classList.remove('active');
                el.removeAttribute('aria-current');
            }
        };

        document.querySelectorAll('.nav-links a').forEach(el => {
            setCurrent(el, el.getAttribute('data-view') === viewName);
        });

        document.querySelectorAll('.mobile-nav-item').forEach(el => {
            setCurrent(el, el.getAttribute('data-view') === viewName);
        });
    },

    // Home page: rough fixed-camera count for a stretch, for the pilot section
    initPilotEstimate() {
        const form = document.getElementById('pilot-estimate');
        if (!form) return;
        const len = form.querySelector('#pe-length');
        const gap = form.querySelector('#pe-spacing');
        const out = form.querySelector('#pe-fixed');
        const sub = form.querySelector('#pe-fixed-sub');
        const update = () => {
            const L = Math.max(0, +len.value || 0);
            const S = Math.max(1, +gap.value || 1);
            const n = Math.max(1, Math.ceil(L / S));
            out.textContent = n;
            sub.textContent = `${n} cable run${n === 1 ? '' : 's'}, ${n} feed${n === 1 ? '' : 's'} to watch`;
        };
        form.addEventListener('input', update);
        form.addEventListener('submit', (e) => e.preventDefault());
        update();
    },

    // Product page: as the cards scroll past, tell the pinned R1 model (r1.html?story=1) which chapter to show
    // and how far through it the reader is (the explode chapter follows that fraction)
    initR1Story() {
        const frame = document.getElementById('r1-demo-iframe');
        const steps = Array.from(document.querySelectorAll('.r1-step'));
        const dots = Array.from(document.querySelectorAll('.r1-story-dots i'));
        if (!frame || !steps.length) return;
        let sent = '';
        let raf = 0;
        const body = document.querySelector('.r1-story-body');
        const stage = document.querySelector('.r1-story-stage');
        const box = document.querySelector('.r1-story-frame');
        // keep the model on screen while its cards scroll: fixed to the viewport between the start and end of the
        // story (so it never trails the scroll by a frame), resting at the top or bottom of its column outside that.
        // Wide screens pin the frame inside its column; narrow ones pin the whole stage above the cards.
        let pinMode = '';
        const pin = () => {
            const narrow = window.innerWidth <= 900;
            const el = narrow ? stage : box;
            const range = (narrow ? body : stage).getBoundingClientRect();
            const gap = narrow ? 0 : 24;
            const h = el.offsetHeight;
            const mode = range.top > gap ? 'top' : range.bottom - h < gap ? 'bottom' : 'fixed';
            const st = el.style;
            if (mode === 'fixed') {
                Object.assign(st, { position: 'fixed', top: `${gap}px`, left: `${range.left}px`, width: `${range.width}px` });
            } else if (mode !== pinMode) {
                if (mode === 'top') Object.assign(st, { position: '', top: '', left: '', width: '' });
                else Object.assign(st, { position: 'absolute', top: `${range.height - h}px`, left: '0px', width: '100%' });
            }
            pinMode = mode;
            if (narrow) Object.assign(box.style, { position: '', top: '', left: '', width: '' });
            else if (stage.style.position) Object.assign(stage.style, { position: '', top: '', left: '', width: '' });
        };
        const update = (force) => {
            const first = steps[0].getBoundingClientRect();
            if (!first.height) return;   // Product view not open
            pin();
            const line = window.innerHeight * (window.innerWidth <= 900 ? 0.8 : 0.55);
            let step = 0;
            let t = 0;
            steps.forEach((el, i) => {
                const r = el.getBoundingClientRect();
                if (r.top <= line) { step = i; t = Math.min(1, (line - r.top) / r.height); }
            });
            steps.forEach((el, i) => el.classList.toggle('is-active', i === step));
            dots.forEach((el, i) => el.classList.toggle('on', i === step));
            const key = `${step}:${t.toFixed(3)}`;
            if (!force && key === sent) return;
            sent = key;
            if (frame.contentWindow) frame.contentWindow.postMessage({ orbsurv: 'story', step, t }, window.location.origin);
        };
        const onScroll = () => {
            if (raf) return;
            raf = requestAnimationFrame(() => { raf = 0; update(false); });
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onScroll);
        frame.addEventListener('load', () => update(true));
        window.addEventListener('message', (e) => {
            if (e.origin === window.location.origin && e.data && e.data.orbsurv === 'ready') update(true);
        });
    },

    initNavScroll() {
        const nav = document.querySelector('nav');
        if (!nav) return;
        const onScroll = () => {
            nav.classList.toggle('nav-scrolled', window.scrollY > 12);
        };
        onScroll();
        window.addEventListener('scroll', onScroll, { passive: true });
        this.state.navScrollHandler = onScroll;
    },

    // Each main view has its own URL (/product, /technology, ...). Old #view-* links still work.
    initHashRouting() {
        window.addEventListener('hashchange', () => {
            if (this.state.isHandlingHashChange) return;
            const route = this.getViewFromHash(window.location.hash);
            if (!route || !window.location.hash.startsWith('#view-') || route === this.state.currentView) return;
            this.switchView(route, { replaceHash: true });
        });
        window.addEventListener('popstate', () => {
            const route = this.getViewFromPath(window.location.pathname);
            if (route && route !== this.state.currentView) this.switchView(route, { updateHash: false });
        });
    },

    getViewFromPath(pathname) {
        const clean = String(pathname || '/').replace(/\/index\.html$/, '/').replace(/\.html$/, '').replace(/\/+$/, '') || '/';
        const hit = Object.entries(ROUTES).find(([, r]) => r.path === clean);
        return hit ? hit[0] : null;
    },

    applyRouteMeta(viewName) {
        const r = ROUTES[viewName];
        if (!r) return;
        document.title = r.title;
        const desc = document.querySelector('meta[name="description"]');
        if (desc) desc.setAttribute('content', r.description);
        const canonical = document.querySelector('link[rel="canonical"]');
        if (canonical) canonical.setAttribute('href', 'https://orbsurv.com' + r.path);
    },

    getViewFromHash(hash) {
        const normalized = String(hash || '').replace(/^#/, '');
        if (!normalized) return 'home';
        if (!normalized.startsWith('view-')) return null;
        return normalized.slice(5) || 'home';
    },

    applyInitialRoute() {
        const defaultProjectId = this.getDefaultProjectId();
        if (defaultProjectId) {
            this.renderContextPage(defaultProjectId);
        }

        const legacy = window.location.hash.startsWith('#view-') ? this.getViewFromHash(window.location.hash) : null;
        const initialView = legacy || this.getViewFromPath(window.location.pathname) || 'home';
        const anchor = !legacy && window.location.hash.length > 1 ? window.location.hash.slice(1) : undefined;
        this.switchView(initialView, { replaceHash: true, keepHash: !legacy, scrollTarget: anchor });
        this.initScrollReveal();
        this.initHeroRailMotion();
        if (initialView === 'home') {
            this.initHomeDemo();
        }
    },

    /**
     * Switch to a different view
     * @param {string} viewName - The name of the view to switch to (e.g., 'home', 'context')
     */
    switchView(viewName, options = {}) {
        const prevView = this.state.currentView;
        if (prevView === 'home' && viewName !== 'home') {
            this.teardownSimulation('homeDemoInstance');
            if (this.state.heroMotionFrame) {
                cancelAnimationFrame(this.state.heroMotionFrame);
                this.state.heroMotionFrame = null;
            }
        }
        if (prevView && prevView !== viewName) {
            this.state.scrollPositions[prevView] = window.scrollY;
        }
        this.state.currentView = viewName;
        document.querySelectorAll('.view-section').forEach(el => el.classList.remove('active-view'));
        const viewElement = document.getElementById('view-' + viewName);
        if (viewElement) {
            viewElement.classList.add('active-view');
        } else {
            console.error('[switchView] View not found:', 'view-' + viewName);
        }
        this.updateNavState(viewName);
        if (options.updateHash !== false && ROUTES[viewName]) {
            const hash = options.keepHash ? window.location.hash : '';
            const nextUrl = ROUTES[viewName].path + hash;
            if (window.location.pathname + window.location.hash !== nextUrl) {
                window.history[options.replaceHash ? 'replaceState' : 'pushState'](null, '', nextUrl);
            }
        }
        this.applyRouteMeta(viewName);
        window.dispatchEvent(new CustomEvent('orbsurv:view-change', { detail: { view: viewName } }));
        if (viewName === 'context') {
            const defaultProjectId = this.state.currentProjectId || this.getDefaultProjectId();
            if (defaultProjectId) {
                this.renderContextPage(defaultProjectId);
            }
        } else if (viewName === 'home') {
            setTimeout(() => this.initHomeDemo(), APP_CONFIG.RETRY.INIT_RETRY_DELAY);
        }
        const nextScroll = this.state.scrollPositions[viewName] ?? 0;
        const scrollTarget = options.scrollTarget;
        requestAnimationFrame(() => {
            if (scrollTarget) {
                const target = document.getElementById(scrollTarget);
                if (target) {
                    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    return;
                }
            }
            window.scrollTo(0, nextScroll);
        });
    },

    teardownSimulation(key) {
        const instance = this.state[key];
        if (instance && typeof instance.cleanup === 'function') {
            instance.cleanup();
        }
        this.state[key] = null;
    },

    openPaper(id) {
        this.state.currentPaperId = id;
        const d = this.researchData[id];
        const titleEl = document.getElementById('paper-title-disp');
        if (titleEl) titleEl.innerText = d.title;
        document.getElementById('paper-meta-disp').innerText = d.meta;
        document.getElementById('paper-abstract-disp').innerText = d.abstract;
        document.getElementById('paper-content-disp').innerHTML = d.content;
        this.switchView('paper');
    },

    openProjectPage(id) {
        this.renderContextPage(id);
        this.switchView('context');
    },

    renderContextPage(id) {
        const d = this.projectData[id];
        if (!d) return;
        this.state.currentProjectId = id;

        const imageContainer = document.getElementById('context-image-container');
        if (imageContainer) {
            if (id === 'orbsurv_ultra') {
                imageContainer.innerHTML = `
                    <div class="sizzle-video-wrapper">
                        <video src="media/sizzle.mp4" autoplay loop muted playsinline preload="metadata"></video>
                        <div class="sizzle-video-caption mono uppercase italic">
                            <span class="sizzle-video-label">// Motion study</span>
                            <span class="sizzle-video-meta">Industrial design visualization · not field footage</span>
                        </div>
                    </div>
                    <div class="design-viz-wrapper">
                        <img src="media/design_viz.webp" width="1536" height="672" alt="Orbsurv Industrial Design" loading="lazy">
                        <div class="design-viz-caption mono uppercase">
                            <span>R-920 // Industrial design visualization</span>
                        </div>
                    </div>`;
                imageContainer.style.display = 'block';
            } else {
                imageContainer.style.display = 'none';
                imageContainer.innerHTML = '';
            }
        }

        const titleEl = document.getElementById('context-title-disp');
        const metaEl = document.getElementById('context-meta-disp');
        const phaseEl = document.getElementById('context-phase-disp');
        const progressTextEl = document.getElementById('context-progress-text');
        const contentEl = document.getElementById('context-content-disp');
        const specsEl = document.getElementById('context-specs-disp');
        const stripRail = document.getElementById('context-spec-rail');
        const stripSensors = document.getElementById('context-spec-sensors');
        const stripCompute = document.getElementById('context-spec-compute');
        const stripStorage = document.getElementById('context-spec-storage');

        if (titleEl) titleEl.innerText = d.title;
        if (metaEl) metaEl.innerText = d.meta;
        if (phaseEl) phaseEl.innerText = d.phase;
        if (progressTextEl) progressTextEl.innerText = d.progress;
        if (contentEl) contentEl.innerHTML = d.fullContent;
        if (d.extendedSpecs) {
            if (stripRail) stripRail.textContent = d.extendedSpecs["Rail System"] || d.extendedSpecs["Rail Length"] || "-";
            if (stripSensors) stripSensors.textContent = d.extendedSpecs["Sensors"] || "-";
            if (stripCompute) stripCompute.textContent = d.extendedSpecs["Compute"] || "-";
            if (stripStorage) stripStorage.textContent = d.extendedSpecs["Storage"] || "-";
        }
        if (specsEl) {
            let specsHtml = '';
            for (const [k, v] of Object.entries(d.extendedSpecs)) {
                specsHtml += `<div class="modal-spec-row"><span class="spec-key mono">${esc(k)}</span><span class="spec-val">${esc(v)}</span></div>`;
            }
            specsEl.innerHTML = specsHtml;
        }

        const bar = document.getElementById('context-progress-bar');
        if (bar) {
            bar.style.width = '0%';
            setTimeout(() => { bar.style.width = d.progress; }, 100);
        }
    },

    switchProjectTab(tabName) {
        // Update tab buttons
        document.querySelectorAll('.project-tab').forEach(el => el.classList.remove('active'));
        const activeTab = document.getElementById('project-tab-' + tabName);
        if (activeTab) activeTab.classList.add('active');

        // Update tab content
        document.querySelectorAll('.project-tab-content').forEach(el => el.classList.remove('active-tab'));
        const activeContent = document.getElementById('project-tab-content-' + tabName);
        if (activeContent) activeContent.classList.add('active-tab');

    },

    initOrbsurvDemo() {
        // Demo 1: Camera Mount Animation
        const mount = document.getElementById('orbsurv-mount-assembly');
        const toggleBtn = document.getElementById('orbsurv-toggle-camera');
        const playBtn = document.getElementById('orbsurv-play');
        let autoBtn = document.getElementById('orbsurv-auto');
        const resetBtn = document.getElementById('orbsurv-reset');
        const modeDisplay = document.getElementById('orbsurv-mode-display');

        if (mount) {
            let isAutoMode = false;
            let autoModeInterval = null;

            const resetAnimationState = () => {
                mount.style.animation = 'none';
                void mount.offsetWidth;
            };

            const startSlidingAnimation = () => {
                resetAnimationState();
                mount.style.animation = 'orbsurv-slide 8s ease-in-out';
            };

            const stopAndResetPosition = () => {
                resetAnimationState();
                mount.style.left = '10px';
            };

            const updateHUD = (status) => {
                if (modeDisplay) modeDisplay.textContent = status;
            };

            if (toggleBtn) {
                const newToggle = toggleBtn.cloneNode(true);
                toggleBtn.parentNode.replaceChild(newToggle, toggleBtn);
                newToggle.addEventListener('click', function () {
                    const isShowing = mount.classList.toggle('show-camera');
                    this.textContent = isShowing ? 'Show Mount Only' : 'Show Camera + Mount';
                });
            }

            if (playBtn) {
                const newPlay = playBtn.cloneNode(true);
                playBtn.parentNode.replaceChild(newPlay, playBtn);
                newPlay.addEventListener('click', function () {
                    if (isAutoMode) {
                        isAutoMode = false;
                        if (autoBtn) autoBtn.setAttribute('aria-pressed', 'false');
                        clearInterval(autoModeInterval);
                    }
                    startSlidingAnimation();
                    updateHUD('Manual Demo');
                });
            }

            if (autoBtn) {
                const newAuto = autoBtn.cloneNode(true);
                autoBtn.parentNode.replaceChild(newAuto, autoBtn);
                autoBtn = newAuto;
                newAuto.addEventListener('click', function () {
                    isAutoMode = !isAutoMode;
                    this.setAttribute('aria-pressed', isAutoMode.toString());

                    if (isAutoMode) {
                        updateHUD('Auto Patrol');
                        startSlidingAnimation();
                        autoModeInterval = setInterval(startSlidingAnimation, APP_CONFIG.INTERVALS.ORBSURV_AUTO_MODE);
                    } else {
                        updateHUD('Idle');
                        clearInterval(autoModeInterval);
                        stopAndResetPosition();
                    }
                });
            }

            if (resetBtn) {
                const newReset = resetBtn.cloneNode(true);
                resetBtn.parentNode.replaceChild(newReset, resetBtn);
                newReset.addEventListener('click', function () {
                    isAutoMode = false;
                    if (autoBtn) autoBtn.setAttribute('aria-pressed', 'false');
                    if (autoModeInterval) {
                        clearInterval(autoModeInterval);
                    }
                    stopAndResetPosition();
                    updateHUD('Idle');
                });
            }

            // Initialize HUD
            updateHUD('Idle');
        }

    },

    initHomeDemo() {
        if (this.state.currentView !== 'home') {
            return;
        }

        // Initialize the homepage Rail Simulation demo
        // Uses 'home-' prefixed element IDs
        setTimeout(() => {
            const DOM = {
                stage: document.getElementById('home-orbsurv-railStage'),
                rail: document.getElementById('home-orbsurv-rail'),
                car: document.getElementById('home-orbsurv-car'),
                beam: document.getElementById('home-orbsurv-beam'),
                beamGlow: document.getElementById('home-orbsurv-beamGlow'),
                floor: document.getElementById('home-orbsurv-floorWash'),
                feed: document.getElementById('home-orbsurv-feed'),
                feedCanvas: document.getElementById('home-orbsurv-feedCanvas'),
                feedHUD: document.getElementById('home-orbsurv-feedHUD'),
                modeLabel: document.getElementById('home-orbsurv-modeLabel'),
                speed: document.getElementById('home-orbsurv-speed'),
                btnScan: document.getElementById('home-orbsurv-btnScan'),
                btnPatrol: document.getElementById('home-orbsurv-btnPatrol'),
                btnFocus: document.getElementById('home-orbsurv-btnFocus'),
                btnReset: document.getElementById('home-orbsurv-btnReset'),
                btnHeat: document.getElementById('home-orbsurv-btnHeat'),
                btnMotion: document.getElementById('home-orbsurv-btnMotion'),
                btnZones: document.getElementById('home-orbsurv-btnZones'),
                btnAi: document.getElementById('home-orbsurv-btnAi'),
                btnNN: document.getElementById('home-orbsurv-btnNN'),
                btnSummary: document.getElementById('home-orbsurv-btnSummary'),
                btnMasks: document.getElementById('home-orbsurv-btnMasks'),
                btnDrop: document.getElementById('home-orbsurv-btnPkgMini'),
                summaryDialog: document.getElementById('home-orbsurv-summaryDialog'),
                logBody: document.getElementById('home-orbsurv-logBody'),
                closeSummary: document.getElementById('home-orbsurv-closeSummary'),
                exportLog: document.getElementById('home-orbsurv-exportLog'),
                err: document.getElementById('home-orbsurv-err'),
                scnQuiet: document.getElementById('home-orbsurv-scnQuiet'),
                scnPackage: document.getElementById('home-orbsurv-scnPackage'),
                scnPet: document.getElementById('home-orbsurv-scnPet')
            };

            if (!DOM.stage || !DOM.car || !DOM.feedCanvas) {
                // Elements not found, homepage demo section may not be present
                return;
            }

            // Initialize the simulation module for homepage
            if (typeof OrbsurvSimulation !== 'undefined') {
                this.state.homeDemoInstance = OrbsurvSimulation;
                OrbsurvSimulation.init(DOM);
            }
        }, 200);

        // Also initialize the sweep simulation
        this.initHomeSweep();
    },

    initHomeSweep() {
        // Initialize the homepage Live Sweep Simulation
        setTimeout(() => {
            const M_TO_FT = 3.2808399;

            const homeState = {
                distanceM: 9.144, // 30 ft
                railLengthM: 18.288, // 60 ft
                fovDeg: 90
            };

            const els = {
                sim: document.getElementById('home-perimeter-sim'),
                sweepPath: document.getElementById('home-perimeter-sweep-path'),
                staticPath: document.getElementById('home-perimeter-static-path'),
                railLine: document.getElementById('home-perimeter-rail-line'),
                carriageInner: document.getElementById('home-perimeter-carriage-inner'),
                carriageFov: document.getElementById('home-perimeter-carriage-fov'),
                distanceGroup: document.getElementById('home-perimeter-distance-group'),
                distanceLabel: document.getElementById('home-perimeter-distance-label'),
                distanceInput: document.getElementById('home-perimeter-distance'),
                distanceValue: document.getElementById('home-perimeter-distance-value'),
                railInput: document.getElementById('home-perimeter-rail'),
                railValue: document.getElementById('home-perimeter-rail-value'),
                fovInput: document.getElementById('home-perimeter-fov'),
                fovValue: document.getElementById('home-perimeter-fov-value')
            };

            if (!els.sim || !els.sweepPath) {
                // Elements not found, homepage sweep section may not be present
                return;
            }

            const computeData = () => {
                const fovRad = (homeState.fovDeg * Math.PI) / 180;
                const staticWidthM = 2 * homeState.distanceM * Math.tan(fovRad / 2);
                const orbsurvWidthM = staticWidthM + homeState.railLengthM;
                return { staticWidthM, orbsurvWidthM };
            };

            const renderSweep = () => {
                const data = computeData();

                const svgW = 800;
                const svgH = 260;
                const padding = 60;
                const maxSceneWidth = Math.max(data.orbsurvWidthM, 0.1);
                const maxSceneHeight = Math.max(homeState.distanceM, 0.1);
                const scaleX = (svgW - padding * 2) / maxSceneWidth;
                const scaleY = (svgH - 95) / maxSceneHeight;
                const scale = Math.min(scaleX, scaleY);

                const centerX = svgW / 2;
                const railHalf = (homeState.railLengthM * scale) / 2;
                const staticHalf = (data.staticWidthM * scale) / 2;
                const topY = 45;
                const bottomY = topY + (homeState.distanceM * scale);

                const leftRail = centerX - railHalf;
                const rightRail = centerX + railHalf;

                const sweepPath = [
                    `M ${leftRail} ${topY}`,
                    `L ${rightRail} ${topY}`,
                    `L ${rightRail + staticHalf} ${bottomY}`,
                    `L ${leftRail - staticHalf} ${bottomY}`,
                    'Z'
                ].join(' ');

                const staticPath = [
                    `M ${centerX} ${topY}`,
                    `L ${centerX - staticHalf} ${bottomY}`,
                    `L ${centerX + staticHalf} ${bottomY}`,
                    'Z'
                ].join(' ');

                const carriagePath = [
                    'M 0 0',
                    `L ${-staticHalf} ${homeState.distanceM * scale}`,
                    `L ${staticHalf} ${homeState.distanceM * scale}`,
                    'Z'
                ].join(' ');

                els.sweepPath.setAttribute('d', sweepPath);
                if (els.staticPath) els.staticPath.setAttribute('d', staticPath);
                if (els.railLine) {
                    els.railLine.setAttribute('x1', leftRail);
                    els.railLine.setAttribute('x2', rightRail);
                    els.railLine.setAttribute('y1', topY);
                    els.railLine.setAttribute('y2', topY);
                }
                if (els.carriageInner) {
                    els.carriageInner.setAttribute('transform', `translate(${centerX}, ${topY})`);
                }
                if (els.carriageFov) {
                    els.carriageFov.setAttribute('d', carriagePath);
                }

                if (els.sim) {
                    els.sim.style.setProperty('--rail-half', `${railHalf.toFixed(2)}px`);
                    els.sim.style.setProperty('--scan-time', `4s`);
                }

                if (els.distanceGroup && els.distanceLabel) {
                    const distanceDisplay = homeState.distanceM * M_TO_FT;
                    els.distanceGroup.setAttribute(
                        'transform',
                        `translate(40, ${topY + (homeState.distanceM * scale) / 2})`
                    );
                    els.distanceLabel.textContent = `${distanceDisplay.toFixed(1)} ft DEPTH`;
                }

                // Update value displays
                if (els.distanceValue) els.distanceValue.textContent = `${(homeState.distanceM * M_TO_FT).toFixed(1)} ft`;
                if (els.railValue) els.railValue.textContent = `${(homeState.railLengthM * M_TO_FT).toFixed(1)} ft`;
                if (els.fovValue) els.fovValue.textContent = `${homeState.fovDeg} deg`;
            };

            // Bind events
            if (els.distanceInput) {
                els.distanceInput.addEventListener('input', (e) => {
                    homeState.distanceM = Number(e.target.value) / M_TO_FT;
                    renderSweep();
                });
            }
            if (els.railInput) {
                els.railInput.addEventListener('input', (e) => {
                    homeState.railLengthM = Number(e.target.value) / M_TO_FT;
                    renderSweep();
                });
            }
            if (els.fovInput) {
                els.fovInput.addEventListener('input', (e) => {
                    homeState.fovDeg = Number(e.target.value);
                    renderSweep();
                });
            }

            // Initial render
            renderSweep();
        }, 300);
    },


    initHeroRailMotion() {
        if (this.state.heroMotionInit) return;
        this.state.heroMotionInit = true;

        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

        const container = document.querySelector('.hero-camera');
        const camera = document.querySelector('.hero-camera-image');
        if (!container || !camera) return;

        let maxShift = 0;
        let lastWidth = 0;
        // Animation params
        const speed = 0.0006;
        const start = performance.now();

        // Mouse state
        let isMouseActive = false;
        let mouseX = 0;
        let currentOffset = 0;

        // Easing for smooth transition
        const LERP_FACTOR = 0.1;

        const updateBounds = () => {
            const containerWidth = container.clientWidth;
            if (!containerWidth || containerWidth === lastWidth) return;
            lastWidth = containerWidth;
            maxShift = Math.max(0, (containerWidth - camera.clientWidth) / 2);
        };

        const tick = (now) => {
            updateBounds();

            if (maxShift > 0) {
                let targetOffset = 0;

                if (isMouseActive) {
                    // Manual control: map mouse percent to -maxShift..+maxShift
                    const ratio = mouseX / lastWidth; // 0..1
                    // Map 0..1 to -1..1 => (ratio - 0.5) * 2
                    // Then multiply by maxShift
                    targetOffset = (ratio - 0.5) * 2 * maxShift;

                    // Constrain it just in case
                    targetOffset = Math.max(-maxShift, Math.min(maxShift, targetOffset));
                } else {
                    // Auto mode: Sine wave (slow scan)
                    targetOffset = Math.sin((now - start) * speed) * maxShift;
                }

                // Smoothly interpolate currentOffset to targetOffset
                const dist = targetOffset - currentOffset;
                if (Math.abs(dist) > 0.1) {
                    currentOffset += dist * LERP_FACTOR;
                } else {
                    currentOffset = targetOffset;
                }

                camera.style.transform = `translateX(${currentOffset}px)`;
            } else {
                camera.style.transform = 'translateX(0)';
            }
            this.state.heroMotionFrame = requestAnimationFrame(tick);
        };

        const begin = () => {
            updateBounds();
            this.state.heroMotionFrame = requestAnimationFrame(tick);
        };

        // Event Listeners for Mouse Interaction
        container.addEventListener('mouseenter', () => { isMouseActive = true; });
        container.addEventListener('mouseleave', () => { isMouseActive = false; });
        container.addEventListener('mousemove', (e) => {
            const rect = container.getBoundingClientRect();
            mouseX = e.clientX - rect.left;
        });

        if (camera.complete) {
            begin();
        } else {
            camera.addEventListener('load', begin, { once: true });
        }

        window.addEventListener('resize', () => {
            updateBounds();
        });
    },

    initScrollReveal() {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

        const revealItems = [];
        const addReveal = (el, delay = 0) => {
            if (!el) return;
            el.classList.add('reveal');
            el.style.setProperty('--reveal-delay', `${delay}ms`);
            revealItems.push(el);
        };

        document.querySelectorAll('.section-header, .plan-block, .log-detail, .mission-clock-container').forEach(el => {
            addReveal(el, 0);
        });

        document.querySelectorAll('.grid-2, .grid-3').forEach(grid => {
            Array.from(grid.children).forEach((child, idx) => {
                addReveal(child, idx * 80);
            });
        });

        document.querySelectorAll('.footer-section').forEach((el, idx) => {
            addReveal(el, idx * 80);
        });

        const observer = new IntersectionObserver((entries, obs) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.classList.add('reveal-visible');
                    obs.unobserve(entry.target);
                }
            });
        }, { threshold: 0.15, rootMargin: '0px 0px -10% 0px' });

        revealItems.forEach(el => observer.observe(el));
    },

    /**
     * Handle newsletter subscription with enhanced validation and security
     * @param {Event} e - The form submit event
     */
    handleSubscribe(e) {
        e.preventDefault();
        const form = e.target;
        const btn = form.querySelector('button');
        const emailInput = form.querySelector('[name="email"]');
        const nameInput = form.querySelector('[name="name"]');
        const messageInput = form.querySelector('[name="message"]');
        const msgId = form.dataset.msgId || 'newsletter-msg';
        const msg = document.getElementById(msgId);
        const controls = Array.from(form.querySelectorAll('input, textarea, button'));
        const email = emailInput ? emailInput.value.trim() : '';
        const payload = {
            name: nameInput ? nameInput.value.trim() : '',
            email,
            message: messageInput ? messageInput.value.trim() : '',
            source: form.dataset.source || 'website'
        };

        // Clear previous messages
        msg.innerText = '';
        msg.style.color = '';

        if (!email) {
            msg.innerText = 'Please enter an email address.';
            msg.style.color = 'var(--text-dim)';
            if (emailInput) {
                emailInput.setAttribute('aria-invalid', 'true');
                emailInput.focus();
            }
            return;
        }

        // Enhanced email validation
        // RFC 5322 compliant regex (simplified but more robust)
        const emailRegex = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

        // Additional checks
        if (email.length > 254) { // RFC 5321 limit
            msg.innerText = 'Email address is too long.';
            msg.style.color = 'var(--text-dim)';
            if (emailInput) {
                emailInput.setAttribute('aria-invalid', 'true');
                emailInput.focus();
            }
            return;
        }

        if (!emailRegex.test(email)) {
            msg.innerText = 'Please enter a valid email address.';
            msg.style.color = 'var(--text-dim)';
            if (emailInput) {
                emailInput.setAttribute('aria-invalid', 'true');
                emailInput.focus();
            }
            return;
        }

        if (payload.name.length > 120) {
            msg.innerText = 'Name is too long.';
            msg.style.color = 'var(--text-dim)';
            if (nameInput) {
                nameInput.focus();
            }
            return;
        }

        if (payload.message.length > 2000) {
            msg.innerText = 'Message is too long.';
            msg.style.color = 'var(--text-dim)';
            if (messageInput) {
                messageInput.focus();
            }
            return;
        }

        // Clear invalid state
        if (emailInput) {
            emailInput.removeAttribute('aria-invalid');
        }

        const oldHtml = btn.innerHTML;
        controls.forEach(control => {
            if (control.name !== '_hp_field') {
                control.disabled = true;
            }
        });
        // Show simple loading state
        btn.innerHTML = '<span class="download-loader"></span><span class="download-text">PROCESSING</span>';
        btn.classList.add('downloading');
        msg.innerText = '';
        msg.style.color = '';

        const hpField = form.querySelector('[name="_hp_field"]');
        const hpValue = hpField ? hpField.value : '';
        const formStartedAt = form.querySelector('[name="_form_started_at"]')?.value || '';
        const formClient = form.querySelector('[name="_form_client"]')?.value || '';

        // First-party early-access submission
        this.submitToProtocol(payload, hpValue, formStartedAt, formClient, form, btn, controls, msg, oldHtml, emailInput);
    },

    async submitToProtocol(payload, hpValue, formStartedAt, formClient, form, btn, controls, msg, oldHtml, emailInput) {
        try {
            const response = await fetch('/api/subscribe', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    ...payload,
                    _hp_field: hpValue,
                    _form_started_at: formStartedAt,
                    _form_client: formClient
                }),
            });

            let data = {};
            const contentType = response.headers.get('content-type') || '';
            if (contentType.includes('application/json')) {
                data = await response.json();
            }

            if (!response.ok) {
                const error = new Error(data.error || 'Submission failed.');
                error.userMessage = data.error || 'Submission failed.';
                throw error;
            }

            const successMessage = data.message || 'Request received. We will contact you with early access updates.';

            // Minimal UI Confirmation
            btn.classList.remove('downloading');
            btn.innerHTML = '<i class="ph-bold ph-check"></i> CONFIRMED';
            btn.classList.add('btn-success');

            msg.innerText = successMessage;
            msg.style.color = 'var(--text-main)';
            msg.style.opacity = '1';

            // Reset after 3 seconds
            setTimeout(() => {
                btn.classList.remove('btn-success', 'downloading');
                btn.innerHTML = oldHtml;
                controls.forEach(control => {
                    if (control.name !== '_hp_field') {
                        control.disabled = false;
                    }
                });
                form.reset();
                if (emailInput) {
                    emailInput.removeAttribute('aria-invalid');
                }

                // Fade out message
                msg.style.transition = 'opacity 0.5s ease';
                msg.style.opacity = '0';
                setTimeout(() => {
                    msg.innerText = '';
                    msg.style.opacity = '1';
                }, 500);
            }, 3000);

        } catch (error) {
            console.error('Submission error:', error);
            btn.classList.remove('downloading');
            btn.innerHTML = oldHtml;
            controls.forEach(control => {
                if (control.name !== '_hp_field') {
                    control.disabled = false;
                }
            });
            msg.innerText = error && error.userMessage ? error.userMessage : 'System error. Please try again.';
            msg.style.color = 'var(--text-dim)';
        }
    },

    async subscribeWithRetry(url, data, maxRetries, btn, input, msg, oldHtml) {
        let lastError = null;

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), APP_CONFIG.TIMEOUT.SUBSCRIPTION);

                const response = await fetch(url, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                    },
                    body: JSON.stringify(data),
                    signal: controller.signal
                });

                clearTimeout(timeoutId);

                // Handle non-JSON responses
                let responseData;
                const contentType = response.headers.get('content-type');
                if (contentType && contentType.includes('application/json')) {
                    responseData = await response.json();
                } else {
                    throw new Error(`Unexpected response type: ${contentType}`);
                }

                if (responseData.success) {
                    // Show success state
                    btn.innerHTML = '<span class="download-check">OK</span><span class="download-text">SENT</span>';
                    btn.classList.remove('downloading');
                    btn.classList.add('download-success');
                    msg.innerText = responseData.message || 'Protocol established. Check your email.';
                    msg.style.color = 'var(--text-main)';
                    input.value = '';
                    input.removeAttribute('aria-invalid');

                    // Announce success to screen readers
                    msg.setAttribute('role', 'status');
                    msg.setAttribute('aria-live', 'polite');

                    // Reset button after delay
                    setTimeout(() => {
                        btn.classList.remove('download-success');
                        btn.innerHTML = oldHtml;
                        btn.disabled = false;
                        input.disabled = false;
                        setTimeout(() => {
                            if (msg.innerText.includes('successful') || msg.innerText.includes('established')) {
                                msg.innerText = '';
                                msg.removeAttribute('role');
                                msg.removeAttribute('aria-live');
                            }
                        }, 5000);
                    }, 2000);
                    return;
                } else {
                    // API returned error
                    btn.classList.remove('downloading');
                    btn.innerHTML = oldHtml;
                    btn.disabled = false;
                    msg.innerText = responseData.error || 'Subscription failed.';
                    msg.style.color = 'var(--text-dim)';
                    input.disabled = false;
                    return;
                }
            } catch (error) {
                lastError = error;

                // Don't retry on abort (timeout) or client errors
                if (error.name === 'AbortError') {
                    btn.classList.remove('downloading');
                    btn.innerHTML = oldHtml;
                    btn.disabled = false;
                    msg.innerText = 'Request timed out. Please check your connection and try again.';
                    msg.style.color = 'var(--text-dim)';
                    input.disabled = false;
                    return;
                }

                // Check if it's a network error that might be retryable
                if (attempt < maxRetries && (error.message.includes('fetch') || error.message.includes('network'))) {
                    Logger.log(`Subscription attempt ${attempt} failed, retrying...`);
                    await new Promise(resolve => setTimeout(resolve, APP_CONFIG.RETRY.BACKOFF_MULTIPLIER * attempt));
                    continue;
                }

                // Final attempt failed or non-retryable error
                Logger.error('Subscription error:', error);
                btn.classList.remove('downloading');
                btn.innerHTML = oldHtml;
                btn.disabled = false;

                // Provide user-friendly error messages
                if (error.message.includes('fetch') || error.message.includes('network') || error.message.includes('Failed to fetch')) {
                    msg.innerText = 'Unable to connect to server. Please check your internet connection and try again.';
                } else if (error.message.includes('timeout')) {
                    msg.innerText = 'Request timed out. Please try again.';
                } else {
                    msg.innerText = 'An unexpected error occurred. Please try again later.';
                }

                msg.style.color = 'var(--text-dim)';
                input.disabled = false;
                return;
            }
        }
    },

};

document.addEventListener('DOMContentLoaded', () => { app.init(); });

