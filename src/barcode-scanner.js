import { decodeCameraStream } from './barcode-camera.js';

export const findBarcodeProduct = (products, value) => {
  const code = String(value ?? '').trim().toLowerCase();
  return code ? products.find(p => [p.barcode, p.sku].some(value => String(value ?? '').toLowerCase() === code)) : undefined;
};

function cameraMessage(error) {
  if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(error?.name)) return 'Camera access was blocked. Allow camera access in your browser’s site settings, then tap Try camera again. You can also enter the code below.';
  if (['NotFoundError', 'DevicesNotFoundError'].includes(error?.name)) return 'No camera was found. Connect a camera, try another device, or enter the code below.';
  if (['NotReadableError', 'TrackStartError', 'AbortError'].includes(error?.name)) return 'The camera could not start. Close other apps using it, then try again or enter the code below.';
  return 'The camera could not read video. Try camera again, use Safari or Chrome, or enter the code below.';
}

// Own each camera attempt separately so closing, retrying, or changing cameras
// while permission/video startup is pending cannot leak a stream or scan twice.
export function barcodeScanner({ document = globalThis.document, decode = decodeCameraStream } = {}) {
  const view = document.defaultView;
  const dialog = document.createElement('dialog');
  dialog.id = 'barcode-scanner';
  dialog.className = 'barcode-scanner';
  dialog.setAttribute('aria-labelledby', 'barcode-scanner-title');
  document.body.append(dialog);
  let session = null;
  const stopStream = stream => stream?.getTracks().forEach(track => track.stop());
  const current = (owner, attempt) => session === owner && owner.attempt === attempt;
  function stopAttempt(owner) {
    const attempt = owner?.attempt;
    if (!attempt) return;
    owner.attempt = null;
    attempt.controls?.stop();
    stopStream(attempt.stream);
    attempt.video.pause();
    attempt.video.srcObject = null;
  }
  function close() {
    const owner = session;
    session = null;
    stopAttempt(owner);
    if (dialog.open) dialog.close();
  }
  function status(owner, message, error = false) {
    if (session !== owner) return;
    const el = dialog.querySelector('.scanner-status');
    el.textContent = message;
    el.classList.toggle('scanner-error', error);
  }
  function accept(owner, value) {
    const code = String(value ?? '').trim();
    if (session !== owner || owner.handling || !code) return;
    owner.handling = true;
    try {
      owner.onScan(code);
      close();
    } catch (error) {
      owner.handling = false;
      status(owner, error.message || 'That code could not be used. Try another barcode.', true);
    }
  }
  async function cameras(owner, attempt) {
    try {
      const devices = await view.navigator.mediaDevices.enumerateDevices();
      if (!current(owner, attempt)) return;
      const select = dialog.querySelector('#scanner-camera');
      select.replaceChildren();
      devices.filter(device => device.kind === 'videoinput').forEach((device, i) => {
        const option = document.createElement('option');
        option.value = device.deviceId;
        option.textContent = device.label || `Camera ${i + 1}`;
        select.append(option);
      });
      select.value = attempt.stream.getVideoTracks()[0]?.getSettings?.().deviceId || select.value;
      select.closest('label').hidden = select.options.length < 2;
    } catch { /* Camera selection is optional; scanning can continue. */ }
  }
  async function startCamera(owner, deviceId) {
    if (session !== owner) return;
    stopAttempt(owner);
    const video = document.createElement('video');
    video.setAttribute('playsinline', '');
    video.setAttribute('autoplay', '');
    video.setAttribute('muted', '');
    video.setAttribute('aria-label', 'Live barcode camera preview');
    video.muted = true;
    const attempt = { video, stream: null, controls: null, lastCode: '', lastRead: 0 };
    owner.attempt = attempt;
    dialog.querySelector('.scanner-preview video')?.remove();
    dialog.querySelector('.scanner-preview').prepend(video);
    const retry = dialog.querySelector('[data-scanner="retry"]');
    const select = dialog.querySelector('#scanner-camera');
    retry.disabled = true; select.disabled = true;
    status(owner, 'Opening camera… Allow camera access when your browser asks.');
    try {
      if (view.isSecureContext === false) {
        status(owner, 'Camera access needs the HTTPS website. Open the published site in Safari or Chrome, or enter the code below.', true);
        stopAttempt(owner); return;
      }
      if (!view.navigator.mediaDevices?.getUserMedia) {
        status(owner, 'This browser cannot open the camera. Open this page in Safari or Chrome, or enter a barcode below.', true);
        stopAttempt(owner); return;
      }
      const stream = await view.navigator.mediaDevices.getUserMedia({
        audio: false, video: { ...(deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: 'environment' } }), width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      if (!current(owner, attempt)) { stopStream(stream); return; }
      attempt.stream = stream;
      for (const track of stream.getVideoTracks()) track.addEventListener?.('ended', () => {
        if (current(owner, attempt)) { stopAttempt(owner); status(owner, 'The camera stopped. Tap Try camera again or enter the code below.', true); }
      });
      void cameras(owner, attempt);
      const controls = await decode(stream, video, code => {
        if (!current(owner, attempt)) return;
        // Suppress repeated failed reads while a label is held in view.
        if (attempt.lastCode === code && Date.now() - attempt.lastRead < 1800) return;
        attempt.lastCode = code; attempt.lastRead = Date.now();
        accept(owner, code);
      }, () => {
        if (current(owner, attempt)) { stopAttempt(owner); status(owner, cameraMessage(), true); }
      });
      if (!current(owner, attempt)) { controls?.stop(); return; }
      attempt.controls = controls;
      status(owner, 'Point the camera at one Code 128 label. Keep the whole barcode in view.');
    } catch (error) {
      if (current(owner, attempt)) { stopAttempt(owner); status(owner, cameraMessage(error), true); }
    } finally {
      if (session === owner && (!owner.attempt || owner.attempt === attempt)) { retry.disabled = false; select.disabled = false; }
    }
  }
  function open({ context, onScan }) {
    close();
    const owner = { onScan, handling: false, attempt: null };
    session = owner;
    dialog.innerHTML = `<div class="dialog-heading"><div><p class="eyebrow">PHONE CAMERA</p><h2 id="barcode-scanner-title">Scan barcode</h2></div><button type="button" class="icon-button" data-scanner="close" aria-label="Close scanner">×</button></div>
      <p class="scanner-purpose"></p><div class="scanner-preview"><span class="scanner-frame" aria-hidden="true"></span></div>
      <p class="scanner-status" role="status" aria-live="polite" aria-atomic="true"></p>
      <label class="scanner-camera-picker" hidden>Camera<select id="scanner-camera"></select></label>
      <button type="button" class="secondary" data-scanner="retry">Try camera again</button>
      <p class="scanner-help">Use a printed Campus Supply label or show one on another screen. Hold the barcode horizontally in good lighting. Camera images stay on this device.</p>
      <form id="scanner-code-form"><label for="scanner-code">Enter barcode or SKU</label><div class="scanner-manual"><input id="scanner-code" name="code" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="150" placeholder="e.g. CS00001" required><button class="primary" type="submit">Use code</button></div></form>`;
    dialog.querySelector('.scanner-purpose').textContent = context === 'checkout' ? 'Scan once to add one unit to the current sale. Tap Scan barcode again for the next item.' : 'Scan to find an item at your selected location. Scanning does not change stock.';
    // Focus Close instead of the input so opening the scanner does not bring
    // up the phone keyboard over the camera preview.
    dialog.querySelector('[data-scanner="close"]').setAttribute('autofocus', '');
    dialog.showModal();
    void startCamera(owner);
  }
  dialog.addEventListener('click', event => {
    const action = event.target.closest('[data-scanner]')?.dataset.scanner;
    if (action === 'close') close();
    if (action === 'retry' && session) void startCamera(session);
  });
  dialog.addEventListener('change', event => {
    if (event.target.id === 'scanner-camera' && session) void startCamera(session, event.target.value);
  });
  dialog.addEventListener('submit', event => {
    event.preventDefault(); event.stopPropagation();
    if (session) accept(session, dialog.querySelector('#scanner-code').value);
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.addEventListener('close', () => { if (!dialog.open) close(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) close(); });
  view.addEventListener('pagehide', close);
  return { open, close, isOpen: () => dialog.open };
}
