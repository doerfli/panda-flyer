const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

// Matter.js aliases
const { Engine, Bodies, Body, World, Events } = Matter;

// UI Elements
const uiStartScreen    = document.getElementById('start-screen');
const uiGameOverScreen = document.getElementById('game-over-screen');
const uiHud            = document.getElementById('hud');
const uiAltitude       = document.getElementById('altitude');
const uiTime           = document.getElementById('flight-time');
const uiScore          = document.getElementById('score');
const btnStart         = document.getElementById('btn-start');
const btnRestart       = document.getElementById('btn-restart');
const endTitle         = document.getElementById('end-title');
const touchControls    = document.getElementById('touch-controls');

let gameWidth  = window.innerWidth;
let gameHeight = window.innerHeight;
canvas.width   = gameWidth;
canvas.height  = gameHeight;

window.addEventListener('resize', () => {
    gameWidth  = window.innerWidth;
    gameHeight = window.innerHeight;
    canvas.width  = gameWidth;
    canvas.height = gameHeight;
    updateDrawScale();
    initAtmosphere();
    if (pandaBody) {
        const groundStrip = Math.min(140, Math.floor(gameHeight * 0.18));
        const maxCameraY = Math.max(0, GROUND_Y - (gameHeight - groundStrip));
        cameraY = Math.max(0, Math.min(pandaBody.position.y - 250, maxCameraY));
    }
    if (currentState === STATE.MENU || currentState === STATE.GAMEOVER) draw();
});

const STATE = { MENU: 0, PLAYING: 1, GAMEOVER: 2, STARTING: 3 };
let currentState = STATE.MENU;
let lastTime = 0;

// ===== WORLD CONSTANTS =====
const WORLD_SCALE       = 10;    // pixels per meter of altitude
const INITIAL_ALTITUDE  = 1000;  // meters
const PANDA_START_Y     = 150;   // world-Y where the plane flies
// Total fall distance = 1000m * 10px/m = 10 000px
const GROUND_Y = PANDA_START_Y + INITIAL_ALTITUDE * WORLD_SCALE; // 10 150
const MAX_VX   = 7;   // px per physics-frame horizontal cap
const MAX_VY   = 4;   // px per physics-frame vertical cap (parachute terminal velocity)

// ===== GAME STATE =====
let altitude          = INITIAL_ALTITUDE;
let score             = 0;
let gameTime          = 0;
let parachuteDeployed = false;
let freefallTimer     = 0;
let droneStunTimer    = 0;
let cameraY           = 0;
let targetX           = 0;
let keys = { ArrowLeft: false, ArrowRight: false, ArrowUp: false, ArrowDown: false, a: false, d: false, w: false, s: false };

let DRAW_SCALE = 1.0;
function updateDrawScale() { DRAW_SCALE = window.innerWidth < 600 ? 0.5 : 1.0; }
updateDrawScale();

window.addEventListener('keydown', e => { if (e.key in keys) keys[e.key] = true; });
window.addEventListener('keyup',   e => { if (e.key in keys) keys[e.key] = false; });

// Plane / Sleigh (not physics-driven)
const plane = { x: -200, y: PANDA_START_Y, vx: 400, width: 160, height: 60 };
const PANDA_SLEIGH_OFFSET_X = -50;
const PANDA_SLEIGH_OFFSET_Y = -46;

// ===== MATTER.JS =====
let engine;
let mWorld;
let pandaBody;
let birdBodies  = [];
let rubyBodies  = [];
let droneBodies = [];

// ===== COLLECTIONS =====
let clouds      = [];
let coins       = [];
let diamonds    = [];
let birds       = [];
let rubies      = [];
let drones      = [];
let snowflakes  = [];
let stars       = [];
let groundTrees = [];

function initAtmosphere() {
    snowflakes = [];
    for (let i = 0; i < 85; i++) {
        snowflakes.push({
            x: Math.random() * gameWidth,
            y: Math.random() * gameHeight,
            r: 1.5 + Math.random() * 3.5,
            speedY: 25 + Math.random() * 55,
            swayAmp: 12 + Math.random() * 25,
            swayFreq: 0.6 + Math.random() * 1.4,
            phase: Math.random() * Math.PI * 2,
            opacity: 0.45 + Math.random() * 0.5
        });
    }
    stars = [];
    for (let i = 0; i < 75; i++) {
        stars.push({
            x: Math.random() * gameWidth,
            y: Math.random() * gameHeight * 0.75,
            r: 0.8 + Math.random() * 1.8,
            twinkleSpeed: 1.5 + Math.random() * 3.0,
            phase: Math.random() * Math.PI * 2
        });
    }
}

function initGroundTrees() {
    groundTrees = [];
    const count = Math.max(8, Math.floor(gameWidth / 110));
    for (let i = 0; i < count; i++) {
        const tx = (i + 0.3 + Math.random() * 0.4) * (gameWidth / count);
        if (Math.abs(tx - targetX) < 115) continue; // Keep landing target clear
        groundTrees.push({
            x: tx,
            scale: 0.75 + Math.random() * 0.6,
            ornamentSeed: Math.floor(Math.random() * 100)
        });
    }
}

function updateSnow(dt) {
    const t = performance.now() / 1000;
    for (const s of snowflakes) {
        s.y += s.speedY * dt;
        s.x += Math.sin(t * s.swayFreq + s.phase) * s.swayAmp * dt;
        if (s.y > gameHeight + 10) {
            s.y = -10;
            s.x = Math.random() * gameWidth;
        }
        if (s.x < -10) s.x = gameWidth + 10;
        if (s.x > gameWidth + 10) s.x = -10;
    }
}

// ===== WEB AUDIO (Festive Christmas Melodies) =====
let audioCtx;
let sleighBellBuffer = null;
let bgmPlaybackRate  = 1.0;
let currentNoteIndex = 0;
let activeMelody     = null;
const BEAT_DURATION  = 0.28; // seconds per beat at 1.0x speed

const N = {
    G3: 196.0, A3: 220.0, B3: 246.9,
    C4: 261.6, D4: 293.7, E4: 329.6, F4: 349.2, G4: 392.0, A4: 440.0, B4: 493.9,
    C5: 523.3, D5: 587.3, E5: 659.3, F5: 698.5, G5: 784.0, A5: 880.0, B5: 987.8, C6: 1046.5,
    F3: 174.6, C3: 130.8, D3: 146.8, E3: 164.8
};

// Format: [melodyFreq, beats, bassFreq, jingleFlag]
// 1) Complete Jingle Bells Chorus (16 bars)
const melodyCalm = [
    [N.E5, 1, N.C4, 1], [N.E5, 1, 0, 0], [N.E5, 2, N.G3, 1],
    [N.E5, 1, N.C4, 1], [N.E5, 1, 0, 0], [N.E5, 2, N.G3, 1],
    [N.E5, 1, N.C4, 1], [N.G5, 1, 0, 0], [N.C5, 1.5, N.G3, 1], [N.D5, 0.5, 0, 0],
    [N.E5, 4, N.C4, 1],

    [N.F5, 1, N.F3, 1], [N.F5, 1, 0, 0], [N.F5, 1.5, N.C4, 1], [N.F5, 0.5, 0, 0],
    [N.F5, 1, N.C4, 1], [N.E5, 1, 0, 0], [N.E5, 1, N.G3, 1], [N.E5, 0.5, 0, 0], [N.E5, 0.5, 0, 0],
    [N.E5, 1, N.D4, 1], [N.D5, 1, 0, 0], [N.D5, 1, N.A3, 1], [N.E5, 1, 0, 0],
    [N.D5, 2, N.G3, 1], [N.G5, 2, N.G3, 1],

    [N.E5, 1, N.C4, 1], [N.E5, 1, 0, 0], [N.E5, 2, N.G3, 1],
    [N.E5, 1, N.C4, 1], [N.E5, 1, 0, 0], [N.E5, 2, N.G3, 1],
    [N.E5, 1, N.C4, 1], [N.G5, 1, 0, 0], [N.C5, 1.5, N.G3, 1], [N.D5, 0.5, 0, 0],
    [N.E5, 4, N.C4, 1],

    [N.F5, 1, N.F3, 1], [N.F5, 1, 0, 0], [N.F5, 1.5, N.C4, 1], [N.F5, 0.5, 0, 0],
    [N.F5, 1, N.C4, 1], [N.E5, 1, 0, 0], [N.E5, 1, N.G3, 1], [N.E5, 0.5, 0, 0], [N.E5, 0.5, 0, 0],
    [N.G5, 1, N.G3, 1], [N.G5, 1, 0, 0], [N.F5, 1, N.G3, 1], [N.D5, 1, 0, 0],
    [N.C5, 4, N.C4, 1],
];

