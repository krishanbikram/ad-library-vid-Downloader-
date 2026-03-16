const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const { chromium: playwright } = require('playwright-core');
const sparticuz = require('@sparticuz/chromium');
const path = require('path');
const https = require('https');
const http = require('http');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ──────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Rate limiter: 10 requests per minute per IP
const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { status: 'error', message: 'Too many requests. Please wait a minute and try again.' },
});
app.use('/fetch-ad', limiter);

// ── URL Validation ─────────────────────────────────────────
function isValidFacebookAdUrl(url) {
  try {
    const parsed = new URL(url);
    return (
      (parsed.hostname === 'www.facebook.com' || parsed.hostname === 'facebook.com') &&
      parsed.pathname.includes('/ads/library')
    );
  } catch {
    return false;
  }
}

// Extract library ID from URL if present
function extractAdId(url) {
  try {
    const parsed = new URL(url);
    return parsed.searchParams.get('id') || null;
  } catch {
    return null;
  }
}

// ── POST /fetch-ad ─────────────────────────────────────────
app.post('/fetch-ad', async (req, res) => {
  const { url } = req.body;

  if (!url || !isValidFacebookAdUrl(url)) {
    return res.status(400).json({
      status: 'error',
      message: 'Please provide a valid Facebook Ad Library URL (e.g. https://www.facebook.com/ads/library/?id=XXXXXX)',
    });
  }

  const adId = extractAdId(url);
  let browser;

  try {
    console.log('[fetch-ad] Launching browser for:', url);
    console.log('[fetch-ad] Extracted ad ID:', adId);

    const isVercel = process.env.VERCEL === '1';
    const localExecutablePath = process.platform === 'win32'
      ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      : process.platform === 'linux'
        ? '/usr/bin/google-chrome'
        : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
        
    const executablePath = isVercel 
      ? await sparticuz.executablePath() 
      : localExecutablePath;

    browser = await playwright.launch({
      args: isVercel ? sparticuz.args : ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      defaultViewport: sparticuz.defaultViewport,
      executablePath: executablePath,
      headless: isVercel ? sparticuz.headless : true,
    });

    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    });

    const page = await context.newPage();

    // ── Intercept video network responses to capture direct video URLs ──
    const capturedVideoUrls = [];
    page.on('response', (resp) => {
      const respUrl = resp.url();
      const ct = resp.headers()['content-type'] || '';
      if (ct.includes('video') || respUrl.match(/\.(mp4|webm|mov)(\?|$)/i)) {
        capturedVideoUrls.push(respUrl);
      }
    });

    // Navigate
    console.log('[fetch-ad] Navigating...');
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    await page.waitForTimeout(3000);

    // ── Dismiss cookie/login dialogs ──
    for (const sel of [
      '[aria-label="Close"]',
      '[aria-label="Decline optional cookies"]',
      '[aria-label="Allow all cookies"]',
      'button:has-text("Allow all cookies")',
      'button:has-text("Close")',
    ]) {
      try {
        const btn = page.locator(sel).first();
        if (await btn.isVisible({ timeout: 500 }).catch(() => false)) {
          await btn.click({ timeout: 1000 }).catch(() => {});
          await page.waitForTimeout(800);
        }
      } catch {}
    }

    await page.waitForTimeout(1000);

    // ── STRATEGY: Find the specific ad by its Library ID ──
    // If we have an ad ID, we look for the ad card that contains that ID,
    // then click "See ad details" on that specific card to get the full ad view.
    let foundSpecificAd = false;

    if (adId) {
      console.log('[fetch-ad] Looking for specific ad with Library ID:', adId);

      // Facebook shows "Library ID: XXXXX" text near each ad. Find the one matching our ID.
      // Then click "See ad details" in that same ad card.
      try {
        // Look for the Library ID text on the page
        const adIdLocator = page.locator(`text=Library ID: ${adId}`).first();
        if (await adIdLocator.isVisible({ timeout: 3000 }).catch(() => false)) {
          console.log('[fetch-ad] Found Library ID text on page');

          // Find the parent ad card container — walk up until we find the "See ad details" link
          // Click "See ad details" that is closest to this Library ID
          const detailsBtn = page.locator(`text=Library ID: ${adId}`)
            .locator('xpath=ancestor::div[.//span[contains(text(),"See ad details")]]')
            .locator('text=See ad details')
            .first();

          if (await detailsBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
            console.log('[fetch-ad] Clicking "See ad details" for this specific ad...');
            await detailsBtn.click({ timeout: 3000 });
            await page.waitForTimeout(4000);
            foundSpecificAd = true;
          }
        }
      } catch (e) {
        console.log('[fetch-ad] Could not locate specific ad card by ID:', e.message);
      }

      // Fallback: scroll to find the ad if not immediately visible
      if (!foundSpecificAd) {
        console.log('[fetch-ad] Trying scroll-based search for ad ID...');
        for (let scroll = 0; scroll < 5; scroll++) {
          await page.evaluate(() => window.scrollBy(0, 800));
          await page.waitForTimeout(1500);
          try {
            const adIdLocator = page.locator(`text=Library ID: ${adId}`).first();
            if (await adIdLocator.isVisible({ timeout: 1000 }).catch(() => false)) {
              // Click the nearest "See ad details"
              const detailsBtn = page.locator(`text=Library ID: ${adId}`)
                .locator('xpath=ancestor::div[.//span[contains(text(),"See ad details")]]')
                .locator('text=See ad details')
                .first();
              if (await detailsBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
                await detailsBtn.click({ timeout: 3000 });
                await page.waitForTimeout(4000);
                foundSpecificAd = true;
                break;
              }
            }
          } catch {}
        }
      }

      // If still not found, try to directly construct the ad detail URL
      if (!foundSpecificAd) {
        console.log('[fetch-ad] Trying direct ad detail navigation...');
        try {
          // Try the alternate URL format that goes directly to a single ad
          const directUrl = `https://www.facebook.com/ads/library/?id=${adId}`;
          if (directUrl !== url) {
            await page.goto(directUrl, { waitUntil: 'networkidle', timeout: 30000 });
            await page.waitForTimeout(3000);
          }

          // Scroll down to load the ad content
          await page.evaluate(() => window.scrollBy(0, 500));
          await page.waitForTimeout(2000);

          // Try clicking the first "See ad details" button (there should be only one for this ID)
          const detailsBtn = page.locator('text=See ad details').first();
          if (await detailsBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
            await detailsBtn.click({ timeout: 3000 });
            await page.waitForTimeout(4000);
            foundSpecificAd = true;
          }
        } catch (e) {
          console.log('[fetch-ad] Direct navigation fallback failed:', e.message);
        }
      }
    } else {
      // No ad ID — just click the first "See ad details"
      console.log('[fetch-ad] No specific ad ID, clicking first "See ad details"...');
      try {
        const detailsBtn = page.locator('text=See ad details').first();
        if (await detailsBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          await detailsBtn.click({ timeout: 3000 });
          await page.waitForTimeout(4000);
          foundSpecificAd = true;
        }
      } catch {}
    }

    console.log('[fetch-ad] Specific ad found:', foundSpecificAd);

    // ── Now scrape from the current page state ──
    // Clear captured video URLs after navigation/clicking so we only get the specific ad's video
    const preClickVideos = [...capturedVideoUrls];
    capturedVideoUrls.length = 0;

    // If we clicked "See ad details", a modal or detail view should now be open
    // Try to play the video if there's a play button
    try {
      const playBtn = page.locator('[aria-label="Play"]').first();
      if (await playBtn.isVisible({ timeout: 1500 }).catch(() => false)) {
        await playBtn.click({ timeout: 2000 }).catch(() => {});
        await page.waitForTimeout(2000);
      }
    } catch {}

    // ── Scrape data from DOM ──
    const data = await page.evaluate((targetAdId) => {
      let mediaType = null;
      let mediaUrl = null;
      let advertiser = null;
      let description = null;

      // ── Determine scraping context ──
      // If a detail dialog/overlay is open, scope our search to it
      let searchRoot = document;
      const dialogs = document.querySelectorAll('[role="dialog"], [aria-modal="true"]');
      if (dialogs.length > 0) {
        searchRoot = dialogs[dialogs.length - 1]; // Use the last (topmost) dialog
      }

      // ── Find video element ──
      const videoEl = searchRoot.querySelector('video');
      if (videoEl) {
        mediaType = 'video';
        const sourceEl = videoEl.querySelector('source');
        if (sourceEl && sourceEl.src) {
          mediaUrl = sourceEl.src;
        } else if (videoEl.src) {
          mediaUrl = videoEl.src;
        }
      }

      // ── Fallback: find large image ──
      if (!mediaUrl) {
        const images = Array.from(searchRoot.querySelectorAll('img'));
        const largeImages = images
          .filter((img) => img.naturalWidth > 200 && img.naturalHeight > 200)
          .sort((a, b) => b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight);
        if (largeImages.length > 0) {
          mediaType = 'image';
          mediaUrl = largeImages[0].src;
        }
      }

      // ── Advertiser name ──
      // Look for the page name / advertiser — typically in a link or heading
      // In the ad detail view, the page name is often the first prominent text
      const allLinks = searchRoot.querySelectorAll('a[href*="/ads/library/"]');
      for (const link of allLinks) {
        const text = link.innerText?.trim();
        if (text && text.length > 1 && text.length < 80 && !text.includes('Library') && !text.includes('See ')) {
          advertiser = text;
          break;
        }
      }

      // Fallback advertiser from headings
      if (!advertiser) {
        const headings = searchRoot.querySelectorAll('[role="heading"]');
        for (const h of headings) {
          const text = h.innerText?.trim();
          if (text && text.length > 1 && text.length < 80 &&
              !text.includes('Select') && !text.includes('Library') &&
              !text.includes('Log in') && !text.includes('Link to ad') &&
              !text.includes('No ads') && !text.includes('results')) {
            advertiser = text;
            break;
          }
        }
      }

      // ── Description — look for "Sponsored" labeled content ──
      const spans = searchRoot.querySelectorAll('span, div');
      let bestDesc = '';
      for (const el of spans) {
        const t = el.innerText?.trim();
        if (
          t && t.length > 20 && t.length < 2000 &&
          t.length > bestDesc.length &&
          el.children.length < 5 &&
          !t.includes('Library ID') &&
          !t.includes('See ad details') &&
          !t.includes('Select country') &&
          !t.includes('~') &&
          !t.includes('About ads')
        ) {
          bestDesc = t;
        }
      }
      if (bestDesc) description = bestDesc;

      return { mediaType, mediaUrl, advertiser, description };
    }, adId);

    // ── If DOM scraping didn't find video, use network-captured URLs ──
    if (!data.mediaUrl && capturedVideoUrls.length > 0) {
      data.mediaType = 'video';
      data.mediaUrl = capturedVideoUrls[capturedVideoUrls.length - 1]; // Last one is likely from the ad detail
      console.log('[fetch-ad] Using network-intercepted video URL');
    }

    // If still nothing, try the pre-click captured videos (from initial page load)
    if (!data.mediaUrl && preClickVideos.length > 0) {
      data.mediaType = 'video';
      data.mediaUrl = preClickVideos[0];
      console.log('[fetch-ad] Using pre-click network-intercepted video URL');
    }

    // ── UPGRADE TO HIGH DEFINITION (HD) ──
    try {
      if (data.mediaType === 'video' && data.mediaUrl) {
        const html = await page.content();
        let upgraded = false;
        
        // Strategy 1: Find the URL's unique filename in the HTML payload, then look for adjacent HD keys
        const urlPath = data.mediaUrl.split('?')[0]; 
        const filenameParts = urlPath.split('/');
        let filename = filenameParts[filenameParts.length - 1];
        
        if (filename.length > 10) {
          filename = decodeURIComponent(filename);
          const baseFilename = filename.split('.')[0]; // remove .mp4
          
          const fileIndex = html.indexOf(baseFilename);
          if (fileIndex !== -1) {
            // Look closely around where this video was defined in the Relay/React JSON
            const chunk = html.substring(Math.max(0, fileIndex - 4000), fileIndex + 4000);
            const hdRegexList = [
               /"playable_url_quality_hd"\s*:\s*"([^"]+)"/,
               /"browser_native_hd_url"\s*:\s*"([^"]+)"/,
               /"hd_src"\s*:\s*"([^"]+)"/,
               /"video_hd_url"\s*:\s*"([^"]+)"/
            ];
            
            for (const regex of hdRegexList) {
               const match = chunk.match(regex);
               if (match && match[1] && match[1] !== "null" && match[1] !== "undefined") {
                  let decoded = match[1].replace(/\\/g, '');
                  if (decoded.startsWith('http')) {
                     console.log('[fetch-ad] 🚀 Upgraded video to HD quality based on payload proximity!');
                     data.mediaUrl = decoded;
                     upgraded = true;
                     break;
                  }
               }
            }
          }
        }
        
        // Strategy 2: If we didn't upgrade via proximity, search the whole page for any hd_src.
        // If there's primarily one ad on the page, the first HD url we find is highly likely the right one.
        if (!upgraded) {
          const generalHdRegexList = [
             /"playable_url_quality_hd":"([^"]+)"/g,
             /"browser_native_hd_url":"([^"]+)"/g,
             /"hd_src":"([^"]+)"/g,
             /"video_hd_url":"([^"]+)"/g
          ];
          
          let potentialHdUrls = [];
          for (const regex of generalHdRegexList) {
             let match;
             while ((match = regex.exec(html)) !== null) {
                if (match[1] && match[1] !== "null" && match[1] !== "undefined") {
                   let decoded = match[1].replace(/\\/g, '');
                   if (decoded.startsWith('http')) {
                      potentialHdUrls.push(decoded);
                   }
                }
             }
          }
          
          if (potentialHdUrls.length > 0) {
             console.log('[fetch-ad] 🚀 Upgraded video to HD quality based on general page search!');
             data.mediaUrl = potentialHdUrls[0];
          }
        }
      }
    } catch (err) {
      console.log('[fetch-ad] Error during HD upgrade logic:', err.message);
    }

    await browser.close();
    browser = null;

    console.log('[fetch-ad] Result:', {
      mediaType: data.mediaType,
      mediaUrl: data.mediaUrl ? data.mediaUrl.substring(0, 100) + '...' : null,
      advertiser: data.advertiser,
      descriptionLength: data.description?.length || 0,
    });

    if (!data.mediaUrl) {
      return res.status(404).json({
        status: 'error',
        message:
          'Could not find any media (video or image) on this page. The ad may have been removed, or Facebook may require login to view this ad.',
      });
    }

    return res.json({
      status: 'success',
      mediaType: data.mediaType,
      mediaUrl: data.mediaUrl,
      advertiser: data.advertiser || 'Unknown Advertiser',
      description: data.description || '',
    });
  } catch (err) {
    console.error('[fetch-ad] Error:', err.message);
    return res.status(500).json({
      status: 'error',
      message: err.message.includes('timeout') || err.message.includes('Timeout')
        ? 'The page took too long to load. Please try again.'
        : `Something went wrong while fetching the ad: ${err.message}`,
    });
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
});

