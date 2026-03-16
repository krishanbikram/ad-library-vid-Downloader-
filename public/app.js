// ── State ────────────────────────────────────────────────────
let currentMediaUrl = null;
let isFetching = false;

// ── DOM refs ─────────────────────────────────────────────────
const adUrlInput      = document.getElementById('adUrl');
const fetchBtn        = document.getElementById('fetchBtn');
const errorBox        = document.getElementById('errorBox');
const loadingSection  = document.getElementById('loadingSection');
const resultSection   = document.getElementById('resultSection');
const advertiserName  = document.getElementById('advertiserName');
const advertiserAvatar = document.getElementById('advertiserAvatar');
const mediaContainer  = document.getElementById('mediaContainer');
const descriptionBox  = document.getElementById('descriptionBox');
const adDescription   = document.getElementById('adDescription');
const copyBtn         = document.getElementById('copyBtn');
const downloadSrtBtn  = document.getElementById('downloadSrtBtn');

// ── Dark Mode ────────────────────────────────────────────────
function toggleDarkMode() {
  const html = document.documentElement;
  html.classList.toggle('dark');
  const isDark = html.classList.contains('dark');
  localStorage.setItem('theme', isDark ? 'dark' : 'light');
  document.getElementById('themeIcon').textContent = isDark ? '🌙' : '☀️';
}

// Apply saved theme on load
(function initTheme() {
  const saved = localStorage.getItem('theme');
  const html = document.documentElement;
  if (saved === 'light') {
    html.classList.remove('dark');
    document.getElementById('themeIcon').textContent = '☀️';
  } else {
    html.classList.add('dark');
    document.getElementById('themeIcon').textContent = '🌙';
  }
})();

// ── Validation ───────────────────────────────────────────────
function isValidUrl(url) {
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

// ── Show / Hide helpers ──────────────────────────────────────
function showError(msg) {
  errorBox.textContent = msg;
  errorBox.classList.remove('hidden');
}
function hideError() {
  errorBox.classList.add('hidden');
}
function showLoading() {
  loadingSection.classList.remove('hidden');
  loadingSection.classList.add('flex');
}
function hideLoading() {
  loadingSection.classList.add('hidden');
  loadingSection.classList.remove('flex');
}
function showResult() {
  resultSection.classList.remove('hidden');
}
function hideResult() {
  resultSection.classList.add('hidden');
}

// ── Fetch Ad ─────────────────────────────────────────────────
async function fetchAd() {
  if (isFetching) return;

  const url = adUrlInput.value.trim();
  hideError();
  hideResult();

  if (!url) {
    showError('Please paste a Facebook Ad Library link.');
    return;
  }
  if (!isValidUrl(url)) {
    showError('Invalid URL. Please use a link from facebook.com/ads/library/...');
    return;
  }

  isFetching = true;
  fetchBtn.disabled = true;
  fetchBtn.textContent = '⏳ Fetching…';
  showLoading();

  try {
    const response = await fetch('/fetch-ad', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });

    const data = await response.json();

    if (!response.ok || data.status === 'error') {
      showError(data.message || 'Something went wrong.');
      return;
    }

    currentMediaUrl = data.mediaUrl;
    renderResult(data);
  } catch (err) {
    showError('Network error. Make sure the server is running.');
  } finally {
    isFetching = false;
    fetchBtn.disabled = false;
    fetchBtn.textContent = '🔍 Fetch Ad';
    hideLoading();
  }
}

// ── Render Result ────────────────────────────────────────────
function renderResult(data) {
  // Advertiser
  advertiserName.textContent = data.advertiser || 'Unknown Advertiser';
  advertiserAvatar.textContent = (data.advertiser || 'A').charAt(0).toUpperCase();

  // Media
  mediaContainer.innerHTML = '';
  if (data.mediaType === 'video') {
    const video = document.createElement('video');
    video.src = data.mediaUrl;
    video.controls = true;
    video.autoplay = false;
    video.preload = 'metadata';
    video.className = 'w-full rounded-xl';
    video.style.maxHeight = '480px';
    mediaContainer.appendChild(video);
  } else {
    const img = document.createElement('img');
    img.src = data.mediaUrl;
    img.alt = 'Ad creative';
    img.className = 'w-full rounded-xl object-contain';
    img.style.maxHeight = '480px';
    mediaContainer.appendChild(img);
  }

  // Description
  if (data.description) {
    adDescription.textContent = data.description;
    descriptionBox.classList.remove('hidden');
    
    // Only show SRT button if we have a description AND it's a video
    if (data.mediaType === 'video' && downloadSrtBtn) {
       downloadSrtBtn.classList.remove('hidden');
    } else if (downloadSrtBtn) {
       downloadSrtBtn.classList.add('hidden');
    }

  } else {
    descriptionBox.classList.add('hidden');
    if (downloadSrtBtn) downloadSrtBtn.classList.add('hidden');
  }

  showResult();
}

// ── Download Media ───────────────────────────────────────────
function downloadMedia() {
  if (!currentMediaUrl) return;
  // Use the proxy endpoint so the browser treats it as a download
  const proxyUrl = `/download?url=${encodeURIComponent(currentMediaUrl)}`;
  const a = document.createElement('a');
  a.href = proxyUrl;
  a.download = 'ad-media';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// ── Download SRT ────────────────────────────────────────────────
async function downloadSrt() {
  const description = adDescription.textContent;
  if (!description) return;

  // Try to get video duration if available
  let duration = 60.0; // default
  const video = mediaContainer.querySelector('video');
  if (video && video.duration && !isNaN(video.duration)) {
    duration = video.duration;
  }

  try {
    const response = await fetch('/generate-srt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description, duration }),
    });

    if (!response.ok) {
        showError('Failed to generate SRT file.');
        return;
    }

    // Download the blob
    const blob = await response.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ad-caption.srt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  } catch (err) {
    showError('Network error while generating SRT.');
  }
}

// ── Copy Link ────────────────────────────────────────────────
async function copyLink() {
  if (!currentMediaUrl) return;
  try {
    await navigator.clipboard.writeText(currentMediaUrl);
    copyBtn.classList.add('show-tooltip');
    setTimeout(() => copyBtn.classList.remove('show-tooltip'), 1500);
  } catch {
    // Fallback for older browsers
    const ta = document.createElement('textarea');
    ta.value = currentMediaUrl;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    copyBtn.classList.add('show-tooltip');
    setTimeout(() => copyBtn.classList.remove('show-tooltip'), 1500);
  }
}

// ── Enter key to fetch ───────────────────────────────────────
adUrlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') fetchAd();
});
