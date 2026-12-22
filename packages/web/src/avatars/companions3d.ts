import * as THREE from "three";
import type { AgentAvatarId } from "./catalog.ts";

export type CompanionMood =
  | "idle"
  | "working"
  | "thinking"
  | "coding"
  | "browsing"
  | "listening"
  | "away"
  | "celebrate";

export interface CompanionFrameContext {
  dt: number;
  elapsed: number;
  mood: CompanionMood;
  gazeX: number;
  gazeY: number;
  blink: number;
  hopY: number;
  squash: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
}

export interface CompanionRig {
  root: THREE.Group;
  update: (ctx: CompanionFrameContext) => void;
  dispose: () => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t, 0, 1);
}

/** Shared tactile PBR material helpers tuned for RoomEnvironment IBL studio lighting. */
function ceramicMat(color: number, roughness = 0.28, clearcoat = 0.45): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness,
    metalness: 0.04,
    clearcoat,
    clearcoatRoughness: 0.22,
  });
}

function clayMat(color: number, roughness = 0.68): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness,
    metalness: 0.02,
    clearcoat: 0.08,
    clearcoatRoughness: 0.55,
  });
}

function metalMat(color: number, roughness = 0.3, metalness = 0.86): THREE.MeshPhysicalMaterial {
  return new THREE.MeshPhysicalMaterial({
    color,
    roughness,
    metalness,
    clearcoat: 0.25,
    clearcoatRoughness: 0.25,
  });
}

function emissiveMat(color: number, intensity = 1.4): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: intensity,
    roughness: 0.2,
    metalness: 0.05,
  });
}

function createRoundedBoxGeometry(w: number, h: number, d: number, r: number): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  const hw = w / 2 - r;
  const hh = h / 2 - r;
  shape.moveTo(-hw, -h / 2);
  shape.lineTo(hw, -h / 2);
  shape.quadraticCurveTo(w / 2, -h / 2, w / 2, -hh);
  shape.lineTo(w / 2, hh);
  shape.quadraticCurveTo(w / 2, h / 2, hw, h / 2);
  shape.lineTo(-hw, h / 2);
  shape.quadraticCurveTo(-w / 2, h / 2, -w / 2, hh);
  shape.lineTo(-w / 2, -hh);
  shape.quadraticCurveTo(-w / 2, -h / 2, -hw, -h / 2);

  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.02, d - r * 1.4),
    bevelEnabled: true,
    bevelSegments: 5,
    steps: 1,
    bevelSize: r * 0.7,
    bevelThickness: r * 0.7,
  });
  geom.center();
  return geom;
}

/** Creates a translucent floating holographic mini-keyboard prop that rises when coding/working. */
function createHoloKeyboard(accentHex: number): { group: THREE.Group; update: (t: number, active: boolean, dt: number) => void } {
  const group = new THREE.Group();
  group.position.set(0, -0.58, 0.72);
  group.rotation.x = -0.35;

  const baseMat = new THREE.MeshStandardMaterial({
    color: accentHex,
    emissive: accentHex,
    emissiveIntensity: 0.45,
    transparent: true,
    opacity: 0,
    roughness: 0.2,
    side: THREE.DoubleSide,
  });
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.025, 0.34), baseMat);
  group.add(base);

  const keyMats: THREE.MeshStandardMaterial[] = [];
  const keyGeo = new THREE.BoxGeometry(0.11, 0.02, 0.09);
  for (let row = 0; row < 2; row += 1) {
    for (let col = 0; col < 5; col += 1) {
      const km = new THREE.MeshStandardMaterial({
        color: accentHex,
        emissive: accentHex,
        emissiveIntensity: 0.85,
        transparent: true,
        opacity: 0,
      });
      keyMats.push(km);
      const key = new THREE.Mesh(keyGeo, km);
      key.position.set((col - 2) * 0.145, 0.024, (row - 0.5) * 0.13);
      group.add(key);
    }
  }

  let alpha = 0;
  return {
    group,
    update(t: number, active: boolean, dt: number) {
      alpha = lerp(alpha, active ? 1 : 0, dt * 8);
      group.visible = alpha > 0.02;
      if (!group.visible) return;
      group.position.y = -0.66 + alpha * 0.14 + Math.sin(t * 3.5) * 0.015;
      baseMat.opacity = alpha * 0.28;
      const litKey = Math.floor(t * 14) % keyMats.length;
      for (let i = 0; i < keyMats.length; i += 1) {
        const km = keyMats[i]!;
        km.opacity = alpha * (i === litKey ? 0.95 : 0.42);
        km.emissiveIntensity = i === litKey ? 2.1 : 0.65;
      }
    },
  };
}