// ── GET /download — Proxy media so the browser can download cross-origin files ──
app.get('/download', async (req, res) => {
  const mediaUrl = req.query.url;
  if (!mediaUrl) {
    return res.status(400).json({ status: 'error', message: 'Missing URL parameter.' });
  }

  try {
    const parsedUrl = new URL(mediaUrl);
    const protocol = parsedUrl.protocol === 'https:' ? https : http;

    protocol
      .get(mediaUrl, { headers: { 'User-Agent': 'Mozilla/5.0' } }, (proxyRes) => {
        const contentType = proxyRes.headers['content-type'] || 'application/octet-stream';
        const ext = contentType.includes('video') ? 'mp4' : contentType.includes('image') ? 'jpg' : 'bin';
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="ad-media.${ext}"`);
        proxyRes.pipe(res);
      })
      .on('error', () => {
        res.status(500).json({ status: 'error', message: 'Failed to download media.' });
      });
  } catch {
    res.status(400).json({ status: 'error', message: 'Invalid media URL.' });
  }
});

// ── GET /generate-srt — Generate basic SRT file from description ──
app.post('/generate-srt', (req, res) => {
  const { description, duration } = req.body;
  
  if (!description) {
    return res.status(400).json({ status: 'error', message: 'Missing description.' });
  }

  // Use a default duration of 60 seconds if not provided or invalid
  const videoDuration = duration && !isNaN(duration) ? parseFloat(duration) : 60.0;
  
  // Format seconds to SRT timestamp format (HH:MM:SS,mmm)
  const formatTime = (totalSeconds) => {
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = Math.floor(totalSeconds % 60);
    const milliseconds = Math.floor((totalSeconds % 1) * 1000);
    
    return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')},${milliseconds.toString().padStart(3, '0')}`;
  };

  const startTime = formatTime(0);
  const endTime = formatTime(videoDuration);

  // Create the SRT content
  // Format:
  // [Sequence number]
  // [Start time] --> [End time]
  // [Subtitle text]
  // [Blank line]
  const srtContent = `1\n${startTime} --> ${endTime}\n${description}\n`;

  res.setHeader('Content-Type', 'text/srt');
  res.setHeader('Content-Disposition', 'attachment; filename="ad-caption.srt"');
  res.send(srtContent);
});

// ── Start server ───────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`\n🚀  Facebook Ad Library Downloader running at http://localhost:${PORT}\n`);
});
