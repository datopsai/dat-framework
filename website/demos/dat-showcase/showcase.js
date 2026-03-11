/**
 * DAT Animated Showcase - Interactive Script
 * Controls scene transitions, animations, and auto-play functionality
 */

// Configuration
const CONFIG = {
    autoPlayInterval: 8000, // 8 seconds per scene
    animationDuration: 600,
    checkAnimationDelay: 500,
};

// State
let currentScene = 1;
let totalScenes = 7;
let isAutoPlaying = false;
let autoPlayTimer = null;

// Initialize
document.addEventListener('DOMContentLoaded', () => {
    initializeObserver();
    initializeProgressDots();
    initializePlaybackControls();
    initializeVerificationAnimation();
    initializeUseCaseCards();

    // Mark first scene as visible
    document.getElementById('scene-1').classList.add('visible');
});

/**
 * Intersection Observer for scene visibility
 */
function initializeObserver() {
    const options = {
        root: null,
        rootMargin: '0px',
        threshold: 0.5
    };

    const observer = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                const sceneNum = parseInt(entry.target.id.split('-')[1]);
                currentScene = sceneNum;
                entry.target.classList.add('visible');
                updateProgressDots(sceneNum);

                // Trigger scene-specific animations
                triggerSceneAnimation(sceneNum);
            }
        });
    }, options);

    // Observe all scenes
    document.querySelectorAll('.scene').forEach(scene => {
        observer.observe(scene);
    });
}

/**
 * Progress dots navigation
 */
function initializeProgressDots() {
    const dots = document.querySelectorAll('.progress-dot');

    dots.forEach(dot => {
        dot.addEventListener('click', () => {
            const sceneNum = parseInt(dot.dataset.scene);
            scrollToScene(sceneNum);
        });
    });
}

function updateProgressDots(activeScene) {
    document.querySelectorAll('.progress-dot').forEach(dot => {
        const sceneNum = parseInt(dot.dataset.scene);
        if (sceneNum === activeScene) {
            dot.classList.add('active');
        } else {
            dot.classList.remove('active');
        }
    });
}

function scrollToScene(sceneNum) {
    const scene = document.getElementById(`scene-${sceneNum}`);
    if (scene) {
        scene.scrollIntoView({ behavior: 'smooth' });
    }
}

/**
 * Auto-play controls
 */
function initializePlaybackControls() {
    const playBtn = document.getElementById('autoplay-btn');

    playBtn.addEventListener('click', () => {
        if (isAutoPlaying) {
            stopAutoPlay();
        } else {
            startAutoPlay();
        }
    });
}

function startAutoPlay() {
    isAutoPlaying = true;
    document.getElementById('autoplay-btn').classList.add('playing');

    autoPlayTimer = setInterval(() => {
        if (currentScene < totalScenes) {
            scrollToScene(currentScene + 1);
        } else {
            // Loop back to start
            scrollToScene(1);
        }
    }, CONFIG.autoPlayInterval);
}

function stopAutoPlay() {
    isAutoPlaying = false;
    document.getElementById('autoplay-btn').classList.remove('playing');

    if (autoPlayTimer) {
        clearInterval(autoPlayTimer);
        autoPlayTimer = null;
    }
}

/**
 * Scene-specific animations
 */
function triggerSceneAnimation(sceneNum) {
    switch (sceneNum) {
        case 4:
            animateVerificationSteps();
            break;
        case 6:
            animateUseCaseCarousel();
            break;
    }
}

/**
 * Verification steps animation (Scene 4)
 */
function initializeVerificationAnimation() {
    // Reset check items on load
    const checkItems = document.querySelectorAll('.check-item');
    checkItems.forEach(item => {
        const icon = item.querySelector('.check-icon');
        icon.textContent = '⏳';
        icon.classList.add('loading');
    });
}