/** 1. MILO — Retro Hardware Mini-Terminal Bot with Live 60 FPS CanvasTexture CRT Face */
function buildMilo(): CompanionRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  // Vintage cream-sage beveled chassis
  const chassisMat = ceramicMat(0xe5e8df, 0.34, 0.25);
  const chassis = new THREE.Mesh(createRoundedBoxGeometry(1.16, 1.24, 0.78, 0.14), chassisMat);
  bodyGroup.add(chassis);

  // Dark sage inner CRT bezel
  const bezel = new THREE.Mesh(createRoundedBoxGeometry(0.92, 0.68, 0.12, 0.07), clayMat(0x283a34, 0.52));
  bezel.position.set(0, 0.16, 0.36);
  bodyGroup.add(bezel);

  // Live 2D CanvasTexture for expressive CRT screen
  const screenCanvas = document.createElement("canvas");
  screenCanvas.width = 256;
  screenCanvas.height = 176;
  const sctx = screenCanvas.getContext("2d");
  const screenTex = new THREE.CanvasTexture(screenCanvas);
  screenTex.colorSpace = THREE.SRGBColorSpace;

  const screenMat = new THREE.MeshStandardMaterial({
    map: screenTex,
    emissiveMap: screenTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.9,
    roughness: 0.14,
    metalness: 0.05,
  });
  const screenMesh = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.57), screenMat);
  screenMesh.position.set(0, 0.16, 0.432);
  bodyGroup.add(screenMesh);

  // Floppy slot + hardware buttons + blinking status LED
  const slot = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.055, 0.06), clayMat(0x3f4f48, 0.6));
  slot.position.set(-0.22, -0.34, 0.38);
  bodyGroup.add(slot);

  const btnOrange = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.06, 20), ceramicMat(0xd96b43, 0.32, 0.35));
  btnOrange.rotation.x = Math.PI / 2;
  btnOrange.position.set(0.24, -0.34, 0.39);
  bodyGroup.add(btnOrange);

  const btnGreen = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.06, 20), ceramicMat(0x2f8f6b, 0.32, 0.35));
  btnGreen.rotation.x = Math.PI / 2;
  btnGreen.position.set(0.39, -0.31, 0.39);
  bodyGroup.add(btnGreen);

  const ledMat = emissiveMat(0x34d399, 1.8);
  const led = new THREE.Mesh(new THREE.SphereGeometry(0.032, 14, 14), ledMat);
  led.position.set(-0.36, -0.46, 0.39);
  bodyGroup.add(led);

  // Side ventilation ridges
  const ventMat = clayMat(0x9ea99f, 0.65);
  for (let i = 0; i < 3; i += 1) {
    const vL = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.04, 0.32), ventMat);
    vL.position.set(-0.585, 0.24 - i * 0.11, 0);
    bodyGroup.add(vL);
    const vR = vL.clone();
    vR.position.x = 0.585;
    bodyGroup.add(vR);
  }

  // Articulated stubby hardware arms
  const armMat = clayMat(0x63756c, 0.55);
  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(-0.6, -0.1, 0.05);
  const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.24, 8, 12), armMat);
  leftArm.position.set(-0.1, -0.1, 0.08);
  leftArm.rotation.z = 0.55;
  leftArmPivot.add(leftArm);
  bodyGroup.add(leftArmPivot);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(0.6, -0.1, 0.05);
  const rightArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.24, 8, 12), armMat);
  rightArm.position.set(0.1, -0.1, 0.08);
  rightArm.rotation.z = -0.55;
  rightArmPivot.add(rightArm);
  bodyGroup.add(rightArmPivot);

  // Tiny feet
  const footMat = clayMat(0x52635b, 0.58);
  const leftFoot = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.1, 8, 12), footMat);
  leftFoot.position.set(-0.26, -0.68, 0.02);
  bodyGroup.add(leftFoot);
  const rightFoot = leftFoot.clone();
  rightFoot.position.x = 0.26;
  bodyGroup.add(rightFoot);

  const holo = createHoloKeyboard(0x34d399);
  root.add(holo.group);

  function drawCrtFace(ctx: CompanionFrameContext) {
    if (!sctx) return;
    const w = screenCanvas.width;
    const h = screenCanvas.height;
    const { elapsed: t, mood, gazeX, gazeY, blink } = ctx;

    // Deep phosphor CRT backdrop
    sctx.fillStyle = "#10211c";
    sctx.fillRect(0, 0, w, h);

    // Subtle scanlines
    sctx.fillStyle = "rgba(94, 234, 212, 0.055)";
    for (let y = 0; y < h; y += 5) {
      sctx.fillRect(0, y, w, 1.5);
    }

    const eyeCol =
      mood === "away"
        ? "#fbbf24"
        : mood === "browsing"
          ? "#7dd3fc"
          : mood === "coding" || mood === "working"
            ? "#6ee7b7"
            : "#5eead4";

    sctx.save();
    sctx.translate(w / 2, h / 2);
    sctx.strokeStyle = eyeCol;
    sctx.fillStyle = eyeCol;
    sctx.shadowColor = eyeCol;
    sctx.shadowBlur = 14;
    sctx.lineCap = "round";
    sctx.lineJoin = "round";

    const gx = gazeX * 22;
    const gy = gazeY * 14;

    if (mood === "listening") {
      // Live voice equalizer
      sctx.lineWidth = 7;
      sctx.beginPath();
      for (let i = 0; i < 9; i += 1) {
        const u = (i / 8) * 2 - 1;
        const bx = u * 82;
        const env = 1 - Math.abs(u) * 0.55;
        const amp = (14 + 44 * Math.abs(Math.sin(t * 8 + i * 0.85))) * env;
        sctx.moveTo(bx, -amp);
        sctx.lineTo(bx, amp);
      }
      sctx.stroke();
    } else if (mood === "celebrate") {
      sctx.lineWidth = 10;
      [-48, 48].forEach((ox) => {
        sctx.beginPath();
        sctx.arc(ox + gx * 0.4, gy + 8, 22, Math.PI * 1.15, Math.PI * 1.85);
        sctx.stroke();
      });
      // Happy mouth
      sctx.lineWidth = 6;
      sctx.beginPath();
      sctx.arc(gx * 0.3, gy + 24, 16, 0.2, Math.PI - 0.2);
      sctx.stroke();
    } else if (mood === "coding" || mood === "working") {
      // Focused narrowed eyes + scrolling code bars
      [-48, 48].forEach((ox) => {
        const eh = Math.max(5, 22 * (1 - blink * 0.85));
        sctx.beginPath();
        sctx.roundRect(ox + gx - 24, gy - 18 - eh / 2, 48, eh, 10);
        sctx.fill();
      });
      sctx.shadowBlur = 4;
      sctx.globalAlpha = 0.65;
      for (let i = 0; i < 3; i += 1) {
        const lw = 34 + ((i * 19 + Math.floor(t * 6) * 13) % 44);
        const lx = -74 + ((t * 48 + i * 37) % 86);
        sctx.fillRect(lx, 26 + i * 14, lw, 5);
      }
    } else if (mood === "browsing") {
      const scan = ((t * 1.45) % 1) * 2 - 1;
      [-46, 46].forEach((ox) => {
        sctx.beginPath();
        sctx.ellipse(ox + scan * 28, gy, 18, Math.max(4, 22 * (1 - blink * 0.9)), 0, 0, Math.PI * 2);
        sctx.fill();
      });
    } else if (mood === "away") {
      // Curious raised eyebrow look
      sctx.beginPath();
      sctx.ellipse(-48 + gx, gy + 2, 16, Math.max(4, 20 * (1 - blink * 0.9)), 0, 0, Math.PI * 2);
      sctx.fill();
      sctx.beginPath();
      sctx.ellipse(48 + gx, gy - 6, 19, Math.max(4, 24 * (1 - blink * 0.9)), 0, 0, Math.PI * 2);
      sctx.fill();
      sctx.lineWidth = 6;
      sctx.beginPath();
      sctx.arc(48 + gx, gy - 16, 26, Math.PI * 1.2, Math.PI * 1.75);
      sctx.stroke();
    } else if (mood === "thinking") {
      sctx.beginPath();
      sctx.ellipse(-46 + gx + 10, gy - 16, 18, Math.max(4, 20 * (1 - blink * 0.9)), 0, 0, Math.PI * 2);
      sctx.fill();
      sctx.beginPath();
      sctx.ellipse(46 + gx + 10, gy - 18, 18, Math.max(4, 12 * (1 - blink * 0.9)), 0, 0, Math.PI * 2);
      sctx.fill();
    } else {
      // Calm friendly eyes + gentle micro-smile
      [-48, 48].forEach((ox) => {
        const eh = Math.max(5, 34 * (1 - blink * 0.9));
        sctx.beginPath();
        sctx.roundRect(ox + gx - 16, gy - 8 - eh / 2, 32, eh, 14);
        sctx.fill();
      });
      sctx.lineWidth = 5;
      sctx.beginPath();
      sctx.arc(gx * 0.5, gy + 24, 12, 0.25, Math.PI - 0.25);
      sctx.stroke();
    }
    sctx.restore();
    screenTex.needsUpdate = true;
  }

  return {
    root,
    update(ctx) {
      const { elapsed: t, mood, hopY, squash, headYaw, headPitch, headRoll, dt } = ctx;
      const hover = Math.sin(t * 2.0) * 0.045 + hopY;
      bodyGroup.position.y = hover;
      const invSq = 1 / Math.sqrt(Math.max(0.76, squash));
      bodyGroup.scale.set(invSq, Math.max(0.76, squash), invSq);
      bodyGroup.rotation.set(headPitch * 0.65, headYaw * 0.85, headRoll * 0.7);

      const isCoding = mood === "coding" || mood === "working";
      if (isCoding) {
        leftArmPivot.rotation.set(-0.85 + Math.sin(t * 17) * 0.22, 0.35, -0.15);
        rightArmPivot.rotation.set(-0.85 + Math.cos(t * 17) * 0.22, -0.35, 0.15);
      } else if (mood === "away") {
        leftArmPivot.rotation.set(-0.3, 0, -1.6 + Math.sin(t * 8.5) * 0.35);
        rightArmPivot.rotation.set(0, 0, 0.1);
      } else if (mood === "celebrate") {
        leftArmPivot.rotation.set(0, 0, -1.9 + Math.sin(t * 12) * 0.2);
        rightArmPivot.rotation.set(0, 0, 1.9 - Math.sin(t * 12) * 0.2);
      } else {
        leftArmPivot.rotation.set(0, 0, Math.sin(t * 2.0) * 0.06);
        rightArmPivot.rotation.set(0, 0, -Math.sin(t * 2.0) * 0.06);
      }

      // LED blink
      const blinkOn = isCoding ? Math.sin(t * 16) > 0 : mood === "away" ? Math.sin(t * 7) > 0 : true;
      ledMat.emissive.setHex(mood === "away" ? 0xf59e0b : 0x34d399);
      ledMat.emissiveIntensity = blinkOn ? 2.1 : 0.2;

      holo.update(t, isCoding, dt);
      drawCrtFace(ctx);
    },
    dispose() {
      screenTex.dispose();
    },
  };
}