// 2) Complete Deck the Halls (16 bars)
const melodyLively = [
    [N.G5, 1.5, N.C4, 1], [N.F5, 0.5, 0, 0], [N.E5, 1, N.G3, 1], [N.D5, 1, 0, 0],
    [N.C5, 1, N.C4, 1], [N.D5, 1, 0, 0], [N.E5, 1, N.G3, 1], [N.C5, 1, 0, 0],
    [N.D5, 0.5, N.G3, 1], [N.E5, 0.5, 0, 0], [N.F5, 0.5, 0, 0], [N.D5, 0.5, 0, 0], [N.E5, 1.5, N.C4, 1], [N.D5, 0.5, 0, 0],
    [N.C5, 1, N.G3, 1], [N.B4, 1, 0, 0], [N.C5, 2, N.C4, 1],

    [N.G5, 1.5, N.C4, 1], [N.F5, 0.5, 0, 0], [N.E5, 1, N.G3, 1], [N.D5, 1, 0, 0],
    [N.C5, 1, N.C4, 1], [N.D5, 1, 0, 0], [N.E5, 1, N.G3, 1], [N.C5, 1, 0, 0],
    [N.D5, 0.5, N.G3, 1], [N.E5, 0.5, 0, 0], [N.F5, 0.5, 0, 0], [N.D5, 0.5, 0, 0], [N.E5, 1.5, N.C4, 1], [N.D5, 0.5, 0, 0],
    [N.C5, 1, N.G3, 1], [N.B4, 1, 0, 0], [N.C5, 2, N.C4, 1],

    [N.D5, 1.5, N.G3, 1], [N.E5, 0.5, 0, 0], [N.F5, 1, N.D4, 1], [N.D5, 1, 0, 0],
    [N.E5, 1.5, N.C4, 1], [N.F5, 0.5, 0, 0], [N.G5, 1, N.G3, 1], [N.D5, 1, 0, 0],
    [N.E5, 0.5, N.C4, 1], [N.F5, 0.5, 0, 0], [N.G5, 1, N.E4, 1], [N.A5, 0.5, N.F3, 1], [N.B5, 0.5, 0, 0], [N.C6, 1, N.C4, 1],
    [N.B5, 1, N.G3, 1], [N.A5, 1, 0, 0], [N.G5, 2, N.G3, 1],

    [N.G5, 1.5, N.C4, 1], [N.F5, 0.5, 0, 0], [N.E5, 1, N.G3, 1], [N.D5, 1, 0, 0],
    [N.C5, 1, N.C4, 1], [N.D5, 1, 0, 0], [N.E5, 1, N.G3, 1], [N.C5, 1, 0, 0],
    [N.A5, 0.5, N.F3, 1], [N.A5, 0.5, 0, 0], [N.A5, 0.5, 0, 0], [N.A5, 0.5, 0, 0], [N.G5, 1.5, N.C4, 1], [N.F5, 0.5, 0, 0],
    [N.E5, 1, N.G3, 1], [N.D5, 1, 0, 0], [N.C5, 2, N.C4, 1],
];

// 3) Complete We Wish You a Merry Christmas (Chorus + Bridge)
const melodyJoyful = [
    [N.G4, 1, 0, 0],
    [N.C5, 1, N.C4, 1], [N.C5, 0.5, 0, 0], [N.D5, 0.5, 0, 0], [N.C5, 0.5, N.G3, 1], [N.B4, 0.5, 0, 0],
    [N.A4, 1, N.F3, 1], [N.A4, 1, 0, 0], [N.A4, 1, N.C4, 1],
    [N.D5, 1, N.D3, 1], [N.D5, 0.5, 0, 0], [N.E5, 0.5, 0, 0], [N.D5, 0.5, N.A3, 1], [N.C5, 0.5, 0, 0],
    [N.B4, 1, N.G3, 1], [N.G4, 1, 0, 0], [N.G4, 1, N.G3, 1],
    [N.E5, 1, N.E3, 1], [N.E5, 0.5, 0, 0], [N.F5, 0.5, 0, 0], [N.E5, 0.5, N.C4, 1], [N.D5, 0.5, 0, 0],
    [N.C5, 1, N.A3, 1], [N.A4, 1, 0, 0], [N.G4, 0.5, N.G3, 1], [N.G4, 0.5, 0, 0],
    [N.A4, 1, N.F3, 1], [N.D5, 1, N.G3, 1], [N.B4, 1, N.G3, 1],
    [N.C5, 2, N.C4, 1], [N.G4, 1, 0, 0],

    [N.C5, 1, N.C4, 1], [N.C5, 1, 0, 0], [N.C5, 1, N.G3, 1],
    [N.B4, 2, N.G3, 1], [N.B4, 1, 0, 0],
    [N.C5, 1, N.A3, 1], [N.B4, 1, 0, 0], [N.A4, 1, N.F3, 1],
    [N.G4, 2, N.G3, 1], [N.D5, 1, 0, 0],
    [N.E5, 1, N.C4, 1], [N.D5, 0.5, 0, 0], [N.D5, 0.5, 0, 0], [N.C5, 0.5, N.G3, 1], [N.C5, 0.5, 0, 0],
    [N.G5, 1, N.C4, 1], [N.G4, 1, 0, 0], [N.G4, 0.5, N.G3, 1], [N.G4, 0.5, 0, 0],
    [N.A4, 1, N.F3, 1], [N.D5, 1, N.G3, 1], [N.B4, 1, N.G3, 1],
    [N.C5, 3, N.C4, 1],
];

function getCurrentMelody() {
    if (score >= 150) return melodyJoyful;
    if (score >= 50)  return melodyLively;
    return melodyCalm;
}

function initAudio() {
    if (!audioCtx) {
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        // Create short white-noise buffer for sleigh bells
        const sampleRate = audioCtx.sampleRate;
        const length = Math.floor(sampleRate * 0.12);
        sleighBellBuffer = audioCtx.createBuffer(1, length, sampleRate);
        const data = sleighBellBuffer.getChannelData(0);
        for (let i = 0; i < length; i++) {
            data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.35));
        }
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
}

let nextNoteTime  = 0.0;
let schedulerTimer = null;

function playSleighBell(time) {
    if (!sleighBellBuffer) return;
    const src = audioCtx.createBufferSource();
    src.buffer = sleighBellBuffer;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(7500, time);
    filter.Q.setValueAtTime(3.0, time);
    const gain = audioCtx.createGain();
    gain.gain.setValueAtTime(0.08, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.11);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(audioCtx.destination);
    src.start(time);
}

function scheduleNote(entry, time, duration) {
    const [freq, , bassFreq, jingle] = entry;

    // Lead celesta / glockenspiel note
    if (freq && freq > 0) {
        const osc  = audioCtx.createOscillator();
        const bell = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        const bellGain = audioCtx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, time);
        gain.gain.setValueAtTime(0.001, time);
        gain.gain.linearRampToValueAtTime(0.22, time + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, time + duration * 0.95);

        // Sparkling festive overtone
        bell.type = 'sine';
        bell.frequency.setValueAtTime(freq * 2, time);
        bellGain.gain.setValueAtTime(0.001, time);
        bellGain.gain.linearRampToValueAtTime(0.065, time + 0.01);
        bellGain.gain.exponentialRampToValueAtTime(0.001, time + Math.min(duration * 0.7, 0.35));

        osc.connect(gain);
        bell.connect(bellGain);
        gain.connect(audioCtx.destination);
        bellGain.connect(audioCtx.destination);

        osc.start(time);
        bell.start(time);
        osc.stop(time + duration);
        bell.stop(time + duration);
    }

    // Warm festive bass accompaniment
    if (bassFreq && bassFreq > 0) {
        const bOsc  = audioCtx.createOscillator();
        const bGain = audioCtx.createGain();
        const bDur  = Math.max(duration, BEAT_DURATION * 1.6);
        bOsc.type = 'sine';
        bOsc.frequency.setValueAtTime(bassFreq, time);
        bGain.gain.setValueAtTime(0.001, time);
        bGain.gain.linearRampToValueAtTime(0.14, time + 0.02);
        bGain.gain.exponentialRampToValueAtTime(0.001, time + bDur * 0.95);
        bOsc.connect(bGain);
        bGain.connect(audioCtx.destination);
        bOsc.start(time);
        bOsc.stop(time + bDur);
    }

    // Gentle sleigh bell shimmer
    if (jingle) {
        playSleighBell(time);
    }
}

function runScheduler() {
    if (!audioCtx || currentState === STATE.GAMEOVER || currentState === STATE.MENU) {
        schedulerTimer = null; return;
    }
    const SCHEDULE_AHEAD = 0.25;
    const melody = getCurrentMelody();
    if (melody !== activeMelody) {
        activeMelody = melody;
        currentNoteIndex = 0;
    }
    while (nextNoteTime < audioCtx.currentTime + SCHEDULE_AHEAD) {
        const entry = melody[currentNoteIndex % melody.length];
        const noteDuration = (entry[1] * BEAT_DURATION) / bgmPlaybackRate;
        scheduleNote(entry, nextNoteTime, noteDuration);
        currentNoteIndex++;
        nextNoteTime += noteDuration;
    }
    schedulerTimer = setTimeout(runScheduler, 50);
}

function startMusic() {
    if (schedulerTimer) clearTimeout(schedulerTimer);
    activeMelody     = getCurrentMelody();
    currentNoteIndex = 0;
    nextNoteTime     = audioCtx.currentTime + 0.05;
    bgmPlaybackRate  = 1.0;
    runScheduler();
}

function stopMusic() {
    if (schedulerTimer) { clearTimeout(schedulerTimer); schedulerTimer = null; }
}

// ===== SOUND EFFECTS =====
function playCoinSound() {
    if (!audioCtx || audioCtx.state === 'suspended') return;
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(600, t);
    osc.frequency.setValueAtTime(800, t + 0.1);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1.0, t + 0.05);
    gain.gain.linearRampToValueAtTime(0, t + 0.2);
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(t); osc.stop(t + 0.2);
}

function playDiamondSound() {
    if (!audioCtx || audioCtx.state === 'suspended') return;
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(880, t);
    osc.frequency.setValueAtTime(1108.73, t + 0.05);
    osc.frequency.setValueAtTime(1318.51, t + 0.1);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1.0, t + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.3);
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(t); osc.stop(t + 0.3);
}

function playJumpSound() {
    if (!audioCtx || audioCtx.state === 'suspended') return;
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(800, t);
    osc.frequency.exponentialRampToValueAtTime(200, t + 1.2);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1.5, t + 0.1);
    gain.gain.linearRampToValueAtTime(0, t + 1.2);
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(t); osc.stop(t + 1.2);
}

