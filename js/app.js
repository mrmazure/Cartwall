/**
 * RadioTools – CartWall  |  app.js
 * Consolidated single-file application
 *
 * Sections:
 *  1. Constants & Utilities
 *  2. Layout
 *  3. Audio Engine
 *  4. File Utilities
 *  5. Context Menu
 *  6. Palette Config (Save / Load)
 *  7. Contrôle à distance (PeerJS)
 *  8. Bootstrap / Main
 */

'use strict';

/* =============================================================
   1. CONSTANTS & UTILITIES
   ============================================================= */

/**
 * Version de l'application. À changer en même temps que :
 *  - index.html : <meta name="app-version"> et les ?v= (css, js, manifest)
 *  - sw.js      : VERSION (purge le cache hors-ligne)
 */
const APP_VERSION = '3.0';

const NB_CARTS = 25;
const FADE_MS = 500;
const GAP = 10;

/** Swatch palette for cart color picker */
const SWATCHES = [
  '#374151', // default grey
  '#164e63', // cyan-dark
  '#1e3a5f', // blue-dark
  '#312e81', // indigo-dark
  '#4c1d95', // violet-dark
  '#701a75', // fuchsia-dark
  '#7f1d1d', // red-dark
  '#78350f', // amber-dark
  '#14532d', // green-dark
  '#134e4a', // teal-dark
  // lighter accents
  '#10b981', // emerald
  '#3b82f6', // blue
  '#8b5cf6', // violet
  '#f59e0b', // amber
  '#ef4444', // red
  '#ec4899', // pink
];

/** Cart accent colours for left-border highlight */
const ACCENT_COLORS = {
  '#164e63': '#06b6d4',
  '#1e3a5f': '#3b82f6',
  '#312e81': '#818cf8',
  '#4c1d95': '#a78bfa',
  '#701a75': '#e879f9',
  '#7f1d1d': '#f87171',
  '#78350f': '#fbbf24',
  '#14532d': '#34d399',
  '#134e4a': '#2dd4bf',
  '#10b981': '#10b981',
  '#3b82f6': '#3b82f6',
  '#8b5cf6': '#8b5cf6',
  '#f59e0b': '#f59e0b',
  '#ef4444': '#ef4444',
  '#ec4899': '#ec4899',
};

/**
 * Convert seconds to M:SS string
 * @param {number} s
 * @returns {string}
 */
function formatTime(s) {
  if (!isFinite(s)) return '--:--';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60).toString().padStart(2, '0');
  return `${m}:${sec}`;
}

/* =============================================================
   2. LAYOUT
   ============================================================= */

function resizeCarts() {
  const header = document.querySelector('header');
  const gridEl = document.getElementById('grid');
  const rows = 5;
  const available = window.innerHeight - header.offsetHeight - (rows + 1) * GAP;
  const h = Math.max(80, Math.floor(available / rows));
  document.documentElement.style.setProperty('--cart-h', `${h}px`);
}

window.addEventListener('resize', resizeCarts);

/* =============================================================
   3. AUDIO ENGINE
   ============================================================= */

/* ---------------------------------------------------------------
   3a. SHARED AUDIO CONTEXT (pour boucle sans coupure)
   --------------------------------------------------------------- */

let _sharedAudioCtx = null;

function getAudioCtx() {
  if (!_sharedAudioCtx || _sharedAudioCtx.state === 'closed') {
    _sharedAudioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  // Sans geste utilisateur (ex. décodage au chargement), resume() est refusé :
  // sans conséquence, le contexte reprendra au premier clic.
  if (_sharedAudioCtx.state === 'suspended') _sharedAudioCtx.resume().catch(() => {});
  return _sharedAudioCtx;
}

/**
 * Retourne les bornes de boucle (loopStart, loopEnd, loopLen) en secondes
 * pour un cart donné, en tenant compte des points de cue.
 */
function _glBounds(cartEl) {
  const dur = cartEl.audioBuffer ? cartEl.audioBuffer.duration : (cartEl.audio.duration || 0);
  const ls  = (cartEl.cueIn  ?? 0) * dur;
  const le  = (cartEl.cueOut ?? 1) * dur;
  return { ls, le, ll: Math.max(0.001, le - ls) };
}

/**
 * Position de lecture actuelle (en secondes depuis le début du buffer)
 * pour un cart en mode gapless-loop. Retourne audio.currentTime sinon.
 */
function glCurrentTime(cartEl) {
  if (!cartEl._glActive) return cartEl.audio.currentTime;
  const ctx = getAudioCtx();
  const { ls, le, ll } = _glBounds(cartEl);
  const elapsed = ctx.currentTime - cartEl._glStartCtxTime;
  // La source a démarré à _glStartOffset (reprise après pause) : elle joue
  // jusqu'à loopEnd, puis boucle entre loopStart et loopEnd.
  const start = cartEl._glStartOffset ?? ls;
  const pos   = start + elapsed;
  return pos < le ? pos : ls + ((pos - le) % ll);
}

/**
 * Démarre (ou reprend) la boucle gapless sur un cart.
 * Retourne false si le buffer n'est pas encore prêt (fallback natif).
 */
function startGaplessLoop(cartEl) {
  const buf = cartEl.audioBuffer;
  if (!buf) return false;

  const ctx = getAudioCtx();
  const { ls, le } = _glBounds(cartEl);

  // Crée le GainNode et le connecte directement à la sortie (une seule fois)
  if (!cartEl._glGain) {
    cartEl._glGain = ctx.createGain();
    cartEl._glGain.connect(ctx.destination);
    // Routage vers le périphérique de sortie sélectionné (Chrome 110+)
    if (selectedOutputDeviceId && selectedOutputDeviceId !== 'default'
        && typeof ctx.setSinkId === 'function') {
      ctx.setSinkId(selectedOutputDeviceId).catch(() => {});
    }
  }

  cartEl._glGain.gain.cancelScheduledValues(ctx.currentTime);
  cartEl._glGain.gain.setValueAtTime(gaplessVolume(cartEl), ctx.currentTime);

  // Crée un nouveau nœud source
  const src = ctx.createBufferSource();
  src.buffer    = buf;
  src.loop      = true;
  src.loopStart = ls;
  src.loopEnd   = le;
  src.connect(cartEl._glGain);

  let offset = (cartEl._glOffset !== undefined) ? cartEl._glOffset : ls;
  // Cue modifiés pendant la pause : on ramène la reprise dans la boucle.
  if (!(offset >= ls && offset < le)) offset = ls;
  const ctxNow = ctx.currentTime;
  src.start(ctxNow, offset);

  cartEl._glSource       = src;
  cartEl._glStartCtxTime = ctxNow;
  cartEl._glStartOffset  = offset;
  cartEl._glActive       = true;
  return true;
}

/**
 * Boucle désactivée pendant une lecture gapless : la lecture continue sans
 * interruption en natif, à la même position. L'état bascule tout de suite
 * en natif (un clic d'arrêt agit donc sur la lecture native) ; l'ancienne
 * source n'est coupée qu'une fois l'élément <audio> réellement parti.
 */
function handoverGaplessToNative(cartEl) {
  const pos    = glCurrentTime(cartEl);
  const oldSrc = cartEl._glSource;
  cartEl._glSource = null;
  cartEl._glActive = false;
  cartEl._glOffset = _glBounds(cartEl).ls;

  let done = false;
  const stopOld = () => {
    if (done) return;
    done = true;
    cartEl.audio.removeEventListener('playing', stopOld);
    if (oldSrc) { try { oldSrc.stop(); } catch (_) {} oldSrc.disconnect(); }
  };
  cartEl.audio.addEventListener('playing', stopOld);
  setTimeout(stopOld, 1000); // filet de sécurité

  const audio = cartEl.audio;
  if (audio.duration) audio.currentTime = pos;
  audio.volume = nativeVolume(cartEl);
  audio.play().catch(stopOld);
}

/**
 * Boucle activée pendant une lecture native : on passe en boucle gapless à
 * la même position (la boucle native, elle, ne respecte pas les cue).
 */
function handoverNativeToGapless(cartEl) {
  const audio = cartEl.audio;
  cartEl._glOffset = audio.currentTime;   // ramené dans [cueIn, cueOut) si besoin
  if (!startGaplessLoop(cartEl)) return;  // buffer pas prêt : boucle native
  audio.pause();
  const dur = audio.duration || 0;
  audio.currentTime = (cartEl.cueIn !== null && dur) ? cartEl.cueIn * dur : 0;
}

/** Mets la boucle gapless en pause (mémorise la position). */
function pauseGaplessLoop(cartEl) {
  if (!cartEl._glActive) return;
  cartEl._glOffset = glCurrentTime(cartEl);
  try { cartEl._glSource.stop(); } catch (_) {}
  cartEl._glSource.disconnect();
  cartEl._glSource = null;
  cartEl._glActive = false;
}

/** Arrête la boucle gapless et remet la position au cue-in. */
function stopGaplessLoop(cartEl) {
  if (cartEl._glSource) {
    try { cartEl._glSource.stop(); } catch (_) {}
    cartEl._glSource.disconnect();
    cartEl._glSource = null;
  }
  const { ls } = _glBounds(cartEl);
  cartEl._glOffset = ls;
  cartEl._glActive = false;
}

/** Fade-out du GainNode gapless sur FADE_MS ms, puis appelle cb. */
function fadeOutGaplessLoop(cartEl, cb) {
  clearTimeout(cartEl._glFadeTimer);
  const ctx = getAudioCtx();
  const g   = cartEl._glGain.gain;
  g.cancelScheduledValues(ctx.currentTime);
  g.setValueAtTime(g.value, ctx.currentTime);
  g.linearRampToValueAtTime(0, ctx.currentTime + FADE_MS / 1000);
  cartEl._glFadeTimer = setTimeout(() => {
    cartEl._glFadeTimer = null;
    cb && cb();
  }, FADE_MS);
}

/* ---------------------------------------------------------------
   3b. FADE OUT  (éléments HTMLAudioElement natifs)
   --------------------------------------------------------------- */

/**
 * Fade audio element out over `ms` milliseconds, then call `cb`.
 * @param {HTMLAudioElement} el
 * @param {number} [ms]
 * @param {Function} [cb]
 */
function fadeOut(el, ms = FADE_MS, cb) {
  clearInterval(el._fadeTimer);   // un seul fondu à la fois par élément
  const step = 50 / ms;
  el._fadeTimer = setInterval(() => {
    if (el.volume - step <= 0) {
      el.volume = 0;
      clearInterval(el._fadeTimer);
      el._fadeTimer = null;
      cb && cb();
    } else {
      el.volume -= step;
    }
  }, 50);
}

/**
 * Annule tout fondu en cours sur une cartouche (natif et gapless), sans
 * exécuter son callback : à appeler avant de (re)lancer la lecture ou de
 * changer de fichier, sinon le fondu finirait par couper le nouveau son.
 * @param {HTMLElement} cartEl
 */
function cancelFade(cartEl) {
  if (cartEl.audio && cartEl.audio._fadeTimer) {
    clearInterval(cartEl.audio._fadeTimer);
    cartEl.audio._fadeTimer = null;
  }
  if (cartEl._glFadeTimer) {
    clearTimeout(cartEl._glFadeTimer);
    cartEl._glFadeTimer = null;
  }
}

/* ---------------------------------------------------------------
   3c. VOLUME PAR CARTOUCHE
   --------------------------------------------------------------- */

/**
 * Retourne le volume utilisateur (0-1) d'une cartouche (1 par défaut).
 * @param {HTMLElement} cartEl
 * @returns {number}
 */
function getCartVolume(cartEl) {
  return (typeof cartEl.userVolume === 'number') ? cartEl.userVolume : 1;
}

/**
 * Définit le volume utilisateur d'une cartouche et l'applique en direct
 * (élément audio natif ou boucle gapless) si elle est en lecture.
 * @param {HTMLElement} cartEl
 * @param {number} vol  Volume cible (0-1)
 */
function setCartVolume(cartEl, vol) {
  vol = Math.max(0, Math.min(1, vol));
  cartEl.userVolume = vol;
  applyCartGainLive(cartEl);
  scheduleAutoSave();
}

/* ---------------------------------------------------------------
   3d. NORMALISATION (EBU R128, -23 LUFS)
   Le fichier n'est jamais modifié : on mesure son loudness intégré
   (ITU-R BS.1770-4) et on applique un gain à la lecture. Désactiver
   la normalisation remet simplement ce gain à 1.
   --------------------------------------------------------------- */

const NORM_TARGET_LUFS = -23;
/** Crête max autorisée après gain (dBFS) : évite l'écrêtage en cas de boost. */
const NORM_MAX_PEAK_DB = -1;

/** Gain de normalisation actif (1 si désactivée ou pas encore mesurée). */
function getNormGain(cartEl) {
  return (cartEl.normalize && typeof cartEl.normGain === 'number') ? cartEl.normGain : 1;
}

/** Volume final du chemin gapless (Web Audio : peut dépasser 1). */
function gaplessVolume(cartEl) {
  return getCartVolume(cartEl) * getNormGain(cartEl);
}

/**
 * Volume à donner à l'élément <audio> natif (0-1). Si la cartouche est
 * routée dans Web Audio (boost > 1), le gain de normalisation est porté par
 * son GainNode et l'élément ne reçoit que le volume utilisateur.
 */
function nativeVolume(cartEl) {
  if (cartEl._mediaGain) return getCartVolume(cartEl);
  return Math.min(1, getCartVolume(cartEl) * getNormGain(cartEl));
}

/** Met à jour le GainNode du routage Web Audio de l'élément natif (s'il existe). */
function applyMediaGain(cartEl) {
  if (!cartEl._mediaGain) return;
  const ctx = getAudioCtx();
  cartEl._mediaGain.gain.cancelScheduledValues(ctx.currentTime);
  cartEl._mediaGain.gain.setValueAtTime(getNormGain(cartEl), ctx.currentTime);
}

/** Applique en direct volume utilisateur + normalisation au chemin audio actif. */
function applyCartGainLive(cartEl) {
  applyMediaGain(cartEl);
  // Pendant un fondu, on ne remonte pas le volume (le fondu va à son terme).
  if (cartEl._glActive && cartEl._glGain) {
    if (cartEl._glFadeTimer) return;
    const ctx = getAudioCtx();
    cartEl._glGain.gain.cancelScheduledValues(ctx.currentTime);
    cartEl._glGain.gain.setValueAtTime(gaplessVolume(cartEl), ctx.currentTime);
  } else if (!cartEl.audio.paused && !cartEl.audio._fadeTimer) {
    cartEl.audio.volume = nativeVolume(cartEl);
  }
}

/**
 * Le contexte Web Audio peut-il sortir sur la carte son choisie ?
 * Toujours vrai sur la sortie par défaut ; sinon il faut AudioContext.setSinkId
 * (Chrome/Edge 110+, absent de Firefox et Safari).
 */
function canRouteToSelectedOutput() {
  if (!selectedOutputDeviceId || selectedOutputDeviceId === 'default') return true;
  const AC = window.AudioContext || window.webkitAudioContext;
  return !!(AC && typeof AC.prototype.setSinkId === 'function');
}

/** Boost de normalisation non appliqué (carte son choisie inaccessible à Web Audio). */
function isNormBoostBlocked(cartEl) {
  return cartEl.normalize && cartEl.normGain > 1 && !cartEl._mediaGain;
}

/**
 * Un élément <audio> ne peut pas dépasser volume = 1. Pour amplifier un
 * fichier trop faible, on le fait passer (une fois pour toutes, c'est
 * irréversible côté navigateur) par le contexte Web Audio partagé.
 */
function ensureMediaRoute(cartEl) {
  if (cartEl._mediaGain) return;
  const ctx = getAudioCtx();
  try {
    const src  = ctx.createMediaElementSource(cartEl.audio);
    const gain = ctx.createGain();
    src.connect(gain);
    gain.connect(ctx.destination);
    cartEl._mediaSrc  = src;
    cartEl._mediaGain = gain;
    // La sortie se fait désormais via le contexte : on y applique la carte son choisie.
    if (selectedOutputDeviceId && selectedOutputDeviceId !== 'default'
        && typeof ctx.setSinkId === 'function') {
      ctx.setSinkId(selectedOutputDeviceId).catch(() => {});
    }
  } catch (e) {
    console.warn('[NORM] Routage Web Audio impossible, boost limité à 0 dB', e);
  }
}

/**
 * Loudness intégré (LUFS) d'un AudioBuffer selon ITU-R BS.1770-4 / EBU R128 :
 * pondération K, blocs de 400 ms (recouvrement 75 %), porte absolue -70 LUFS
 * puis porte relative -10 LU. Retourne aussi la crête échantillon (linéaire).
 * @param {AudioBuffer} buf
 * @returns {{ lufs: number, peak: number }}
 */
function measureLoudness(buf) {
  const rate = buf.sampleRate;
  const nCh  = buf.numberOfChannels;

  // Coefficients du filtre K (formules de libebur128, valables à tout taux)
  let f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
  let K  = Math.tan(Math.PI * f0 / rate);
  const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
  let a0 = 1 + K / Q + K * K;
  const pb0 = (Vh + Vb * K / Q + K * K) / a0, pb1 = 2 * (K * K - Vh) / a0,
        pb2 = (Vh - Vb * K / Q + K * K) / a0;
  const pa1 = 2 * (K * K - 1) / a0, pa2 = (1 - K / Q + K * K) / a0;
  f0 = 38.13547087602444; Q = 0.5003270373238773;
  K  = Math.tan(Math.PI * f0 / rate);
  a0 = 1 + K / Q + K * K;
  const ra1 = 2 * (K * K - 1) / a0, ra2 = (1 - K / Q + K * K) / a0;

  // Pondération des canaux (5.1 : LFE exclu, surround +1.5 dB)
  const weights = Array.from({ length: nCh }, (_, c) =>
    nCh >= 6 ? (c === 3 ? 0 : c >= 4 ? 1.41 : 1) : 1);

  // Énergie filtrée par segments de 100 ms (un bloc = 4 segments)
  const seg   = Math.max(1, Math.round(rate * 0.1));
  const nSeg  = Math.ceil(buf.length / seg);
  const segE  = new Float64Array(nSeg); // somme pondérée des carrés
  let peak = 0;

  for (let c = 0; c < nCh; c++) {
    const x = buf.getChannelData(c);
    const w = weights[c];
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      const a = xi < 0 ? -xi : xi;
      if (a > peak) peak = a;
      if (!w) continue;
      // Étage 1 : high-shelf
      const y = pb0 * xi + pb1 * x1 + pb2 * x2 - pa1 * y1 - pa2 * y2;
      x2 = x1; x1 = xi;
      // Étage 2 : high-pass (b = 1, -2, 1)
      const z = y - 2 * y1 + y2 - ra1 * z1 - ra2 * z2;
      y2 = y1; y1 = y;
      z2 = z1; z1 = z;
      segE[(i / seg) | 0] += w * z * z;
    }
  }

  const toLufs = ms => -0.691 + 10 * Math.log10(ms);
  const blocks = [];
  if (nSeg < 4) {
    // Fichier < 400 ms : un seul bloc sur toute la durée
    let sum = 0; for (let i = 0; i < nSeg; i++) sum += segE[i];
    blocks.push(sum / buf.length);
  } else {
    for (let j = 0; j + 4 <= nSeg; j++) {
      const len = Math.min(4 * seg, buf.length - j * seg);
      blocks.push((segE[j] + segE[j + 1] + segE[j + 2] + segE[j + 3]) / len);
    }
  }

  const gated = (arr, thr) => arr.filter(ms => ms > 0 && toLufs(ms) > thr);
  const mean  = arr => arr.reduce((a, b) => a + b, 0) / arr.length;
  const abs   = gated(blocks, -70);
  if (!abs.length) return { lufs: -Infinity, peak };
  const rel   = gated(abs, toLufs(mean(abs)) - 10);
  return { lufs: toLufs(mean(rel.length ? rel : abs)), peak };
}