/** 2. KIBO — Porcelain & Sage Ceramic Spirit Fox with Articulated Ears & Floating Segmented Tail */
function buildKibo(): CompanionRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const porcelain = ceramicMat(0xf4eee4, 0.26, 0.48);
  const sage = ceramicMat(0x3b7a62, 0.32, 0.38);

  // Porcelain torso
  const torso = new THREE.Mesh(new THREE.SphereGeometry(0.44, 28, 24), porcelain);
  torso.scale.set(0.95, 0.92, 0.88);
  torso.position.set(0, -0.42, 0);
  bodyGroup.add(torso);

  // Sage spirit collar
  const collar = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.068, 14, 28), sage);
  collar.rotation.x = Math.PI / 2 + 0.12;
  collar.position.set(0, -0.14, 0.02);
  bodyGroup.add(collar);

  // Head pivot
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.2, 0.02);
  bodyGroup.add(headPivot);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.56, 32, 26), porcelain);
  head.scale.set(1.06, 0.86, 0.94);
  headPivot.add(head);

  // Forehead sage diamond rune
  const rune = new THREE.Mesh(new THREE.OctahedronGeometry(0.085, 0), sage);
  rune.scale.set(0.75, 1.35, 0.35);
  rune.position.set(0, 0.24, 0.49);
  headPivot.add(rune);

  // Articulated pointed fox ears
  const leftEarPivot = new THREE.Group();
  leftEarPivot.position.set(-0.34, 0.36, -0.02);
  const earOuterGeo = new THREE.ConeGeometry(0.2, 0.56, 16);
  const earInnerGeo = new THREE.ConeGeometry(0.11, 0.38, 12);

  const leftEarOuter = new THREE.Mesh(earOuterGeo, porcelain);
  leftEarOuter.position.y = 0.22;
  const leftEarInner = new THREE.Mesh(earInnerGeo, sage);
  leftEarInner.position.set(0, 0.19, 0.06);
  leftEarPivot.add(leftEarOuter, leftEarInner);
  leftEarPivot.rotation.z = 0.34;
  headPivot.add(leftEarPivot);

  const rightEarPivot = new THREE.Group();
  rightEarPivot.position.set(0.34, 0.36, -0.02);
  const rightEarOuter = new THREE.Mesh(earOuterGeo, porcelain);
  rightEarOuter.position.y = 0.22;
  const rightEarInner = new THREE.Mesh(earInnerGeo, sage);
  rightEarInner.position.set(0, 0.19, 0.06);
  rightEarPivot.add(rightEarOuter, rightEarInner);
  rightEarPivot.rotation.z = -0.34;
  headPivot.add(rightEarPivot);

  // Glowing amber spirit eyes
  const eyeMat = emissiveMat(0xe59235, 1.65);
  const eyeGeo = new THREE.SphereGeometry(0.095, 18, 16);
  const leftEye = new THREE.Mesh(eyeGeo, eyeMat);
  leftEye.position.set(-0.22, -0.01, 0.47);
  leftEye.scale.set(0.95, 1.15, 0.45);
  headPivot.add(leftEye);

  const rightEye = new THREE.Mesh(eyeGeo, eyeMat);
  rightEye.position.set(0.22, -0.01, 0.47);
  rightEye.scale.set(0.95, 1.15, 0.45);
  headPivot.add(rightEye);

  // Ceramic nose
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.052, 14, 12), clayMat(0x3f3630, 0.45));
  nose.scale.set(1.25, 0.85, 0.8);
  nose.position.set(0, -0.15, 0.51);
  headPivot.add(nose);

  // 4-segment floating 3D spirit tail
  const tailSegments: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i += 1) {
    const isTip = i === 3;
    const seg = new THREE.Mesh(
      new THREE.SphereGeometry(0.18 - i * 0.026, 20, 16),
      isTip ? porcelain : sage,
    );
    bodyGroup.add(seg);
    tailSegments.push(seg);
  }

  return {
    root,
    update(ctx) {
      const { elapsed: t, mood, gazeX, gazeY, blink, hopY, squash, headYaw, headPitch, headRoll } = ctx;
      const hover = Math.sin(t * 2.4) * 0.065 + hopY;
      bodyGroup.position.y = hover;
      const invSq = 1 / Math.sqrt(Math.max(0.78, squash));
      bodyGroup.scale.set(invSq, Math.max(0.78, squash), invSq);

      headPivot.rotation.set(headPitch * 0.78, headYaw * 0.9, headRoll * 0.85);

      const earLift = mood === "listening" ? -0.16 : mood === "away" ? 0.14 : Math.sin(t * 1.9) * 0.04;
      leftEarPivot.rotation.z = 0.34 + earLift;
      rightEarPivot.rotation.z = -0.34 - earLift;

      // Eye color + blink + gaze shift
      const eyeHex =
        mood === "listening" ? 0x34d399 : mood === "browsing" ? 0x7cc4fa : mood === "away" ? 0xfbbf24 : 0xe59235;
      eyeMat.color.setHex(eyeHex);
      eyeMat.emissive.setHex(eyeHex);

      const scanX = mood === "browsing" ? (((t * 1.4) % 1) * 2 - 1) * 0.05 : gazeX * 0.04;
      const eyeScaleY = Math.max(0.12, (mood === "celebrate" ? 0.45 : 1.15) * (1 - blink * 0.88));
      leftEye.scale.set(0.95, eyeScaleY, 0.45);
      rightEye.scale.set(0.95, eyeScaleY, 0.45);
      leftEye.position.set(-0.22 + scanX, -0.01 - gazeY * 0.03, 0.47);
      rightEye.position.set(0.22 + scanX, -0.01 - gazeY * 0.03, 0.47);

      // Floating spirit tail wave
      const wagSpeed = mood === "celebrate" ? 11 : mood === "coding" || mood === "working" ? 6.5 : 3.0;
      for (let i = 0; i < tailSegments.length; i += 1) {
        const seg = tailSegments[i]!;
        const wag = Math.sin(t * wagSpeed - i * 0.7) * (0.14 + i * 0.07);
        seg.position.set(0.32 + i * 0.14 + wag * 0.55, -0.45 + i * 0.16 + Math.cos(t * 2.2 - i) * 0.03, -0.36 - i * 0.12);
      }
    },
    dispose() {},
  };
}

