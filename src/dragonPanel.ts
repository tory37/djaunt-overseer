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
    facingFollow: 0.9, idleYawSway: 0.35, idleYawSwaySpeed: 0.7,
    idleJaw: 0.04, jawSpeed: 11, jawOpen: 0.9, jawBeatSpeed: 3.7,
    lungeEverySeconds: 0.85, lungeDistance: 3.2, lungeSharpness: 6, talkingSwayShare: 0.4,
    talkEaseSeconds: 0.35, errorShake: 0.1,
  };
  const HELMET_HALF_WIDTH = 0.95;
  const HELMET_HALF_HEIGHT = 1.05;
  const HELMET_HEIGHT_SHARE = 0.55;
  const HELMET_WIDTH_SHARE = 0.6;
  // viewer.js sets its focal length to 4.4 times the canvas's short side.
  const VIEWER_FOCAL_PER_SHORT_SIDE = 4.4;
  const DART_SETTLED_SECONDS = 0.8;
  const TINT_BURST_SECONDS = 0.8;
  const GLOW_REACH = 1.6;

  // Without WebGL 2 (an old GPU, or a test page) there is no helmet, and the rest of the view runs as usual.
  let helmet = null;
  if (window.HelmetViewer !== undefined) {
    window.HelmetViewer.create(helmetCanvas).then((viewer) => { helmet = viewer; }, () => { helmet = null; });
  }

  let isWorking = false, talk = 0, lastSeconds = null;
  window.addEventListener("message", (message) => {
    const data = message.data;
    if (!data || data.type !== "working") return;
    isWorking = data.isWorking === true;
    agentLabel.textContent = isWorking ? "agent working" : "agent idle";
  });

  // Talking eases in and out, so the jaw and the lunges never snap.
  function easeTalk(seconds) {
    const elapsed = lastSeconds === null ? 0 : Math.min(0.25, Math.max(0, seconds - lastSeconds));
    lastSeconds = seconds;
    talk += ((isWorking ? 1 : 0) - talk) * (1 - Math.exp(-elapsed / MOTION.talkEaseSeconds));
  }

  let tintIndex = 0, tintBurstStart = -1;
  onTint((index, isBurst) => {
    tintIndex = index;
    tintBurstStart = isBurst ? null : -1;
  });

  const seeded = (seed) => { const wave = Math.sin(seed * 127.1 + 311.7) * 43758.5453; return wave - Math.floor(wave); };

  // x and y are shares of the room the view leaves around the helmet; z is model units toward the camera.
  function dartTarget(index) {
    const { side, up, depth } = MOTION.dartReach;
    return [(seeded(index) * 2 - 1) * side, (seeded(index + 0.37) * 2 - 1) * up, (seeded(index + 0.71) * 2 - 1) * depth];
  }

  function dartInterval(index) {
    const [shortest, longest] = MOTION.dartEverySeconds;
    return shortest + seeded(index * 3.3) * (longest - shortest);
  }

  // Time spent hidden doesn't count: a view shown again starts its next dart now instead of catching up.
  let dart = { index: 0, start: 0, next: dartInterval(0) };
  function advanceDart(seconds) {
    if (seconds - dart.next > MOTION.dartEverySeconds[1]) dart.next = seconds;
    while (seconds >= dart.next) {
      const index = dart.index + 1;
      dart = { index, start: dart.next, next: dart.next + dartInterval(index) };
    }
  }

  // How much of the last dart is still left to travel: 1 at its start, then a damped spring that overshoots a little.
  function dartLeft(age) {
    const natural = Math.sqrt(MOTION.dartStiffness);
    const dampingRatio = MOTION.dartDamping / (2 * natural);
    const damped = natural * Math.sqrt(Math.max(0.0001, 1 - dampingRatio * dampingRatio));
    return Math.exp(-dampingRatio * natural * age) * (Math.cos(damped * age) + (dampingRatio * natural / damped) * Math.sin(damped * age));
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
    const [shareX, shareY, depth] = to.map((value, axis) => value + (from[axis] - value) * left);
    const heading = (to[0] - from[0]) * left;
    const sway = MOTION.idleYawSway * Math.sin(seconds * MOTION.idleYawSwaySpeed) + MOTION.facingFollow * heading;
    const swayShare = 1 - (1 - MOTION.talkingSwayShare) * talk;
    const jawFlap = MOTION.jawOpen * Math.max(0, Math.sin(seconds * MOTION.jawSpeed)) * (0.55 + 0.45 * Math.sin(seconds * MOTION.jawBeatSpeed));
    const lunge = talk * Math.pow(Math.max(0, Math.sin(seconds * Math.PI / MOTION.lungeEverySeconds)), MOTION.lungeSharpness);
    const towardCamera = depth + lunge * MOTION.lungeDistance;
    // Scaled by depth, so coming closer grows the helmet without sliding it across the view.
    const perspective = (MOTION.distance - towardCamera) / MOTION.distance;
    const isShaking = event !== null && event.kind === "error" && event.age < ERROR_FLASH_SECONDS;
    const shake = () => isShaking ? (Math.random() - 0.5) * 2 * MOTION.errorShake : 0;
    const bob = MOTION.bobHeight * Math.sin(seconds * MOTION.bobSpeed);
    return {
      position: [
        (shareX * layout.roomX + shake()) * perspective,
        (shareY * layout.roomY + layout.centerY + bob + shake()) * perspective,
        towardCamera,
      ],
      rotation: [MOTION.pitch, MOTION.yaw + sway * swayShare, shake()],
      scale: layout.scale,
      distance: MOTION.distance,
      jaw: MOTION.idleJaw + (jawFlap - MOTION.idleJaw) * talk,
    };
  }

  // Core's tint lights the backdrop behind the helmet, brighter for a moment when its globe bursts.
  let shownGlow = "";
  function lightBackdrop(seconds, pose, layout, event) {
    if (tintBurstStart === null) tintBurstStart = seconds;
    const burstAge = tintBurstStart < 0 ? 1 : (seconds - tintBurstStart) / TINT_BURST_SECONDS;
    if (burstAge >= 1) tintBurstStart = -1;
    const color = event === null ? tints()[tintIndex].ring : palette.accent;
    const strength = Math.round(22 + 10 * talk + 40 * Math.max(0, 1 - burstAge));
    const pixelsPerUnit = MOTION.distance / (MOTION.distance - pose.position[2]) / layout.unitsPerPixel;
    const centerX = Math.round(width / 2 + pose.position[0] * pixelsPerUnit);
    const centerY = Math.round(height / 2 - pose.position[1] * pixelsPerUnit);
    const radius = Math.round(GLOW_REACH * HELMET_HALF_HEIGHT * layout.scale * pixelsPerUnit);
    const glow = "radial-gradient(circle at " + centerX + "px " + centerY + "px, color-mix(in srgb, " + color + " " + strength + "%, transparent), transparent " + radius + "px)";
    if (glow === shownGlow) return;
    shownGlow = glow;
    helmetCanvas.style.background = glow;
  }

  function motionStage(seconds) {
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
      return;
    }
    lightBackdrop(seconds, pose, layout, event);
  }

  function draw(seconds, event) {
    easeTalk(seconds);
    advanceDart(seconds);
    if (helmet !== null) drawHelmet(seconds, event);
    stageLabel.textContent = motionStage(seconds);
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