/** Remet la normalisation d'une cartouche à zéro (changement de fichier, vidage). */
function resetNormalization(cartEl) {
  cartEl.normalize = false;
  cartEl.loudness  = null;
  cartEl.normPeak  = null;
  cartEl.normGain  = null;
  cartEl.normLimited = false;
  cartEl._normPending = null;
  applyCartGainLive(cartEl);
  updateNormBadge(cartEl);
}

/**
 * Active / désactive la normalisation à -23 LUFS d'une cartouche.
 * La mesure n'est faite qu'une fois par fichier (gardée en cache).
 * @param {HTMLElement} cartEl
 * @param {boolean} on
 * @returns {Promise<boolean>} true si la normalisation est effective
 */
async function setCartNormalization(cartEl, on) {
  if (!on) {
    cartEl.normalize = false;
    cartEl._normPending = null;
    applyCartGainLive(cartEl);
    updateNormBadge(cartEl);
    scheduleAutoSave();
    return false;
  }
  const file = cartEl.file;
  if (!file) return false;

  cartEl.normalize = true;
  if (typeof cartEl.normGain !== 'number') {
    const token = {};
    cartEl._normPending = token;
    updateNormBadge(cartEl);   // affiche « … » pendant l'analyse
    try {
      // Le buffer décodé est produit par assignFile() ; on l'attend si besoin.
      if (!cartEl.audioBuffer && cartEl._decodePromise) await cartEl._decodePromise;
      let buf = cartEl.file === file ? cartEl.audioBuffer : null;
      if (!buf) buf = (await generateWaveform(file)).audioBuffer;
      if (!buf) throw new Error('décodage impossible');
      await new Promise(r => setTimeout(r, 0)); // laisse le badge s'afficher
      const { lufs, peak } = measureLoudness(buf);
      // Fichier changé / normalisation annulée pendant l'analyse : on abandonne.
      if (cartEl._normPending !== token || cartEl.file !== file) return false;
      cartEl._normPending = null;
      if (!isFinite(lufs)) throw new Error('fichier silencieux');
      let gain = Math.pow(10, (NORM_TARGET_LUFS - lufs) / 20);
      const maxGain = peak > 0 ? Math.pow(10, NORM_MAX_PEAK_DB / 20) / peak : gain;
      cartEl.normLimited = gain > maxGain && gain > 1;
      if (cartEl.normLimited) gain = Math.max(1, maxGain);
      cartEl.loudness = lufs;
      cartEl.normPeak = peak;
      cartEl.normGain = gain;
    } catch (e) {
      if (cartEl._normPending === token) cartEl._normPending = null;
      if (cartEl.file === file) {
        cartEl.normalize = false;
        updateNormBadge(cartEl);
        alert(`Normalisation impossible : ${e.message}`);
      }
      return false;
    }
  }
  if (!cartEl.normalize || cartEl.file !== file) return false;
  // Boost (> 0 dB) : passage par Web Audio, seulement si le contexte peut sortir
  // sur la carte son choisie. Sinon on n'amplifie pas (gain plafonné à 0 dB
  // par nativeVolume) plutôt que de sortir sur la mauvaise carte son.
  if (cartEl.normGain > 1 && canRouteToSelectedOutput()) ensureMediaRoute(cartEl);
  applyCartGainLive(cartEl);
  updateNormBadge(cartEl);
  scheduleAutoSave();
  return true;
}

/** Badge « -23 » (ou « … » pendant l'analyse) sur la cartouche normalisée. */
function updateNormBadge(cartEl) {
  let badge = cartEl.querySelector('.norm-badge');
  if (!cartEl.normalize) { if (badge) badge.remove(); return; }
  if (!badge) {
    badge = document.createElement('div');
    badge.className = 'norm-badge';
    cartEl.appendChild(badge);
  }
  if (cartEl._normPending) {
    badge.textContent = 'LUFS…';
    badge.title = 'Analyse du loudness en cours';
  } else {
    badge.textContent = `${NORM_TARGET_LUFS} LUFS`;
    const db = 20 * Math.log10(cartEl.normGain || 1);
    const blocked = isNormBoostBlocked(cartEl);
    badge.title = `Mesuré : ${cartEl.loudness.toFixed(1)} LUFS · gain ${db >= 0 ? '+' : ''}${db.toFixed(1)} dB` +
      (cartEl.normLimited ? ' (limité pour éviter l\'écrêtage)' : '') +
      (blocked ? '\nAmplification non appliquée : ce navigateur ne peut pas amplifier vers la carte son choisie (gain plafonné à 0 dB).' : '');
  }
  badge.classList.toggle('limited', !!cartEl.normLimited || isNormBoostBlocked(cartEl));
}

/**
 * Play, pause or reset a cart on click.
 * @param {HTMLElement} cartEl
 */
function playPauseOrReset(cartEl) {
  const audio      = cartEl.audio;
  const mixMode    = document.getElementById('mixMode').checked;
  const resetOn2nd = document.getElementById('secondModeCheckbox').checked;
  const isPlaying  = !audio.paused || cartEl._glActive;

  if (!isPlaying) {
    // === DÉMARRAGE ===
    cancelFade(cartEl);
    if (!mixMode) stopAllExcept(cartEl);
    cartEl._startedAt = performance.now(); // pour la vue décompte
    if (audio.loop && cartEl.audioBuffer) {
      // Boucle gapless via Web Audio API
      startGaplessLoop(cartEl);
    } else {
      // Lecture native HTMLAudioElement
      if (cartEl.cueIn !== null && audio.duration) {
        const cueInTime = cartEl.cueIn * audio.duration;
        if (audio.currentTime < cueInTime) audio.currentTime = cueInTime;
      }
      audio.volume = nativeVolume(cartEl);
      audio.play();
    }
    cartEl.classList.add('playing');
    trackProgress(cartEl);
    broadcastCartAction(cartEl.dataset.idx, 'play');
  } else if (resetOn2nd) {
    // === STOP / RESET ===
    broadcastCartAction(cartEl.dataset.idx, 'stop');
    if (cartEl._glActive) {
      fadeOutGaplessLoop(cartEl, () => {
        stopGaplessLoop(cartEl);
        cartEl.classList.remove('playing', 'blinking');
        restoreCartLED(cartEl);
        resetProgress(cartEl);
        broadcastState(cartEl.dataset.idx, false, 0, cartEl.querySelector('.time').textContent, cartEl.style.background || '');
      });
    } else {
      fadeOut(audio, FADE_MS, () => {
        audio.pause();
        const dur = audio.duration || 0;
        audio.currentTime = (cartEl.cueIn !== null && dur) ? cartEl.cueIn * dur : 0;
        cartEl.classList.remove('playing', 'blinking');
        restoreCartLED(cartEl);
        resetProgress(cartEl);
        broadcastState(cartEl.dataset.idx, false, 0, cartEl.querySelector('.time').textContent, cartEl.style.background || '');
      });
    }
  } else {
    // === PAUSE ===
    if (cartEl._glActive) {
      fadeOutGaplessLoop(cartEl, () => {
        pauseGaplessLoop(cartEl);
        cartEl.classList.remove('playing', 'blinking');
        restoreCartLED(cartEl);
      });
    } else {
      fadeOut(audio, FADE_MS, () => {
        audio.pause();
        cartEl.classList.remove('playing', 'blinking');
        restoreCartLED(cartEl);
      });
    }
    broadcastCartAction(cartEl.dataset.idx, 'pause');
  }
}

/**
 * Stop (fade out) all playing carts except the given one.
 * @param {HTMLElement} [except]
 */
function stopAllExcept(except) {
  const resetOn2nd = document.getElementById('secondModeCheckbox').checked;
  document.querySelectorAll('.cart.playing').forEach(c => {
    if (c !== except) {
      if (c._glActive) {
        fadeOutGaplessLoop(c, () => {
          if (resetOn2nd) { stopGaplessLoop(c); resetProgress(c); }
          else pauseGaplessLoop(c);
          c.classList.remove('playing', 'blinking');
          restoreCartLED(c);
        });
      } else {
        fadeOut(c.audio, FADE_MS, () => {
          c.audio.pause();
          if (resetOn2nd) {
            const dur2 = c.audio.duration || 0;
            c.audio.currentTime = (c.cueIn !== null && dur2) ? c.cueIn * dur2 : 0;
            resetProgress(c);
          }
          c.classList.remove('playing', 'blinking');
          restoreCartLED(c);
        });
      }
    }
  });
}

/** Stop and reset all playing carts. */
function stopAll() {
  document.querySelectorAll('.cart.playing').forEach(c => {
    if (c._glActive) {
      fadeOutGaplessLoop(c, () => {
        stopGaplessLoop(c);
        c.classList.remove('playing', 'blinking');
        restoreCartLED(c);
        resetProgress(c);
        broadcastState(+c.dataset.idx, false, 0, c.querySelector('.time').textContent, c.style.background || '');
      });
    } else {
      const dur = c.audio.duration || 0;
      fadeOut(c.audio, FADE_MS, () => {
        c.audio.pause();
        c.audio.currentTime = (c.cueIn !== null && dur) ? c.cueIn * dur : 0;
        c.classList.remove('playing', 'blinking');
        restoreCartLED(c);
        resetProgress(c);
        broadcastState(+c.dataset.idx, false, 0, c.querySelector('.time').textContent, c.style.background || '');
      });
    }
  });
  broadcastCartAction(-1, 'stopAll');
}

/**
 * Track progress of a playing cart via rAF.
 * @param {HTMLElement} cartEl
 */