/** 3. GIZO — Lacquered Sage & Copper Clockwork Beetle (Wing shells open to reveal golden gears!) */
function buildGizo(): CompanionRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const lacquerSage = ceramicMat(0x376e5c, 0.2, 0.72);
  const copper = metalMat(0xc88844, 0.28, 0.85);
  const brass = metalMat(0xe5b85c, 0.24, 0.9);
  const darkCore = clayMat(0x1f2824, 0.6);

  // Inner dark chassis
  const core = new THREE.Mesh(new THREE.SphereGeometry(0.48, 24, 20), darkCore);
  core.scale.set(0.96, 1.05, 0.85);
  core.position.set(0, -0.1, -0.04);
  bodyGroup.add(core);

  // Glowing golden clockwork gears inside the shell!
  const gearGroup = new THREE.Group();
  gearGroup.position.set(0, -0.05, 0.12);
  bodyGroup.add(gearGroup);

  const gearMat = emissiveMat(0xf7c96b, 1.6);
  const gear1 = new THREE.Group();
  const ring1 = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.032, 10, 24), gearMat);
  gear1.add(ring1);
  for (let i = 0; i < 8; i += 1) {
    const a = (i * Math.PI * 2) / 8;
    const tooth = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, 0.04), gearMat);
    tooth.position.set(Math.cos(a) * 0.28, Math.sin(a) * 0.28, 0);
    tooth.rotation.z = a + Math.PI / 2;
    gear1.add(tooth);
  }
  gearGroup.add(gear1);

  const gear2 = new THREE.Group();
  gear2.position.set(0.16, -0.16, 0.04);
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.025, 8, 18), brass);
  gear2.add(ring2);
  gearGroup.add(gear2);

  // Two hinged lacquered wing shells
  const leftWingPivot = new THREE.Group();
  leftWingPivot.position.set(-0.08, 0.22, 0.02);
  const wingGeo = new THREE.SphereGeometry(0.56, 24, 20, 0, Math.PI, 0, Math.PI);
  const leftWing = new THREE.Mesh(wingGeo, lacquerSage);
  leftWing.scale.set(0.68, 1.02, 0.92);
  leftWing.position.set(-0.24, -0.34, 0.02);
  leftWing.rotation.y = -Math.PI / 2;
  leftWingPivot.add(leftWing);
  bodyGroup.add(leftWingPivot);

  const rightWingPivot = new THREE.Group();
  rightWingPivot.position.set(0.08, 0.22, 0.02);
  const rightWing = new THREE.Mesh(wingGeo, lacquerSage);
  rightWing.scale.set(0.68, 1.02, 0.92);
  rightWing.position.set(0.24, -0.34, 0.02);
  rightWing.rotation.y = Math.PI / 2;
  rightWingPivot.add(rightWing);
  bodyGroup.add(rightWingPivot);

  // Brushed copper head shield
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.34, 0.14);
  bodyGroup.add(headPivot);

  const headShield = new THREE.Mesh(new THREE.SphereGeometry(0.46, 26, 20), copper);
  headShield.scale.set(1.08, 0.68, 0.85);
  headPivot.add(headShield);

  // Twitching brass antennae
  const leftAnt = new THREE.Mesh(new THREE.CapsuleGeometry(0.026, 0.34, 6, 10), brass);
  leftAnt.position.set(-0.26, 0.36, 0.08);
  leftAnt.rotation.z = 0.45;
  headPivot.add(leftAnt);

  const rightAnt = new THREE.Mesh(new THREE.CapsuleGeometry(0.026, 0.34, 6, 10), brass);
  rightAnt.position.set(0.26, 0.36, 0.08);
  rightAnt.rotation.z = -0.45;
  headPivot.add(rightAnt);

  // Warm vintage headlight eyes
  const eyeMat = emissiveMat(0xfff1a8, 1.85);
  const leftEye = new THREE.Mesh(new THREE.SphereGeometry(0.11, 18, 16), eyeMat);
  leftEye.position.set(-0.22, 0.02, 0.34);
  headPivot.add(leftEye);
  const rightEye = leftEye.clone();
  rightEye.position.x = 0.22;
  headPivot.add(rightEye);

  let wingOpen = 0;

  return {
    root,
    update(ctx) {
      const { dt, elapsed: t, mood, blink, hopY, squash, headYaw, headPitch, headRoll } = ctx;
      const hover = Math.sin(t * 2.5) * 0.055 + hopY;
      bodyGroup.position.y = hover;
      const invSq = 1 / Math.sqrt(Math.max(0.78, squash));
      bodyGroup.scale.set(invSq, Math.max(0.78, squash), invSq);
      bodyGroup.rotation.set(headPitch * 0.5, headYaw * 0.75, headRoll * 0.6);

      const shouldOpen = mood === "working" || mood === "coding" || mood === "thinking" || mood === "celebrate";
      wingOpen = lerp(wingOpen, shouldOpen ? 1 : 0, dt * 6.5);
      leftWingPivot.rotation.set(0, -wingOpen * 0.45, -wingOpen * 0.68);
      rightWingPivot.rotation.set(0, wingOpen * 0.45, wingOpen * 0.68);

      gearGroup.visible = wingOpen > 0.04;
      gear1.rotation.z = t * (shouldOpen ? 4.8 : 1.0);
      gear2.rotation.z = -t * (shouldOpen ? 7.2 : 1.5);

      const twitch = Math.sin(t * (mood === "listening" ? 13 : 4.2)) * 0.16;
      leftAnt.rotation.z = 0.45 + twitch;
      rightAnt.rotation.z = -0.45 - twitch;

      const eyeHex =
        mood === "browsing" ? 0x7dd3fc : mood === "listening" ? 0x4ae3b5 : mood === "away" ? 0xfbbf24 : 0xfff1a8;
      eyeMat.color.setHex(eyeHex);
      eyeMat.emissive.setHex(eyeHex);
      const ey = Math.max(0.14, 1 - blink * 0.9);
      leftEye.scale.set(1, ey, 0.7);
      rightEye.scale.set(1, ey, 0.7);
    },
    dispose() {},
  };
}

