// Debug: understand what Playwright sees on a FB Ad Library page
const { chromium } = require('playwright');

(async () => {
  const url = process.argv[2] || 'https://www.facebook.com/ads/library/?id=123456789';
  console.log('Testing URL:', url);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });
  const page = await context.newPage();

  // Track all video-related network requests
  const videoNetworkUrls = [];
  page.on('response', (resp) => {
    const u = resp.url();
    const ct = resp.headers()['content-type'] || '';
    if (ct.includes('video') || u.match(/\.(mp4|webm|mov)/i) || u.includes('video')) {
      videoNetworkUrls.push({ url: u.substring(0, 150), contentType: ct });
    }
  });

  await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForTimeout(3000);

  // Try to close cookie/login dialogs
  for (const sel of ['[aria-label="Close"]', '[aria-label="Decline optional cookies"]', 'button:has-text("Allow all cookies")']) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 500 }).catch(() => false)) {
        await btn.click({ timeout: 1000 }).catch(() => {});
        await page.waitForTimeout(1000);
      }
    } catch {}
  }

  await page.waitForTimeout(2000);

  // Take screenshots
  await page.screenshot({ path: '/tmp/fb_page_full.png', fullPage: true });
  console.log('Screenshot saved: /tmp/fb_page_full.png');

  // Get page URL after any redirects
  console.log('\nFinal URL:', page.url());
  console.log('Page title:', await page.title());

  // Find ALL video elements
  const videos = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('video')).map((v, i) => ({
      index: i,
      src: v.src || '',
      sources: Array.from(v.querySelectorAll('source')).map(s => ({ src: s.src, type: s.type })),
      parentClasses: v.parentElement?.className || '',
      grandparentClasses: v.parentElement?.parentElement?.className || '',
      poster: v.poster || '',
      width: v.offsetWidth,
      height: v.offsetHeight,
      visible: v.offsetWidth > 0 && v.offsetHeight > 0,
    }));
  });
  console.log('\n=== ALL VIDEO ELEMENTS ===');
  console.log(JSON.stringify(videos, null, 2));

  // Find all links with "See ad details" text
  const seeAdDetails = await page.evaluate(() => {
    const links = Array.from(document.querySelectorAll('a, button, [role="button"], span'));
    return links
      .filter(l => l.innerText?.includes('See ad details') || l.innerText?.includes('Ad details'))
      .map(l => ({ tag: l.tagName, text: l.innerText?.trim().substring(0, 100), href: l.href || '' }));
  });
  console.log('\n=== "See ad details" elements ===');
  console.log(JSON.stringify(seeAdDetails, null, 2));

  // Find all headings to understand page structure
  const headings = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('h1, h2, h3, [role="heading"]')).map(h => ({
      tag: h.tagName,
      text: h.innerText?.trim().substring(0, 100),
      ariaLevel: h.getAttribute('aria-level'),
    }));
  });
  console.log('\n=== HEADINGS ===');
  console.log(JSON.stringify(headings, null, 2));

  // Network video URLs captured
  console.log('\n=== VIDEO NETWORK REQUESTS ===');
  console.log(JSON.stringify(videoNetworkUrls, null, 2));

  // Get the page's HTML structure around video elements
  const videoContext = await page.evaluate(() => {
    const video = document.querySelector('video');
    if (!video) return 'No video found';
    // Walk up 5 levels
    let el = video;
    for (let i = 0; i < 5 && el.parentElement; i++) el = el.parentElement;
    return el.innerHTML.substring(0, 1000);
  });
  console.log('\n=== VIDEO CONTEXT HTML (first 1000 chars) ===');
  console.log(videoContext);

  await browser.close();
})();
