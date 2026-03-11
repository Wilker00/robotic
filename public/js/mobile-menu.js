/**
 * Mobile Menu Toggle Functionality
 */

(function () {
    'use strict';

    // Wait for DOM to be ready
    document.addEventListener('DOMContentLoaded', function () {
        const menuToggle = document.querySelector('.mobile-menu-toggle');
        const menuOverlay = document.querySelector('.mobile-menu-overlay');
        const mobileNavLinks = document.querySelectorAll('.mobile-nav-link');
        const body = document.body;

        if (!menuToggle || !menuOverlay) {
            console.warn('Mobile menu elements not found');
            return;
        }

        // Toggle mobile menu
        function toggleMobileMenu() {
            const isOpen = menuToggle.classList.contains('active');

            if (isOpen) {
                closeMobileMenu();
            } else {
                openMobileMenu();
            }
        }

        // Open mobile menu
        function openMobileMenu() {
            menuToggle.classList.add('active');
            menuOverlay.classList.add('active');
            body.classList.add('mobile-menu-open');
            menuToggle.setAttribute('aria-expanded', 'true');
        }

        // Close mobile menu
        function closeMobileMenu() {
            menuToggle.classList.remove('active');
            menuOverlay.classList.remove('active');
            body.classList.remove('mobile-menu-open');
            menuToggle.setAttribute('aria-expanded', 'false');
        }

        // Event listeners
        menuToggle.addEventListener('click', toggleMobileMenu);

        // Close menu when clicking on a link
        mobileNavLinks.forEach(link => {
            link.addEventListener('click', function () {
                closeMobileMenu();

                // Update active state
                mobileNavLinks.forEach(l => l.classList.remove('active'));
                this.classList.add('active');
            });
        });

        // Close menu when clicking outside
        menuOverlay.addEventListener('click', function (e) {
            if (e.target === menuOverlay) {
                closeMobileMenu();
            }
        });

        // Close menu on escape key
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && menuToggle.classList.contains('active')) {
                closeMobileMenu();
            }
        });

        // Sync active state with desktop nav
        const desktopNavLinks = document.querySelectorAll('.nav-links a');
        const observer = new MutationObserver(function (mutations) {
            mutations.forEach(function (mutation) {
                if (mutation.type === 'attributes' && mutation.attributeName === 'class') {
                    const target = mutation.target;
                    if (target.classList.contains('active')) {
                        const view = target.getAttribute('data-view');
                        mobileNavLinks.forEach(link => {
                            if (link.getAttribute('data-view') === view) {
                                link.classList.add('active');
                            } else {
                                link.classList.remove('active');
                            }
                        });
                    }
                }
            });
        });

        // Observe desktop nav links for active state changes
        desktopNavLinks.forEach(link => {
            observer.observe(link, { attributes: true });
        });
    });
})();