/** 4. POKO — Living Glazed Terracotta Bonsai Pot (Blooms flowers on completion!) */
function buildPoko(): CompanionRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const terracotta = ceramicMat(0xc46242, 0.42, 0.28);
  const rimTerracotta = ceramicMat(0xd67452, 0.36, 0.32);
  const barkMat = clayMat(0x694933, 0.78);
  const leafMat = clayMat(0x4f8c52, 0.62);
  const leafLightMat = clayMat(0x6da968, 0.58);

  // Sculpted terracotta planter pot via LatheGeometry
  const pts = [
    new THREE.Vector2(0.0, -0.52),
    new THREE.Vector2(0.36, -0.52),
    new THREE.Vector2(0.48, 0.04),
    new THREE.Vector2(0.54, 0.06),
    new THREE.Vector2(0.54, 0.19),
    new THREE.Vector2(0.46, 0.2),
    new THREE.Vector2(0.42, 0.08),
    new THREE.Vector2(0.0, 0.08),
  ];
  const pot = new THREE.Mesh(new THREE.LatheGeometry(pts, 32), terracotta);
  bodyGroup.add(pot);

  const lip = new THREE.Mesh(new THREE.TorusGeometry(0.49, 0.065, 14, 32), rimTerracotta);
  lip.rotation.x = Math.PI / 2;
  lip.position.y = 0.13;
  bodyGroup.add(lip);

  // Dark mossy soil disc
  const soil = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.44, 0.05, 24), clayMat(0x3a2b22, 0.9));
  soil.position.y = 0.11;
  bodyGroup.add(soil);

  // Cute stubby clay feet
  const leftFoot = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 14), terracotta);
  leftFoot.scale.set(1.1, 0.78, 1.25);
  leftFoot.position.set(-0.22, -0.56, 0.06);
  bodyGroup.add(leftFoot);
  const rightFoot = leftFoot.clone();
  rightFoot.position.x = 0.22;
  bodyGroup.add(rightFoot);

  // Carved glowing rune eyes on the front of the pot
  const eyeMat = emissiveMat(0xfff4d6, 1.6);
  const leftEye = new THREE.Mesh(new THREE.SphereGeometry(0.068, 16, 14), eyeMat);
  leftEye.position.set(-0.18, -0.16, 0.44);
  leftEye.scale.set(0.85, 1.12, 0.45);
  bodyGroup.add(leftEye);
  const rightEye = leftEye.clone();
  rightEye.position.x = 0.18;
  bodyGroup.add(rightEye);

  // Bonsai canopy pivot (rustles independently!)
  const canopyPivot = new THREE.Group();
  canopyPivot.position.set(0, 0.14, 0);
  bodyGroup.add(canopyPivot);

  const trunkCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(-0.08, 0.24, 0.02),
    new THREE.Vector3(0.06, 0.5, -0.02),
  ]);
  const trunk = new THREE.Mesh(new THREE.TubeGeometry(trunkCurve, 14, 0.075, 10, false), barkMat);
  canopyPivot.add(trunk);

  // Layered foliage clouds
  const cloudSpecs: Array<[number, number, number, number, boolean]> = [
    [-0.3, 0.46, 0.06, 0.26, false],
    [0.3, 0.44, -0.04, 0.24, false],
    [0.02, 0.68, 0.02, 0.33, true],
    [-0.12, 0.58, 0.16, 0.2, true],
  ];
  for (const [x, y, z, r, bright] of cloudSpecs) {
    const cloud = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 16), bright ? leafLightMat : leafMat);
    cloud.scale.set(1.15, 0.85, 1.05);
    cloud.position.set(x, y, z);
    canopyPivot.add(cloud);
  }

  // Sakura & Gold blossoms that bloom on Celebrate / Listening
  const blossoms: THREE.Group[] = [];
  const blossomCoords: Array<[number, number, number, number]> = [
    [-0.26, 0.58, 0.24, 0xffcfd9],
    [0.26, 0.56, 0.2, 0xfde68a],
    [0.04, 0.84, 0.24, 0xffcfd9],
    [-0.08, 0.48, 0.3, 0xfde68a],
    [0.14, 0.72, -0.22, 0xffcfd9],
  ];
  const centerMat = emissiveMat(0xf59e0b, 1.1);
  for (const [x, y, z, hex] of blossomCoords) {
    const bGroup = new THREE.Group();
    bGroup.position.set(x, y, z);
    const petalMat = ceramicMat(hex, 0.35, 0.2);
    const petal = new THREE.Mesh(new THREE.SphereGeometry(0.072, 12, 10), petalMat);
    petal.scale.set(1.2, 1.2, 0.55);
    const center = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 8), centerMat);
    center.position.z = 0.03;
    bGroup.add(petal, center);
    canopyPivot.add(bGroup);
    blossoms.push(bGroup);
  }

  let bloom = 0.28;

  return {
    root,
    update(ctx) {
      const { dt, elapsed: t, mood, gazeX, blink, hopY, squash, headYaw, headPitch, headRoll } = ctx;
      const hover = Math.sin(t * 2.1) * 0.045 + hopY;
      bodyGroup.position.y = hover;
      const invSq = 1 / Math.sqrt(Math.max(0.78, squash));
      bodyGroup.scale.set(invSq, Math.max(0.78, squash), invSq);
      bodyGroup.rotation.set(headPitch * 0.55, headYaw * 0.78, headRoll * 0.6);

      // Feet kick gently when working
      const kick = mood === "coding" || mood === "working" ? Math.sin(t * 14) * 0.06 : Math.sin(t * 2.1) * 0.02;
      leftFoot.position.y = -0.56 + kick;
      rightFoot.position.y = -0.56 - kick;

      // Canopy rustle
      const rustleAmp = mood === "listening" ? 0.14 : mood === "coding" || mood === "working" ? 0.08 : 0.035;
      const rustleSpd = mood === "listening" ? 9 : mood === "coding" || mood === "working" ? 7 : 2.1;
      canopyPivot.rotation.z = Math.sin(t * rustleSpd) * rustleAmp;
      canopyPivot.rotation.x = Math.cos(t * rustleSpd * 0.7) * rustleAmp * 0.6;

      // Bloom blossoms
      const targetBloom = mood === "celebrate" ? 1.35 : mood === "listening" ? 0.85 : 0.25;
      bloom = lerp(bloom, targetBloom, dt * 6);
      for (const b of blossoms) {
        b.scale.setScalar(bloom);
        b.visible = bloom > 0.2;
      }

      const eyeHex = mood === "listening" ? 0x6ee7b7 : mood === "away" ? 0xfbbf24 : 0xfff4d6;
      eyeMat.color.setHex(eyeHex);
      eyeMat.emissive.setHex(eyeHex);
      const ey = Math.max(0.14, (mood === "celebrate" ? 0.42 : 1.12) * (1 - blink * 0.9));
      leftEye.scale.set(0.85, ey, 0.45);
      rightEye.scale.set(0.85, ey, 0.45);
      leftEye.position.x = -0.18 + gazeX * 0.03;
      rightEye.position.x = 0.18 + gazeX * 0.03;
    },
    dispose() {},
  };
}

