// ============================================================================
// DAT Agent Detection Pixel
// Free AI Agent Traffic Detection for Websites
// ============================================================================

interface DATConfig {
  siteId: string;
  endpoint?: string;
  debug?: boolean;
  onDetection?: (result: DetectionResult) => void;
}

interface DetectionResult {
  isAgent: boolean;
  confidence: number;
  signals: AgentSignal[];
  visitorId: string;
  timestamp: number;
}

interface AgentSignal {
  signal: string;
  detected: boolean;
  confidence: number;
  details?: string;
}

interface BehaviorMetrics {
  mouseMovements: number;
  keystrokes: number;
  scrollEvents: number;
  clickPatterns: number[];
  timeOnPage: number;
  navigationPattern: string;
}

// ============================================================================
// Detection Engine
// ============================================================================

class DATDetector {
  private config: DATConfig;
  private metrics: BehaviorMetrics;
  private startTime: number;
  private visitorId: string;
  private detected: boolean = false;

  constructor(config: DATConfig) {
    this.config = {
      endpoint: 'https://detect.dat.io/api/v1',
      debug: false,
      ...config,
    };

    this.metrics = {
      mouseMovements: 0,
      keystrokes: 0,
      scrollEvents: 0,
      clickPatterns: [],
      timeOnPage: 0,
      navigationPattern: '',
    };

    this.startTime = Date.now();
    this.visitorId = this.generateVisitorId();

    this.init();
  }

  private init(): void {
    // Start behavior tracking
    this.trackBehavior();

    // Run detection after initial load
    setTimeout(() => this.runDetection(), 2000);

    // Periodic detection
    setInterval(() => this.runDetection(), 10000);

    // Report on page unload
    window.addEventListener('beforeunload', () => this.report());
  }