function animateVerificationSteps() {
    const checkItems = document.querySelectorAll('.check-item');

    checkItems.forEach((item, index) => {
        setTimeout(() => {
            const icon = item.querySelector('.check-icon');
            icon.textContent = '✓';
            icon.classList.remove('loading');
            icon.style.color = '#10b981';
        }, (index + 1) * CONFIG.checkAnimationDelay);
    });

    // Reset after animation completes
    setTimeout(() => {
        checkItems.forEach(item => {
            const icon = item.querySelector('.check-icon');
            icon.textContent = '⏳';
            icon.classList.add('loading');
            icon.style.color = '';
        });
    }, (checkItems.length + 2) * CONFIG.checkAnimationDelay + 2000);
}

/**
 * Use case cards interaction (Scene 6)
 */
function initializeUseCaseCards() {
    const cards = document.querySelectorAll('.use-case-card');

    cards.forEach(card => {
        card.addEventListener('click', () => {
            cards.forEach(c => c.classList.remove('active'));
            card.classList.add('active');
        });
    });
}

function animateUseCaseCarousel() {
    const cards = document.querySelectorAll('.use-case-card');
    let activeIndex = 0;

    // Rotate through cards
    const rotateCards = () => {
        cards.forEach(c => c.classList.remove('active'));
        cards[activeIndex].classList.add('active');
        activeIndex = (activeIndex + 1) % cards.length;
    };

    // Run animation for a few cycles
    const carouselTimer = setInterval(rotateCards, 2000);

    setTimeout(() => {
        clearInterval(carouselTimer);
    }, 8000);
}

/**
 * Keyboard navigation
 */
document.addEventListener('keydown', (e) => {
    switch (e.key) {
        case 'ArrowDown':
        case 'ArrowRight':
            e.preventDefault();
            if (currentScene < totalScenes) {
                scrollToScene(currentScene + 1);
            }
            break;
        case 'ArrowUp':
        case 'ArrowLeft':
            e.preventDefault();
            if (currentScene > 1) {
                scrollToScene(currentScene - 1);
            }
            break;
        case ' ':
            e.preventDefault();
            if (isAutoPlaying) {
                stopAutoPlay();
            } else {
                startAutoPlay();
            }
            break;
        case 'Home':
            e.preventDefault();
            scrollToScene(1);
            break;
        case 'End':
            e.preventDefault();
            scrollToScene(totalScenes);
            break;
    }
});

/**
 * Touch/Swipe support for mobile
 */
let touchStartY = 0;

document.addEventListener('touchstart', (e) => {
    touchStartY = e.touches[0].clientY;
});

document.addEventListener('touchend', (e) => {
    const touchEndY = e.changedTouches[0].clientY;
    const diff = touchStartY - touchEndY;

    if (Math.abs(diff) > 50) {
        if (diff > 0 && currentScene < totalScenes) {
            // Swipe up - next scene
            scrollToScene(currentScene + 1);
        } else if (diff < 0 && currentScene > 1) {
            // Swipe down - previous scene
            scrollToScene(currentScene - 1);
        }
    }
});

/**
 * Particle/ambient effects (optional enhancement)
 */
function createParticles() {
    const scenes = document.querySelectorAll('.scene');

    scenes.forEach(scene => {
        const particleContainer = document.createElement('div');
        particleContainer.className = 'particles';
        particleContainer.style.cssText = `
            position: absolute;
            inset: 0;
            overflow: hidden;
            pointer-events: none;
            z-index: 1;
        `;

        for (let i = 0; i < 20; i++) {
            const particle = document.createElement('div');
            particle.style.cssText = `
                position: absolute;
                width: 4px;
                height: 4px;
                background: rgba(99, 102, 241, 0.3);
                border-radius: 50%;
                left: ${Math.random() * 100}%;
                top: ${Math.random() * 100}%;
                animation: float ${5 + Math.random() * 5}s ease-in-out infinite;
                animation-delay: ${Math.random() * 5}s;
            `;
            particleContainer.appendChild(particle);
        }

        scene.appendChild(particleContainer);
    });
}

// Initialize particles on load
createParticles();

console.log('DAT Showcase initialized. Use arrow keys or scroll to navigate.');