/** 5. TAKU — Plump Indigo-Clay Studio Octopus with Multitasking Tentacles & Flip-Down Inspector Monocle */
function buildTaku(): CompanionRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const indigoClay = clayMat(0x4d639c, 0.56);
  const darkIndigo = clayMat(0x3a4d7d, 0.62);
  const scleraMat = ceramicMat(0xfffdf9, 0.2, 0.5);
  const pupilMat = ceramicMat(0x161924, 0.15, 0.6);

  // Plump rounded octopus mantle
  const mantle = new THREE.Mesh(new THREE.SphereGeometry(0.56, 32, 26), indigoClay);
  mantle.scale.set(1.04, 0.96, 0.98);
  mantle.position.set(0, 0.12, 0);
  bodyGroup.add(mantle);

  // Expressive glossy eyes
  const leftEyeGroup = new THREE.Group();
  leftEyeGroup.position.set(-0.22, 0.02, 0.48);
  const leftSclera = new THREE.Mesh(new THREE.SphereGeometry(0.135, 20, 18), scleraMat);
  leftSclera.scale.set(0.95, 1.08, 0.55);
  const leftPupil = new THREE.Mesh(new THREE.SphereGeometry(0.068, 16, 14), pupilMat);
  leftPupil.position.set(0, 0, 0.06);
  leftEyeGroup.add(leftSclera, leftPupil);
  bodyGroup.add(leftEyeGroup);

  const rightEyeGroup = new THREE.Group();
  rightEyeGroup.position.set(0.22, 0.02, 0.48);
  const rightSclera = leftSclera.clone();
  const rightPupil = leftPupil.clone();
  rightEyeGroup.add(rightSclera, rightPupil);
  bodyGroup.add(rightEyeGroup);

  // Cute terracotta mouth
  const mouth = new THREE.Mesh(new THREE.SphereGeometry(0.065, 16, 12), ceramicMat(0xe07a5f, 0.38, 0.25));
  mouth.scale.set(1.2, 0.72, 0.55);
  mouth.position.set(0, -0.18, 0.5);
  bodyGroup.add(mouth);

  // Flip-down Brass & Cyan-Glass Inspector Monocle (flips over right eye when browsing/coding!)
  const monoclePivot = new THREE.Group();
  monoclePivot.position.set(0.46, 0.02, 0.46);
  const monocleRim = new THREE.Mesh(new THREE.TorusGeometry(0.18, 0.026, 12, 28), metalMat(0xf0b85a, 0.25, 0.9));
  monocleRim.position.set(-0.24, 0, 0.12);
  const monocleGlass = new THREE.Mesh(
    new THREE.CircleGeometry(0.165, 24),
    new THREE.MeshPhysicalMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.34,
      roughness: 0.08,
      metalness: 0.1,
      side: THREE.DoubleSide,
    }),
  );
  monocleGlass.position.set(-0.24, 0, 0.12);
  monoclePivot.add(monocleRim, monocleGlass);
  bodyGroup.add(monoclePivot);

  // 6 sculpted waving tentacles around base
  const tentPivots: THREE.Group[] = [];
  for (let i = 0; i < 6; i += 1) {
    const ang = -Math.PI * 0.85 + (i / 5) * Math.PI * 1.7;
    const pivot = new THREE.Group();
    pivot.position.set(Math.sin(ang) * 0.38, -0.28, Math.cos(ang) * 0.32);
    pivot.rotation.y = ang;

    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, -0.22, 0.18),
      new THREE.Vector3(0, -0.34, 0.42),
    ]);
    const tent = new THREE.Mesh(new THREE.TubeGeometry(curve, 12, 0.095, 10, false), i % 2 === 0 ? indigoClay : darkIndigo);
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10), i % 2 === 0 ? indigoClay : darkIndigo);
    tip.position.set(0, -0.34, 0.42);
    pivot.add(tent, tip);
    bodyGroup.add(pivot);
    tentPivots.push(pivot);
  }

  let monocleDown = 0;

  return {
    root,
    update(ctx) {
      const { dt, elapsed: t, mood, gazeX, gazeY, blink, hopY, squash, headYaw, headPitch, headRoll } = ctx;
      const hover = Math.sin(t * 2.3) * 0.055 + hopY;
      bodyGroup.position.y = hover;
      const invSq = 1 / Math.sqrt(Math.max(0.76, squash));
      bodyGroup.scale.set(invSq, Math.max(0.76, squash), invSq);
      bodyGroup.rotation.set(headPitch * 0.65, headYaw * 0.85, headRoll * 0.72);

      // Eyes & blink
      const scanX = mood === "browsing" ? (((t * 1.4) % 1) * 2 - 1) * 0.04 : gazeX * 0.035;
      const ey = Math.max(0.12, 1 - blink * 0.9);
      leftEyeGroup.scale.set(1, ey, 1);
      rightEyeGroup.scale.set(1, ey, 1);
      leftPupil.position.set(scanX, -gazeY * 0.025, 0.06);
      rightPupil.position.set(scanX, -gazeY * 0.025, 0.06);
      mouth.scale.y = mood === "listening" ? 1.25 : 0.72;

      // Flip-down brass monocle
      const wantMonocle = mood === "browsing" || mood === "coding" || mood === "working";
      monocleDown = lerp(monocleDown, wantMonocle ? 1 : 0, dt * 8);
      monoclePivot.rotation.z = (1 - monocleDown) * -1.45;
      monoclePivot.visible = monocleDown > 0.04;

      // Multitasking tentacles wave
      const spd = mood === "coding" || mood === "working" ? 13 : mood === "celebrate" ? 11 : 2.8;
      for (let i = 0; i < tentPivots.length; i += 1) {
        const pv = tentPivots[i]!;
        const wave = Math.sin(t * spd + i * 1.1) * (mood === "coding" || mood === "working" ? 0.34 : 0.16);
        const waveUp = mood === "away" && i === 1 ? -1.1 + Math.sin(t * 8) * 0.3 : mood === "celebrate" ? -0.55 : 0;
        pv.rotation.x = wave + waveUp;
      }
    },
    dispose() {},
  };
}

