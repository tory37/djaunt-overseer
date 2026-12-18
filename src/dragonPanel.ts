import * as vscode from "vscode";
import { isAgentWorking } from "./agentWorking";
import { resolveDecorativeScene } from "./decorativeScene";
import { HACKER_TICKER_SCRIPT } from "./hackerTicker";
import type { LiveSessionMonitor } from "./liveSessions";
import type { SceneEventDirector } from "./sceneEvents";
import type { SessionFocusTracker } from "./sessionFocus";

export const DRAGON_PANEL_VIEW_ID = "overseer.dragon";

const TICKER_SETTING = "overseer.views.ticker";

export interface DragonPanelDependencies {
  extensionUri: vscode.Uri;
  sceneEvents: SceneEventDirector;
  liveMonitor: Pick<LiveSessionMonitor, "turnStatuses" | "onDidChange">;
  sessionFocus: Pick<SessionFocusTracker, "focusedSessionId" | "onDidChange">;
}

// Decorative: the dragon helmet floats around the view and talks while an agent works, plays its half of the ERROR,
// HACK, and DEFENSE bits, and runs the hacker ticker strip along the bottom. It reads only whether an agent is working.
export class DragonPanelProvider implements vscode.WebviewViewProvider {
  constructor(private readonly dependencies: DragonPanelDependencies) {}

  resolveWebviewView(webviewView: vscode.WebviewView): void {
    const { extensionUri, sceneEvents, liveMonitor, sessionFocus } = this.dependencies;
    const helmetFolder = vscode.Uri.joinPath(extensionUri, "media", "helmet");
    const helmetMedia = { folder: helmetFolder, scripts: [vscode.Uri.joinPath(helmetFolder, "viewer.js")] };
    const render = () => {
      const strip = vscode.workspace.getConfiguration().get<boolean>(TICKER_SETTING, true);
      resolveDecorativeScene(webviewView, "Djaunt", readouts(strip), dragonScript(strip), helmetMedia);
    };
    const postWorking = () => {
      const isWorking = isAgentWorking(liveMonitor.turnStatuses(), sessionFocus.focusedSessionId());
      void webviewView.webview.postMessage({ type: "working", isWorking });
    };
    render();
    const listeners = [
      vscode.workspace.onDidChangeConfiguration((change) => {
        if (change.affectsConfiguration(TICKER_SETTING)) render();
      }),
      liveMonitor.onDidChange(postWorking),
      sessionFocus.onDidChange(postWorking),
      webviewView.webview.onDidReceiveMessage((message: { type?: unknown } | undefined) => {
        if (message?.type === "ready") postWorking();
      }),
    ];
    webviewView.onDidDispose(() => listeners.forEach((listener) => listener.dispose()));
    sceneEvents.attach(webviewView);
  }
}

function readouts(strip: boolean): string {
  const bottom = strip ? "above-strip" : "bottom";
  return `<div class="readout top left"><span class="live">djaunt</span> // helmet</div>
<div class="readout top right" id="agent">agent idle</div>
<div class="readout ${bottom} left" id="stage"></div>
<div class="readout ${bottom} right" id="clock"></div>`;
}

function dragonScript(strip: boolean): string {
  return `
  const STRIP_HEIGHT = ${strip ? 22 : 0};` + DRAGON_SCRIPT + (strip ? HACKER_TICKER_SCRIPT : "");
}