function playLandSound() {
    if (!audioCtx || audioCtx.state === 'suspended') return;
    const t = audioCtx.currentTime;
    const osc1 = audioCtx.createOscillator(), osc2 = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc1.type = 'sine';   osc1.frequency.setValueAtTime(150, t); osc1.frequency.exponentialRampToValueAtTime(10, t + 0.2);
    osc2.type = 'square'; osc2.frequency.setValueAtTime(100, t); osc2.frequency.exponentialRampToValueAtTime(10, t + 0.2);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(2.0, t + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    osc1.connect(gain); osc2.connect(gain); gain.connect(audioCtx.destination);
    osc1.start(t); osc2.start(t); osc1.stop(t + 0.2); osc2.stop(t + 0.2);
}

function playHitSound() {
    if (!audioCtx || audioCtx.state === 'suspended') return;
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator(), gain = audioCtx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(400, t);
    osc.frequency.exponentialRampToValueAtTime(100, t + 0.15);
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(1.5, t + 0.02);
    gain.gain.linearRampToValueAtTime(0, t + 0.15);
    osc.connect(gain); gain.connect(audioCtx.destination);
    osc.start(t); osc.stop(t + 0.15);
}

// ===== PHYSICS SETUP =====
function initPhysics() {
    if (engine) {
        Events.off(engine, 'collisionStart');
        World.clear(mWorld);
        Engine.clear(engine);
    }

    engine = Engine.create({ gravity: { x: 0, y: 1, scale: 0.0008 } });
    mWorld = engine.world;

    // Static ground
    const gnd = Bodies.rectangle(gameWidth / 2, GROUND_Y + 30, gameWidth * 3, 60, {
        isStatic: true, label: 'ground', friction: 0.5, restitution: 0.1
    });
    World.add(mWorld, gnd);

    // Panda starts static (sitting on the rear end of Santa's sleigh)
    pandaBody = Bodies.circle(
        plane.x + PANDA_SLEIGH_OFFSET_X * DRAW_SCALE,
        plane.y + PANDA_SLEIGH_OFFSET_Y * DRAW_SCALE,
        25,
        { label: 'panda', frictionAir: 0.01, restitution: 0.15, friction: 0.1, mass: 5 }
    );
    Body.setStatic(pandaBody, true);
    World.add(mWorld, pandaBody);

    birdBodies = [];

    Events.on(engine, 'collisionStart', onCollision);
}

function onCollision(event) {
    for (const pair of event.pairs) {
        const { bodyA, bodyB } = pair;
        if (bodyA.label !== 'panda' && bodyB.label !== 'panda') continue;

        const other = bodyA.label === 'panda' ? bodyB : bodyA;

        if (other.label === 'ground') {
            if (currentState === STATE.PLAYING && altitude < 20) endGame();
            continue;
        }

        if (other.label.startsWith('coin_')) {
            const idx = parseInt(other.label.split('_')[1]);
            if (coins[idx] && !coins[idx].collected) {
                coins[idx].collected = true;
                score += 10;
                uiScore.innerText = score;
                playCoinSound();
                World.remove(mWorld, other);
            }
        } else if (other.label.startsWith('diamond_')) {
            const idx = parseInt(other.label.split('_')[1]);
            if (diamonds[idx] && !diamonds[idx].collected) {
                diamonds[idx].collected = true;
                score += 50;
                uiScore.innerText = score;
                playDiamondSound();
                World.remove(mWorld, other);
            }
        } else if (other.label.startsWith('bird_')) {
            const idx = parseInt(other.label.split('_')[1]);
            if (birds[idx] && !birds[idx].hit) {
                birds[idx].hit = true;
                score -= 50;
                uiScore.innerText = score;
                playHitSound();
                
                // 5 Sekunden Zeitstrafe und extremer Fall/Seitwärts-Geschwindigkeitsverlust (Stall)
                gameTime += 5.0;
                Body.setVelocity(pandaBody, { 
                    x: pandaBody.velocity.x * 0.1, 
                    y: Math.max(0, pandaBody.velocity.y * 0.1)
                });
            }
        } else if (other.label.startsWith('ruby_')) {
            const idx = parseInt(other.label.split('_')[1]);
            if (rubies[idx] && !rubies[idx].collected) {
                rubies[idx].collected = true;
                score += 500;
                uiScore.innerText = score;
                playDiamondSound();
                World.remove(mWorld, other);
            }
        } else if (other.label.startsWith('drone_')) {
            const idx = parseInt(other.label.split('_')[1]);
            if (drones[idx] && !drones[idx].hit) {
                drones[idx].hit = true;
                score -= 200;
                uiScore.innerText = score;
                playHitSound();
                
                // 10 Sekunden Zeitstrafe und 1s freier Fall (Schock)
                gameTime += 10.0;
                droneStunTimer = 1.0;
                Body.setVelocity(pandaBody, { 
                    x: pandaBody.velocity.x * 0.1, 
                    y: 25.0 // Instant downward slam
                });
            }
        }
    }
}

// ===== SPAWN HELPERS =====
function spawnCloud() {
    const size = 40 + Math.random() * 120; // 40–160px
    const isForeground = size > 100;       // large clouds = foreground
    const parallaxFactor = isForeground
        ? 1.0 + Math.random() * 0.15      // faster scroll = in front of panda
        : 0.8 + Math.random() * 0.2;      // slower scroll = background
    return {
        x:      Math.random() * gameWidth,
        worldY: PANDA_START_Y + Math.random() * INITIAL_ALTITUDE * WORLD_SCALE,
        size,
        opacity: isForeground ? 0.12 + Math.random() * 0.18 : 0.25 + Math.random() * 0.35,
        parallaxFactor,
        isForeground
    };
}

function spawnCoin(index) {
    const x = Math.random() * (gameWidth - 40) + 20;
    const y = PANDA_START_Y + 500 + Math.random() * (INITIAL_ALTITUDE * WORLD_SCALE - 700);
    const body = Bodies.circle(x, y, 20, { isSensor: true, isStatic: true, label: `coin_${index}` });
    World.add(mWorld, body);
    return { x, worldY: y, radius: 15, collected: false };
}

function spawnDiamond(index) {
    const x = Math.random() * (gameWidth - 40) + 20;
    const y = PANDA_START_Y + 600 + Math.random() * (INITIAL_ALTITUDE * WORLD_SCALE - 800);
    const body = Bodies.circle(x, y, 20, { isSensor: true, isStatic: true, label: `diamond_${index}` });
    World.add(mWorld, body);
    return { x, worldY: y, size: 18, collected: false };
}

function spawnBird(index) {
    const x = Math.random() * (gameWidth - 200) + 100;
    const y = PANDA_START_Y + 700 + Math.random() * (INITIAL_ALTITUDE * WORLD_SCALE - 900);
    const body = Bodies.circle(x, y, 30, { isSensor: true, isStatic: true, label: `bird_${index}` });
    World.add(mWorld, body);
    birdBodies[index] = body;
    return {
        baseX: x, x, worldY: y,
        range: 150 + Math.random() * 250,
        speed: 1.0 + Math.random() * 1.5,
        timeOffset: Math.random() * Math.PI * 2,
        hit: false, size: 35
    };
}

function spawnRuby(index) {
    const x = Math.random() * (gameWidth - 200) + 100;
    const y = PANDA_START_Y + 1500 + Math.random() * (INITIAL_ALTITUDE * WORLD_SCALE - 3000);
    const body = Bodies.circle(x, y, 25, { isSensor: true, isStatic: true, label: `ruby_${index}` });
    World.add(mWorld, body);
    rubyBodies[index] = body;
    return { x, worldY: y, size: 22, collected: false };
}

function spawnDrone(index, rubyIndex, angleOffset) {
    const ruby = rubies[rubyIndex];
    if (!ruby) return null;
    
    const orbitRadius = 100;  // Reduced to 100px as requested
    const droneRadius = 22;
    
    const x = ruby.x + Math.cos(angleOffset) * orbitRadius;
    const y = ruby.worldY + Math.sin(angleOffset) * orbitRadius;
    const body = Bodies.circle(x, y, droneRadius, { isSensor: true, isStatic: true, label: `drone_${index}` });
    World.add(mWorld, body);
    droneBodies[index] = body;
    return { rubyIndex, angleOffset, radius: orbitRadius, hit: false, size: droneRadius };
}

// ===== INIT / END =====
function initGame() {
    altitude          = INITIAL_ALTITUDE;
    score             = 0;
    gameTime          = 0;
    parachuteDeployed = false;
    freefallTimer     = 0;
    droneStunTimer    = 0;
    cameraY           = 0;
    uiScore.innerText = score;

    plane.x   = -320;
    plane.y   = PANDA_START_Y;
    plane.vx  = 400;
    targetX   = gameWidth * 0.2 + Math.random() * gameWidth * 0.6;
    initGroundTrees();

    initPhysics();

    clouds = [];
    for (let i = 0; i < 25; i++) clouds.push(spawnCloud());

    coins = [];
    for (let i = 0; i < 50; i++) coins.push(spawnCoin(i));

    diamonds = [];
    for (let i = 0; i < 10; i++) diamonds.push(spawnDiamond(i));

    birds = []; birdBodies = [];
    for (let i = 0; i < 10; i++) birds.push(spawnBird(i));

    rubies = []; rubyBodies = [];
    rubies.push(spawnRuby(0));
    
    drones = []; droneBodies = [];
    for (let i = 0; i < 3; i++) drones.push(spawnDrone(i, 0, (Math.PI * 2 / 3) * i));

    stopMusic();
    bgmPlaybackRate = 1.0;
    audioCtx.resume().then(() => startMusic());

    currentState = STATE.STARTING;
    uiStartScreen.classList.add('hidden');
    uiGameOverScreen.classList.add('hidden');
    uiHud.classList.add('hidden');
    touchControls.classList.remove('hidden');

    lastTime = performance.now();
}

let finalScore = 0;

function endGame() {
    if (currentState === STATE.GAMEOVER) return;
    currentState = STATE.GAMEOVER;
    uiHud.classList.add('hidden');
    uiGameOverScreen.classList.remove('hidden');
    touchControls.classList.add('hidden');

    const dist = Math.abs(pandaBody.position.x - targetX);
    const speed = Math.sqrt(pandaBody.velocity.x ** 2 + pandaBody.velocity.y ** 2);
    let landingScore = 0;

    let timeScore = 0;
    if (gameTime < 30) {
        timeScore = 300;
    } else if (gameTime < 40) {
        timeScore = 200;
    } else if (gameTime < 50) {
        timeScore = 100;
    } else if (gameTime < 60) {
        timeScore = 10;
    }

    const timeStr = `Zeit: ${gameTime.toFixed(1)}s (+${timeScore})`;

    if (dist < 40)       { landingScore = 100; endTitle.innerText = `🎄 Bullseye! ${timeStr} | Gesamt: ${score + landingScore + timeScore} Pkt`; }
    else if (dist < 100) { landingScore = 50;  endTitle.innerText = `🎅 Frohe Landung! ${timeStr} | Gesamt: ${score + landingScore + timeScore} Pkt`; }
    else if (dist < 200) { landingScore = 10;  endTitle.innerText = `❄️ Knapp vorbei! ${timeStr} | Gesamt: ${score + landingScore + timeScore} Pkt`; }
    else if (speed > 5)  {                     endTitle.innerText = `⛄ Schnee-Stolperer! ${timeStr} | Gesamt: ${score + timeScore} Pkt`; }
    else                 {                     endTitle.innerText = `🎁 Sichere Landung! ${timeStr} | Gesamt: ${score + timeScore} Pkt`; }

    finalScore = score + landingScore + timeScore;

    stopMusic();
    playLandSound();
    draw();
    onGameOver();
}

// ===== UPDATE =====
function update(dt) {
    updateSnow(dt);
    if (currentState === STATE.MENU || currentState === STATE.GAMEOVER) return;

    gameTime += dt;

    if (currentState === STATE.STARTING) {
        plane.x += plane.vx * dt;

        const seatX = plane.x + PANDA_SLEIGH_OFFSET_X * DRAW_SCALE;
        const seatY = plane.y + PANDA_SLEIGH_OFFSET_Y * DRAW_SCALE;

        if (pandaBody.isStatic && seatX > gameWidth / 2 - 40) {
            // Jump off the rear end of the sleigh!
            Body.setStatic(pandaBody, false);
            Body.setPosition(pandaBody, { x: seatX, y: seatY });
            Body.setVelocity(pandaBody, { x: -1.2, y: -3.5 });
            freefallTimer = 0.0001;
            playJumpSound();
        }

        if (!pandaBody.isStatic) {
            freefallTimer += dt;
            if (freefallTimer > 1.2 && !parachuteDeployed) {
                parachuteDeployed = true;
                pandaBody.frictionAir = 0.06;
                currentState = STATE.PLAYING;
                uiHud.classList.remove('hidden');
            }
        } else {
            // Sitting on the rear end of the sleigh
            Body.setPosition(pandaBody, { x: seatX, y: seatY });
        }

        Engine.update(engine, dt * 1000);
        cameraY = Math.max(0, pandaBody.position.y - 250);
        return;
    }

    if (currentState !== STATE.PLAYING) return;

    // Horizontal forces
    const FORCE = 0.005 * pandaBody.mass;
    if (keys.ArrowLeft || keys.a)  Body.applyForce(pandaBody, pandaBody.position, { x: -FORCE, y: 0 });
    if (keys.ArrowRight || keys.d) Body.applyForce(pandaBody, pandaBody.position, { x:  FORCE, y: 0 });

    // Velocity caps
    const vel = pandaBody.velocity;
    if (Math.abs(vel.x) > MAX_VX) Body.setVelocity(pandaBody, { x: Math.sign(vel.x) * MAX_VX, y: vel.y });
    
    if (droneStunTimer > 0) droneStunTimer -= dt;

    let currentMaxVy = MAX_VY; // default 4
    if (parachuteDeployed && droneStunTimer <= 0) {
        if (keys.ArrowUp || keys.w) {
            currentMaxVy = 1.0;       // Fall even slower
            pandaBody.frictionAir = 0.2; // Increase drag
        } else if (keys.ArrowDown || keys.s) {
            currentMaxVy = 13.0;      // Fall much faster
            pandaBody.frictionAir = 0.01;
        } else {
            currentMaxVy = MAX_VY;    // Normal
            pandaBody.frictionAir = 0.06;
        }
    } else {
        currentMaxVy = 40.0;          // Freefall max velocity
        pandaBody.frictionAir = 0.001; // Extremely low drag for rapid fall
    }
    
    if (vel.y > currentMaxVy) Body.setVelocity(pandaBody, { x: pandaBody.velocity.x, y: currentMaxVy });

    // Horizontal screen wrap
    const px = pandaBody.position;
    if (px.x < -30)              Body.setPosition(pandaBody, { x: gameWidth + 30, y: px.y });
    else if (px.x > gameWidth + 30) Body.setPosition(pandaBody, { x: -30, y: px.y });

    // Oscillate birds
    birds.forEach((bird, i) => {
        const newX = bird.baseX + Math.sin(gameTime * bird.speed + bird.timeOffset) * bird.range;
        bird.x = newX;
        if (birdBodies[i]) Body.setPosition(birdBodies[i], { x: newX, y: bird.worldY });
    });

    // Orbit drones around ruby
    drones.forEach((drone, i) => {
        const ruby = rubies[drone.rubyIndex];
        if (ruby) {
            drone.angleOffset += dt * 1.2; // Orbit speed (slower)
            const newX = ruby.x + Math.cos(drone.angleOffset) * drone.radius;
            const newY = ruby.worldY + Math.sin(drone.angleOffset) * drone.radius;
            if (droneBodies[i]) Body.setPosition(droneBodies[i], { x: newX, y: newY });
        }
    });

    Engine.update(engine, dt * 1000);

    // Camera follows panda, stopping near the ground so the panda descends toward the bottom of the screen
    const groundStrip = Math.min(140, Math.floor(gameHeight * 0.18));
    const maxCameraY = Math.max(0, GROUND_Y - (gameHeight - groundStrip));
    cameraY = Math.max(0, Math.min(pandaBody.position.y - 250, maxCameraY));

    // Altitude and Time
    altitude = Math.max(0, (GROUND_Y - pandaBody.position.y) / WORLD_SCALE);
    uiAltitude.innerText = Math.ceil(altitude);
    uiTime.innerText = gameTime.toFixed(1);

    // Music speed ramps up as altitude drops
    bgmPlaybackRate = 1.0 + 0.3 * ((INITIAL_ALTITUDE - altitude) / INITIAL_ALTITUDE);
}

// ===== DRAW HELPERS =====
// Santa's Sleigh
function drawPlane(x, y) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(DRAW_SCALE, DRAW_SCALE);

    // Golden runners
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-78, 22);
    ctx.lineTo(68, 22);
    ctx.quadraticCurveTo(92, 22, 86, 2);
    ctx.stroke();

    // Runner struts
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-45, 22); ctx.lineTo(-40, 8);
    ctx.moveTo(35, 22);  ctx.lineTo(40, 8);
    ctx.stroke();

    // Gift sack & presents tucked between Santa and the panda
    ctx.fillStyle = '#92400e';
    ctx.beginPath();
    ctx.arc(-12, -12, 18, 0, Math.PI * 2);
    ctx.fill();
    // Little gifts peeking out
    ctx.fillStyle = '#22c55e';
    ctx.fillRect(-10, -30, 15, 15);
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(-4, -30, 3.5, 15);
    ctx.fillRect(-10, -24, 15, 3.5);
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(-26, -26, 13, 13);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(-21, -26, 3, 13);

    // Santa Claus sitting in the front of the sleigh (drawn behind the sleigh rim)
    // Red coat torso
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.ellipse(26, -8, 18, 20, 0, 0, Math.PI * 2);
    ctx.fill();
    // Black belt & gold buckle
    ctx.fillStyle = '#111827';
    ctx.fillRect(9, -6, 34, 6);
    ctx.fillStyle = '#fbbf24';
    ctx.fillRect(28, -7, 8, 8);
    ctx.fillStyle = '#111827';
    ctx.fillRect(30, -5, 4, 4);
    // White coat collar
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.ellipse(28, -22, 13, 5, 0, 0, Math.PI * 2);
    ctx.fill();

    // Waving / cheering arm
    const wave = Math.sin(performance.now() / 120) * 6;
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(34, -16);
    ctx.lineTo(50, -26 + wave);
    ctx.stroke();
    // White cuff & mitten
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(48, -25 + wave, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#16a34a';
    ctx.beginPath();
    ctx.arc(53, -28 + wave, 5, 0, Math.PI * 2);
    ctx.fill();

    // Santa's Head
    ctx.fillStyle = '#fed7aa';
    ctx.beginPath();
    ctx.arc(28, -34, 12, 0, Math.PI * 2);
    ctx.fill();
    // Rosy cheek & nose
    ctx.fillStyle = '#f87171';
    ctx.beginPath();
    ctx.arc(33, -32, 3, 0, Math.PI * 2);
    ctx.arc(39, -34, 2.5, 0, Math.PI * 2);
    ctx.fill();
    // Friendly eye (facing right)
    ctx.fillStyle = '#111827';
    ctx.beginPath();
    ctx.arc(33, -37, 1.8, 0, Math.PI * 2);
    ctx.fill();

    // Fluffy white beard & mustache
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(30, -24, 10, 0, Math.PI);
    ctx.arc(25, -25, 7, 0, Math.PI * 2);
    ctx.arc(35, -26, 6, 0, Math.PI * 2);
    ctx.fill();
    // Mustache
    ctx.beginPath();
    ctx.ellipse(35, -30, 6, 3, 0.15, 0, Math.PI * 2);
    ctx.fill();

    // Santa's Hat (blowing slightly back in the wind)
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.moveTo(16, -41);
    ctx.quadraticCurveTo(18, -62, 2, -56);
    ctx.quadraticCurveTo(26, -54, 39, -41);
    ctx.closePath();
    ctx.fill();
    // White fluffy hat brim
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(15, -44, 25, 6, 3);
    ctx.fill();
    // White pom-pom
    ctx.beginPath();
    ctx.arc(1, -55, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Red sleigh body
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.moveTo(-70, -18);
    ctx.quadraticCurveTo(-76, 12, -40, 12);
    ctx.lineTo(52, 12);
    ctx.quadraticCurveTo(80, 12, 72, -16);
    ctx.quadraticCurveTo(58, -4, 38, -2);
    ctx.lineTo(-22, -2);
    ctx.quadraticCurveTo(-48, -4, -70, -18);
    ctx.closePath();
    ctx.fill();

    // Golden sleigh trim
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Reindeer team pulling Santa's sleigh!
    const tNow = performance.now() / 1000;
    const reindeerTeam = [
        { rx: 145, ry: -6,  phase: 0,   rudolph: false },
        { rx: 215, ry: -14, phase: 1.6, rudolph: true  },
    ];

    // Golden reins from sleigh front to reindeer harnesses
    ctx.strokeStyle = '#fbbf24';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(64, -10);
    ctx.quadraticCurveTo(105, 4, reindeerTeam[0].rx + 12, reindeerTeam[0].ry - 4);
    ctx.quadraticCurveTo(180, -2, reindeerTeam[1].rx + 12, reindeerTeam[1].ry - 4);
    ctx.stroke();

    for (const rd of reindeerTeam) {
        ctx.save();
        const bob = Math.sin(tNow * 8 + rd.phase) * 4;
        const stride = Math.sin(tNow * 12 + rd.phase);
        ctx.translate(rd.rx, rd.ry + bob);

        // Galloping legs
        ctx.strokeStyle = '#78350f';
        ctx.lineWidth = 3.5;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-12, 6); ctx.lineTo(-20 - stride * 8, 20);
        ctx.moveTo(-6,  6); ctx.lineTo(-8  + stride * 8, 20);
        ctx.moveTo(8,   6); ctx.lineTo(12  + stride * 9, 20);
        ctx.moveTo(14,  6); ctx.lineTo(22  - stride * 9, 18);
        ctx.stroke();

        // Fluffy white tail
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.arc(-22, -2, 4.5, 0, Math.PI * 2);
        ctx.fill();

        // Body
        ctx.fillStyle = '#92400e';
        ctx.beginPath();
        ctx.ellipse(0, 0, 21, 9.5, 0, 0, Math.PI * 2);
        ctx.fill();

        // Neck & Head
        ctx.beginPath();
        ctx.ellipse(16, -7, 6, 10, 0.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(22, -14, 9.5, 7, 0.1, 0, Math.PI * 2);
        ctx.fill();

        // Red festive harness & golden bell
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(10, -6); ctx.lineTo(18, -1);
        ctx.stroke();
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(17, 0, 2.8, 0, Math.PI * 2);
        ctx.fill();

        // Antlers
        ctx.strokeStyle = '#d97706';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(17, -20); ctx.lineTo(12, -32); ctx.lineTo(7, -29);
        ctx.moveTo(12, -32); ctx.lineTo(16, -35);
        ctx.moveTo(21, -20); ctx.lineTo(21, -33); ctx.lineTo(26, -30);
        ctx.stroke();

        // Eye
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(22, -16, 2.4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#111827';
        ctx.beginPath(); ctx.arc(23, -16, 1.2, 0, Math.PI * 2); ctx.fill();

        // Nose (glowing red for Rudolph in front!)
        if (rd.rudolph) {
            ctx.fillStyle = '#ef4444';
            ctx.shadowColor = '#ef4444';
            ctx.shadowBlur = 10;
            ctx.beginPath();
            ctx.arc(32, -13, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.shadowBlur = 0;
        } else {
            ctx.fillStyle = '#451a03';
            ctx.beginPath();
            ctx.arc(31, -13, 2.8, 0, Math.PI * 2);
            ctx.fill();
        }

        ctx.restore();
    }

    // Sparkle trail behind sleigh
    ctx.fillStyle = 'rgba(253, 224, 71, 0.75)';
    for (let i = 0; i < 5; i++) {
        const sx = -90 - i * 16;
        const sy = Math.sin(performance.now() / 150 + i) * 8;
        ctx.beginPath();
        ctx.arc(sx, sy, 3 - i * 0.4, 0, Math.PI * 2);
        ctx.fill();
    }

    ctx.restore();
}

function drawPanda(x, y, vx, landed, hasParachute) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(DRAW_SCALE, DRAW_SCALE);

    const MAX_SPEED = 420; // px/s ~ MAX_VX * 60
    const tilt = landed ? 0 : (vx / MAX_SPEED) * 0.3;
    ctx.rotate(tilt);

    if (!landed && hasParachute) {
        let canopyScaleX = 1;
        let canopyScaleY = 1;
        let canopyYOffset = 0;
        
        if (keys.ArrowUp || keys.w) {
            canopyScaleX = 1.3;
            canopyScaleY = 1.3;
            canopyYOffset = -15; // Parachute catches more air, flies higher
        } else if (keys.ArrowDown || keys.s) {
            canopyScaleX = 0.4;
            canopyScaleY = 0.8;
            canopyYOffset = 25;  // Parachute collapses, pulled downwards
        }
        
        const cy = -90 + canopyYOffset;
        
        // Festive red-and-white striped Christmas parachute
        ctx.save();
        ctx.translate(0, cy);
        ctx.scale(canopyScaleX, canopyScaleY);
        const stripes = 5;
        for (let i = 0; i < stripes; i++) {
            const a0 = Math.PI + (Math.PI / stripes) * i;
            const a1 = Math.PI + (Math.PI / stripes) * (i + 1);
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.arc(0, 0, 80, a0, a1);
            ctx.closePath();
            ctx.fillStyle = i % 2 === 0 ? '#dc2626' : '#f8fafc';
            ctx.fill();
        }
        // Golden festive rim
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(0, 0, 80, Math.PI, 0);
        ctx.stroke();
        ctx.restore();
        
        ctx.strokeStyle = '#fde68a'; ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-80 * canopyScaleX, cy); ctx.lineTo(-20, 0);
        ctx.moveTo(-40 * canopyScaleX, cy); ctx.lineTo(-10, 0);
        ctx.moveTo(  0 * canopyScaleX, cy); ctx.lineTo(  0, 0);
        ctx.moveTo( 40 * canopyScaleX, cy); ctx.lineTo( 10, 0);
        ctx.moveTo( 80 * canopyScaleX, cy); ctx.lineTo( 20, 0);
        ctx.stroke();
    }

    const isFreefall = (!landed && !hasParachute);

    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.ellipse(0, 20, 30, 35, 0, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = '#111827';
    if (isFreefall) {
        ctx.beginPath(); ctx.ellipse(-35, 10, 10, 15,  Math.PI / 4, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse( 35, 10, 10, 15, -Math.PI / 4, 0, Math.PI * 2); ctx.fill();
    } else if (!landed) {
        ctx.beginPath(); ctx.arc(-25, -5, 10, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc( 25, -5, 10, 0, Math.PI * 2); ctx.fill();
    } else {
        ctx.beginPath(); ctx.ellipse(-28, 20, 10, 15,  Math.PI / 4, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse( 28, 20, 10, 15, -Math.PI / 4, 0, Math.PI * 2); ctx.fill();
    }

    ctx.beginPath();
    if (isFreefall) {
        ctx.ellipse(-25, 45, 10, 15, -Math.PI / 4, 0, Math.PI * 2); ctx.fill();
        ctx.ellipse( 25, 45, 10, 15,  Math.PI / 4, 0, Math.PI * 2); ctx.fill();
    } else if (!landed) {
        ctx.ellipse(-15, 48, 12, 18, -Math.PI / 6, 0, Math.PI * 2); ctx.fill();
        ctx.ellipse( 15, 48, 12, 18,  Math.PI / 6, 0, Math.PI * 2); ctx.fill();
    } else {
        ctx.ellipse(-18, 52, 14, 10, 0, 0, Math.PI * 2); ctx.fill();
        ctx.ellipse( 18, 52, 14, 10, 0, 0, Math.PI * 2); ctx.fill();
    }

    // Cozy Christmas scarf around neck
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.roundRect(-24, 6, 48, 11, 5);
    ctx.fill();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-14, 6, 5, 11);
    ctx.fillRect(2, 6, 5, 11);
    ctx.fillRect(16, 6, 4, 11);
    // Fluttering scarf tail
    const flutter = landed ? 0 : Math.sin(performance.now() / 120) * 5;
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.moveTo(14, 12);
    ctx.lineTo(28 + flutter, 28);
    ctx.lineTo(20 + flutter, 32);
    ctx.lineTo(8, 16);
    ctx.closePath();
    ctx.fill();

    // Head
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(0, -10, 26, 0, Math.PI * 2); ctx.fill();

    // Ears
    ctx.fillStyle = '#111827';
    ctx.beginPath(); ctx.arc(-22, -26, 11, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc( 22, -26, 11, 0, Math.PI * 2); ctx.fill();

    // Eye patches
    ctx.beginPath(); ctx.ellipse(-10, -12, 7, 9, -Math.PI / 6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse( 10, -12, 7, 9,  Math.PI / 6, 0, Math.PI * 2); ctx.fill();

    // Eyes
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(-10, -14, 2.5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc( 10, -14, 2.5, 0, Math.PI * 2); ctx.fill();

    // Nose
    ctx.fillStyle = '#111827';
    ctx.beginPath(); ctx.arc(0, -2, 4, 0, Math.PI * 2); ctx.fill();

    if (isFreefall) {
        ctx.beginPath(); ctx.arc(0, 5, 4, 0, Math.PI * 2); ctx.fill();
    } else if (landed) {
        ctx.beginPath(); ctx.arc(0, 2, 8, 0, Math.PI);
        ctx.lineWidth = 2; ctx.strokeStyle = '#111827'; ctx.stroke();
    }

    // Santa Hat on Panda's head
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.moveTo(-20, -28);
    ctx.quadraticCurveTo(-2, -62, 22, -52);
    ctx.quadraticCurveTo(18, -38, 20, -28);
    ctx.closePath();
    ctx.fill();
    // White fluffy brim
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(-23, -33, 46, 10, 5);
    ctx.fill();
    // White pom-pom
    ctx.beginPath();
    ctx.arc(24, -50, 7, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
}

function drawChristmasTree(x, groundY, scale, seed) {
    ctx.save();
    ctx.translate(x, groundY);
    ctx.scale(scale, scale);

    // Trunk
    ctx.fillStyle = '#78350f';
    ctx.fillRect(-8, -16, 16, 20);

    // Layered pine tiers
    const tiers = [
        { y: -14, w: 46, h: 42 },
        { y: -42, w: 36, h: 38 },
        { y: -68, w: 26, h: 34 },
    ];
    for (const t of tiers) {
        ctx.fillStyle = '#15803d';
        ctx.beginPath();
        ctx.moveTo(0, t.y - t.h);
        ctx.lineTo(t.w, t.y);
        ctx.lineTo(-t.w, t.y);
        ctx.closePath();
        ctx.fill();

        // Snow cap on tier tips
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.moveTo(0, t.y - t.h);
        ctx.lineTo(t.w * 0.45, t.y - t.h * 0.55);
        ctx.quadraticCurveTo(0, t.y - t.h * 0.42, -t.w * 0.45, t.y - t.h * 0.55);
        ctx.closePath();
        ctx.fill();
    }

    // Ornaments on tree
    const ornamentColors = ['#ef4444', '#fbbf24', '#38bdf8', '#f472b6'];
    const spots = [
        [-16, -24], [14, -22], [0, -32],
        [-12, -52], [10, -50], [-4, -74]
    ];
    spots.forEach(([ox, oy], idx) => {
        ctx.fillStyle = ornamentColors[(seed + idx) % ornamentColors.length];
        ctx.beginPath();
        ctx.arc(ox, oy, 3.8, 0, Math.PI * 2);
        ctx.fill();
    });

    // Golden star on top
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
        const rad = i % 2 === 0 ? 10 : 4.5;
        const ang = (Math.PI / 5) * i - Math.PI / 2;
        const sx = Math.cos(ang) * rad;
        const sy = -104 + Math.sin(ang) * rad;
        if (i === 0) ctx.moveTo(sx, sy); else ctx.lineTo(sx, sy);
    }
    ctx.closePath();
    ctx.fill();

    ctx.restore();
}

// ===== DRAW =====
function draw() {
    const nowSec = performance.now() / 1000;

    // Winter night-to-twilight sky gradient
    const progress = Math.max(0, altitude / INITIAL_ALTITUDE);
    const rTop = Math.floor(6   + (25 - 6)   * (1 - progress));
    const gTop = Math.floor(11  + (48 - 11)  * (1 - progress));
    const bTop = Math.floor(32  + (92 - 32)  * (1 - progress));
    const rBot = Math.floor(18  + (78 - 18)  * (1 - progress));
    const gBot = Math.floor(34  + (118 - 34) * (1 - progress));
    const bBot = Math.floor(72  + (168 - 72) * (1 - progress));

    const gradient = ctx.createLinearGradient(0, 0, 0, gameHeight);
    gradient.addColorStop(0, `rgb(${rTop},${gTop},${bTop})`);
    gradient.addColorStop(1, `rgb(${rBot},${gBot},${bBot})`);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, gameWidth, gameHeight);

    // Subtle Northern Lights (Aurora) at higher altitudes
    if (progress > 0.2) {
        const auroraAlpha = Math.min(0.24, (progress - 0.2) * 0.3);
        const aurGrad = ctx.createLinearGradient(0, gameHeight * 0.08, 0, gameHeight * 0.44);
        aurGrad.addColorStop(0, `rgba(16, 185, 129, 0)`);
        aurGrad.addColorStop(0.35, `rgba(52, 211, 153, ${auroraAlpha})`);
        aurGrad.addColorStop(0.65, `rgba(56, 189, 248, ${auroraAlpha * 0.7})`);
        aurGrad.addColorStop(1, `rgba(56, 189, 248, 0)`);
        ctx.fillStyle = aurGrad;
        ctx.beginPath();
        ctx.moveTo(0, gameHeight * 0.12);
        for (let x = 0; x <= gameWidth; x += 60) {
            const wave = Math.sin(x * 0.006 + nowSec * 0.7) * 28 + Math.cos(x * 0.012 - nowSec * 0.4) * 14;
            ctx.lineTo(x, gameHeight * 0.16 + wave);
        }
        ctx.lineTo(gameWidth, gameHeight * 0.44);
        ctx.lineTo(0, gameHeight * 0.44);
        ctx.closePath();
        ctx.fill();
    }

    // Twinkling winter stars
    const starVis = 0.35 + progress * 0.65;
    for (const st of stars) {
        const twinkle = 0.4 + 0.6 * (0.5 + 0.5 * Math.sin(nowSec * st.twinkleSpeed + st.phase));
        ctx.fillStyle = `rgba(255, 250, 220, ${twinkle * starVis})`;
        ctx.beginPath();
        ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
        ctx.fill();
    }

    // ---- World-space drawing (camera offset) ----
    ctx.save();
    ctx.translate(0, -cameraY);

    // Background clouds (behind panda)
    clouds.forEach(c => {
        if (c.isForeground) return; // drawn later
        const parallaxY = c.worldY + cameraY * (1 - c.parallaxFactor);
        ctx.fillStyle = `rgba(219, 234, 254, ${c.opacity * 0.85})`;
        ctx.beginPath();
        ctx.arc(c.x, parallaxY, c.size, 0, Math.PI * 2);
        ctx.arc(c.x + c.size * 0.8, parallaxY + c.size * 0.2, c.size * 0.8, 0, Math.PI * 2);
        ctx.arc(c.x - c.size * 0.8, parallaxY + c.size * 0.2, c.size * 0.8, 0, Math.PI * 2);
        ctx.fill();
    });

    // Coins -> Festive Christmas Ornaments (Christbaumkugeln)
    const baublePalette = ['#ef4444', '#fbbf24', '#22c55e', '#38bdf8'];
    coins.forEach((coin, idx) => {
        if (coin.collected) return;
        const cr = coin.radius * DRAW_SCALE;
        const color = baublePalette[idx % baublePalette.length];
        ctx.save();
        ctx.translate(coin.x, coin.worldY);
        // Hanging loop
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.arc(0, -cr - 3 * DRAW_SCALE, 3 * DRAW_SCALE, 0, Math.PI * 2);
        ctx.stroke();
        // Silver/Gold cap
        ctx.fillStyle = '#fbbf24';
        ctx.fillRect(-4 * DRAW_SCALE, -cr - 2 * DRAW_SCALE, 8 * DRAW_SCALE, 4 * DRAW_SCALE);
        // Bauble sphere
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(0, 0, cr, 0, Math.PI * 2);
        ctx.fill();
        // Decorative gold band
        ctx.strokeStyle = 'rgba(253, 224, 71, 0.75)';
        ctx.lineWidth = 2 * DRAW_SCALE;
        ctx.beginPath();
        ctx.moveTo(-cr * 0.9, 0);
        ctx.lineTo(cr * 0.9, 0);
        ctx.stroke();
        // Glossy shine
        ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
        ctx.beginPath();
        ctx.arc(-cr * 0.32, -cr * 0.32, cr * 0.24, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
    });

    // Diamonds -> Blue/Gold Christmas Presents (Geschenke)
    diamonds.forEach(d => {
        if (d.collected) return;
        ctx.save();
        ctx.translate(d.x, d.worldY);
        ctx.scale(DRAW_SCALE, DRAW_SCALE);
        const s = d.size;
        // Box
        ctx.fillStyle = '#0ea5e9';
        ctx.beginPath();
        ctx.roundRect(-s, -s * 0.85, s * 2, s * 1.85, 4);
        ctx.fill();
        // Lid highlight
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(-s - 2, -s * 0.85, s * 2 + 4, s * 0.45);
        // Gold ribbon
        ctx.fillStyle = '#fde047';
        ctx.fillRect(-3.5, -s * 0.85, 7, s * 1.85);
        ctx.fillRect(-s, -1, s * 2, 6);
        // Bow
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(-6, -s * 0.95, 6, 4, -0.35, 0, Math.PI * 2);
        ctx.ellipse( 6, -s * 0.95, 6, 4,  0.35, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    });

    // Birds -> Flying Reindeer (Rentiere)
    birds.forEach(bird => {
        ctx.save();
        ctx.translate(bird.x, bird.worldY);
        ctx.scale(DRAW_SCALE, DRAW_SCALE);

        const isFlyingRight = Math.cos(gameTime * bird.speed + bird.timeOffset) > 0;
        if (!isFlyingRight) ctx.scale(-1, 1);

        const stride = Math.sin(gameTime * bird.speed * 8);
        const bodyColor = bird.hit ? '#ef4444' : '#92400e';
        const darkColor = bird.hit ? '#991b1b' : '#78350f';

        // Legs (galloping in the air)
        ctx.strokeStyle = darkColor;
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-14, 6); ctx.lineTo(-22 - stride * 8, 22);
        ctx.moveTo(-8,  6); ctx.lineTo(-10 + stride * 8, 22);
        ctx.moveTo(10,  6); ctx.lineTo(14 + stride * 10, 22);
        ctx.moveTo(16,  6); ctx.lineTo(24 - stride * 10, 20);
        ctx.stroke();

        // Fluffy white tail
        ctx.fillStyle = '#f8fafc';
        ctx.beginPath();
        ctx.arc(-26, -2, 5, 0, Math.PI * 2);
        ctx.fill();

        // Body
        ctx.fillStyle = bodyColor;
        ctx.beginPath();
        ctx.ellipse(0, 0, 24, 11, 0, 0, Math.PI * 2);
        ctx.fill();

        // Neck & Head
        ctx.beginPath();
        ctx.ellipse(18, -8, 7, 11, 0.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(25, -16, 11, 8, 0.1, 0, Math.PI * 2);
        ctx.fill();

        // Festive red harness collar with golden bell
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(11, -7); ctx.lineTo(21, -2);
        ctx.stroke();
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath();
        ctx.arc(20, -1, 3, 0, Math.PI * 2);
        ctx.fill();

        // Antlers
        ctx.strokeStyle = '#d97706';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(20, -22); ctx.lineTo(14, -36); ctx.lineTo(8, -33);
        ctx.moveTo(14, -36); ctx.lineTo(18, -40);
        ctx.moveTo(24, -22); ctx.lineTo(24, -37); ctx.lineTo(29, -34);
        ctx.stroke();

        // Eye
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.arc(25, -18, 2.8, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#111827';
        ctx.beginPath(); ctx.arc(26, -18, 1.4, 0, Math.PI * 2); ctx.fill();

        // Glowing red Rudolph nose!
        ctx.fillStyle = '#ef4444';
        ctx.shadowColor = '#ef4444';
        ctx.shadowBlur = 8;
        ctx.beginPath();
        ctx.arc(36, -15, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;

        ctx.restore();
    });

    // Rubies -> Super-Geschenk (Glowing Red & Gold Luxury Gift)
    rubies.forEach(r => {
        if (r.collected) return;
        ctx.save();
        ctx.translate(r.x, r.worldY);
        ctx.scale(DRAW_SCALE, DRAW_SCALE);
        const s = r.size;
        // Golden festive aura
        const pulse = 1 + Math.sin(nowSec * 5) * 0.1;
        ctx.fillStyle = 'rgba(251, 191, 36, 0.25)';
        ctx.beginPath();
        ctx.arc(0, 0, s * 1.6 * pulse, 0, Math.PI * 2);
        ctx.fill();
        // Crimson gift box
        ctx.fillStyle = '#e11d48';
        ctx.beginPath();
        ctx.roundRect(-s, -s * 0.85, s * 2, s * 1.85, 5);
        ctx.fill();
        // Box lid
        ctx.fillStyle = '#f43f5e';
        ctx.fillRect(-s - 2, -s * 0.85, s * 2 + 4, s * 0.45);
        // Bright gold ribbon
        ctx.fillStyle = '#fde047';
        ctx.fillRect(-4.5, -s * 0.85, 9, s * 1.85);
        ctx.fillRect(-s, -1, s * 2, 8);
        // Big golden bow
        ctx.strokeStyle = '#fde047';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.ellipse(-8, -s * 1.0, 8, 5, -0.35, 0, Math.PI * 2);
        ctx.ellipse( 8, -s * 1.0, 8, 5,  0.35, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
    });

    // Drones -> Eis-Drohnen (Frosty Holiday Drones with blinking lights)
    drones.forEach((drone, i) => {
        const ruby = rubies[drone.rubyIndex];
        if (!ruby) return;
        
        ctx.save();
        if (droneBodies[i]) {
            ctx.translate(droneBodies[i].position.x, droneBodies[i].position.y);
        } else {
            const dx = ruby.x + Math.cos(drone.angleOffset) * drone.radius;
            const dy = ruby.worldY + Math.sin(drone.angleOffset) * drone.radius;
            ctx.translate(dx, dy);
        }
        ctx.scale(DRAW_SCALE, DRAW_SCALE);
        
        // Frosty metallic disc
        ctx.fillStyle = drone.hit ? '#ef4444' : '#38bdf8';
        ctx.beginPath(); ctx.ellipse(0, 0, drone.size, drone.size * 0.5, 0, 0, Math.PI * 2); ctx.fill();
        // Icy snow dome
        ctx.fillStyle = drone.hit ? '#ffffff' : '#e0f2fe';
        ctx.beginPath(); ctx.arc(0, -drone.size * 0.2, drone.size * 0.6, Math.PI, 0); ctx.fill();
        // Blinking Christmas lights around the rim
        const blink = Math.floor(nowSec * 5 + i) % 3;
        const rimColors = ['#ef4444', '#22c55e', '#fbbf24'];
        [-11, 0, 11].forEach((lx, idx) => {
            ctx.fillStyle = rimColors[(idx + blink) % 3];
            ctx.beginPath();
            ctx.arc(lx, 1, 3, 0, Math.PI * 2);
            ctx.fill();
        });
        ctx.restore();
    });

    // Snowy Ground & Christmas Trees (visible when panda is close)
    const screenGround = GROUND_Y - cameraY;
    if (screenGround < gameHeight + 200) {
        // Crisp snow surface
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(0, GROUND_Y, gameWidth, 600);
        // Soft icy-blue deeper snow layer
        ctx.fillStyle = '#dbeafe';
        ctx.fillRect(0, GROUND_Y + 70, gameWidth, 530);

        // Gentle snowdrifts along horizon
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.moveTo(0, GROUND_Y);
        for (let x = 0; x <= gameWidth + 120; x += 120) {
            ctx.quadraticCurveTo(x + 60, GROUND_Y - 14, x + 120, GROUND_Y);
        }
        ctx.lineTo(gameWidth, GROUND_Y + 30);
        ctx.lineTo(0, GROUND_Y + 30);
        ctx.closePath();
        ctx.fill();

        // Decorated Christmas trees along the snowy ground
        for (const t of groundTrees) {
            drawChristmasTree(t.x, GROUND_Y + 6, t.scale, t.ornamentSeed);
        }

        // Festive Christmas wreath / candy-cane landing target
        ctx.fillStyle = '#16a34a';
        ctx.beginPath(); ctx.ellipse(targetX, GROUND_Y, 88, 23, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#dc2626';
        ctx.beginPath(); ctx.ellipse(targetX, GROUND_Y, 74, 18, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath(); ctx.ellipse(targetX, GROUND_Y, 48, 12, 0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath(); ctx.ellipse(targetX, GROUND_Y, 20, 5, 0, 0, Math.PI * 2); ctx.fill();
    }

    ctx.restore(); // end camera transform

    // ---- Screen-space drawing ----
    // Santa's Sleigh (adjust y for camera)
    if (currentState === STATE.STARTING) {
        drawPlane(plane.x, plane.y - cameraY);
    }

    // Panda (screen coords — visible on the rear of the sleigh before jumping too!)
    if (pandaBody) {
        const sx = pandaBody.position.x;
        const sy = pandaBody.position.y - cameraY;
        const seatedOnSleigh = (currentState === STATE.STARTING && pandaBody.isStatic);
        const vxScreen = seatedOnSleigh ? 0 : pandaBody.velocity.x * 60;
        const landed = seatedOnSleigh || altitude <= 2;
        const effectiveParachute = !seatedOnSleigh && parachuteDeployed && droneStunTimer <= 0;
        drawPanda(sx, sy, vxScreen, landed, effectiveParachute);
    }

    // Foreground clouds (in front of panda) - drawn in screen space
    ctx.save();
    ctx.translate(0, -cameraY);
    clouds.forEach(c => {
        if (!c.isForeground) return;
        const parallaxY = c.worldY + cameraY * (1 - c.parallaxFactor);
        ctx.fillStyle = `rgba(224, 242, 254, ${c.opacity * 0.85})`;
        ctx.beginPath();
        ctx.arc(c.x, parallaxY, c.size, 0, Math.PI * 2);
        ctx.arc(c.x + c.size * 0.8, parallaxY + c.size * 0.2, c.size * 0.8, 0, Math.PI * 2);
        ctx.arc(c.x - c.size * 0.8, parallaxY + c.size * 0.2, c.size * 0.8, 0, Math.PI * 2);
        ctx.fill();
    });
    ctx.restore();

    // Falling Snowflakes (screen-space)
    for (const s of snowflakes) {
        ctx.fillStyle = `rgba(255, 255, 255, ${s.opacity})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
    }
}

// ===== GAME LOOP =====
function gameLoop(time) {
    requestAnimationFrame(gameLoop);
    const dt = Math.min((time - lastTime) / 1000, 0.05); // cap dt to prevent tunneling
    lastTime = time;
    update(dt);
    draw();
}

// ===== BUTTON HANDLERS =====
btnStart.addEventListener('click', () => { initAudio(); initGame(); });
btnRestart.addEventListener('click', () => { initAudio(); initGame(); });

// Initial menu render (continuous snowfall)
targetX = gameWidth * 0.2 + Math.random() * gameWidth * 0.6;
altitude = INITIAL_ALTITUDE;
initAtmosphere();
initGroundTrees();
clouds = [];
for (let i = 0; i < 20; i++) clouds.push(spawnCloud());
lastTime = performance.now();
requestAnimationFrame(gameLoop);

// ===== HIGHSCORE SYSTEM =====
const RANDOM_NAMES = [
    'WeihnachtsPanda', 'SchneeBambus', 'RentierPanda', 'LebkuchenBär',
    'NikolausPanda', 'Zuckerstange', 'FrostyBambus', 'SchlittenBär',
    'SternenPanda', 'WinterWuschel', 'ChristkindBär', 'GlühweinPanda',
    'Schneeflocke', 'TannenPanda', 'LamettaBär', 'KaminPanda',
    'RudolphBambus', 'NordpolPanda', 'Eiskristall', 'GeschenkBär'
];

function randomName() {
    const base = RANDOM_NAMES[Math.floor(Math.random() * RANDOM_NAMES.length)];
    const num  = Math.floor(Math.random() * 99) + 1;
    return `${base}${num}`;
}

const elPlayerName  = document.getElementById('player-name');
const elBtnSave     = document.getElementById('btn-save');
const elSaveStatus  = document.getElementById('save-status');
const elHsBody      = document.getElementById('hs-body');

async function fetchScores(highlightName) {
    try {
        const res  = await fetch('/api/scores');
        const rows = await res.json();
        renderScores(rows, highlightName);
    } catch {
        elHsBody.innerHTML = '<tr><td colspan="4" class="hs-loading">Verbindung zum Server fehlt</td></tr>';
    }
}

function renderScores(rows, highlightName) {
    if (!rows.length) {
        elHsBody.innerHTML = '<tr><td colspan="4" class="hs-loading">Noch keine Einträge</td></tr>';
        return;
    }
    elHsBody.innerHTML = rows.map(r => {
        const hl = highlightName && r.name === highlightName ? ' class="hs-highlight"' : '';
        return `<tr${hl}><td>${r.rank}</td><td>${escHtml(r.name)}</td><td>${r.score}</td><td>${r.date}</td></tr>`;
    }).join('');
}

function escHtml(str) {
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

async function saveScore(name, scoreVal) {
    elBtnSave.disabled = true;
    elSaveStatus.textContent = 'Speichere…';
    try {
        const res  = await fetch('/api/scores', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name, score: scoreVal })
        });
        const rows = await res.json();
        elSaveStatus.textContent = '✅ Gespeichert!';
        elBtnSave.disabled = true; // prevent double-save
        renderScores(rows, name);
    } catch {
        elSaveStatus.textContent = '❌ Fehler – Server erreichbar?';
        elBtnSave.disabled = false;
    }
}

function onGameOver() {
    elPlayerName.value = randomName();
    elSaveStatus.textContent = '';
    elBtnSave.disabled = false;
    fetchScores();
}

// ===== START-SCREEN HIGHSCORE =====
const elStartHsBody = document.getElementById('start-hs-body');

async function fetchStartScores() {
    try {
        const res  = await fetch('/api/scores');
        const rows = await res.json();
        if (!rows.length) {
            elStartHsBody.innerHTML = '<tr><td colspan="4" class="hs-loading">Noch keine Einträge</td></tr>';
        } else {
            elStartHsBody.innerHTML = rows.map(r =>
                `<tr><td>${r.rank}</td><td>${escHtml(r.name)}</td><td>${r.score}</td><td>${r.date}</td></tr>`
            ).join('');
        }
    } catch {
        elStartHsBody.innerHTML = '<tr><td colspan="4" class="hs-loading">Server nicht erreichbar</td></tr>';
    }
}
fetchStartScores();

elBtnSave.addEventListener('click', () => {
    const name = elPlayerName.value.trim() || randomName();
    saveScore(name, finalScore);
});

// Render Help Icons once on load (Christmas Edition)
function renderHelpIcons() {
    // Christbaumkugel (Ornament)
    const cCoin = document.getElementById('icon-coin');
    if (cCoin) {
        const cx = cCoin.getContext('2d');
        cx.translate(10, 11);
        cx.fillStyle = '#fbbf24'; cx.fillRect(-2.5, -8, 5, 2.5);
        cx.fillStyle = '#ef4444'; cx.beginPath(); cx.arc(0, 0, 6.5, 0, Math.PI * 2); cx.fill();
        cx.strokeStyle = '#fde047'; cx.lineWidth = 1.4;
        cx.beginPath(); cx.moveTo(-6, 0); cx.lineTo(6, 0); cx.stroke();
        cx.fillStyle = 'rgba(255,255,255,0.6)'; cx.beginPath(); cx.arc(-2, -2, 1.8, 0, Math.PI * 2); cx.fill();
    }
    // Geschenk (Blue/Gold Present)
    const cDim = document.getElementById('icon-diamond');
    if (cDim) {
        const cx = cDim.getContext('2d');
        cx.translate(10, 11);
        cx.fillStyle = '#0ea5e9'; cx.fillRect(-6, -5, 12, 11);
        cx.fillStyle = '#fde047'; cx.fillRect(-1.5, -5, 3, 11); cx.fillRect(-6, -1, 12, 3);
        cx.strokeStyle = '#fde047'; cx.lineWidth = 1.5;
        cx.beginPath(); cx.arc(-2.5, -6, 2, 0, Math.PI * 2); cx.arc(2.5, -6, 2, 0, Math.PI * 2); cx.stroke();
    }
    // Super-Geschenk (Red/Gold Luxury Present)
    const cRuby = document.getElementById('icon-ruby');
    if (cRuby) {
        const cx = cRuby.getContext('2d');
        cx.translate(10, 11);
        cx.fillStyle = '#e11d48'; cx.fillRect(-6.5, -5.5, 13, 12);
        cx.fillStyle = '#fde047'; cx.fillRect(-1.8, -5.5, 3.6, 12); cx.fillRect(-6.5, -1, 13, 3.2);
        cx.strokeStyle = '#fde047'; cx.lineWidth = 1.6;
        cx.beginPath(); cx.arc(-2.8, -6.5, 2.2, 0, Math.PI * 2); cx.arc(2.8, -6.5, 2.2, 0, Math.PI * 2); cx.stroke();
    }
    // Rentier (Reindeer)
    const cBird = document.getElementById('icon-bird');
    if (cBird) {
        const cx = cBird.getContext('2d');
        cx.translate(10, 12);
        cx.scale(0.24, 0.24);
        cx.fillStyle = '#92400e';
        cx.beginPath(); cx.ellipse(0, 0, 22, 11, 0, 0, Math.PI * 2); cx.fill();
        cx.beginPath(); cx.ellipse(22, -14, 11, 8, 0.1, 0, Math.PI * 2); cx.fill();
        cx.strokeStyle = '#d97706'; cx.lineWidth = 3;
        cx.beginPath(); cx.moveTo(18, -20); cx.lineTo(14, -34); cx.moveTo(22, -20); cx.lineTo(25, -34); cx.stroke();
        cx.fillStyle = '#ef4444'; cx.beginPath(); cx.arc(33, -13, 4.5, 0, Math.PI * 2); cx.fill();
    }
    // Eis-Drohne (Icy Holiday Drone)
    const cDrone = document.getElementById('icon-drone');
    if (cDrone) {
        const cx = cDrone.getContext('2d');
        cx.translate(10, 11);
        const size = 8;
        cx.fillStyle = '#38bdf8'; cx.beginPath(); cx.ellipse(0, 0, size, size * 0.5, 0, 0, Math.PI * 2); cx.fill();
        cx.fillStyle = '#e0f2fe'; cx.beginPath(); cx.arc(0, -size * 0.2, size * 0.6, Math.PI, 0); cx.fill();
        cx.fillStyle = '#ef4444'; cx.beginPath(); cx.arc(-4, 0.5, 1.5, 0, Math.PI * 2); cx.fill();
        cx.fillStyle = '#22c55e'; cx.beginPath(); cx.arc(0, 0.5, 1.5, 0, Math.PI * 2); cx.fill();
        cx.fillStyle = '#fbbf24'; cx.beginPath(); cx.arc(4, 0.5, 1.5, 0, Math.PI * 2); cx.fill();
    }
}
renderHelpIcons();

elPlayerName.addEventListener('keydown', e => {
    if (e.key === 'Enter') elBtnSave.click();
});

// ===== TOUCH CONTROLS =====
function bindTouchBtn(id, keyName) {
    const el = document.getElementById(id);
    if (!el) return;
    const press   = e => { e.preventDefault(); keys[keyName] = true;  el.classList.add('active'); };
    const release = e => { e.preventDefault(); keys[keyName] = false; el.classList.remove('active'); };
    el.addEventListener('pointerdown',   press);
    el.addEventListener('pointerup',     release);
    el.addEventListener('pointercancel', release);
    el.addEventListener('pointerleave',  release);
    // Keep finger-tracking within button even when pointer leaves
    el.addEventListener('pointerdown', e => el.setPointerCapture(e.pointerId));
}

bindTouchBtn('btn-touch-left',  'ArrowLeft');
bindTouchBtn('btn-touch-right', 'ArrowRight');
bindTouchBtn('btn-touch-up',    'ArrowUp');
bindTouchBtn('btn-touch-down',  'ArrowDown');

// Resume AudioContext on first touch (required by iOS Safari)
document.addEventListener('touchstart', () => {
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
}, { once: true });