/** 6. MOCHI — Ghibli-Style Ceramic Shrine Lantern Spirit with Woven Leaf Hat & Living Ember Core */
function buildMochi(): CompanionRig {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const stoneClay = clayMat(0xa59482, 0.72);
  const paleCeramic = ceramicMat(0xf4ede2, 0.3, 0.42);
  const leafHatMat = clayMat(0x4b7449, 0.65);

  // Stone lantern belly (open-front cage feel)
  const belly = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 0.56, 24), stoneClay);
  belly.position.set(0, -0.36, 0);
  bodyGroup.add(belly);

  const cutout = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.34, 0.18), clayMat(0x211813, 0.85));
  cutout.position.set(0, -0.36, 0.31);
  bodyGroup.add(cutout);

  // Living ember flame inside lantern belly + warm internal point light
  const emberMat = emissiveMat(0xff8a4c, 2.3);
  const ember = new THREE.Mesh(new THREE.SphereGeometry(0.13, 18, 16), emberMat);
  ember.scale.set(0.85, 1.25, 0.85);
  ember.position.set(0, -0.36, 0.36);
  bodyGroup.add(ember);

  const emberLight = new THREE.PointLight(0xff9452, 1.2, 2.8);
  emberLight.position.set(0, -0.34, 0.52);
  bodyGroup.add(emberLight);

  // Pale ceramic Kodama head
  const headPivot = new THREE.Group();
  headPivot.position.set(0, 0.22, 0.02);
  bodyGroup.add(headPivot);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.42, 28, 24), paleCeramic);
  head.scale.set(1.04, 0.9, 0.95);
  headPivot.add(head);

  // Expressive dark-ink spirit eyes + rosy cheeks
  const inkMat = ceramicMat(0x1e1a18, 0.22, 0.35);
  const leftEye = new THREE.Mesh(new THREE.SphereGeometry(0.068, 16, 14), inkMat);
  leftEye.scale.set(0.85, 1.15, 0.45);
  leftEye.position.set(-0.15, -0.02, 0.38);
  headPivot.add(leftEye);

  const rightEye = new THREE.Mesh(new THREE.SphereGeometry(0.062, 16, 14), inkMat);
  rightEye.scale.set(0.85, 1.0, 0.45);
  rightEye.position.set(0.15, -0.02, 0.38);
  headPivot.add(rightEye);

  const cheekMat = clayMat(0xe08766, 0.7);
  const leftCheek = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), cheekMat);
  leftCheek.scale.set(1.2, 0.7, 0.35);
  leftCheek.position.set(-0.24, -0.11, 0.34);
  headPivot.add(leftCheek);
  const rightCheek = leftCheek.clone();
  rightCheek.position.x = 0.24;
  headPivot.add(rightCheek);

  // Wide conical woven leaf/bamboo hat perched on top
  const hatPivot = new THREE.Group();
  hatPivot.position.set(0, 0.32, 0);
  const hat = new THREE.Mesh(new THREE.ConeGeometry(0.76, 0.34, 28), leafHatMat);
  hat.position.y = 0.14;
  hatPivot.add(hat);
  headPivot.add(hatPivot);

  // 4 Orbiting glowing firefly wisps
  const wispMat = emissiveMat(0xfcd34d, 2.2);
  const wisps: THREE.Mesh[] = [];
  for (let i = 0; i < 4; i += 1) {
    const w = new THREE.Mesh(new THREE.SphereGeometry(0.036, 10, 8), wispMat);
    root.add(w);
    wisps.push(w);
  }

  return {
    root,
    update(ctx) {
      const { elapsed: t, mood, gazeX, blink, hopY, squash, headYaw, headPitch, headRoll } = ctx;
      const hover = Math.sin(t * 2.0) * 0.065 + hopY;
      bodyGroup.position.y = hover;
      const invSq = 1 / Math.sqrt(Math.max(0.78, squash));
      bodyGroup.scale.set(invSq, Math.max(0.78, squash), invSq);

      // Gentle Kodama rattle when thinking
      const rattle = mood === "thinking" ? Math.sin(t * 22) * 0.06 : 0;
      headPivot.rotation.set(headPitch * 0.7, headYaw * 0.85, headRoll * 0.85 + rattle);
      hatPivot.position.y = 0.32 + Math.sin(t * 2.0 - 0.6) * 0.025;

      // Living ember color & flicker
      const emberHex =
        mood === "browsing" ? 0x60a5fa : mood === "listening" ? 0x34d399 : mood === "away" ? 0xf59e0b : 0xff8a4c;
      emberMat.color.setHex(emberHex);
      emberMat.emissive.setHex(emberHex);
      emberLight.color.setHex(emberHex);
      const flick = 1 + Math.sin(t * (mood === "coding" || mood === "working" ? 18 : 6)) * 0.14;
      ember.scale.set(0.85 * flick, 1.25 * flick, 0.85 * flick);
      emberLight.intensity = 1.15 * flick;

      // Eyes blink
      const eyL = Math.max(0.14, (mood === "celebrate" ? 0.38 : 1.15) * (1 - blink * 0.9));
      const eyR = Math.max(0.14, (mood === "celebrate" ? 0.38 : 1.0) * (1 - blink * 0.9));
      leftEye.scale.set(0.85, eyL, 0.45);
      rightEye.scale.set(0.85, eyR, 0.45);
      leftEye.position.x = -0.15 + gazeX * 0.025;
      rightEye.position.x = 0.15 + gazeX * 0.025;

      // Firefly wisps orbit
      wispMat.color.setHex(mood === "browsing" ? 0x7dd3fc : mood === "listening" ? 0x6ee7b7 : 0xfcd34d);
      wispMat.emissive.setHex(mood === "browsing" ? 0x7dd3fc : mood === "listening" ? 0x6ee7b7 : 0xfcd34d);
      const activeWisps = mood === "thinking" || mood === "celebrate" || mood === "coding" || mood === "working" ? 4 : 2;
      for (let i = 0; i < wisps.length; i += 1) {
        const w = wisps[i]!;
        w.visible = i < activeWisps;
        const a = t * (mood === "coding" || mood === "working" ? 2.8 : 1.35) + (i * Math.PI * 2) / activeWisps;
        w.position.set(Math.cos(a) * 0.86, 0.05 + Math.sin(a * 1.6) * 0.32, Math.sin(a) * 0.62);
      }
    },
    dispose() {},
  };
}

export function createCompanionRig(id: AgentAvatarId): CompanionRig {
  switch (id) {
    case "milo":
      return buildMilo();
    case "kibo":
      return buildKibo();
    case "gizo":
      return buildGizo();
    case "poko":
      return buildPoko();
    case "taku":
      return buildTaku();
    case "mochi":
      return buildMochi();
  }
}