  private trackBehavior(): void {
    // Mouse movement tracking
    let lastMouseTime = 0;
    document.addEventListener('mousemove', () => {
      const now = Date.now();
      if (now - lastMouseTime > 50) {
        this.metrics.mouseMovements++;
        lastMouseTime = now;
      }
    });

    // Keystroke tracking
    document.addEventListener('keydown', () => {
      this.metrics.keystrokes++;
    });

    // Scroll tracking
    window.addEventListener('scroll', () => {
      this.metrics.scrollEvents++;
    });

    // Click pattern tracking
    document.addEventListener('click', (e) => {
      this.metrics.clickPatterns.push(Date.now() - this.startTime);
    });

    // Navigation pattern
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.entryType === 'navigation') {
          this.metrics.navigationPattern = (entry as any).type;
        }
      }
    });
    observer.observe({ entryTypes: ['navigation'] });
  }

  private runDetection(): void {
    this.metrics.timeOnPage = Date.now() - this.startTime;

    const signals: AgentSignal[] = [];
    let totalScore = 0;

    // ========================================
    // Signal 1: User Agent Analysis
    // ========================================
    const userAgent = navigator.userAgent.toLowerCase();
    const agentKeywords = [
      'bot', 'crawler', 'spider', 'scraper', 'headless',
      'phantom', 'selenium', 'puppeteer', 'playwright', 'webdriver',
      'python-requests', 'axios', 'node-fetch', 'curl', 'wget',
      'gpt', 'claude', 'anthropic', 'openai', 'gemini',
    ];

    const uaMatch = agentKeywords.some(k => userAgent.includes(k));
    signals.push({
      signal: 'user_agent',
      detected: uaMatch,
      confidence: uaMatch ? 0.9 : 0.1,
      details: uaMatch ? 'Agent keyword in User-Agent' : undefined,
    });
    if (uaMatch) totalScore += 0.9;

    // ========================================
    // Signal 2: WebDriver Detection
    // ========================================
    const hasWebDriver = !!(
      (navigator as any).webdriver ||
      (window as any).__webdriver_evaluate ||
      (window as any).__selenium_evaluate ||
      (window as any).__fxdriver_evaluate ||
      (window as any).__driver_unwrapped ||
      (window as any).__webdriver_unwrapped ||
      (window as any).__driver_evaluate ||
      (window as any).__webdriver_script_function ||
      (window as any).__webdriver_script_func ||
      (window as any).__webdriver_script_fn ||
      (document as any).__webdriver_evaluate ||
      (document as any).__selenium_evaluate ||
      (document as any).__driver_evaluate ||
      (document as any).__fxdriver_evaluate
    );

    signals.push({
      signal: 'webdriver',
      detected: hasWebDriver,
      confidence: hasWebDriver ? 1.0 : 0.0,
      details: hasWebDriver ? 'WebDriver API detected' : undefined,
    });
    if (hasWebDriver) totalScore += 1.0;

    // ========================================
    // Signal 3: Headless Browser Detection
    // ========================================
    const isHeadless = (
      !window.chrome ||
      !navigator.plugins?.length ||
      navigator.languages?.length === 0 ||
      !window.outerWidth ||
      !window.outerHeight
    );

    signals.push({
      signal: 'headless',
      detected: isHeadless,
      confidence: isHeadless ? 0.7 : 0.1,
      details: isHeadless ? 'Headless browser characteristics' : undefined,
    });
    if (isHeadless) totalScore += 0.7;

    // ========================================
    // Signal 4: Mouse Movement Analysis
    // ========================================
    const timeOnPageSeconds = this.metrics.timeOnPage / 1000;
    const mouseMovesPerSecond = this.metrics.mouseMovements / timeOnPageSeconds;
    const noMouseMovement = timeOnPageSeconds > 5 && this.metrics.mouseMovements < 3;

    signals.push({
      signal: 'mouse_behavior',
      detected: noMouseMovement,
      confidence: noMouseMovement ? 0.6 : 0.1,
      details: noMouseMovement ? `Only ${this.metrics.mouseMovements} movements in ${timeOnPageSeconds.toFixed(1)}s` : undefined,
    });
    if (noMouseMovement) totalScore += 0.6;

    // ========================================
    // Signal 5: Keyboard Activity
    // ========================================
    const noKeystrokes = timeOnPageSeconds > 10 && this.metrics.keystrokes === 0;

    signals.push({
      signal: 'keyboard_behavior',
      detected: noKeystrokes,
      confidence: noKeystrokes ? 0.4 : 0.1,
      details: noKeystrokes ? 'No keyboard activity' : undefined,
    });
    if (noKeystrokes) totalScore += 0.4;

    // ========================================
    // Signal 6: Screen/Window Properties
    // ========================================
    const suspiciousScreen = (
      window.screen.width === 800 && window.screen.height === 600 ||
      window.screen.width === 1024 && window.screen.height === 768 ||
      window.innerWidth === window.outerWidth
    );

    signals.push({
      signal: 'screen_properties',
      detected: suspiciousScreen,
      confidence: suspiciousScreen ? 0.5 : 0.1,
    });
    if (suspiciousScreen) totalScore += 0.5;

    // ========================================
    // Signal 7: Timing Patterns
    // ========================================
    const clicks = this.metrics.clickPatterns;
    let suspiciousTiming = false;

    if (clicks.length >= 3) {
      // Check for perfectly regular intervals (robot-like)
      const intervals = [];
      for (let i = 1; i < clicks.length; i++) {
        intervals.push(clicks[i] - clicks[i - 1]);
      }

      const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
      const variance = intervals.reduce((a, b) => a + Math.pow(b - avgInterval, 2), 0) / intervals.length;

      // Very low variance = suspicious
      suspiciousTiming = variance < 100;
    }

    signals.push({
      signal: 'timing_patterns',
      detected: suspiciousTiming,
      confidence: suspiciousTiming ? 0.6 : 0.1,
      details: suspiciousTiming ? 'Robot-like click timing' : undefined,
    });
    if (suspiciousTiming) totalScore += 0.6;

    // ========================================
    // Signal 8: Canvas Fingerprint
    // ========================================
    let canvasBlocked = false;
    try {
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.textBaseline = 'top';
        ctx.font = '14px Arial';
        ctx.fillText('DAT', 2, 2);
        const data = canvas.toDataURL();
        canvasBlocked = data === 'data:,';
      }
    } catch {
      canvasBlocked = true;
    }

    signals.push({
      signal: 'canvas_fingerprint',
      detected: canvasBlocked,
      confidence: canvasBlocked ? 0.5 : 0.1,
    });
    if (canvasBlocked) totalScore += 0.5;

    // ========================================
    // Calculate Final Score
    // ========================================
    const maxPossibleScore = 5.2; // Sum of all max confidences
    const normalizedScore = Math.min(1, totalScore / maxPossibleScore);
    const isAgent = normalizedScore > 0.4;

    const result: DetectionResult = {
      isAgent,
      confidence: normalizedScore,
      signals,
      visitorId: this.visitorId,
      timestamp: Date.now(),
    };

    // Debug logging
    if (this.config.debug) {
      console.log('[DAT] Detection result:', result);
    }

    // Callback
    if (this.config.onDetection) {
      this.config.onDetection(result);
    }

    // Report if agent detected and not already reported
    if (isAgent && !this.detected) {
      this.detected = true;
      this.report();
    }
  }

  private async report(): Promise<void> {
    this.metrics.timeOnPage = Date.now() - this.startTime;

    const data = {
      siteId: this.config.siteId,
      visitorId: this.visitorId,
      timestamp: Date.now(),
      isAgent: this.detected,
      metrics: this.metrics,
      userAgent: navigator.userAgent,
      url: window.location.href,
      referrer: document.referrer,
    };

    try {
      const endpoint = `${this.config.endpoint}/detect`;

      // Use sendBeacon for reliability on page unload
      if (navigator.sendBeacon) {
        navigator.sendBeacon(endpoint, JSON.stringify(data));
      } else {
        fetch(endpoint, {
          method: 'POST',
          body: JSON.stringify(data),
          headers: { 'Content-Type': 'application/json' },
          keepalive: true,
        });
      }

      if (this.config.debug) {
        console.log('[DAT] Report sent:', data);
      }
    } catch (error) {
      if (this.config.debug) {
        console.error('[DAT] Report failed:', error);
      }
    }
  }

  private generateVisitorId(): string {
    // Try to get from storage first
    try {
      const stored = localStorage.getItem('dat_visitor_id');
      if (stored) return stored;

      const id = 'v_' + Math.random().toString(36).substring(2, 15);
      localStorage.setItem('dat_visitor_id', id);
      return id;
    } catch {
      return 'v_' + Math.random().toString(36).substring(2, 15);
    }
  }

  // Public method to force detection
  public detect(): DetectionResult {
    this.runDetection();
    return {
      isAgent: this.detected,
      confidence: 0,
      signals: [],
      visitorId: this.visitorId,
      timestamp: Date.now(),
    };
  }

  // Public method to get current metrics
  public getMetrics(): BehaviorMetrics {
    return { ...this.metrics };
  }
}

// ============================================================================
// Auto-initialization
// ============================================================================

// Check for inline config
const script = document.currentScript as HTMLScriptElement;
const siteId = script?.getAttribute('data-site-id');

if (siteId) {
  const debug = script?.getAttribute('data-debug') === 'true';
  (window as any).DAT = new DATDetector({ siteId, debug });
}

// Export for manual initialization
export { DATDetector, DATConfig, DetectionResult };