function trackProgress(cartEl) {
  const audio = cartEl.audio;
  const progEl = cartEl.querySelector('.progress');
  const timeEl = cartEl.querySelector('.time');
  let lastBroadcastMs = 0;
  let ledBlinkState = null; // null=static, true=LED on, false=LED off

  function tick() {
    // En mode gapless, audio.paused est toujours true → on vérifie _glActive
    if (!cartEl._glActive && audio.paused) return;
    const dur = cartEl._glActive
      ? (cartEl.audioBuffer ? cartEl.audioBuffer.duration : getCartDuration(cartEl))
      : getCartDuration(cartEl);
    const currentTime = cartEl._glActive ? glCurrentTime(cartEl) : audio.currentTime;
    if (dur) {
      const cueInTime  = (cartEl.cueIn  ?? 0) * dur;
      const cueOutTime = (cartEl.cueOut ?? 1) * dur;
      const rangeLen   = Math.max(0.001, cueOutTime - cueInTime);
      const rem        = Math.max(0, cueOutTime - currentTime);
      const pct        = Math.max(0, Math.min(100,
        (currentTime - cueInTime) / rangeLen * 100
      )).toFixed(2);
      progEl.style.width = pct + '%';
      const timeText = '-' + formatTime(rem);
      timeEl.textContent = timeText;
      // Pas de clignotement en boucle gapless (rem se remet à zéro à chaque cycle)
      const shouldBlink = !cartEl._glActive && rem <= 5;
      cartEl.classList.toggle('blinking', shouldBlink);

      // Mirror blink to Launchpad LED
      if (cartEl.midiNote && midiOutput) {
        if (shouldBlink) {
          const blinkOn = Math.floor(Date.now() / 500) % 2 === 0;
          if (blinkOn !== ledBlinkState) {
            ledBlinkState = blinkOn;
            if (blinkOn) setLaunchpadLED(cartEl.midiNote.note, cartEl.style.background || '#ffffff');
            else clearLaunchpadLED(cartEl.midiNote.note);
          }
        } else if (ledBlinkState !== null) {
          ledBlinkState = null;
          setLaunchpadLED(cartEl.midiNote.note, cartEl.style.background || '#ffffff');
        }
      }

      // Broadcast at most every 100ms
      const now = Date.now();
      if (now - lastBroadcastMs >= 100) {
        lastBroadcastMs = now;
        broadcastState(
          cartEl.dataset.idx,
          true,
          parseFloat(pct),
          timeText,
          cartEl.style.background || ''
        );
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

/** Restore a cart's Launchpad LED to its static assigned colour. */
function restoreCartLED(cart) {
  if (cart.midiNote && midiOutput) {
    setLaunchpadLED(cart.midiNote.note, cart.style.background || '#ffffff');
  }
}

/**
 * Durée effective d'un cart, en secondes.
 * `audio.duration` peut rester NaN tant que 'loadedmetadata' n'a pas été
 * déclenché : on retombe alors sur le buffer décodé par generateWaveform().
 * @param {HTMLElement} cartEl
 * @returns {number} 0 si aucune durée n'est encore connue
 */
function getCartDuration(cartEl) {
  const d = cartEl.audio ? cartEl.audio.duration : NaN;
  if (isFinite(d) && d > 0) return d;
  const buf = cartEl.audioBuffer;
  return (buf && isFinite(buf.duration)) ? buf.duration : 0;
}

/**
 * (Ré)affiche la durée — ou celle du segment cue — sur un cart à l'arrêt.
 * @param {HTMLElement} cartEl
 */
function refreshCartTime(cartEl) {
  const timeEl = cartEl.querySelector('.time');
  const dur = getCartDuration(cartEl);
  if (!dur) { timeEl.textContent = ''; return; }
  const inP  = cartEl.cueIn  ?? 0;
  const outP = cartEl.cueOut ?? 1;
  const displayDur = (cartEl.cueIn !== null || cartEl.cueOut !== null)
    ? (outP - inP) * dur : dur;
  timeEl.textContent = formatTime(Math.max(0, displayDur));
}

/**
 * Reset progress bar and time display of a cart.
 * @param {HTMLElement} cartEl
 */
function resetProgress(cartEl) {
  cartEl.querySelector('.progress').style.width = '0%';
  refreshCartTime(cartEl);
}

/* =============================================================
   4. FILE UTILITIES
   ============================================================= */

/**
 * Open the hidden file picker and call `cb` with the selected Files
 * (array, possibly several: the picker accepts multiple selection).
 * @param {function(File[]):void} cb
 */
function pickFiles(cb) {
  const picker = document.getElementById('filePicker');
  picker.value = '';
  picker.onchange = () => {
    const files = Array.from(picker.files || []);
    if (files.length) cb(files);
  };
  picker.click();
}

/**
 * Import one or several files into consecutive carts, starting at `startCart`.
 * Files are sorted by name (natural order: "2 - x" before "10 - y"), since
 * neither the OS picker nor drag & drop guarantee a meaningful order.
 * If any cart of the series already holds a file, the user is asked to
 * confirm before anything is overwritten.
 * @param {HTMLElement} startCart
 * @param {File[]} files
 */
function assignFiles(startCart, files) {
  const audioFiles = files.filter(f =>
    (f.type && f.type.startsWith('audio/')) ||
    /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|webm|aif|aiff)$/i.test(f.name)
  );
  if (!audioFiles.length) return;

  // Fichier unique : comportement historique, sans avertissement.
  if (audioFiles.length === 1) {
    assignFile(startCart, audioFiles[0]);
    return;
  }

  audioFiles.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  );

  const carts = Array.from(document.querySelectorAll('.cart'))
    .sort((a, b) => a.dataset.idx - b.dataset.idx);
  const startIdx = +startCart.dataset.idx;
  const targets  = carts.slice(startIdx, startIdx + audioFiles.length);
  const dropped  = audioFiles.length - targets.length;

  const occupied = targets.filter(c => c.file || c.audio.src);
  const warnings = [];
  if (occupied.length) {
    const names = occupied.map(c =>
      `  • ${+c.dataset.idx + 1} – ${c.querySelector('.label').textContent}` +
      (c.classList.contains('playing') ? ' (EN LECTURE)' : '')
    ).join('\n');
    warnings.push(
      `${occupied.length} cartouche(s) de la série contien${occupied.length > 1 ? 'nent' : 't'} déjà un son et ser${occupied.length > 1 ? 'ont' : 'a'} remplacée(s) :\n${names}`
    );
  }
  if (dropped > 0) {
    warnings.push(
      `Pas assez de cartouches : ${dropped} fichier(s) sur ${audioFiles.length} ne ser${dropped > 1 ? 'ont' : 'a'} pas importé(s).`
    );
  }
  if (warnings.length &&
      !confirm(`Import de ${audioFiles.length} fichiers à partir de la cartouche ${startIdx + 1}.\n\n` +
               warnings.join('\n\n') + '\n\nContinuer ?')) {
    return;
  }

  targets.forEach((cart, i) => {
    // Arrête net une cartouche en cours de lecture avant remplacement.
    hardStopCart(cart);
    assignFile(cart, audioFiles[i]);
  });
}

/**
 * Assign an audio file to a cart element.
 * @param {HTMLElement} cartEl
 * @param {File} file
 * @param {boolean} [keepLabel=false] Conserve le libellé actuel (restauration
 *        d'une config : le nom personnalisé prime sur le nom de fichier).
 */
function assignFile(cartEl, file, keepLabel = false) {
  cancelFade(cartEl);
  cartEl.file = file;
  cartEl.classList.remove('empty');
  if (cartEl.objectURL) URL.revokeObjectURL(cartEl.objectURL);
  cartEl.objectURL = URL.createObjectURL(file);

  // Libellé et persistance immédiats : ils ne doivent pas dépendre de
  // 'loadedmetadata', qui peut tarder — voire ne jamais arriver — au premier
  // chargement de la page.
  if (!keepLabel) {
    cartEl.querySelector('.label').textContent = file.name.replace(/\.[^.]+$/, '');
  }

  // Invalidate cached waveform/buffer and regenerate asynchronously
  cartEl.waveformData  = null;
  cartEl.audioBuffer   = null;

  // Nouveau fichier : la normalisation (mesure et gain) ne vaut plus.
  resetNormalization(cartEl);
  delete cartEl._startedAt;   // la vue décompte ne doit pas afficher ce nouveau fichier comme « dernier lancé »

  // Applique la sortie audio sélectionnée AVANT de lancer le chargement, pour
  // ne pas interrompre la sélection de ressource de l'élément audio.
  if (selectedOutputDeviceId && 'setSinkId' in HTMLAudioElement.prototype) {
    cartEl.audio.setSinkId(selectedOutputDeviceId).catch(() => {});
  }
  cartEl.audio.src = cartEl.objectURL;
  cartEl.audio.load();      // force la lecture des métadonnées (durée)

  refreshCartTime(cartEl);  // efface l'affichage précédent en attendant

  cartEl._decodePromise = generateWaveform(file).then(({ waveform, audioBuffer }) => {
    if (cartEl.file !== file) return;
    cartEl.waveformData = waveform;
    cartEl.audioBuffer  = audioBuffer;
    // Filet de sécurité : si 'loadedmetadata' n'a pas encore fourni de durée,
    // on affiche celle du buffer décodé.
    if (cartEl.audio.paused && !cartEl._glActive) refreshCartTime(cartEl);
    broadcastCartMeta(cartEl);
  });

  broadcastCartMeta(cartEl); // sync label, color, duration to slaves
  scheduleAutoSave();
}

/**
 * Clear a cart: stop audio, remove file reference, reset UI.
 * @param {HTMLElement} cartEl
 */
function clearCart(cartEl) {
  cancelFade(cartEl);
  // Arrêt de la boucle gapless si active
  if (cartEl._glActive) stopGaplessLoop(cartEl);
  if (cartEl._glSource) { try { cartEl._glSource.stop(); } catch(_) {} cartEl._glSource = null; }
  if (cartEl._glGain)   { cartEl._glGain.disconnect(); cartEl._glGain = null; }
  cartEl._glOffset = undefined;
  cartEl.audioBuffer = null;

  if (cartEl.objectURL) URL.revokeObjectURL(cartEl.objectURL);
  delete cartEl.file;
  cartEl.audio.pause();
  cartEl.audio.src = '';
  cartEl.objectURL = null;
  cartEl.waveformData = null;
  cartEl.cueIn  = null;
  cartEl.cueOut = null;
  cartEl.userVolume = 1;
  cartEl._decodePromise = null;
  resetNormalization(cartEl);
  delete cartEl._startedAt;
  cartEl.classList.remove('playing', 'blinking', 'loop');
  cartEl.classList.add('empty');
  const idx = +cartEl.dataset.idx;
  cartEl.querySelector('.label').textContent = `Cartouche ${idx + 1}`;
  cartEl.querySelector('.time').textContent = '';
  cartEl.querySelector('.progress').style.width = '0%';
  cartEl.style.background = '';
  updateCueBadge(cartEl);
  scheduleAutoSave();
}

/**
 * Arrêt immédiat (sans fondu) d'une cartouche, position remise au cue-in.
 * @param {HTMLElement} cartEl
 */
function hardStopCart(cartEl) {
  const wasPlaying = isCartPlaying(cartEl) || cartEl.classList.contains('playing');
  cancelFade(cartEl);
  if (cartEl._glSource || cartEl._glActive) stopGaplessLoop(cartEl);
  if (!cartEl.audio.paused) cartEl.audio.pause();
  if (!wasPlaying) return;
  cartEl.classList.remove('playing', 'blinking');
  restoreCartLED(cartEl);
  resetProgress(cartEl);
  broadcastState(+cartEl.dataset.idx, false, 0, cartEl.querySelector('.time').textContent, cartEl.style.background || '');
}

/** Clear all carts after user confirmation. */
function clearAllFiles() {
  if (confirm('Confirmer la suppression de tous les fichiers et couleurs ?')) {
    document.querySelectorAll('.cart').forEach(clearCart);
    if (typeof clearAllLaunchpadLEDs === 'function') {
      clearAllLaunchpadLEDs();
    }
  }
}

/* =============================================================
   5. CONTEXT MENU
   ============================================================= */

function buildContextMenu(cartEl) {
  const menu = document.getElementById('ctxMenu');
  menu.innerHTML = '';

  // Swatch row
  const swatchRow = document.createElement('div');
  swatchRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px;';
  SWATCHES.forEach(hex => {
    const sw = document.createElement('div');
    sw.className = 'swatch';
    sw.style.background = hex;
    // The browser normalises both values to the same rgb() form → reliable compare
    const isActive = !!(cartEl && cartEl.style.background &&
                        cartEl.style.background === sw.style.background);
    if (isActive) sw.classList.add('active');
    sw.title = isActive ? `${hex} — cliquer pour retirer` : hex;
    sw.onclick = () => {
      if (cartEl) {
        if (cartEl.style.background === sw.style.background) {
          // Re-click on the active colour → revert to base colour
          cartEl.style.background = '';
          if (cartEl.midiNote) setLaunchpadLED(cartEl.midiNote.note, '#ffffff');
        } else {
          cartEl.style.background = hex;
          if (cartEl.midiNote) setLaunchpadLED(cartEl.midiNote.note, hex);
        }
        broadcastCartMeta(cartEl); // sync color change live
        scheduleAutoSave();
      }
      hideCtxMenu();
    };
    swatchRow.appendChild(sw);
  });
  menu.appendChild(swatchRow);

  // Volume slider
  const volRow = document.createElement('div');
  volRow.className = 'ctx-volume';
  const volPct = Math.round(getCartVolume(cartEl) * 100);
  volRow.innerHTML = `
    <span class="ctx-volume-ico">🔊</span>
    <input class="ctx-volume-slider" type="range" min="0" max="100" value="${volPct}"
           aria-label="Volume de la cartouche" />
    <span class="ctx-volume-val">${volPct}%</span>`;
  const volSlider = volRow.querySelector('.ctx-volume-slider');
  const volVal    = volRow.querySelector('.ctx-volume-val');
  volSlider.oninput = () => {
    if (cartEl) setCartVolume(cartEl, +volSlider.value / 100);
    volVal.textContent = `${volSlider.value}%`;
  };
  menu.appendChild(volRow);

  // Add file button
  const btnFile = document.createElement('button');
  btnFile.textContent = '🎵 Ajouter un ou plusieurs fichiers…';
  btnFile.onclick = () => {
    if (cartEl) pickFiles(files => assignFiles(cartEl, files));
    hideCtxMenu();
  };
  menu.appendChild(btnFile);

  // Rename label
  const btnRename = document.createElement('button');
  btnRename.textContent = '✏️ Renommer…';
  btnRename.onclick = () => {
    if (cartEl) {
      const current = cartEl.querySelector('.label').textContent;
      const next = prompt('Nouveau nom :', current);
      if (next !== null && next.trim()) {
        cartEl.querySelector('.label').textContent = next.trim();
        broadcastCartMeta(cartEl); // sync label change live
        scheduleAutoSave();
      }
    }
    hideCtxMenu();
  };
  menu.appendChild(btnRename);

  // Clear cart
  const btnClear = document.createElement('button');
  btnClear.textContent = '❌ Vider la cartouche';
  btnClear.onclick = () => {
    if (cartEl) clearCart(cartEl);
    hideCtxMenu();
  };
  menu.appendChild(btnClear);

  // Loop toggle
  const isLoop = cartEl && cartEl.audio.loop;
  const btnLoop = document.createElement('button');
  btnLoop.textContent = isLoop ? '🔁 Désactiver boucle' : '🔁 Activer boucle';
  if (isLoop) btnLoop.classList.add('active');
  btnLoop.onclick = () => {
    if (cartEl) {
      cartEl.audio.loop = !cartEl.audio.loop;
      cartEl.classList.toggle('loop', cartEl.audio.loop);
      // Bascule immédiate du moteur si la cartouche joue (et n'est pas en fondu
      // d'arrêt : dans ce cas le fondu va à son terme, rien à basculer).
      if (!cartEl.audio.loop && cartEl._glActive && !cartEl._glFadeTimer) {
        handoverGaplessToNative(cartEl);
      } else if (cartEl.audio.loop && !cartEl.audio.paused && !cartEl.audio._fadeTimer
                 && cartEl.audioBuffer) {
        handoverNativeToGapless(cartEl);
      }
      scheduleAutoSave();
    }
    hideCtxMenu();
  };
  menu.appendChild(btnLoop);

  // Normalisation -23 LUFS (on/off) — désactivée si la cartouche est vide
  const hasAudio = !!(cartEl && cartEl.file);
  const isNorm   = hasAudio && cartEl.normalize;
  const btnNorm  = document.createElement('button');
  btnNorm.textContent = isNorm
    ? `📏 Désactiver normalisation (${NORM_TARGET_LUFS} LUFS)`
    : `📏 Normaliser à ${NORM_TARGET_LUFS} LUFS`;
  if (isNorm) {
    btnNorm.classList.add('active');
    if (typeof cartEl.loudness === 'number') {
      const db = 20 * Math.log10(cartEl.normGain || 1);
      btnNorm.title = `Mesuré : ${cartEl.loudness.toFixed(1)} LUFS · gain ${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
    }
  }
  if (!hasAudio) {
    btnNorm.disabled = true;
    btnNorm.style.opacity = '0.4';
    btnNorm.style.cursor = 'not-allowed';
  } else {
    btnNorm.onclick = () => {
      hideCtxMenu();
      setCartNormalization(cartEl, !cartEl.normalize);
    };
  }
  menu.appendChild(btnNorm);

  // Cue editor — toujours visible, désactivé si aucun fichier sur la cartouche
  const hasFile = !!(cartEl && cartEl.file);
  const hasCue  = hasFile && (cartEl.cueIn !== null || cartEl.cueOut !== null);
  const btnCue  = document.createElement('button');
  btnCue.innerHTML = hasCue
    ? '🎯 Cue… <span style="color:var(--accent);font-size:0.78em;font-weight:700">●</span>'
    : '🎯 Cue…';
  if (hasCue) btnCue.classList.add('active');
  if (!hasFile) {
    btnCue.disabled = true;
    btnCue.style.opacity = '0.4';
    btnCue.style.cursor = 'not-allowed';
  } else {
    btnCue.onclick = () => { hideCtxMenu(); openCueModal(cartEl); };
  }
  menu.appendChild(btnCue);

  // ── Separator ────────────────────────────────────────────
  const sep = document.createElement('hr');
  sep.style.cssText = 'border:none;border-top:1px solid #374151;margin:4px 0;width:100%;';
  menu.appendChild(sep);

  // Keyboard shortcut assignment
  const btnKey = document.createElement('button');
  const scLabel = cartEl && cartEl.shortcut ? ` [${formatShortcut(cartEl.shortcut)}]` : '';
  btnKey.textContent = `⌨️ Raccourci clavier…${scLabel}`;
  if (cartEl && cartEl.shortcut) btnKey.classList.add('active');
  btnKey.onclick = () => { hideCtxMenu(); if (cartEl) startKeyCapture(cartEl); };
  menu.appendChild(btnKey);

  // MIDI assignment
  const btnMidi = document.createElement('button');
  const mLabel = cartEl && cartEl.midiNote
    ? ` [Ch${cartEl.midiNote.channel + 1} N${cartEl.midiNote.note}]`
    : '';
  btnMidi.textContent = `🎹 Commande MIDI…${mLabel}`;
  if (cartEl && cartEl.midiNote) btnMidi.classList.add('active');
  btnMidi.onclick = () => { hideCtxMenu(); if (cartEl) startMidiCapture(cartEl); };
  menu.appendChild(btnMidi);
}

function showCtxMenu(x, y, cartEl) {
  const menu = document.getElementById('ctxMenu');
  menu._target = cartEl;
  buildContextMenu(cartEl);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.style.bottom = 'auto';
  menu.style.display = 'flex';
  menu.style.flexDirection = 'column';

  // Clamp to viewport
  requestAnimationFrame(() => {
    const rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth) menu.style.left = `${window.innerWidth - rect.width - 8}px`;
    if (rect.bottom > window.innerHeight) menu.style.top = `${window.innerHeight - rect.height - 8}px`;
  });
}

function showCtxMenuMobile(cartEl) {
  const menu = document.getElementById('ctxMenu');
  menu._target = cartEl;
  buildContextMenu(cartEl);
  menu.style.left = '0';
  menu.style.right = '0';
  menu.style.bottom = '0';
  menu.style.top = 'auto';
  menu.style.width = '100%';
  menu.style.display = 'flex';
  menu.style.flexDirection = 'column';
}

function hideCtxMenu() {
  const menu = document.getElementById('ctxMenu');
  menu.style.display = 'none';
  delete menu._target;
}

document.addEventListener('click', e => {
  const menu = document.getElementById('ctxMenu');
  if (menu && !menu.contains(e.target)) hideCtxMenu();
});

/* =============================================================
   6. PALETTE CONFIG  (Save / Load)
   ============================================================= */

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function dataURLtoBlob(dataURL) {
  const [meta, b64] = dataURL.split(',');
  const mime = meta.match(/:(.*?);/)[1];
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

/** Serialize the current palette to a downloadable JSON file. */
async function saveConfig() {
  const carts = Array.from(document.querySelectorAll('.cart'));
  const data = [];

  for (const c of carts) {
    let dataUrl = null;
    if (c.file) dataUrl = await readFileAsDataURL(c.file);
    data.push({
      background: c.style.background || '',
      label: c.querySelector('.label').textContent,
      loop: c.audio.loop,
      shortcut: c.shortcut || null,
      midiNote: c.midiNote || null,
      cueIn:  c.cueIn  ?? null,
      cueOut: c.cueOut ?? null,
      volume: c.userVolume ?? 1,
      normalize: !!c.normalize,
      dataUrl,
    });
  }

  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'cartwall-config.json';
  a.click();
  // Révocation différée : immédiate, elle peut annuler le téléchargement (Safari).
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Load a saved palette JSON file. */
function loadConfig(e) {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const data = JSON.parse(reader.result);
      if (!Array.isArray(data) || data.length !== NB_CARTS) throw new Error('invalid');
      const carts = document.querySelectorAll('.cart');
      // Arrêt net de tout ce qui joue avant de remplacer les fichiers.
      carts.forEach(hardStopCart);
      for (let i = 0; i < data.length; i++) {
        const el = carts[i];
        const cfg = data[i];
        el.style.background = cfg.background || '';
        el.querySelector('.label').textContent = cfg.label || `Cartouche ${i + 1}`;
        if (cfg.dataUrl) {
          const blob = dataURLtoBlob(cfg.dataUrl);
          const f = new File([blob], cfg.label, { type: blob.type });
          assignFile(el, f, true); // le libellé vient déjà de la config
        } else {
          clearCart(el);
          el.querySelector('.label').textContent = cfg.label || `Cartouche ${i + 1}`;
        }
        el.audio.loop = !!cfg.loop;
        el.classList.toggle('loop', !!cfg.loop);
        if (cfg.shortcut) { el.shortcut = cfg.shortcut; } else { delete el.shortcut; }
        if (cfg.midiNote) { el.midiNote = cfg.midiNote; } else { delete el.midiNote; }
        el.cueIn  = cfg.cueIn  ?? null;
        el.cueOut = cfg.cueOut ?? null;
        el.userVolume = cfg.volume ?? 1;
        if (cfg.normalize && el.file) setCartNormalization(el, true);
        refreshCartTime(el); // les cue points viennent d'être appliqués
        updateShortcutBadge(el);
        updateCueBadge(el);
        broadcastCartMeta(el); // une fois loop / cue / volume restaurés
      }
      if (data.some(cfg => cfg.midiNote) && !midiAccess) await initMidi();
      updateAllLaunchpadLEDs();
    } catch {
      alert(`Fichier invalide — attendu un JSON de ${NB_CARTS} cartouches.`);
    }
  };
  reader.readAsText(file);
  e.target.value = ''; // reset so the same file can be re-selected
}

/* =============================================================
   6b. AUTO-SAVE / AUTO-LOAD (IndexedDB)
   ============================================================= */

/** Open (or create) the autosave IndexedDB. */
function openAutosaveDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('cartwall-autosave', 1);
    req.onupgradeneeded = e => e.target.result.createObjectStore('config');
    req.onsuccess = e => resolve(e.target.result);
    req.onerror   = e => reject(e.target.error);
  });
}

/** Persist current palette to IndexedDB (audio files stored as Blobs). */
async function autoSave() {
  const carts = Array.from(document.querySelectorAll('.cart'));
  const data  = carts.map(c => ({
    background: c.style.background || '',
    label:      c.querySelector('.label').textContent,
    loop:       c.audio.loop,
    shortcut:   c.shortcut  || null,
    midiNote:   c.midiNote  || null,
    cueIn:      c.cueIn     ?? null,
    cueOut:     c.cueOut    ?? null,
    volume:     c.userVolume ?? 1,
    normalize:  !!c.normalize,
    file:       c.file      || null,  // File extends Blob — stored natively
    fileName:   c.file ? c.file.name : null,
    fileType:   c.file ? c.file.type : null,
  }));
  try {
    const db = await openAutosaveDB();
    await new Promise((res, rej) => {
      const tx = db.transaction('config', 'readwrite');
      tx.objectStore('config').put(data, 'latest');
      tx.oncomplete = res;
      tx.onerror    = e => rej(e.target.error);
      // Un dépassement de quota avorte la transaction (sans toujours passer
      // par onerror) : sans ce gestionnaire, la promesse ne se résolvait jamais.
      tx.onabort    = () => rej(tx.error || new DOMException('Transaction annulée', 'AbortError'));
    });
    db.close();
    _autoSaveWarned = false;   // ça refonctionne : on pourra re-prévenir plus tard
  } catch (err) {
    console.warn('[CartWall] autosave failed:', err);
    if (!_autoSaveWarned) {
      _autoSaveWarned = true;
      const quota = err && (err.name === 'QuotaExceededError' ||
                            /quota/i.test(err.message || ''));
      showToast(quota
        ? '⚠️ Sauvegarde automatique impossible : l\u2019espace de stockage du navigateur est plein (fichiers trop volumineux). Utilisez Menu → 💾 Sauvegarder pour garder votre palette.'
        : '⚠️ Sauvegarde automatique impossible. Utilisez Menu → 💾 Sauvegarder pour garder votre palette.',
        'warn', 10000);
    }
  }
}

/** Évite de répéter l'avertissement d'échec de sauvegarde à chaque changement. */
let _autoSaveWarned = false;

/**
 * Message non bloquant en bas de l'écran (un alert() figerait l'appli en direct).
 * @param {string} msg
 * @param {'info'|'warn'} [type]
 * @param {number} [ms]  durée d'affichage
 */
function showToast(msg, type = 'info', ms = 6000) {
  let box = document.getElementById('toastBox');
  if (!box) {
    box = document.createElement('div');
    box.id = 'toastBox';
    document.body.appendChild(box);
  }
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  t.title = 'Cliquer pour fermer';
  t.onclick = () => t.remove();
  box.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

/** Debounce multiple rapid changes into a single IndexedDB write. */
let _autoSaveTimer = null;
function scheduleAutoSave() {
  clearTimeout(_autoSaveTimer);
  _autoSaveTimer = setTimeout(autoSave, 600);
}

/** Restore the last saved palette from IndexedDB (called once at startup). */
async function autoLoad() {
  let data;
  try {
    const db = await openAutosaveDB();
    data = await new Promise((res, rej) => {
      const tx  = db.transaction('config', 'readonly');
      const req = tx.objectStore('config').get('latest');
      req.onsuccess = e => res(e.target.result);
      req.onerror   = e => rej(e.target.error);
    });
    db.close();
  } catch (err) {
    console.warn('[CartWall] autoload failed:', err);
    return;
  }
  if (!data || !Array.isArray(data) || data.length !== NB_CARTS) return;

  const carts = document.querySelectorAll('.cart');
  for (let i = 0; i < data.length; i++) {
    const el  = carts[i];
    const cfg = data[i];
    el.style.background = cfg.background || '';
    el.querySelector('.label').textContent = cfg.label || `Cartouche ${i + 1}`;
    el.cueIn  = cfg.cueIn  ?? null;
    el.cueOut = cfg.cueOut ?? null;
    el.userVolume = cfg.volume ?? 1;
    if (cfg.file) {
      const f = new File([cfg.file], cfg.fileName || 'audio', { type: cfg.fileType || '' });
      assignFile(el, f, true); // le libellé vient déjà de la config
      if (cfg.normalize) setCartNormalization(el, true);
    }
    el.audio.loop = !!cfg.loop;
    el.classList.toggle('loop', !!cfg.loop);
    if (cfg.shortcut) { el.shortcut = cfg.shortcut; } else { delete el.shortcut; }
    if (cfg.midiNote) { el.midiNote = cfg.midiNote; } else { delete el.midiNote; }
    updateShortcutBadge(el);
    updateCueBadge(el);
  }
  if (data.some(cfg => cfg.midiNote) && !midiAccess) await initMidi();
  updateAllLaunchpadLEDs();
}

/* =============================================================
   7. CONTRÔLE À DISTANCE (PeerJS)
   ============================================================= */

let peer = null;   // our Peer instance
let hostConn = null;   // client → host connection
let clientConns = [];     // host → clients connections
let isHost = false;
let isClient = false;

/**
 * Generate a random room ID.
 * @returns {string}
 */
function randomRoomId() {
  return 'cw-' + Math.random().toString(36).slice(2, 9);
}

/**
 * Build a snapshot of the current palette (labels, colors) – no audio data.
 * @returns {Array}
 */
function buildPaletteSnapshot() {
  return Array.from(document.querySelectorAll('.cart')).map(c => ({
    idx: +c.dataset.idx,
    label: c.querySelector('.label').textContent,
    background: c.style.background || '',
    hasFile: !!c.file,
    loop: c.audio.loop,
    empty: c.classList.contains('empty'),
  }));
}

/**
 * Apply a palette snapshot received from host (client-side).
 * @param {Array} snapshot
 */
function applyPaletteSnapshot(snapshot) {
  const carts = document.querySelectorAll('.cart');
  snapshot.forEach(cfg => {
    const el = carts[cfg.idx];
    if (!el) return;
    el.querySelector('.label').textContent = cfg.label;
    el.style.background = cfg.background;
    el.classList.toggle('empty', cfg.empty);
    el.classList.toggle('loop', cfg.loop);
  });
}

/**
 * Broadcast cart metadata (label, color, state) to all clients.
 * Called after file assignment, rename, or color change.
 * @param {HTMLElement} cartEl
 */
function broadcastCartMeta(cartEl) {
  if (!isHost || clientConns.length === 0) return;
  const dur = getCartDuration(cartEl);
  const msg = {
    type: 'cartMeta',
    idx: +cartEl.dataset.idx,
    label: cartEl.querySelector('.label').textContent,
    background: cartEl.style.background || '',
    empty: cartEl.classList.contains('empty'),
    loop: cartEl.audio.loop,
    timeText: dur ? formatTime(dur) : '',
  };
  clientConns.forEach(conn => { if (conn.open) conn.send(msg); });
}

/**
 * Broadcast a cart action (play/pause/stop) to all connected clients (remotes).
 * @param {number|string} idx   Cart index or -1 for stopAll
 * @param {string}        action  'play'|'pause'|'stop'|'stopAll'
 */
function broadcastCartAction(idx, action) {
  if (!isHost) return;
  const msg = { type: 'action', idx, action };
  clientConns.forEach(conn => {
    if (conn.open) conn.send(msg);
  });
}

/**
 * Broadcast the visual state of a cart (playing, progress, time, color) to clients.
 * @param {number|string} idx
 * @param {boolean} playing
 * @param {number}  progress   Percentage 0-100
 * @param {string}  timeText   Formatted time string
 * @param {string}  background Cart background color
 */
function broadcastState(idx, playing, progress, timeText, background) {
  if (!isHost || clientConns.length === 0) return;
  const msg = { type: 'state', idx, playing, progress, timeText, background };
  clientConns.forEach(conn => {
    if (conn.open) conn.send(msg);
  });
}

/**
 * Handle a message received by the HOST from a client.
 * @param {object} msg
 */
function onHostReceive(msg) {
  if (msg.type === 'cartClick') {
    const carts = document.querySelectorAll('.cart');
    const cartEl = carts[msg.idx];
    if (cartEl && cartEl.audio.src) playPauseOrReset(cartEl);
    return;
  }
  if (msg.type === 'setting') {
    // Slave toggled Mix or 2nd-click mode — apply on master
    const el = document.getElementById(msg.key);
    if (el) {
      el.checked = msg.value;
      el.dispatchEvent(new Event('change'));
    }
    // Re-broadcast to other clients
    clientConns.forEach(conn => {
      if (conn.open) conn.send(msg);
    });
  }
}

/**
 * Handle a message received by the CLIENT from the host.
 * @param {object} msg
 */
function onClientReceive(msg) {
  const carts = document.querySelectorAll('.cart');

  if (msg.type === 'palette') {
    applyPaletteSnapshot(msg.snapshot);
    // Also apply toggle states if sent
    if (msg.mixMode !== undefined) {
      const el = document.getElementById('mixMode');
      if (el) el.checked = msg.mixMode;
    }
    if (msg.secondMode !== undefined) {
      const el = document.getElementById('secondModeCheckbox');
      if (el) el.checked = msg.secondMode;
    }
    // Close the modal silently
    document.getElementById('collabOverlay').classList.add('hidden');
    return;
  }

  if (msg.type === 'cartMeta') {
    // Live update of label, color, or file state from master
    const el = carts[msg.idx];
    if (!el) return;
    el.querySelector('.label').textContent = msg.label;
    el.style.background = msg.background;
    el.classList.toggle('empty', msg.empty);
    el.classList.toggle('loop', msg.loop);
    if (msg.timeText !== undefined) {
      const timeEl = el.querySelector('.time');
      if (timeEl) timeEl.textContent = msg.timeText;
    }
    return;
  }

  if (msg.type === 'state') {
    const el = carts[msg.idx];
    if (!el) return;
    const prog = el.querySelector('.progress');
    if (prog) prog.style.width = msg.progress + '%';
    el.classList.toggle('playing', msg.playing);
    // Update time display
    if (msg.timeText !== undefined) {
      const timeEl = el.querySelector('.time');
      if (timeEl) timeEl.textContent = msg.timeText;
    }
    // Update background color
    if (msg.background !== undefined) {
      el.style.background = msg.background;
    }
    return;
  }

  if (msg.type === 'action') {
    if (msg.action === 'stopAll') {
      carts.forEach(c => {
        c.classList.remove('playing', 'blinking');
        const prog = c.querySelector('.progress');
        if (prog) prog.style.width = '0%';
      });
      return;
    }
    const el = carts[msg.idx];
    if (!el) return;
    if (msg.action === 'play') {
      el.classList.add('playing');
    } else {
      el.classList.remove('playing', 'blinking');
      if (msg.action === 'stop') {
        const prog = el.querySelector('.progress');
        if (prog) prog.style.width = '0%';
      }
    }
    return;
  }

  if (msg.type === 'setting') {
    // Host broadcast a setting change
    const el = document.getElementById(msg.key);
    if (el) el.checked = msg.value;
  }
}

/**
 * Start as HOST: create a PeerJS instance with the given roomId.
 * @param {string} roomId
 */
function startHost(roomId) {
  isHost = true;
  peer = new Peer(roomId, { debug: 0 });

  peer.on('open', id => {
    console.log('[Contrôle à distance] Host ready, room:', id);
  });

  peer.on('connection', conn => {
    clientConns.push(conn);
    updatePeerCount();

    conn.on('open', () => {
      // Send current palette snapshot + toggle states
      conn.send({
        type: 'palette',
        snapshot: buildPaletteSnapshot(),
        mixMode: document.getElementById('mixMode').checked,
        secondMode: document.getElementById('secondModeCheckbox').checked,
      });
    });

    conn.on('data', msg => onHostReceive(msg));

    conn.on('close', () => {
      clientConns = clientConns.filter(c => c !== conn);
      updatePeerCount();
    });

    conn.on('error', err => {
      console.warn('[Contrôle à distance] Client connection error:', err);
      clientConns = clientConns.filter(c => c !== conn);
      updatePeerCount();
    });
  });

  peer.on('error', err => {
    console.error('[Contrôle à distance] Peer error:', err);
    alert('Erreur PeerJS : ' + err.type);
  });
}

/**
 * Connect as CLIENT to an existing host peer.
 * @param {string} roomId
 */
function startClient(roomId) {
  isClient = true;
  document.body.classList.add('is-client');
  peer = new Peer({ debug: 0 });

  peer.on('open', () => {
    hostConn = peer.connect(roomId, { reliable: true });

    hostConn.on('open', () => {
      console.log('[Contrôle à distance] Connected to host:', roomId);
    });

    hostConn.on('data', msg => onClientReceive(msg));

    hostConn.on('close', () => {
      isClient = false;
      document.body.classList.remove('is-client');
      console.warn('[Contrôle à distance] Connection closed by host.');
    });

    hostConn.on('error', err => {
      console.error('[Contrôle à distance] Connection error:', err);
    });
  });

  peer.on('error', err => {
    console.error('[Contrôle à distance] Peer error:', err);
  });
}

/** Update the peer count display in the host UI. */
function updatePeerCount() {
  const n = clientConns.length;
  document.getElementById('peerCount').textContent =
    n === 0 ? '' : `Collaborateurs : ${n}`;
}

/**
 * Initialize collaboration on page load.
 * Reads ?room=ID from the URL — if found → join as client; modal closes once connected.
 */
function initCollaboration() {
  const params = new URLSearchParams(window.location.search);
  const roomId = params.get('room');
  if (!roomId) return;

  // Mark body as client immediately (hides host-only buttons via CSS)
  document.body.classList.add('is-client');
  isClient = true;

  startClient(roomId);
}

/* =============================================================
   9. KEYBOARD SHORTCUTS & MIDI
   ============================================================= */

// ── State ──────────────────────────────────────────────────────
let midiAccess = null;
let midiOutput = null;      // Detected Launchpad MIDI output
let launchpadType = null;   // 'original' | 'mk2' | 'mk3'
let capturingMidi = null;   // cartEl currently awaiting MIDI assignment

// ── Shortcut helpers ───────────────────────────────────────────

/**
 * Format a stored shortcut object as a human-readable string.
 * @param {{ key: string, ctrl: boolean, alt: boolean, shift: boolean }} sc
 * @returns {string}
 */
function formatShortcut(sc) {
  const parts = [];
  if (sc.ctrl) parts.push('Ctrl');
  if (sc.alt) parts.push('Alt');
  if (sc.shift) parts.push('Shift');
  const k = sc.key;
  parts.push(k.length === 1 ? k.toUpperCase() : k);
  return parts.join('+');
}

/**
 * Create or update the shortcut/MIDI badge on a cart element.
 * @param {HTMLElement} cartEl
 */
function updateShortcutBadge(cartEl) {
  let badge = cartEl.querySelector('.shortcut-badge');
  if (!badge) {
    badge = document.createElement('div');
    badge.className = 'shortcut-badge';
    cartEl.appendChild(badge);
  }
  badge.innerHTML = '';
  if (cartEl.shortcut) {
    const span = document.createElement('span');
    span.textContent = `⌨ ${formatShortcut(cartEl.shortcut)}`;
    badge.appendChild(span);
  }
  if (cartEl.midiNote) {
    const span = document.createElement('span');
    span.textContent = `🎹 N${cartEl.midiNote.note}`;
    badge.appendChild(span);
  }
  badge.style.display = (cartEl.shortcut || cartEl.midiNote) ? '' : 'none';
}

/**
 * Build and show a key/MIDI capture overlay modal.
 * @param {string}   message  Text shown in the modal
 * @param {Function} onCancel Called when user clicks Annuler
 * @param {Function} onClear  Called when user clicks Effacer
 * @returns {HTMLElement}     The overlay element (already appended to body)
 */
function createCaptureOverlay(message, onCancel, onClear) {
  document.querySelector('.key-capture-overlay')?.remove();
  const overlay = document.createElement('div');
  overlay.className = 'key-capture-overlay';
  overlay.innerHTML = `
    <div class="key-capture-box">
      <p class="key-capture-msg">${message}</p>
      <div class="key-capture-actions">
        <button class="key-capture-clear">Effacer</button>
        <button class="key-capture-cancel">Annuler</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('.key-capture-cancel').onclick = () => { onCancel(); overlay.remove(); };
  overlay.querySelector('.key-capture-clear').onclick = () => { onClear(); overlay.remove(); };
  return overlay;
}

// ── Keyboard Capture ───────────────────────────────────────────

/**
 * Open a key-capture overlay and assign the pressed key to a cart.
 * @param {HTMLElement} cartEl
 */
function startKeyCapture(cartEl) {
  const overlay = createCaptureOverlay(
    '⌨️ Appuyez sur une touche…',
    () => document.removeEventListener('keydown', capture, true),
    () => {
      document.removeEventListener('keydown', capture, true);
      delete cartEl.shortcut;
      updateShortcutBadge(cartEl);
      scheduleAutoSave();
    }
  );

  function capture(e) {
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key !== 'Escape') {
      cartEl.shortcut = {
        key: e.key,
        code: e.code,
        ctrl: e.ctrlKey,
        alt: e.altKey,
        shift: e.shiftKey,
      };
      updateShortcutBadge(cartEl);
      scheduleAutoSave();
    }
    document.removeEventListener('keydown', capture, true);
    overlay.remove();
  }
  document.addEventListener('keydown', capture, true);
}

// ── Global keyboard trigger ────────────────────────────────────
document.addEventListener('keydown', e => {
  if (e.target.matches('input, textarea, select')) return;
  if (document.querySelector('.key-capture-overlay')) return;
  document.querySelectorAll('.cart').forEach(cart => {
    const sc = cart.shortcut;
    if (!sc) return;
    if (
      sc.code === e.code &&
      sc.ctrl === e.ctrlKey &&
      sc.alt === e.altKey &&
      sc.shift === e.shiftKey
    ) {
      e.preventDefault();
      if (isClient) {
        if (hostConn && hostConn.open) hostConn.send({ type: 'cartClick', idx: +cart.dataset.idx });
      } else if (cart.audio.src) {
        playPauseOrReset(cart);
      }
    }
  });
});

// ── MIDI Engine ────────────────────────────────────────────────

/**
 * Initialize the Web MIDI API and detect connected devices.
 * @returns {Promise<void>}
 */
async function initMidi() {
  if (!navigator.requestMIDIAccess) {
    console.info('[MIDI] Web MIDI API non disponible sur ce navigateur.');
    return;
  }
  try {
    midiAccess = await navigator.requestMIDIAccess({ sysex: true });
    midiAccess.inputs.forEach(inp => { inp.onmidimessage = onMidiMessage; });
    midiAccess.onstatechange = async () => {
      midiAccess.inputs.forEach(inp => { inp.onmidimessage = onMidiMessage; });
      await detectLaunchpad();
      updateAllLaunchpadLEDs();
    };
    await detectLaunchpad();
    updateAllLaunchpadLEDs();
  } catch (err) {
    console.warn('[MIDI] Accès refusé :', err);
  }
}

/** Return true if the MIDI output name looks like a Novation Launchpad. */
function isLaunchpadOutput(name) {
  const n = name.toLowerCase();
  return n.includes('launchpad') || n.includes('lpminimk3') || n.includes('lpmk2') ||
    n.includes('lpmk3') || n.includes('lpx ') || n.includes('lpprox');
}

/** Scan MIDI outputs to find a Launchpad device and classify its generation. */
async function detectLaunchpad() {
  midiOutput = null;
  launchpadType = null;

  // Log all outputs to help diagnose detection issues
  console.info('[MIDI] Sorties MIDI disponibles :',
    [...midiAccess.outputs.values()].map(o => o.name));

  // Prefer Port 1 (first matching output) — SysEx LED commands must go to Port 1
  midiAccess.outputs.forEach(out => {
    if (isLaunchpadOutput(out.name) && !midiOutput) midiOutput = out;
  });
  if (!midiOutput) return;

  const n = midiOutput.name.toLowerCase();
  if (n.includes('mk2') || n.includes('lpmk2')) {
    launchpadType = 'mk2';
  } else if (n.includes('mk3') || n.includes('lpminimk3') || n.includes('lpmk3') ||
    n.includes('launchpad x') || n.includes('lpx ') || n.includes('pro 3')) {
    launchpadType = 'mk3';
    enterProgrammerMode();
    // Give the device ~100 ms to switch to Programmer Mode before sending LEDs
    await new Promise(r => setTimeout(r, 100));
  } else {
    launchpadType = 'original'; // Launchpad S, Mini 1st gen, original
  }
  console.info(`[MIDI] Launchpad détecté : "${midiOutput.name}" (type: ${launchpadType})`);

  // Clear all LEDs initially
  clearAllLaunchpadLEDs();
}

/**
 * Send "Enter Programmer Mode" SysEx to Launchpad MK3 family.
 * Two methods sent back-to-back for firmware compatibility:
 *   - Mode Select (0x0E 0x01): standard MK3/X/Pro Programmer Mode
 *   - Layout Select 0x7F: some Mini MK3 firmware versions need this
 */
function enterProgrammerMode() {
  const prod = getLaunchpadProductByte();
  if (!prod || !midiOutput) return;
  try {
    midiOutput.send([0xF0, 0x00, 0x20, 0x29, 0x02, prod, 0x0E, 0x01, 0xF7]);
    midiOutput.send([0xF0, 0x00, 0x20, 0x29, 0x02, prod, 0x00, 0x7F, 0xF7]);
    // Send Clear all LEDs SysEx for MK3 (just in case)
    midiOutput.send([0xF0, 0x00, 0x20, 0x29, 0x02, prod, 0x02, 0x00, 0xF7]);
    console.info('[MIDI] Launchpad MK3 — Programmer Mode activé');
  } catch (err) {
    console.warn('[MIDI] Erreur activation Programmer Mode :', err);
  }
}

/**
 * Handle an incoming MIDI message — either capture or trigger.
 * @param {MIDIMessageEvent} event
 */
function onMidiMessage(event) {
  const [status, note, velocity] = event.data;
  const cmd = status & 0xF0;
  const channel = status & 0x0F;

  if (cmd !== 0x90 || velocity === 0) return; // Note On only

  if (capturingMidi) {
    const cartEl = capturingMidi;
    capturingMidi = null;
    cartEl.midiNote = { channel, note };
    updateShortcutBadge(cartEl);
    setLaunchpadLED(note, cartEl.style.background || '#ffffff');
    scheduleAutoSave();
    document.querySelector('.key-capture-overlay')?.remove();
    return;
  }

  document.querySelectorAll('.cart').forEach(cart => {
    const m = cart.midiNote;
    if (!m || m.note !== note || m.channel !== channel) return;
    if (isClient) {
      if (hostConn && hostConn.open) hostConn.send({ type: 'cartClick', idx: +cart.dataset.idx });
    } else if (cart.audio.src) {
      playPauseOrReset(cart);
    }
  });
}

// ── Launchpad LED Control ──────────────────────────────────────

/**
 * Return the SysEx product byte for the detected Launchpad model.
 * @returns {number|null}
 */
function getLaunchpadProductByte() {
  if (!midiOutput) return null;
  const n = midiOutput.name.toLowerCase();
  if (n.includes('mk2')) return 0x18; // MK2  (RGB 0-63)
  if (n.includes('pro mk3') || n.includes('pro 3')) return 0x0E; // Pro MK3
  if (n.includes('launchpad x')) return 0x0C; // Launchpad X
  return 0x0D; // Mini MK3 / unknown MK3
}

/**
 * Convert a CSS hex or rgb() colour string to { r, g, b } (0-255).
 * @param {string} colorStr
 * @returns {{ r: number, g: number, b: number }}
 */
function parseColor(colorStr) {
  if (!colorStr) return { r: 255, g: 255, b: 255 };

  // Try hex
  const mHex = /#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})/i.exec(colorStr);
  if (mHex) {
    return { r: parseInt(mHex[1], 16), g: parseInt(mHex[2], 16), b: parseInt(mHex[3], 16) };
  }

  // Try rgb / rgba
  const mRgb = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(colorStr);
  if (mRgb) {
    return { r: parseInt(mRgb[1], 10), g: parseInt(mRgb[2], 10), b: parseInt(mRgb[3], 10) };
  }

  return { r: 255, g: 255, b: 255 };
}

/**
 * Set a Launchpad pad LED to match a hex or rgb colour.
 * - Original / S / Mini 1st gen : Note On velocity (4-level R×G palette)
 * - MK2                         : SysEx RGB 0-63
 * - MK3 family                  : SysEx RGB 0-127 (requires Programmer Mode)
 * @param {number} note      MIDI note number of the pad
 * @param {string} colorStr  CSS color string (defaults to black/off)
 */
function setLaunchpadLED(note, colorStr) {
  if (!midiOutput) return;

  // Off state
  if (!colorStr || colorStr === '#000000') {
    clearLaunchpadLED(note);
    return;
  }

  const { r, g, b } = parseColor(colorStr);
  try {
    if (launchpadType === 'original') {
      // Launchpad Mini & Original - Velocity encoding: (green_0-3 << 4) | red_0-3 | flag
      // 0-3 brightness steps
      const r2 = Math.min(3, Math.round(r * 3 / 255));
      const g2 = Math.min(3, Math.round(g * 3 / 255));
      // Top 2 bits are clear/copy flags (0 = normal update), plus 12 to enable copy/clear flags
      const velocity = (g2 << 4) | r2 | 12;
      midiOutput.send([0x90, note, velocity]);
    } else if (launchpadType === 'mk2') {
      // Launchpad MK2 — RGB SysEx, values 0-63
      midiOutput.send([
        0xF0, 0x00, 0x20, 0x29, 0x02, 0x18, 0x0B,
        note,
        Math.round(r * 63 / 255),
        Math.round(g * 63 / 255),
        Math.round(b * 63 / 255),
        0xF7,
      ]);
    } else {
      // Launchpad MK3 family — RGB SysEx, values 0-127
      // Type byte 0x03 = RGB (0x00 would be palette index, not colour)
      const prod = getLaunchpadProductByte();
      midiOutput.send([
        0xF0, 0x00, 0x20, 0x29, 0x02, prod, 0x03, 0x03,
        note,
        Math.round(r * 127 / 255),
        Math.round(g * 127 / 255),
        Math.round(b * 127 / 255),
        0xF7,
      ]);
    }
  } catch (err) {
    console.warn('[MIDI] Erreur LED :', err);
  }
}

/** Turn off a Launchpad pad LED. */
function clearLaunchpadLED(note) {
  if (!midiOutput) return;
  if (launchpadType === 'original') {
    try { midiOutput.send([0x80, note, 0]); } catch (e) { /* ignore */ }
  } else {
    // For other launchpads we can send black
    const blackStr = '#000000';
    try {
      if (launchpadType === 'mk2') {
        midiOutput.send([0xF0, 0x00, 0x20, 0x29, 0x02, 0x18, 0x0B, note, 0, 0, 0, 0xF7]);
      } else {
        const prod = getLaunchpadProductByte();
        midiOutput.send([0xF0, 0x00, 0x20, 0x29, 0x02, prod, 0x03, 0x03, note, 0, 0, 0, 0xF7]);
      }
    } catch (e) { /* ignore */ }
  }
}

/** Force all 128 note LEDs off regardless of assignment. */
function clearAllLaunchpadLEDs() {
  if (!midiOutput) return;
  for (let note = 0; note <= 127; note++) {
    clearLaunchpadLED(note);
  }
}

/** Refresh all Launchpad LEDs to match current cart colours. */
function updateAllLaunchpadLEDs() {
  document.querySelectorAll('.cart').forEach(cart => {
    if (cart.midiNote) {
      setLaunchpadLED(cart.midiNote.note, cart.style.background || '#ffffff');
    }
  });
}

// ── MIDI Capture ───────────────────────────────────────────────

/**
 * Open a MIDI-capture overlay and assign the next MIDI note to a cart.
 * Initializes MIDI on first call if needed.
 * @param {HTMLElement} cartEl
 */
async function startMidiCapture(cartEl) {
  if (!midiAccess) {
    await initMidi();
    if (!midiAccess) {
      alert('Accès MIDI non disponible.\nAutorisez l\'accès MIDI dans la barre d\'adresse.');
      return;
    }
  }
  // Re-assert Programmer Mode each time — device may have reset to User/Session layout
  if (launchpadType === 'mk3') {
    enterProgrammerMode();
    await new Promise(r => setTimeout(r, 80));
  }
  createCaptureOverlay(
    '🎹 Appuyez sur un pad ou bouton MIDI…',
    () => { capturingMidi = null; },
    () => {
      capturingMidi = null;
      if (cartEl.midiNote) {
        clearLaunchpadLED(cartEl.midiNote.note);
        delete cartEl.midiNote;
        updateShortcutBadge(cartEl);
        scheduleAutoSave();
      }
    }
  );
  capturingMidi = cartEl;
}

/* =============================================================
   10. CUE POINTS / WAVEFORM EDITOR
   ============================================================= */

/**
 * Generate normalised waveform samples from a File/Blob.
 * Returns Float32Array of `samples` values (0-1), or null on error.
 */
async function generateWaveform(file, samples = 700) {
  try {
    const arrayBuffer = await file.arrayBuffer();
    // Contexte partagé : créer un AudioContext par fichier sature le
    // navigateur lors d'un import multiple (le décodage finit par échouer).
    const audioBuffer = await getAudioCtx().decodeAudioData(arrayBuffer);
    const rawData = audioBuffer.getChannelData(0);
    const blockSize = Math.floor(rawData.length / samples);
    const data = new Float32Array(samples);
    for (let i = 0; i < samples; i++) {
      let sum = 0;
      for (let j = 0; j < blockSize; j++) sum += Math.abs(rawData[blockSize * i + j]);
      data[i] = sum / blockSize;
    }
    const max = Math.max(...data);
    const waveform = max > 0 ? data.map(v => v / max) : data;
    return { waveform, audioBuffer };
  } catch (e) {
    console.warn('[CUE] Waveform generation failed', e);
    return { waveform: null, audioBuffer: null };
  }
}

/**
 * Draw waveform + playhead + CUT-IN/CUT-OUT markers on a canvas.
 */
function drawCueWaveform(canvas, waveform, progressPct, cueInPct, cueOutPct) {
  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  const inX  = (cueInPct  ?? 0) * w;
  const outX = (cueOutPct ?? 1) * w;

  if (!waveform || !waveform.length) {
    ctx.fillStyle = '#444';
    ctx.fillRect(0, h / 2 - 1, w, 2);
  } else {
    const barW  = w / waveform.length;
    const center = h / 2;

    // Outside cut range — muted
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    for (let i = 0; i < waveform.length; i++) {
      const x = i * barW;
      if (x < inX || x > outX) {
        const bh = Math.max(2, waveform[i] * h * 0.78);
        ctx.fillRect(x, center - bh / 2, Math.max(1, barW - 1), bh);
      }
    }

    // Inside cut range — unplayed
    ctx.fillStyle = 'rgba(255,255,255,0.26)';
    for (let i = 0; i < waveform.length; i++) {
      const x = i * barW;
      if (x >= inX && x <= outX) {
        const bh = Math.max(2, waveform[i] * h * 0.78);
        ctx.fillRect(x, center - bh / 2, Math.max(1, barW - 1), bh);
      }
    }

    // Played portion (clip to progress)
    if (progressPct > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, progressPct * w, h);
      ctx.clip();
      ctx.fillStyle = '#6366f1';
      for (let i = 0; i < waveform.length; i++) {
        const bh = Math.max(2, waveform[i] * h * 0.78);
        ctx.fillRect(i * barW, center - bh / 2, Math.max(1, barW - 1), bh);
      }
      ctx.restore();
    }
  }

  // Playhead
  if (progressPct > 0 && progressPct < 1) {
    const px = progressPct * w;
    ctx.save();
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.restore();
  }

  // CUT-IN marker (green, triangle pointing right)
  if (cueInPct !== null) {
    const mx = Math.round(cueInPct * w);
    ctx.save();
    ctx.strokeStyle = '#22c55e';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(mx, 0); ctx.lineTo(mx, h); ctx.stroke();
    const t = 8;
    ctx.fillStyle = '#22c55e';
    ctx.beginPath();
    ctx.moveTo(mx, 3);
    ctx.lineTo(mx + t, 3 + t * 0.6);
    ctx.lineTo(mx, 3 + t * 1.2);
    ctx.closePath();
    ctx.fill();
    ctx.font = 'bold 9px Inter,system-ui,sans-serif';
    ctx.fillStyle = '#22c55e';
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'left';
    ctx.fillText('IN', mx + 3, h - 2);
    ctx.restore();
  }

  // CUT-OUT marker (red, triangle pointing left)
  if (cueOutPct !== null) {
    const mx = Math.round(cueOutPct * w);
    ctx.save();
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(mx, 0); ctx.lineTo(mx, h); ctx.stroke();
    const t = 8;
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.moveTo(mx, 3);
    ctx.lineTo(mx - t, 3 + t * 0.6);
    ctx.lineTo(mx, 3 + t * 1.2);
    ctx.closePath();
    ctx.fill();
    ctx.font = 'bold 9px Inter,system-ui,sans-serif';
    ctx.fillStyle = '#ef4444';
    ctx.textBaseline = 'bottom';
    ctx.textAlign = 'right';
    ctx.fillText('OUT', mx - 3, h - 2);
    ctx.restore();
  }
}

/**
 * Open the Cue editor modal for a cart element.
 */
function openCueModal(cartEl) {
  const dur = getCartDuration(cartEl); // repli sur audioBuffer si loadedmetadata tarde
  document.querySelector('.cue-overlay')?.remove();

  let cueIn  = cartEl.cueIn  ?? null;
  let cueOut = cartEl.cueOut ?? null;
  let isDraggingIn  = false;
  let isDraggingOut = false;
  let cueMode = 'in'; // 'in' | 'out'
  let animFrame;
  const HIT_PX = 14;

  const overlay = document.createElement('div');
  overlay.className = 'cue-overlay';
  overlay.innerHTML = `
    <div class="cue-modal">
      <div class="cue-modal-header">
        <span class="cue-modal-title">🎯 Cue &mdash; <span class="cue-cart-name">${cartEl.querySelector('.label').textContent}</span></span>
        <button class="cue-close-btn" title="Fermer">✕</button>
      </div>
      <div class="cue-info-row">
        <div class="cue-point-info cue-in-info">
          <span class="cue-point-label cue-in-lbl">▶ CUT-IN</span>
          <span class="cue-point-time cue-in-time">--:--</span>
        </div>
        <div class="cue-total-dur">Durée : <strong>${dur ? formatTime(dur) : '--:--'}</strong></div>
        <div class="cue-point-info cue-out-info">
          <span class="cue-point-label cue-out-lbl">■ CUT-OUT</span>
          <span class="cue-point-time cue-out-time">--:--</span>
        </div>
      </div>
      <div class="cue-canvas-wrap">
        <canvas class="cue-canvas"></canvas>
        <div class="cue-canvas-loading">⏳ Analyse de la forme d'onde…</div>
      </div>
      <div class="cue-controls-row">
        <div class="cue-mode-group">
          <span class="cue-mode-lbl">Placer :</span>
          <button class="cue-mode-btn cue-mode-in-btn active">▶ CUT-IN</button>
          <button class="cue-mode-btn cue-mode-out-btn">■ CUT-OUT</button>
        </div>
        <span class="cue-hint">Clic pour placer · Glisser pour déplacer · Clic droit pour supprimer</span>
      </div>
      <div class="cue-footer">
        <button class="cue-btn cue-btn-clear">Effacer les cues</button>
        <button class="cue-btn cue-btn-apply">✓ Appliquer</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const canvas     = overlay.querySelector('.cue-canvas');
  const loadingEl  = overlay.querySelector('.cue-canvas-loading');
  const inTimeEl   = overlay.querySelector('.cue-in-time');
  const outTimeEl  = overlay.querySelector('.cue-out-time');
  const modeInBtn  = overlay.querySelector('.cue-mode-in-btn');
  const modeOutBtn = overlay.querySelector('.cue-mode-out-btn');

  function updateTimes() {
    inTimeEl.textContent  = (cueIn  !== null && dur) ? formatTime(cueIn  * dur) : '--:--';
    outTimeEl.textContent = (cueOut !== null && dur) ? formatTime(cueOut * dur) : '--:--';
    inTimeEl.style.color  = cueIn  !== null ? '#22c55e' : '';
    outTimeEl.style.color = cueOut !== null ? '#ef4444' : '';
  }

  function fitCanvas() {
    const w = canvas.offsetWidth, h = canvas.offsetHeight;
    if (w > 0 && canvas.width  !== w) canvas.width  = w;
    if (h > 0 && canvas.height !== h) canvas.height = h;
  }

  function redraw() {
    fitCanvas();
    drawCueWaveform(canvas, cartEl.waveformData,
      dur ? (cartEl.audio.currentTime / dur) : 0,
      cueIn, cueOut);
  }

  function getHit(evt) {
    const r = canvas.getBoundingClientRect();
    const x = evt.clientX - r.left;
    const W = r.width;
    const di   = cueIn  !== null ? Math.abs(x - cueIn  * W) : Infinity;
    const dout = cueOut !== null ? Math.abs(x - cueOut * W) : Infinity;
    if (di   <= HIT_PX && di   <= dout) return 'in';
    if (dout <= HIT_PX)                 return 'out';
    return null;
  }

  function setMode(m) {
    cueMode = m;
    modeInBtn.classList.toggle('active',  m === 'in');
    modeOutBtn.classList.toggle('active', m === 'out');
  }
  modeInBtn.onclick  = () => setMode('in');
  modeOutBtn.onclick = () => setMode('out');

  canvas.addEventListener('mousemove', evt => {
    if (isDraggingIn || isDraggingOut) return;
    canvas.style.cursor = getHit(evt) ? 'ew-resize' : 'crosshair';
  });

  canvas.addEventListener('contextmenu', evt => {
    evt.preventDefault();
    const hit = getHit(evt);
    if (hit === 'in')  { cueIn  = null; updateTimes(); redraw(); }
    if (hit === 'out') { cueOut = null; updateTimes(); redraw(); }
  });

  // Pointer-based placement + drag (works reliably at canvas edges on mobile)
  let _ptrDownX = null;

  canvas.addEventListener('pointerdown', evt => {
    canvas.setPointerCapture(evt.pointerId); // always capture → pointerup fires even at edges
    evt.preventDefault();                    // prevent synthesized click & browser gestures
    _ptrDownX = evt.clientX;
    const hit = getHit(evt);
    if (hit) {
      isDraggingIn  = hit === 'in';
      isDraggingOut = hit === 'out';
      canvas.style.cursor = 'ew-resize';
    }
  });

  canvas.addEventListener('pointermove', evt => {
    if (!isDraggingIn && !isDraggingOut) return;
    const r   = canvas.getBoundingClientRect();
    let pct   = Math.max(0, Math.min(1, (evt.clientX - r.left) / r.width));
    if (isDraggingIn) {
      if (cueOut !== null) pct = Math.min(pct, cueOut - 0.001);
      cueIn = pct;
    } else {
      if (cueIn !== null) pct = Math.max(pct, cueIn + 0.001);
      cueOut = pct;
    }
    updateTimes(); redraw();
    evt.preventDefault();
  });

  canvas.addEventListener('pointerup', evt => {
    const wasDragging = isDraggingIn || isDraggingOut;
    isDraggingIn = false; isDraggingOut = false;
    canvas.style.cursor = 'crosshair';
    // Tap (not drag) → place the cue at the tapped position
    if (!wasDragging && _ptrDownX !== null && Math.abs(evt.clientX - _ptrDownX) < 8) {
      const r = canvas.getBoundingClientRect();
      const pct = Math.max(0, Math.min(1, (evt.clientX - r.left) / r.width));
      if (cueMode === 'in') {
        cueIn = pct;
        if (cueOut !== null && cueOut <= cueIn + 0.001) cueOut = null;
      } else {
        cueOut = pct;
        if (cueIn !== null && cueIn >= cueOut - 0.001) cueIn = null;
      }
      updateTimes(); redraw();
    }
    _ptrDownX = null;
  });

  canvas.addEventListener('pointercancel', () => {
    isDraggingIn = false; isDraggingOut = false;
    _ptrDownX = null;
  });

  const resizeObs = new ResizeObserver(() => redraw());

  function closeModal() {
    cancelAnimationFrame(animFrame);
    resizeObs.disconnect();
    overlay.remove();
  }

  overlay.querySelector('.cue-close-btn').onclick = closeModal;
  overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });

  overlay.querySelector('.cue-btn-clear').onclick = () => {
    cueIn = null; cueOut = null;
    updateTimes(); redraw();
  };

  overlay.querySelector('.cue-btn-apply').onclick = () => {
    cartEl.cueIn  = cueIn;
    cartEl.cueOut = cueOut;
    scheduleAutoSave();
    if (dur) {
      const inP  = cueIn  ?? 0;
      const outP = cueOut ?? 1;
      const displayDur = (cueIn !== null || cueOut !== null) ? (outP - inP) * dur : dur;
      cartEl.querySelector('.time').textContent = formatTime(Math.max(0, displayDur));
    }
    updateCueBadge(cartEl);
    closeModal();
  };

  // Load or generate waveform
  if (cartEl.waveformData) {
    loadingEl.style.display = 'none';
  } else if (cartEl.file) {
    generateWaveform(cartEl.file).then(({ waveform, audioBuffer }) => {
      if (cartEl.file) {
        cartEl.waveformData = waveform; // guard against cart cleared
        if (!cartEl.audioBuffer) cartEl.audioBuffer = audioBuffer;
      }
      if (overlay.isConnected) { loadingEl.style.display = 'none'; redraw(); }
    });
  } else {
    loadingEl.style.display = 'none';
  }

  updateTimes();

  // Animate playhead + start ResizeObserver
  function animate() { redraw(); animFrame = requestAnimationFrame(animate); }
  requestAnimationFrame(() => {
    fitCanvas();
    resizeObs.observe(canvas);
    animate();
  });
}

/**
 * Show/hide the CUE badge on a cart (indicates active cue points).
 */
function updateCueBadge(cartEl) {
  let badge = cartEl.querySelector('.cue-badge');
  const hasCue = cartEl.cueIn !== null || cartEl.cueOut !== null;
  if (hasCue) {
    if (!badge) {
      badge = document.createElement('div');
      badge.className = 'cue-badge';
      cartEl.appendChild(badge);
    }
    badge.textContent = 'CUE';
  } else if (badge) {
    badge.remove();
  }
}

/* =============================================================
   8. AUDIO OUTPUT DEVICE SELECTION
   ============================================================= */

/** DeviceId de la sortie audio master (persisté en localStorage) */
let selectedOutputDeviceId = localStorage.getItem('audioOutputDeviceId') || 'default';
/** Label mémorisé du device sélectionné */
let selectedOutputLabel = localStorage.getItem('audioOutputLabel') || '';

/**
 * Énumère les périphériques de sortie audio (sans demande de permission).
 * @returns {Promise<MediaDeviceInfo[]>}
 */
async function enumerateOutputs() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return [];
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter(d => d.kind === 'audiooutput');
}

/**
 * Applique un périphérique de sortie à tous les éléments audio des carts.
 * @param {string} deviceId
 * @param {string} [label]
 */
async function applyOutputDevice(deviceId, label) {
  if (!('setSinkId' in HTMLAudioElement.prototype)) return;
  selectedOutputDeviceId = deviceId;
  selectedOutputLabel = label || '';
  localStorage.setItem('audioOutputDeviceId', deviceId);
  localStorage.setItem('audioOutputLabel', selectedOutputLabel);
  const promises = [];
  document.querySelectorAll('.cart').forEach(cart => {
    if (cart.audio) promises.push(cart.audio.setSinkId(deviceId).catch(() => {}));
  });
  // Routage du contexte Web Audio (gapless loop, normalisation amplifiée) — Chrome 110+
  if (_sharedAudioCtx && typeof _sharedAudioCtx.setSinkId === 'function') {
    promises.push(_sharedAudioCtx.setSinkId(deviceId).catch(() => {}));
  } else if (!canRouteToSelectedOutput() &&
             Array.from(document.querySelectorAll('.cart')).some(c => c._mediaGain)) {
    showToast('⚠️ Des cartouches normalisées avec amplification resteront sur la sortie par défaut avec ce navigateur. Rechargez la page pour les basculer sur la nouvelle carte son (sans amplification).', 'warn', 12000);
  }
  await Promise.all(promises);
  // Met à jour le libellé du bouton
  const btn = document.getElementById('audioOutputBtn');
  if (btn) {
    const short = selectedOutputLabel
      ? selectedOutputLabel.replace(/\s*\(.*\)\s*$/, '').trim() // supprime la partie entre parenthèses
      : '';
    btn.title = selectedOutputLabel || 'Choisir la carte son de sortie du master';
    btn.innerHTML = short ? `🔊 ${short}` : '🔊 Carte son de sortie';
  }
}

/**
 * Remplit (ou recharge) le contenu du panel avec la liste des périphériques de SORTIE.
 * N'utilise jamais getUserMedia (entrée micro) — uniquement les API de sortie audio.
 * @param {HTMLElement} panel
 * @param {HTMLElement} anchorBtn
 */
async function populateAudioOutputPanel(panel, anchorBtn) {
  panel.innerHTML = '<div class="aop-msg">Détection des cartes son…</div>';

  const outputs = await enumerateOutputs();
  panel.innerHTML = '';

  // Classify outputs
  const defaultDev = outputs.find(d => d.deviceId === 'default');
  const commDev = outputs.find(d => d.deviceId === 'communications');
  const others = outputs.filter(d => d.deviceId !== 'default' && d.deviceId !== 'communications');
  const hasUnlabelled = others.some(d => !d.label);

  // Build ordered list — show ALL devices; use generic fallback name if label is empty
  const list = [
    { deviceId: 'default', label: defaultDev?.label || 'Sortie par défaut du système' },
  ];
  let unnamed = 0;
  others.forEach(d => {
    unnamed++;
    list.push({ deviceId: d.deviceId, label: d.label || `Sortie audio ${unnamed}` });
  });
  if (commDev) list.push({ deviceId: 'communications', label: commDev.label || 'Sortie de communication' });

  list.forEach(dev => {
    const active = dev.deviceId === selectedOutputDeviceId;
    const item = document.createElement('div');
    item.className = 'aop-item' + (active ? ' aop-active' : '');
    item.title = dev.label;
    item.innerHTML = `<span class="aop-check">${active ? '✓' : ''}</span><span class="aop-label">${dev.label}</span>`;
    item.addEventListener('click', async () => {
      await applyOutputDevice(dev.deviceId, dev.label);
      panel.remove();
    });
    panel.appendChild(item);
  });

  const sep = document.createElement('div');
  sep.className = 'aop-sep';
  panel.appendChild(sep);

  if (navigator.mediaDevices && typeof navigator.mediaDevices.selectAudioOutput === 'function') {
    // Firefox / navigateur avec selectAudioOutput natif
    const btnBrowse = document.createElement('div');
    btnBrowse.className = 'aop-item aop-unlock';
    btnBrowse.innerHTML = '<span class="aop-check">🔊</span><span class="aop-label">Parcourir les cartes son de sortie…</span>';
    btnBrowse.title = 'Ouvre le sélecteur natif du navigateur';
    btnBrowse.addEventListener('click', async e => {
      e.stopPropagation();
      try {
        const device = await navigator.mediaDevices.selectAudioOutput();
        await applyOutputDevice(device.deviceId, device.label);
        panel.remove();
        openAudioOutputPanel(anchorBtn);
      } catch (_) { /* annulé */ }
    });
    panel.appendChild(btnBrowse);
  } else if (hasUnlabelled && navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    // Chrome : technique getUserMedia pour révéler les noms (même méthode que Jitsi Meet)
    // Le stream est coupé immédiatement — le micro n'est pas utilisé pour la lecture
    const btnUnlock = document.createElement('div');
    btnUnlock.className = 'aop-item aop-unlock';
    btnUnlock.innerHTML = '<span class="aop-check">🔓</span><span class="aop-label">Autoriser pour voir les autres carte son</span>';
    btnUnlock.title = 'Requiert une autorisation momentanée — le micro ne sera pas utilisé';
    btnUnlock.addEventListener('click', async e => {
      e.stopPropagation();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        stream.getTracks().forEach(t => t.stop()); // libère le micro immédiatement
        panel.remove();
        openAudioOutputPanel(anchorBtn); // ré-ouvre avec les vrais noms
      } catch (_) {
        const errNote = document.createElement('div');
        errNote.className = 'aop-msg';
        errNote.textContent = '⚠ Permission refusée — impossible d\'afficher les vrais noms.';
        btnUnlock.replaceWith(errNote);
      }
    });
    panel.appendChild(btnUnlock);
  }
}

/**
 * Ouvre (ou ferme) le panel de sélection de carte son sous le bouton donné.
 * @param {HTMLElement} anchorBtn
 */
async function openAudioOutputPanel(anchorBtn) {
  const existing = document.getElementById('audioOutputPanel');
  if (existing) { existing.remove(); return; }

  const panel = document.createElement('div');
  panel.id = 'audioOutputPanel';
  panel.className = 'audio-output-panel';
  document.body.appendChild(panel);

  // Positionnement sous le bouton
  const rect = anchorBtn.getBoundingClientRect();
  panel.style.top = (rect.bottom + 6) + 'px';
  panel.style.right = (window.innerWidth - rect.right) + 'px';

  await populateAudioOutputPanel(panel, anchorBtn);

  // Fermeture au clic extérieur
  setTimeout(() => {
    document.addEventListener('click', function outsideClick(e) {
      if (!panel.isConnected) { document.removeEventListener('click', outsideClick); return; }
      if (!panel.contains(e.target) && e.target !== anchorBtn) {
        panel.remove();
        document.removeEventListener('click', outsideClick);
      }
    });
  }, 0);
}

/* =============================================================
   11. VUE DÉCOMPTE  (fenêtre externe : 2nd écran / co-animateur)
   Affiche le décompte du son en cours (ou du dernier démarré) et
   une forme d'onde (mauve du site) qui défile pour voir venir la fin.
   La fenêtre est pilotée depuis cette page (même origine) ; sa boucle
   d'animation tourne dans la fenêtre elle-même, donc reste fluide
   même si la fenêtre principale est en arrière-plan.
   ============================================================= */

const COUNTDOWN_BINS_PER_SEC = 100;   // résolution de la forme d'onde défilante
const COUNTDOWN_WARN_SEC     = 15;    // orange
const COUNTDOWN_ALERT_SEC    = 5;     // rouge clignotant (comme les cartouches)

let countdownWin = null;
/** Cache des formes d'onde, par AudioBuffer (invalidé avec le buffer). */
const _waveCache = new WeakMap();

function isCartPlaying(cart) {
  return !!(cart._glActive || (cart.audio && !cart.audio.paused));
}

/**
 * Cartouche à afficher : la dernière démarrée parmi celles en lecture,
 * sinon la dernière démarrée tout court (si elle a encore un fichier).
 */
function pickCountdownCart() {
  const carts = Array.from(document.querySelectorAll('.cart')).filter(c => c.file && c._startedAt);
  const byRecent = (a, b) => b._startedAt - a._startedAt;
  const playing = carts.filter(isCartPlaying).sort(byRecent);
  return playing[0] || carts.sort(byRecent)[0] || null;
}

/**
 * Analyse un AudioBuffer en tranches de 10 ms : crête (max des canaux).
 * Résultat gardé en cache par buffer.
 */
function computeWavePeaks(buf) {
  let res = _waveCache.get(buf);
  if (res) return res;
  const bin  = Math.max(1, Math.round(buf.sampleRate / COUNTDOWN_BINS_PER_SEC));
  const n    = Math.ceil(buf.length / bin);
  const peak = new Float32Array(n);
  let maxPeak = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const x = buf.getChannelData(c);
    for (let b = 0; b < n; b++) {
      const end = Math.min(buf.length, (b + 1) * bin);
      let p = peak[b];
      for (let k = b * bin; k < end; k++) {
        const a = x[k] < 0 ? -x[k] : x[k];
        if (a > p) p = a;
      }
      peak[b] = p;
      if (p > maxPeak) maxPeak = p;
    }
  }
  res = { peak, n, maxPeak: maxPeak || 1 };
  _waveCache.set(buf, res);
  return res;
}

/** Couleur de la forme d'onde : le mauve du site (--accent). */
function waveColor(alpha) {
  return `rgba(99,102,241,${alpha})`;
}

/** Temps restant formaté : M:SS, avec dixièmes sous 10 s. */
function formatCountdown(rem) {
  if (!isFinite(rem)) return '--:--';
  if (rem < 10) {
    const t = Math.ceil(rem * 10) / 10;
    return `0:0${t.toFixed(1)}`.replace(/^0:0(\d\d)/, '0:$1');
  }
  const s = Math.ceil(rem);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

const COUNTDOWN_CSS = `
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; background: #111114; color: #fafafa;
    font-family: 'Inter', system-ui, sans-serif; overflow: hidden; user-select: none; }
  body { display: flex; flex-direction: column; padding: 2vh 2.5vw; gap: 1.6vh; }
  .top { display: flex; align-items: center; gap: 12px; font-size: clamp(12px, 1.8vh, 18px); color: #a1a1aa; }
  .top .brand { font-weight: 600; }
  .top .spacer { flex: 1; }
  .top .clock { font-variant-numeric: tabular-nums; font-weight: 700; color: #d4d4d8; font-size: 1.3em; }
  .top button { background: #26262b; color: #d4d4d8; border: 1px solid #3f3f46; border-radius: 6px;
    padding: 4px 10px; font: inherit; cursor: pointer; }
  .top button:hover { background: #3a3a42; }
  .head { display: flex; align-items: center; gap: 1.2vw; min-height: 0; }
  .num { flex-shrink: 0; min-width: 2.2em; text-align: center; font-weight: 800;
    font-size: clamp(16px, 3.4vh, 40px); padding: .15em .4em; border-radius: 8px; background: #303037; }
  .title { flex: 1; font-weight: 700; font-size: clamp(18px, 5vh, 64px); white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis; }
  .state { flex-shrink: 0; font-weight: 700; font-size: clamp(11px, 2vh, 22px); padding: .3em .8em;
    border-radius: 999px; background: #303037; color: #a1a1aa; letter-spacing: .06em; }
  .state.playing { background: #16a34a; color: #fff; }
  .state.loop { background: #6366f1; color: #fff; }
  .main { display: flex; align-items: flex-end; justify-content: space-between; gap: 2vw; }
  .remain { font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: -0.04em; line-height: .9;
    font-size: clamp(56px, 24vh, 320px); color: #fafafa; transition: color .2s; }
  .remain.warn { color: #f59e0b; }
  .remain.alert { color: #ef4444; animation: cdblink 1s steps(1) infinite; }
  @keyframes cdblink { 50% { opacity: .35; } }
  .times { text-align: right; font-variant-numeric: tabular-nums; color: #a1a1aa;
    font-size: clamp(13px, 2.6vh, 30px); line-height: 1.5; }
  .times b { color: #e4e4e7; font-weight: 700; }
  .wave { position: relative; flex: 1; min-height: 80px; background: #18181c; border-radius: 10px; overflow: hidden; }
  .wave canvas, .overview canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
  .overview { position: relative; height: clamp(28px, 6vh, 70px); background: #18181c; border-radius: 8px; overflow: hidden; }
  .others { font-size: clamp(12px, 2vh, 22px); color: #a1a1aa; min-height: 1.4em; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis; }
  .others span { color: #e4e4e7; font-weight: 600; margin-right: 1.2em; font-variant-numeric: tabular-nums; }
  .empty-msg { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
    color: #71717a; font-size: clamp(14px, 3vh, 32px); }
`;

const COUNTDOWN_HTML = `
  <div class="top">
    <span class="brand">RadioTools · Cartwall — Vue décompte</span>
    <span class="spacer"></span>
    <button data-act="zoomin"  title="Zoom avant (touche +)">＋</button>
    <button data-act="zoomout" title="Zoom arrière (touche −)">－</button>
    <span class="zoom"></span>
    <button data-act="fs" title="Plein écran (double-clic / touche F)">⛶ Plein écran</button>
    <span class="clock"></span>
  </div>
  <div class="head">
    <div class="num">–</div>
    <div class="title">Aucun son démarré</div>
    <div class="state">ARRÊTÉ</div>
  </div>
  <div class="main">
    <div class="remain">--:--</div>
    <div class="times">Écoulé <b class="elapsed">--:--</b><br>Durée <b class="total">--:--</b></div>
  </div>
  <div class="wave"><canvas></canvas><div class="empty-msg"></div></div>
  <div class="overview"><canvas></canvas></div>
  <div class="others"></div>
`;

/** Ouvre (ou ramène au premier plan) la fenêtre de décompte. */
function openCountdownWindow() {
  if (countdownWin && !countdownWin.closed) { countdownWin.focus(); return; }
  const w = window.open('', 'cartwall-countdown', 'popup,width=1000,height=600');
  if (!w) {
    alert('La fenêtre de décompte a été bloquée par le navigateur. Autorisez les fenêtres pop-up pour ce site.');
    return;
  }
  countdownWin = w;
  const d = w.document;
  d.open();
  d.write('<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>Cartwall – Vue décompte</title></head><body></body></html>');
  d.close();
  const font = d.createElement('link');
  font.rel = 'stylesheet';
  font.href = 'https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap';
  d.head.appendChild(font);
  const icon = d.createElement('link');
  icon.rel = 'icon'; icon.href = new URL('favicon.png', location.href).href;
  d.head.appendChild(icon);
  const style = d.createElement('style');
  style.textContent = COUNTDOWN_CSS;
  d.head.appendChild(style);
  d.body.innerHTML = COUNTDOWN_HTML;
  runCountdownView(w);
}

/** Boucle de rendu de la vue décompte (tourne dans la fenêtre externe). */
function runCountdownView(w) {
  const d = w.document;
  const $ = sel => d.querySelector(sel);
  const el = {
    num: $('.num'), title: $('.title'), state: $('.state'), remain: $('.remain'),
    elapsed: $('.elapsed'), total: $('.total'), others: $('.others'),
    clock: $('.clock'), zoom: $('.zoom'), empty: $('.empty-msg'),
    wave: $('.wave canvas'), over: $('.overview canvas'),
  };
  const view = { windowSec: 15 };
  const ZOOMS = [5, 10, 15, 20, 30, 45, 60];

  const toggleFs = () => {
    if (d.fullscreenElement) d.exitFullscreen();
    else d.documentElement.requestFullscreen().catch(() => {});
  };
  const zoom = dir => {
    const i = ZOOMS.indexOf(view.windowSec);
    view.windowSec = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, i + dir))];
  };
  d.addEventListener('click', e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'fs') toggleFs();
    else if (act === 'zoomin') zoom(-1);
    else if (act === 'zoomout') zoom(1);
  });
  d.addEventListener('dblclick', toggleFs);
  d.addEventListener('keydown', e => {
    if (e.key === 'f' || e.key === 'F') toggleFs();
    else if (e.key === '+' || e.key === '=') zoom(-1);
    else if (e.key === '-' || e.key === '_') zoom(1);
  });

  // Lissage de la position : audio.currentTime n'avance que par paliers
  // dans certains navigateurs ; on interpole entre deux mises à jour.
  let lastCart = null, lastRaw = -1, lastRawWall = 0;
  function smoothTime(cart, raw, playing) {
    const now = w.performance.now();
    if (cart !== lastCart || raw !== lastRaw || !playing) {
      lastCart = cart; lastRaw = raw; lastRawWall = now;
      return raw;
    }
    return raw + Math.min(0.3, (now - lastRawWall) / 1000);
  }

  function fitCanvas(c) {
    const dpr = w.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(c.clientWidth * dpr));
    const H = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    return { W, H, dpr };
  }

  function drawWave(cart, sp, t, dur, ls, le, loop, rem) {
    const c = el.wave, { W, H, dpr } = fitCanvas(c), g = c.getContext('2d');
    g.clearRect(0, 0, W, H);
    const headX = Math.round(W * 0.25);
    const secPerPx = view.windowSec / W;
    const tStart = t - headX * secPerPx;
    const mid = H / 2, amp = H * 0.46 / sp.maxPeak;
    const ll = Math.max(0.001, le - ls);

    for (let x = 0; x < W; x++) {
      let tx  = tStart + x * secPerPx;
      let tx2 = tx + secPerPx;
      if (loop && tx > le) { const o = (tx - ls) % ll; tx = ls + o; tx2 = tx + secPerPx; }
      if (tx < 0 || tx >= dur) continue;
      const b0 = Math.floor(tx * COUNTDOWN_BINS_PER_SEC);
      const b1 = Math.max(b0 + 1, Math.min(sp.n, Math.ceil(tx2 * COUNTDOWN_BINS_PER_SEC)));
      if (b0 >= sp.n) continue;
      let p = 0;
      for (let b = b0; b < b1; b++) if (sp.peak[b] > p) p = sp.peak[b];
      const outOfRange = !loop && (tx > le || tx < ls);
      const played = (tStart + x * secPerPx) < t;
      const alpha = outOfRange ? 0.12 : played ? 0.35 : 1;
      const hgt = Math.max(1 * dpr, p * amp);
      g.fillStyle = waveColor(alpha);
      g.fillRect(x, mid - hgt, 1, hgt * 2);
    }

    // Ligne centrale discrète
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(0, Math.round(mid), W, 1);

    // Fin (cue-out / fin de fichier) : ligne rouge + zone assombrie
    if (!loop) {
      const endX = headX + (le - t) / secPerPx;
      if (endX < W) {
        g.fillStyle = 'rgba(0,0,0,0.55)';
        g.fillRect(Math.max(0, endX), 0, W - Math.max(0, endX), H);
        g.fillStyle = '#ef4444';
        g.fillRect(Math.round(endX) - dpr, 0, 2 * dpr, H);
        g.font = `700 ${Math.round(13 * dpr)}px Inter, sans-serif`;
        g.fillText('FIN', Math.round(endX) + 6 * dpr, 18 * dpr);
      }
      // Repères de secondes avant la fin (10 s, 5 s)
      [10, 5].forEach(s => {
        const x = headX + (le - s - t) / secPerPx;
        if (x > headX && x < W) {
          g.fillStyle = s === 5 ? 'rgba(239,68,68,0.55)' : 'rgba(245,158,11,0.45)';
          g.fillRect(Math.round(x), 0, dpr, H);
          g.font = `600 ${Math.round(11 * dpr)}px Inter, sans-serif`;
          g.fillText(`-${s}s`, Math.round(x) + 4 * dpr, H - 8 * dpr);
        }
      });
    }

    // Tête de lecture
    g.fillStyle = '#fafafa';
    g.fillRect(headX - dpr, 0, 2 * dpr, H);
    g.beginPath();
    g.moveTo(headX - 7 * dpr, 0); g.lineTo(headX + 7 * dpr, 0); g.lineTo(headX, 9 * dpr);
    g.fill();

    // Bordure d'alerte quand la fin approche
    if (!loop && rem <= COUNTDOWN_ALERT_SEC) {
      g.strokeStyle = 'rgba(239,68,68,0.9)';
      g.lineWidth = 4 * dpr;
      g.strokeRect(0, 0, W, H);
    }
  }

  function drawOverview(cart, sp, t, dur, ls, le) {
    const c = el.over, { W, H } = fitCanvas(c), g = c.getContext('2d');
    g.clearRect(0, 0, W, H);
    const mid = H / 2, amp = H * 0.45 / sp.maxPeak;
    const binsPerPx = sp.n / W;
    const posX = (t / dur) * W;
    for (let x = 0; x < W; x++) {
      const b0 = Math.floor(x * binsPerPx), b1 = Math.max(b0 + 1, Math.floor((x + 1) * binsPerPx));
      if (b0 >= sp.n) break;
      let p = 0;
      for (let b = b0; b < b1 && b < sp.n; b++) if (sp.peak[b] > p) p = sp.peak[b];
      const tx = (x / W) * dur;
      const outside = tx < ls || tx > le;
      g.fillStyle = waveColor(outside ? 0.12 : x < posX ? 0.3 : 0.85);
      const h = Math.max(1, p * amp);
      g.fillRect(x, mid - h, 1, h * 2);
    }
    g.fillStyle = '#fafafa';
    g.fillRect(Math.round(posX) - 1, 0, 2, H);
  }

  function clearCanvas(c) {
    const { W, H } = fitCanvas(c);
    c.getContext('2d').clearRect(0, 0, W, H);
  }

  function frame() {
    if (w.closed) { if (countdownWin === w) countdownWin = null; return; }
    try {
      el.clock.textContent = new Date().toLocaleTimeString('fr-FR');
      el.zoom.textContent = `${view.windowSec} s`;

      const cart = pickCountdownCart();
      const others = Array.from(document.querySelectorAll('.cart'))
        .filter(c => c !== cart && isCartPlaying(c));
      el.others.innerHTML = others.length
        ? 'Aussi en lecture : ' + others.map(c => {
            const label = c.querySelector('.label').textContent;
            const rem = c.querySelector('.time').textContent;
            return `<span>#${+c.dataset.idx + 1} ${label.replace(/[<&]/g, ch => ch === '<' ? '&lt;' : '&amp;')} ${rem}</span>`;
          }).join('')
        : '';

      if (!cart) {
        el.num.textContent = '–'; el.num.style.background = '';
        el.title.textContent = 'Aucun son démarré';
        el.state.textContent = 'ARRÊTÉ'; el.state.className = 'state';
        el.remain.textContent = '--:--'; el.remain.className = 'remain';
        el.elapsed.textContent = '--:--'; el.total.textContent = '--:--';
        el.empty.textContent = 'En attente du lancement d\u2019une cartouche…';
        clearCanvas(el.wave); clearCanvas(el.over);
      } else {
        const playing = isCartPlaying(cart);
        const loop = !!cart.audio.loop;
        const buf = cart.audioBuffer;
        const dur = buf ? buf.duration : getCartDuration(cart);
        const raw = cart._glActive ? glCurrentTime(cart) : cart.audio.currentTime;
        const t = smoothTime(cart, raw, playing && !cart._glActive);
        const ls = (cart.cueIn ?? 0) * (dur || 0);
        const le = (cart.cueOut ?? 1) * (dur || 0);
        const rem = Math.max(0, le - t);

        el.num.textContent = `#${+cart.dataset.idx + 1}`;
        el.num.style.background = cart.style.background || '';
        el.title.textContent = cart.querySelector('.label').textContent;
        const atStart = Math.abs(t - ls) < 0.05;
        el.state.textContent = playing ? (loop ? '∞ BOUCLE' : '▶ EN LECTURE') : (atStart ? '■ ARRÊTÉ' : '❚❚ PAUSE');
        el.state.className = 'state' + (playing ? (loop ? ' loop' : ' playing') : '');
        el.remain.textContent = dur ? '-' + formatCountdown(rem) : '--:--';
        el.remain.className = 'remain' + (playing && !loop
          ? (rem <= COUNTDOWN_ALERT_SEC ? ' alert' : rem <= COUNTDOWN_WARN_SEC ? ' warn' : '')
          : '');
        el.elapsed.textContent = dur ? formatTime(Math.max(0, t - ls)) : '--:--';
        el.total.textContent   = dur ? formatTime(le - ls) : '--:--';

        if (buf && dur) {
          const sp = computeWavePeaks(buf);
          el.empty.textContent = '';
          drawWave(cart, sp, t, dur, ls, le, loop && playing, rem);
          drawOverview(cart, sp, t, dur, ls, le);
        } else {
          el.empty.textContent = 'Analyse du fichier…';
          clearCanvas(el.wave); clearCanvas(el.over);
        }
      }
    } catch (err) {
      console.warn('[Décompte]', err);
    }
    w.requestAnimationFrame(frame);
  }
  w.requestAnimationFrame(frame);
}

// Ferme la vue décompte avec la page principale (elle en dépend entièrement).
window.addEventListener('pagehide', () => {
  if (countdownWin && !countdownWin.closed) countdownWin.close();
});

/* =============================================================
   9. BOOTSTRAP / MAIN
   ============================================================= */

document.addEventListener('DOMContentLoaded', () => {

  /* ── Version ──────────────────────────────────────────── */
  console.info(`RadioTools CartWall v${APP_VERSION}`);
  const versionEl = document.getElementById('appVersion');
  if (versionEl) versionEl.textContent = `Version ${APP_VERSION}`;
  // Si la page et le script ne sont pas de la même version (cache périmé),
  // on le signale : un rechargement forcé (Ctrl+F5) règle le problème.
  const htmlVersion = document.querySelector('meta[name="app-version"]')?.content;
  if (htmlVersion && htmlVersion !== APP_VERSION) {
    console.warn(`Version incohérente : page v${htmlVersion}, script v${APP_VERSION}`);
    if (versionEl) {
      versionEl.textContent = `⚠️ Page v${htmlVersion} / script v${APP_VERSION} – Ctrl+F5`;
      versionEl.classList.add('mismatch');
    }
  }

  /* ── Build cart grid ──────────────────────────────────── */
  const grid = document.getElementById('grid');

  for (let i = 0; i < NB_CARTS; i++) {
    const cart = document.createElement('div');
    cart.className = 'cart empty';
    cart.dataset.idx = i;
    cart.innerHTML = `
      <div class="label">Cartouche ${i + 1}</div>
      <div class="time"></div>
      <div class="progress"></div>
    `;

    // Per-cart user volume (0-1)
    cart.userVolume = 1;

    // Points de cue (fractions 0-1, null = non défini). Initialisés ici pour
    // ne jamais valoir `undefined`, ce qui faussait les calculs (NaN → --:--).
    cart.cueIn  = null;
    cart.cueOut = null;

    // Audio element
    cart.audio = new Audio();
    cart.audio.preload = 'auto';

    // Durée : 'loadedmetadata' peut arriver bien après assignFile(). Ces
    // écouteurs, posés une fois pour toutes, rafraîchissent l'affichage dès que
    // la durée devient connue.
    ['loadedmetadata', 'durationchange'].forEach(ev =>
      cart.audio.addEventListener(ev, () => {
        if (cart.audio.paused && !cart._glActive) refreshCartTime(cart);
        broadcastCartMeta(cart);
      })
    );

    // Precise CUT-OUT enforcement via timeupdate (fires even in background)
    cart.audio.addEventListener('timeupdate', () => {
      if (cart.audio.paused || cart.cueOut === null) return;
      const dur = cart.audio.duration;
      if (!dur) return;
      if (cart.audio.currentTime >= cart.cueOut * dur) {
        cart.audio.pause();
        cart.audio.currentTime = (cart.cueIn !== null) ? cart.cueIn * dur : 0;
        cart.classList.remove('playing', 'blinking');
        restoreCartLED(cart);
        resetProgress(cart);
        broadcastState(i, false, 0, cart.querySelector('.time').textContent, cart.style.background || '');
      }
    });

    cart.audio.addEventListener('ended', () => {
      cart.classList.remove('playing', 'blinking');
      restoreCartLED(cart);
      resetProgress(cart);
      broadcastState(i, false, 0, cart.querySelector('.time').textContent, cart.style.background || '');
    });

    /* Click */
    cart.addEventListener('click', () => {
      if (isClient) {
        // Clients send a signal to the host
        if (hostConn && hostConn.open) {
          hostConn.send({ type: 'cartClick', idx: i });
        }
        return;
      }
      if (cart.audio.src) {
        playPauseOrReset(cart);
      } else {
        pickFiles(files => assignFiles(cart, files));
      }
    });

    /* Drag & drop */
    cart.addEventListener('dragover', e => e.preventDefault());
    cart.addEventListener('drop', e => {
      e.preventDefault();
      if (isClient) return;
      assignFiles(cart, Array.from(e.dataTransfer.files || []));
    });

    /* Right-click context menu */
    cart.addEventListener('contextmenu', e => {
      if (isClient) return;
      e.preventDefault();
      showCtxMenu(e.clientX, e.clientY, cart);
    });

    /* Long press (mobile) */
    let longPressTimer;
    cart.addEventListener('touchstart', () => {
      longPressTimer = setTimeout(() => showCtxMenuMobile(cart), 600);
    }, { passive: true });
    ['touchend', 'touchmove', 'touchcancel'].forEach(ev =>
      cart.addEventListener(ev, () => clearTimeout(longPressTimer), { passive: true })
    );

    grid.appendChild(cart);
  }

  /* ── Wire header buttons ──────────────────────────────── */
  document.getElementById('stopAll').onclick = stopAll;
  document.getElementById('clearAll').onclick = clearAllFiles;
  document.getElementById('savePalette').onclick = saveConfig;
  document.getElementById('countdownBtn').onclick = () => {
    document.getElementById('moreDropdown')?.classList.remove('open');
    openCountdownWindow();
  };
  document.getElementById('loadPalette').onclick = () =>
    document.getElementById('paletteLoader').click();
  document.getElementById('paletteLoader').onchange = loadConfig;

  /* ── Hamburger menu ───────────────────────────────────── */
  const menuToggle = document.getElementById('menuToggle');
  const controls = document.getElementById('controls');
  menuToggle.onclick = () => controls.classList.toggle('open');
  document.addEventListener('click', e => {
    if (!controls.contains(e.target) && e.target !== menuToggle) {
      controls.classList.remove('open');
    }
  });

  /* ── More menu dropdown (desktop) ────────────────────── */
  const moreMenuBtn = document.getElementById('moreMenuBtn');
  const moreDropdown = document.getElementById('moreDropdown');
  if (moreMenuBtn && moreDropdown) {
    moreMenuBtn.onclick = e => {
      e.stopPropagation();
      moreDropdown.classList.toggle('open');
    };
    document.addEventListener('click', e => {
      if (!moreDropdown.contains(e.target) && e.target !== moreMenuBtn) {
        moreDropdown.classList.remove('open');
      }
    });
  }

  /* ── Audio output device selection ───────────────────── */
  const audioOutputBtn = document.getElementById('audioOutputBtn');
  if (audioOutputBtn) {
    // Restaure le libellé mémorisé
    if (selectedOutputLabel) {
      const short = selectedOutputLabel.replace(/\s*\(.*\)\s*$/, '').trim();
      audioOutputBtn.innerHTML = short ? `🔊 ${short}` : '🔊 Carte son de sortie';
      audioOutputBtn.title = selectedOutputLabel;
    }
    audioOutputBtn.addEventListener('click', e => {
      e.stopPropagation();
      openAudioOutputPanel(audioOutputBtn);
    });
  }

  /* ── 2nd-click mode: reset all paused-mid-play carts ─── */
  document.getElementById('secondModeCheckbox').addEventListener('change', function () {
    if (this.checked) {
      document.querySelectorAll('.cart').forEach(c => {
        const a = c.audio;
        if (a.src && a.paused && a.currentTime > 0) {
          a.currentTime = 0;
          c.classList.remove('playing', 'blinking');
          resetProgress(c);
        }
      });
    }
    // Slave: propagate setting to host
    if (isClient && hostConn && hostConn.open) {
      hostConn.send({ type: 'setting', key: 'secondModeCheckbox', value: this.checked });
    }
  });

  /* ── Mix mode: propagate to host if slave ─────────────── */
  document.getElementById('mixMode').addEventListener('change', function () {
    if (isClient && hostConn && hostConn.open) {
      hostConn.send({ type: 'setting', key: 'mixMode', value: this.checked });
    }
  });

  /* ── Collaboration modal ──────────────────────────────── */
  const overlay = document.getElementById('collabOverlay');
  const collabBtn = document.getElementById('collabBtn');
  const collabClose = document.getElementById('collabClose');
  const startHostBtn = document.getElementById('startHostBtn');
  const hostInfo = document.getElementById('hostInfo');
  const roomIdDisp = document.getElementById('roomIdDisplay');
  const roomLinkEl = document.getElementById('roomLink');
  const copyLinkBtn = document.getElementById('copyLinkBtn');

  collabBtn.onclick = () => overlay.classList.remove('hidden');
  collabClose.onclick = () => overlay.classList.add('hidden');
  overlay.addEventListener('click', e => {
    if (e.target === overlay) overlay.classList.add('hidden');
  });

  startHostBtn.onclick = () => {
    if (isHost) return; // already started
    const roomId = randomRoomId();
    startHost(roomId);

    const link = `${location.origin}${location.pathname}?room=${roomId}`;
    roomIdDisp.textContent = roomId;
    roomLinkEl.value = link;
    hostInfo.classList.remove('hidden');
    startHostBtn.disabled = true;
    startHostBtn.textContent = '✅ Session active';
  };

  copyLinkBtn.onclick = () => {
    navigator.clipboard.writeText(roomLinkEl.value).then(() => {
      copyLinkBtn.textContent = '✔ Copié !';
      setTimeout(() => (copyLinkBtn.textContent = '📋 Copier'), 2000);
    });
  };

  /* ── Initial layout & collab auto-join ───────────────── */
  resizeCarts();
  autoLoad(); // Restore last palette from IndexedDB
  initCollaboration();
});