const DRAGON_SCRIPT = `
  const stageLabel = document.getElementById("stage");
  const clockLabel = document.getElementById("clock");
  const agentLabel = document.getElementById("agent");
  const helmetCanvas = document.getElementById("backdrop");

  // Every motion number lives here, so tuning is one place. Lengths are model units: the helmet is about 2 tall.
  const MOTION = {
    distance: 10, yaw: 0.55, pitch: 0.1,
    bobHeight: 0.08, bobSpeed: 2.6,
    dartEverySeconds: [2.2, 4.0], dartReach: { side: 0.8, up: 0.7, depth: 0.6 }, dartStiffness: 26, dartDamping: 8,
    facingFollow: 1.6, maxHeading: 0.5, yawSway: 0.9, yawSwaySpeed: 0.5, pitchSway: 0.25, pitchSwaySpeed: 0.8,
    trickChance: 0.4, trickSeconds: 1.6,
    idleJaw: 0.04, jawSpeed: 11, jawOpen: 0.9, jawBeatSpeed: 3.7,
    idleDriftBack: 1.5, idleDriftSpeed: 0.23,
    dollySeconds: 11, dollyFarthest: -4, dollyNearest: 1.5,
    moveGapSeconds: [8, 22],
    moves: {
      eye: { weight: 0.3, seconds: 4.5 },
      loopZoom: { weight: 0.25, seconds: 3.4 },
      flyBy: { weight: 0.25, seconds: 3 },
      retreat: { weight: 0.2, seconds: 4 },
    },
    eyeDistance: 0.8, eyeYaw: 0.3, eyePitch: 0.05,
    loopZoomDistance: 3, flyByReach: 3.2, flyByClosest: 6, flyByYaw: 0.8, flyByBank: 0.35, retreatDepth: 7,
    talkEaseSeconds: 0.6, errorShake: 0.1,
  };
  const HELMET_HALF_WIDTH = 0.95;
  const HELMET_HALF_HEIGHT = 1.05;
  const HELMET_HEIGHT_SHARE = 0.55;
  const HELMET_WIDTH_SHARE = 0.6;
  // The center of the amber lens on the helmet's left side, in model units, measured from helmet.glb. The right
  // lens mirrors it across x.
  const LEFT_EYE_CENTER = [0.427, -0.03, 0.572];
  // viewer.js sets its focal length to 4.4 times the canvas's short side.
  const VIEWER_FOCAL_PER_SHORT_SIDE = 4.4;
  const DART_SETTLED_SECONDS = 0.8;
  const SPEED_SAMPLE_SECONDS = 0.02;
  const TRICK_AXES = [0, 1, 2];
  const FULL_TURN = Math.PI * 2;
  const QUIET_TALK = 0.05;

  // Each view picks its own run of darts and moves, so a view open all day doesn't replay the same order.
  const RUN_SEED = Math.random() * 1000;
  const seeded = (seed) => { const wave = Math.sin((seed + RUN_SEED) * 127.1 + 311.7) * 43758.5453; return wave - Math.floor(wave); };

  // Without WebGL 2 (an old GPU, or a test page) there is no helmet, and the rest of the view runs as usual.
  let helmet = null;
  function createHelmet() {
    if (window.HelmetViewer === undefined) return;
    window.HelmetViewer.create(helmetCanvas).then((viewer) => {
      helmet = viewer;
      helmetCanvas.style.display = "";
    }, () => { helmet = null; });
  }
  createHelmet();
  // A GPU reset or a sleep loses the context. The view lives all day, so it builds the helmet again once the
  // context comes back instead of staying blank.
  helmetCanvas.addEventListener("webglcontextlost", (lost) => {
    lost.preventDefault();
    helmet = null;
  });
  helmetCanvas.addEventListener("webglcontextrestored", createHelmet);

  let isWorking = false, talk = 0, lastSeconds = null;
  window.addEventListener("message", (message) => {
    const data = message.data;
    if (!data || data.type !== "working") return;
    isWorking = data.isWorking === true;
    agentLabel.textContent = isWorking ? "agent working" : "agent idle";
  });

  // Talking eases in and out, so the jaw and the camera glide never snap.
  function easeTalk(seconds) {
    const elapsed = lastSeconds === null ? 0 : Math.min(0.25, Math.max(0, seconds - lastSeconds));
    lastSeconds = seconds;
    talk += ((isWorking ? 1 : 0) - talk) * (1 - Math.exp(-elapsed / MOTION.talkEaseSeconds));
    if (talk < 0.01) {
      if (talkClock > 0) talkMove = { ...talkMove, next: moveGap(talkMove.index) };
      talkClock = 0;
    } else {
      talkClock += elapsed * talk;
    }
  }

  // While talking it drifts between near and far. Every so often it does one move, picked at random.
  let talkClock = 0;
  const smoothstep = (from, to, value) => { const t = Math.min(1, Math.max(0, (value - from) / (to - from))); return t * t * (3 - 2 * t); };
  const blend = (from, to, share) => from + (to - from) * share;
  function dollyWave() {
    return 0.5 - 0.5 * Math.cos(FULL_TURN * talkClock / MOTION.dollySeconds);
  }

  function moveGap(index) {
    const [shortest, longest] = MOTION.moveGapSeconds;
    return shortest + seeded(index * 7.7) * (longest - shortest);
  }

  function pickMove(index) {
    const roll = seeded(index * 1.9);
    let reached = 0;
    for (const [kind, move] of Object.entries(MOTION.moves)) {
      reached += move.weight;
      if (roll < reached) return kind;
    }
    return "eye";
  }

  // A move is scheduled on talking time but plays on the view's clock, so once started it always finishes, even
  // when the agent stops partway.
  let talkMove = { index: 0, kind: "eye", side: 1, startSeconds: null, next: moveGap(0) };
  function advanceTalkMove(seconds) {
    if (talkClock === 0 || talkClock < talkMove.next) return;
    const index = talkMove.index + 1;
    const kind = pickMove(index);
    const side = seeded(index * 3.1) < 0.5 ? -1 : 1;
    talkMove = { index, kind, side, startSeconds: seconds, next: talkClock + MOTION.moves[kind].seconds + moveGap(index) };
  }

  // How far through the current move, and how strongly it holds: 0 outside it, easing up to 1 and back down.
  function talkMoveProgress(seconds) {
    if (talkMove.startSeconds === null) return null;
    const progress = (seconds - talkMove.startSeconds) / MOTION.moves[talkMove.kind].seconds;
    if (progress <= 0 || progress >= 1) return null;
    return { progress, strength: smoothstep(0, 0.3, progress) * (1 - smoothstep(0.7, 1, progress)) };
  }

  // The viewer's own rotation math, column-major, so the close-up can find where the eye lands.
  const rotatePoint = (m, v) => [0, 1, 2].map((i) => m[i] * v[0] + m[i + 3] * v[1] + m[i + 6] * v[2]);
  const multiply = (a, b) => [0, 3, 6].flatMap((i) => rotatePoint(a, b.slice(i, i + 3)));
  function orientation([x, y, z]) {
    const pitchMatrix = [1, 0, 0, 0, Math.cos(x), Math.sin(x), 0, -Math.sin(x), Math.cos(x)];
    const yawMatrix = [Math.cos(y), 0, -Math.sin(y), 0, 1, 0, Math.sin(y), 0, Math.cos(y)];
    const rollMatrix = [Math.cos(z), Math.sin(z), 0, -Math.sin(z), Math.cos(z), 0, 0, 0, 1];
    return multiply(rollMatrix, multiply(pitchMatrix, yawMatrix));
  }

  // The pose that puts a point of the helmet dead center, a given distance from the camera.
  function closeUpPose(scale, point, rotation, fromCamera) {
    const placed = rotatePoint(orientation(rotation), point).map((value) => value * scale);
    return {
      position: [-placed[0], -placed[1], MOTION.distance - fromCamera - placed[2]],
      rotation,
    };
  }

  // Where the current move wants the helmet, or null when there is no move. Each move fades in and out through
  // its strength, so the roaming pose takes over again without a jump. A loop or a spin is a separate full turn
  // added as is: it ends at a whole turn, which looks the same as none, so it never has to unwind.
  const NO_SPIN = [0, 0, 0];
  function talkMovePose(roaming, layout, seconds) {
    const current = talkMoveProgress(seconds);
    if (current === null) return null;
    const { progress, strength } = current;
    const side = talkMove.side;
    const turn = side * FULL_TURN * easeInOut(progress);
    if (talkMove.kind === "eye") {
      const eye = [side * LEFT_EYE_CENTER[0], LEFT_EYE_CENTER[1], LEFT_EYE_CENTER[2]];
      return { strength, spin: NO_SPIN, ...closeUpPose(layout.scale, eye, [MOTION.eyePitch, -side * MOTION.eyeYaw, 0], MOTION.eyeDistance) };
    }
    if (talkMove.kind === "loopZoom") {
      return { strength, spin: [turn, 0, 0], ...closeUpPose(layout.scale, [0, 0, 0], [MOTION.pitch, side * MOTION.yaw, 0], MOTION.loopZoomDistance) };
    }
    if (talkMove.kind === "flyBy") {
      const across = side * (1 - 2 * progress) * MOTION.flyByReach;
      return {
        strength,
        spin: NO_SPIN,
        position: [across, roaming.position[1], MOTION.flyByClosest],
        rotation: [MOTION.pitch, -side * MOTION.flyByYaw, side * MOTION.flyByBank * Math.sin(Math.PI * progress)],
      };
    }
    return {
      strength,
      spin: [0, turn, 0],
      position: [roaming.position[0], roaming.position[1], roaming.position[2] - MOTION.retreatDepth],
      rotation: roaming.rotation,
    };
  }

  // Now and then a dart ends in a trick: a full spin, a loop, or a barrel roll. Only while quiet, with no move
  // running, so a trick never stacks on a move's own turn.
  function trickTurn(seconds) {
    if (!dart.hasTrick) return [0, 0, 0];
    const progress = (seconds - dart.start) / MOTION.trickSeconds;
    if (progress <= 0 || progress >= 1) return [0, 0, 0];
    const axis = TRICK_AXES[Math.floor(seeded(dart.index * 2.3) * TRICK_AXES.length)];
    const direction = seeded(dart.index * 4.1) < 0.5 ? -1 : 1;
    return TRICK_AXES.map((index) => index === axis ? direction * FULL_TURN * easeInOut(progress) : 0);
  }
  const isTricking = (seconds) => trickTurn(seconds).some((turn) => turn !== 0);

  // x and y are shares of the room the view leaves around the helmet; z is model units toward the camera.
  function dartTarget(index) {
    const { side, up, depth } = MOTION.dartReach;
    return [(seeded(index) * 2 - 1) * side, (seeded(index + 0.37) * 2 - 1) * up, (seeded(index + 0.71) * 2 - 1) * depth, seeded(index + 0.53) * 2 - 1];
  }

  function dartInterval(index) {
    const [shortest, longest] = MOTION.dartEverySeconds;
    return shortest + seeded(index * 3.3) * (longest - shortest);
  }

  // Time spent hidden doesn't count: a view shown again starts its next dart now instead of catching up.
  let dart = { index: 0, start: 0, next: dartInterval(0), hasTrick: false };
  function advanceDart(seconds) {
    if (seconds - dart.next > MOTION.dartEverySeconds[1]) dart.next = seconds;
    while (seconds >= dart.next) {
      const index = dart.index + 1;
      const isQuiet = talkClock === 0 && talk < QUIET_TALK && talkMoveProgress(seconds) === null;
      const hasTrick = isQuiet && seeded(index * 5.9) < MOTION.trickChance;
      dart = { index, start: dart.next, next: dart.next + dartInterval(index), hasTrick };
    }
  }

  // How much of the last dart is still left to travel: 1 at its start, then a damped spring that overshoots a little.
  function dartLeft(age) {
    const natural = Math.sqrt(MOTION.dartStiffness);
    const dampingRatio = MOTION.dartDamping / (2 * natural);
    const damped = natural * Math.sqrt(Math.max(0.0001, 1 - dampingRatio * dampingRatio));
    return Math.exp(-dampingRatio * natural * age) * (Math.cos(damped * age) + (dampingRatio * natural / damped) * Math.sin(damped * age));
  }

  // How fast the dart is moving, about 1 at its fastest: 0 at the start and as it settles, so the head turns
  // toward where it heads without snapping when a new dart begins.
  function dartSpeed(age) {
    const travelled = dartLeft(age) - dartLeft(age + SPEED_SAMPLE_SECONDS);
    return travelled / SPEED_SAMPLE_SECONDS / Math.sqrt(MOTION.dartStiffness) * Math.E;
  }

  // The scene lives above the ticker strip. Big text centers there too.
  const sceneHeight = () => Math.max(0, height - STRIP_HEIGHT);
  const aboveStrip = (options) => {
    const ratio = height > 0 ? sceneHeight() / height : 1;
    const { maxHeight = 0.3, ...rest } = options || {};
    return { ...rest, centerY: ratio / 2, maxHeight: maxHeight * ratio };
  };

  // The helmet shrinks to fit a small view, and roams the room left around it.
  function helmetLayout() {
    const unitsPerPixel = MOTION.distance / (VIEWER_FOCAL_PER_SHORT_SIDE / 2 * Math.min(width, height));
    const heightFit = HELMET_HEIGHT_SHARE * sceneHeight() * unitsPerPixel / (2 * HELMET_HALF_HEIGHT);
    const widthFit = HELMET_WIDTH_SHARE * width * unitsPerPixel / (2 * HELMET_HALF_WIDTH);
    const scale = Math.min(1, heightFit, widthFit);
    return {
      scale,
      unitsPerPixel,
      roomX: Math.max(0, width / 2 * unitsPerPixel - HELMET_HALF_WIDTH * scale),
      roomY: Math.max(0, sceneHeight() / 2 * unitsPerPixel - HELMET_HALF_HEIGHT * scale),
      centerY: STRIP_HEIGHT / 2 * unitsPerPixel,
    };
  }

  function helmetPose(seconds, layout, event) {
    const from = dartTarget(dart.index - 1), to = dartTarget(dart.index);
    const left = dartLeft(seconds - dart.start);
    const [shareX, shareY, depth, facing] = to.map((value, axis) => value + (from[axis] - value) * left);
    const heading = Math.max(-MOTION.maxHeading, Math.min(MOTION.maxHeading, (to[0] - from[0]) * dartSpeed(seconds - dart.start)));
    const yaw = MOTION.yaw * facing + MOTION.yawSway * Math.sin(seconds * MOTION.yawSwaySpeed) + MOTION.facingFollow * heading;
    const pitch = MOTION.pitch + MOTION.pitchSway * Math.sin(seconds * MOTION.pitchSwaySpeed);
    const trick = trickTurn(seconds);
    const jawFlap = MOTION.jawOpen * Math.max(0, Math.sin(seconds * MOTION.jawSpeed)) * (0.55 + 0.45 * Math.sin(seconds * MOTION.jawBeatSpeed));
    const wave = dollyWave();
    const idleDrift = -MOTION.idleDriftBack * (0.5 + 0.5 * Math.sin(seconds * MOTION.idleDriftSpeed));
    const towardCamera = depth + blend(idleDrift, blend(MOTION.dollyFarthest, MOTION.dollyNearest, wave), talk);
    // Scaled by depth, so coming closer grows the helmet without sliding it across the view.
    const perspective = (MOTION.distance - towardCamera) / MOTION.distance;
    const isShaking = event !== null && event.kind === "error" && event.age < ERROR_FLASH_SECONDS;
    const shake = () => isShaking ? (Math.random() - 0.5) * 2 * MOTION.errorShake : 0;
    const bob = MOTION.bobHeight * Math.sin(seconds * MOTION.bobSpeed);
    const roaming = {
      position: [
        (shareX * layout.roomX) * perspective,
        (shareY * layout.roomY + layout.centerY + bob) * perspective,
        towardCamera,
      ],
      rotation: [pitch, yaw, 0],
    };
    const move = talkMovePose(roaming, layout, seconds) ?? { strength: 0, spin: NO_SPIN, ...roaming };
    const moveShare = talk * move.strength;
    return {
      position: roaming.position.map((value, axis) => blend(value, move.position[axis], moveShare) + (axis < 2 ? shake() : 0)),
      rotation: roaming.rotation.map((value, axis) => blend(value, move.rotation[axis], moveShare) + move.spin[axis] + trick[axis] + (axis === 2 ? shake() : 0)),
      scale: layout.scale,
      distance: MOTION.distance,
      jaw: MOTION.idleJaw + (jawFlap - MOTION.idleJaw) * talk,
      moveShare,
    };
  }

  function motionStage(seconds, pose) {
    if (pose !== null && pose.moveShare > 0.5) return talkMove.kind;
    if (isTricking(seconds)) return "trick";
    if (talk > 0.5) return "talk";
    return seconds - dart.start < DART_SETTLED_SECONDS ? "dart" : "hover";
  }

  function drawHelmet(seconds, event) {
    if (helmetCanvas.width !== canvas.width || helmetCanvas.height !== canvas.height) {
      helmetCanvas.width = canvas.width;
      helmetCanvas.height = canvas.height;
    }
    const layout = helmetLayout();
    const pose = helmetPose(seconds, layout, event);
    try {
      helmet.draw(pose);
    } catch {
      helmet = null;
      helmetCanvas.style.display = "none";
      return null;
    }
    return pose;
  }

  function draw(seconds, event) {
    easeTalk(seconds);
    advanceDart(seconds);
    advanceTalkMove(seconds);
    const pose = helmet === null ? null : drawHelmet(seconds, event);
    stageLabel.textContent = motionStage(seconds, pose);
    clockLabel.textContent = "t+" + (seconds % 1000).toFixed(2).padStart(6, "0");
  }

  // Djaunt's half of each bit. ERROR shows here on odd beats and in the Core view on even ones. During HACK, Djaunt
  // decrypts, then slams the big line that Core answers. During DEFENSE, Djaunt shouts the alert and the blocking
  // line, counts the shield up while Core shouts, then slams the win line that Core answers.
  const DJAUNT_ERROR_BEAT = 1;
  function drawEvent(seconds, event) {
    drawDjauntEvent(seconds, event);
    if (STRIP_HEIGHT > 0) drawTicker(seconds, event, height - STRIP_HEIGHT, STRIP_HEIGHT);
  }

  function drawDjauntEvent(seconds, event) {
    if (event === null) return;
    const light = shade(rgbOf(palette.matrix), 1.6);
    if (event.kind === "error" && event.age < ERROR_FLASH_SECONDS) {
      if (errorBeatShows(event, DJAUNT_ERROR_BEAT)) drawBigText("ERROR", palette.alert, aboveStrip());
      stageLabel.textContent = "fault";
      clockLabel.textContent = "err " + Math.floor(Math.random() * 0xffff).toString(16).toUpperCase().padStart(4, "0");
    } else if (event.kind === "error") {
      drawBigText("REBOOTING" + ".".repeat(1 + Math.floor(event.age * 6) % 3), palette.dim, aboveStrip({ maxHeight: 0.12, alpha: event.strength }));
      stageLabel.textContent = "reboot";
    } else if (event.kind === "defense") {
      const percent = defensePercent(event);
      if (event.beat === 0) {
        if (Math.floor(event.age * 6) % 3 !== 2) drawBigText(event.lines[0], palette.alert, aboveStrip({ maxHeight: 0.3 }));
        stageLabel.textContent = "alert";
      } else if (event.beat === 1) {
        drawBigText(event.lines[1], palette.warning, aboveStrip({ maxHeight: 0.26 }));
        stageLabel.textContent = "blocking";
      } else if (event.beat === 2) {
        drawBigText(percent + "%", palette.warning, aboveStrip({ maxHeight: 0.5, scale: 1 + 0.06 * Math.sin(event.age * 40) }));
        stageLabel.textContent = "holding";
      } else {
        const slam = clamp01(event.beatAge / 0.15);
        drawBigText(event.lines[3], shade(rgbOf(palette.shield), 1.3), aboveStrip({ scale: 1 + 0.8 * (1 - slam), maxHeight: 0.3, alpha: event.strength }));
        stageLabel.textContent = "secure";
      }
      clockLabel.textContent = "shield " + String(percent).padStart(3, "0") + "%";
    } else if (event.age < HACK_REVEAL_SECONDS) {
      stageLabel.textContent = "decrypting" + (Math.floor(event.age * 4) % 2 === 0 ? "_" : " ");
      clockLabel.textContent = "key " + Math.floor(Math.random() * 0xffffff).toString(16).toUpperCase().padStart(6, "0");
    } else {
      const slam = clamp01((event.age - HACK_REVEAL_SECONDS) / 0.15);
      if (slam < 1) tint("#fff", 0.5 * (1 - slam));
      drawBigText(event.phrases[0], light, aboveStrip({ scale: 1 + 0.8 * (1 - slam), maxHeight: 0.3, alpha: event.strength }));
      stageLabel.textContent = "breached";
      clockLabel.textContent = "root";
    }
  }
`;
