import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { AGENT_AVATARS, getAvatarPreset, type AgentAvatarId } from "../avatars/catalog.ts";
import { createCompanionRig, type CompanionMood, type CompanionRig } from "../avatars/companions3d.ts";

export type AgentPresenceState = CompanionMood;

export interface AgentAvatar3DProps {
  avatarId: AgentAvatarId;
  state?: AgentPresenceState;
  size?: number;
  /** When true, runs a live Three.js WebGL scene; when false, uses cached 3D snapshot (safe for lists/messages). */
  live3d?: boolean;
  /** When true while live3d is mounted, pauses the rAF loop without destroying the WebGL scene. */
  paused?: boolean;
  /** Rounded studio bust card (for Companion Card / Studio) vs circular Liquid Glass medallion. */
  shape?: "circle" | "stage";
  /** Wider framing for large Companion Card / Avatar Studio showcase. */
  bust?: boolean;
  /** Allows user to drag horizontally/vertically to orbit & click to poke the 3D companion. */
  interactiveOrbit?: boolean;
  className?: string;
}

const snapshotCache = new Map<AgentAvatarId, string>();
const snapshotListeners = new Set<() => void>();
let warmingPromise: Promise<void> | null = null;

interface Spring {
  x: number;
  v: number;
  target: number;
}

function makeSpring(val = 0): Spring {
  return { x: val, v: 0, target: val };
}

function stepSpring(s: Spring, dt: number, k = 100, d = 14): number {
  const a = (s.target - s.x) * k - s.v * d;
  s.v += a * dt;
  s.x += s.v * dt;
  return s.x;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function isActiveWorkState(st: AgentPresenceState): boolean {
  return st === "working" || st === "thinking" || st === "coding" || st === "browsing";
}

function storeSnapshot(id: AgentAvatarId, dataUrl: string) {
  if (!dataUrl || dataUrl.length < 200) return;
  snapshotCache.set(id, dataUrl);
  for (const fn of snapshotListeners) fn();
}

function createContactShadowDisc(): { mesh: THREE.Mesh; texture: THREE.CanvasTexture } {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(64, 64, 6, 64, 64, 60);
    grad.addColorStop(0, "rgba(32, 24, 18, 0.34)");
    grad.addColorStop(0.55, "rgba(32, 24, 18, 0.12)");
    grad.addColorStop(1, "rgba(32, 24, 18, 0)");
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
  }
  const texture = new THREE.CanvasTexture(c);
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(1.5, 1.5),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = -0.84;
  return { mesh, texture };
}

function disposeObject3D(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      for (const m of mat) {
        if (m) m.dispose();
      }
    } else if (mat) {
      mat.dispose();
    }
  });
}

function addStudioLights(scene: THREE.Scene) {
  const hemi = new THREE.HemisphereLight(0xfff9f0, 0x76685d, 1.05);
  scene.add(hemi);

  const key = new THREE.DirectionalLight(0xfff4e4, 1.35);
  key.position.set(1.8, 2.4, 2.8);
  scene.add(key);

  const rim = new THREE.DirectionalLight(0xe4a782, 0.72);
  rim.position.set(-2.0, 1.4, -1.8);
  scene.add(rim);
}

/** Sequentially renders clean 3D studio portraits for all 6 companions using ONE disposable offscreen WebGL context. */
export function warmAllAvatarSnapshots(): Promise<void> {
  if (AGENT_AVATARS.every((a) => snapshotCache.has(a.id))) return Promise.resolve();
  if (warmingPromise) return warmingPromise;

  warmingPromise = (async () => {
    let renderer: THREE.WebGLRenderer | null = null;
    let pmrem: THREE.PMREMGenerator | null = null;
    let envRT: THREE.WebGLRenderTarget | null = null;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1);
      renderer.setSize(160, 160, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.06;

      pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      envRT = pmrem.fromScene(roomEnv, 0.04);
      roomEnv.dispose();

      for (const preset of AGENT_AVATARS) {
        if (snapshotCache.has(preset.id)) continue;
        const scene = new THREE.Scene();
        scene.environment = envRT.texture;
        addStudioLights(scene);

        const rig = createCompanionRig(preset.id);
        rig.update({
          dt: 0.016,
          elapsed: 0.6,
          mood: "idle",
          gazeX: 0,
          gazeY: 0,
          blink: 0,
          hopY: 0,
          squash: 1,
          headYaw: 0.14,
          headPitch: 0.04,
          headRoll: 0.03,
        });
        scene.add(rig.root);

        const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 20);
        camera.position.set(0, preset.cameraYOffset + 0.12, preset.cameraDistance * 0.94);
        camera.lookAt(0, preset.cameraYOffset, 0);

        renderer.clear();
        renderer.render(scene, camera);
        storeSnapshot(preset.id, renderer.domElement.toDataURL("image/png"));

        scene.remove(rig.root);
        rig.dispose();
        disposeObject3D(rig.root);
      }
    } catch {
      // WebGL unavailable
    } finally {
      envRT?.dispose();
      pmrem?.dispose();
      renderer?.dispose();
      warmingPromise = null;
    }
  })();

  return warmingPromise;
}

export function AgentAvatar3D(props: AgentAvatar3DProps) {
  const {
    avatarId,
    state = "idle",
    size = 42,
    live3d = true,
    paused = false,
    shape = "circle",
    bust = false,
    interactiveOrbit = false,
    className = "",
  } = props;

  const preset = getAvatarPreset(avatarId);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<AgentPresenceState>(state);
  const prevStateRef = useRef<AgentPresenceState>(state);
  const pausedRef = useRef<boolean>(paused);
  const resumeLoopRef = useRef<(() => void) | null>(null);
  const pokeTriggerRef = useRef<(() => void) | null>(null);
  const celebrateTriggerRef = useRef<(() => void) | null>(null);

  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [thumbTick, setThumbTick] = useState(0);

  const orbitRef = useRef({
    yaw: makeSpring(0),
    pitch: makeSpring(0.05),
    dragging: false,
    lastX: 0,
    lastY: 0,
    downX: 0,
    downY: 0,
  });
  const pointerRef = useRef({ nx: 0, ny: 0, lastMoveAt: 0 });
  const hiddenRef = useRef(typeof document !== "undefined" ? document.hidden : false);
  const focusedRef = useRef(typeof document !== "undefined" ? document.hasFocus() : true);

  useEffect(() => {
    const prev = prevStateRef.current;
    stateRef.current = state;
    prevStateRef.current = state;
    // Automatically play a brief joyful celebration beat when finishing active work!
    if (isActiveWorkState(prev) && state === "idle") {
      celebrateTriggerRef.current?.();
    } else if (state === "celebrate") {
      celebrateTriggerRef.current?.();
    }
  }, [state]);

  useEffect(() => {
    pausedRef.current = paused;
    if (!paused) {
      resumeLoopRef.current?.();
    }
  }, [paused]);

  // Subscribe static badge instances to snapshot updates
  useEffect(() => {
    if (live3d) return;
    const listener = () => setThumbTick((t) => t + 1);
    snapshotListeners.add(listener);
    if (!snapshotCache.has(avatarId)) {
      void warmAllAvatarSnapshots();
    }
    return () => {
      snapshotListeners.delete(listener);
    };
  }, [live3d, avatarId]);

  // Global gentle pointer look-at tracking + window focus/visibility power saving for live 3D companions
  useEffect(() => {
    if (!live3d || paused) return;
    const onMove = (e: PointerEvent) => {
      const w = window.innerWidth || 1280;
      const h = window.innerHeight || 800;
      pointerRef.current.nx = clamp((e.clientX / w) * 2 - 1, -1, 1);
      pointerRef.current.ny = clamp((e.clientY / h) * 2 - 1, -1, 1);
      pointerRef.current.lastMoveAt = performance.now();
    };
    const onVis = () => {
      hiddenRef.current = document.hidden;
      if (!document.hidden && !pausedRef.current) {
        resumeLoopRef.current?.();
      }
    };
    const onFocus = () => {
      focusedRef.current = true;
      if (!pausedRef.current && !hiddenRef.current) {
        resumeLoopRef.current?.();
      }
    };
    const onBlur = () => {
      focusedRef.current = false;
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
    };
  }, [live3d, paused]);

  // Real-time Three.js PBR Studio Renderer for our 6 soulful companions
  useEffect(() => {
    if (!live3d) return;
    const container = hostRef.current;
    if (!container) return;

    let disposed = false;
    let rafId = 0;
    let renderer: THREE.WebGLRenderer | null = null;
    let pmrem: THREE.PMREMGenerator | null = null;
    let envRT: THREE.WebGLRenderTarget | null = null;
    let rig: CompanionRig | null = null;

    setLoaded(false);
    setLoadFailed(false);
    orbitRef.current.yaw = makeSpring(0);
    orbitRef.current.pitch = makeSpring(0.05);

    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
        preserveDrawingBuffer: true,
      });
    } catch {
      setLoadFailed(true);
      return;
    }

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(container.clientWidth || size, 32);
    const height = Math.max(container.clientHeight || size, 32);

    renderer.setPixelRatio(dpr);
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;

    const canvas = renderer.domElement;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    container.innerHTML = "";
    container.appendChild(canvas);

    const scene = new THREE.Scene();
    pmrem = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    envRT = pmrem.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    scene.environment = envRT.texture;
    addStudioLights(scene);

    const camera = new THREE.PerspectiveCamera(bust ? 30 : 28, width / height, 0.1, 24);
    const camZ = preset.cameraDistance * (bust ? 1.12 : 0.94);
    camera.position.set(0, preset.cameraYOffset + 0.12, camZ);
    camera.lookAt(0, preset.cameraYOffset, 0);

    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    rig = createCompanionRig(avatarId);
    rootGroup.add(rig.root);

    const shadow = createContactShadowDisc();
    scene.add(shadow.mesh);

    // 3D Sparkle burst pool for poke & task-completion celebration
    interface Spark {
      mesh: THREE.Mesh;
      vx: number;
      vy: number;
      vz: number;
      life: number;
    }
    const sparkPalette = [0xe07a4b, 0xf4c15d, 0x4eb892, 0xfaf6ee, 0x7dd3fc];
    const sparkGeo = new THREE.OctahedronGeometry(0.055, 0);
    const sparks: Spark[] = [];
    for (let i = 0; i < 14; i += 1) {
      const mat = new THREE.MeshStandardMaterial({
        color: sparkPalette[i % sparkPalette.length],
        emissive: sparkPalette[i % sparkPalette.length],
        emissiveIntensity: 1.5,
        roughness: 0.25,
      });
      const m = new THREE.Mesh(sparkGeo, mat);
      m.visible = false;
      scene.add(m);
      sparks.push({ mesh: m, vx: 0, vy: 0, vz: 0, life: 0 });
    }

    function spawnSparkBurst() {
      for (let i = 0; i < sparks.length; i += 1) {
        const s = sparks[i]!;
        const ang = (Math.PI * 2 * i) / sparks.length + (Math.random() - 0.5) * 0.3;
        const spd = 1.2 + Math.random() * 1.4;
        s.mesh.position.set(0, 0.15, 0.1);
        s.vx = Math.cos(ang) * spd;
        s.vy = 1.4 + Math.random() * 1.4;
        s.vz = Math.sin(ang) * spd * 0.7;
        s.life = 1.0;
        s.mesh.visible = true;
      }
    }

    // Spring-physics pose state
    const headYaw = makeSpring(0);
    const headPitch = makeSpring(0);
    const headRoll = makeSpring(0);
    const hopY = makeSpring(0);
    const squash = makeSpring(1);
    const spin = makeSpring(0);

    let celebrateRemaining = 0;
    let quirkTimer = 5.0 + Math.random() * 4.5;
    let activeQuirk: "lookLeft" | "lookRight" | "stretch" | "wiggle" | null = null;
    let quirkRemaining = 0;
    let nextBlinkAt = 1.8 + Math.random() * 2.2;
    let blinkProgress = -1;
    let elapsed = 0;
    let snapshotCaptured = false;

    pokeTriggerRef.current = () => {
      squash.v -= 6.5;
      hopY.v += 2.6;
      spin.target += Math.PI * 2;
      activeQuirk = "wiggle";
      quirkRemaining = 0.85;
      spawnSparkBurst();
      resumeLoopRef.current?.();
    };

    celebrateTriggerRef.current = () => {
      celebrateRemaining = 1.85;
      squash.v -= 4.8;
      hopY.v += 2.4;
      spin.target += Math.PI * 2;
      spawnSparkBurst();
      resumeLoopRef.current?.();
    };

    const clock = new THREE.Clock();
    const ro = new ResizeObserver(() => {
      if (!renderer || disposed || !container) return;
      const w = Math.max(container.clientWidth || size, 32);
      const h = Math.max(container.clientHeight || size, 32);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
    });
    ro.observe(container);

    let loopRunning = false;
    let lastRenderAt = 0;

    function animate(now = performance.now()) {
      if (disposed || !renderer || !rig) {
        loopRunning = false;
        return;
      }
      if (pausedRef.current || hiddenRef.current) {
        loopRunning = false;
        return;
      }
      rafId = requestAnimationFrame(animate);

      const st = stateRef.current;
      const highMotion =
        st !== "idle" ||
        celebrateRemaining > 0 ||
        orbitRef.current.dragging ||
        now - pointerRef.current.lastMoveAt < 1200;
      const minFrameMs = !focusedRef.current ? 170 : highMotion ? 0 : 48;
      if (minFrameMs > 0 && lastRenderAt > 0 && now - lastRenderAt < minFrameMs) {
        return;
      }
      lastRenderAt = now;

      const dt = Math.min(clock.getDelta(), 0.06);
      elapsed += dt;

      if (celebrateRemaining > 0) {
        celebrateRemaining = Math.max(0, celebrateRemaining - dt);
      }
      const effectiveMood: CompanionMood = celebrateRemaining > 0 ? "celebrate" : st;

      // Natural blinking
      if (elapsed >= nextBlinkAt && blinkProgress < 0) {
        blinkProgress = 0;
      }
      let blinkVal = 0;
      if (blinkProgress >= 0) {
        blinkProgress += dt / 0.16;
        if (blinkProgress >= 1) {
          blinkProgress = -1;
          nextBlinkAt = elapsed + 2.4 + Math.random() * 2.8;
          blinkVal = 0;
        } else {
          blinkVal = Math.sin(blinkProgress * Math.PI);
        }
      }

      // Living idle micro-quirks
      if (effectiveMood === "idle") {
        if (quirkRemaining > 0) {
          quirkRemaining -= dt;
          if (quirkRemaining <= 0) activeQuirk = null;
        } else {
          quirkTimer -= dt;
          if (quirkTimer <= 0) {
            const choices: Array<"lookLeft" | "lookRight" | "stretch"> = ["lookLeft", "lookRight", "stretch"];
            activeQuirk = choices[Math.floor(Math.random() * choices.length)]!;
            quirkRemaining = 1.65;
            quirkTimer = 5.5 + Math.random() * 5.5;
            if (activeQuirk === "stretch") squash.v += 2.8;
          }
        }
      } else if (activeQuirk !== "wiggle") {
        activeQuirk = null;
      } else if (quirkRemaining > 0) {
        quirkRemaining -= dt;
        if (quirkRemaining <= 0) activeQuirk = null;
      }

      // Compute pose targets
      headYaw.target =
        pointerRef.current.nx * 0.28 +
        (activeQuirk === "lookLeft" ? -0.32 : activeQuirk === "lookRight" ? 0.32 : 0) +
        (effectiveMood === "browsing" ? Math.sin(elapsed * 2.4) * 0.16 : 0);

      headPitch.target =
        pointerRef.current.ny * 0.16 +
        (effectiveMood === "thinking"
          ? -0.18
          : effectiveMood === "coding" || effectiveMood === "working"
            ? 0.14
            : effectiveMood === "listening"
              ? 0.08
              : 0);

      headRoll.target =
        effectiveMood === "thinking"
          ? 0.2
          : effectiveMood === "away"
            ? -0.15
            : activeQuirk === "wiggle"
              ? Math.sin(elapsed * 22) * 0.22
              : Math.sin(elapsed * 0.85) * 0.04;

      hopY.target = 0;
      squash.target = 1;

      stepSpring(orbitRef.current.yaw, dt, 90, 14);
      stepSpring(orbitRef.current.pitch, dt, 90, 14);
      stepSpring(headYaw, dt, 85, 13);
      stepSpring(headPitch, dt, 85, 13);
      stepSpring(headRoll, dt, 80, 12);
      stepSpring(hopY, dt, 140, 11);
      stepSpring(squash, dt, 165, 10);
      stepSpring(spin, dt, 65, 11);

      rootGroup.rotation.y = (interactiveOrbit ? orbitRef.current.yaw.x : 0) + spin.x;
      rootGroup.rotation.x = interactiveOrbit ? clamp(orbitRef.current.pitch.x, -0.34, 0.38) : 0;

      const gazeX = clamp(
        pointerRef.current.nx * 0.85 + (activeQuirk === "lookLeft" ? -0.65 : activeQuirk === "lookRight" ? 0.65 : 0),
        -1,
        1,
      );
      const gazeY = clamp(
        pointerRef.current.ny * 0.65 + (effectiveMood === "thinking" ? -0.45 : effectiveMood === "coding" ? 0.25 : 0),
        -1,
        1,
      );

      rig.update({
        dt,
        elapsed,
        mood: effectiveMood,
        gazeX,
        gazeY,
        blink: blinkVal,
        hopY: Math.max(-0.08, hopY.x),
        squash: squash.x,
        headYaw: headYaw.x,
        headPitch: headPitch.x,
        headRoll: headRoll.x,
      });

      // Contact shadow breathes inversely with hover height
      const shadowScale = clamp(1 - Math.max(0, hopY.x) * 0.45, 0.55, 1.05);
      shadow.mesh.scale.setScalar(shadowScale);

      // Update sparkle particles
      for (const s of sparks) {
        if (s.life <= 0) continue;
        s.life -= dt * 1.15;
        if (s.life <= 0) {
          s.mesh.visible = false;
          continue;
        }
        s.mesh.position.x += s.vx * dt;
        s.mesh.position.y += s.vy * dt;
        s.mesh.position.z += s.vz * dt;
        s.vy -= 4.2 * dt;
        s.mesh.rotation.x += dt * 5;
        s.mesh.rotation.y += dt * 4;
        s.mesh.scale.setScalar(Math.max(0.01, s.life));
      }

      renderer.render(scene, camera);

      if (!snapshotCaptured && elapsed > 0.1 && !orbitRef.current.dragging && Math.abs(orbitRef.current.yaw.x) < 0.05) {
        snapshotCaptured = true;
        try {
          storeSnapshot(avatarId, canvas.toDataURL("image/png"));
        } catch {
          // ignore
        }
      }
    }

    function startLoop() {
      if (disposed || !renderer || loopRunning || pausedRef.current || hiddenRef.current) return;
      loopRunning = true;
      lastRenderAt = 0;
      clock.getDelta();
      rafId = requestAnimationFrame(animate);
    }

    // Render first frame immediately so there's zero blank flash
    rig.update({
      dt: 0.016,
      elapsed: 0.2,
      mood: stateRef.current,
      gazeX: 0,
      gazeY: 0,
      blink: 0,
      hopY: 0,
      squash: 1,
      headYaw: 0.1,
      headPitch: 0.04,
      headRoll: 0.02,
    });
    renderer.render(scene, camera);
    setLoaded(true);

    resumeLoopRef.current = startLoop;
    startLoop();

    return () => {
      disposed = true;
      loopRunning = false;
      resumeLoopRef.current = null;
      pokeTriggerRef.current = null;
      celebrateTriggerRef.current = null;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      if (rig) {
        rootGroup.remove(rig.root);
        rig.dispose();
        disposeObject3D(rig.root);
        rig = null;
      }
      shadow.texture.dispose();
      disposeObject3D(shadow.mesh);
      sparkGeo.dispose();
      for (const s of sparks) {
        (s.mesh.material as THREE.Material).dispose();
      }
      envRT?.dispose();
      pmrem?.dispose();
      if (renderer) {
        renderer.dispose();
        renderer = null;
      }
      if (container) container.innerHTML = "";
    };
  }, [avatarId, live3d, bust, interactiveOrbit, preset.cameraDistance, preset.cameraYOffset, size]);

  const cachedThumb = snapshotCache.get(avatarId);
  void thumbTick;

  const isStage = shape === "stage";
  const boxStyle: React.CSSProperties = isStage
    ? { width: "100%", height: size, borderRadius: 20 }
    : { width: size, height: size, borderRadius: 999 };

  return (
    <span
      className={`agent-3d-lens ${isStage ? "is-stage" : "is-circle"} ${className}`}
      data-state={state}
      style={boxStyle}
      onPointerDown={
        interactiveOrbit
          ? (e) => {
              orbitRef.current.dragging = true;
              orbitRef.current.lastX = orbitRef.current.downX = e.clientX;
              orbitRef.current.lastY = orbitRef.current.downY = e.clientY;
              (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
            }
          : undefined
      }
      onPointerMove={
        interactiveOrbit
          ? (e) => {
              if (!orbitRef.current.dragging) return;
              const dx = e.clientX - orbitRef.current.lastX;
              const dy = e.clientY - orbitRef.current.lastY;
              orbitRef.current.lastX = e.clientX;
              orbitRef.current.lastY = e.clientY;
              orbitRef.current.yaw.target += dx * 0.014;
              orbitRef.current.pitch.target = clamp(orbitRef.current.pitch.target + dy * 0.01, -0.34, 0.38);
            }
          : undefined
      }
      onPointerUp={
        interactiveOrbit
          ? (e) => {
              const moved = Math.hypot(e.clientX - orbitRef.current.downX, e.clientY - orbitRef.current.downY);
              orbitRef.current.dragging = false;
              try {
                (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
              } catch {
                // ignore
              }
              if (moved < 6) {
                pokeTriggerRef.current?.();
              }
            }
          : undefined
      }
    >
      {!isStage && <span className="agent-3d-aura" />}
      <span
        className="agent-3d-shell"
        style={{
          background: preset.backdropGradient,
          borderRadius: isStage ? 20 : 999,
          cursor: interactiveOrbit ? "grab" : undefined,
        }}
      >
        {live3d && !loadFailed ? (
          <>
            <span
              ref={hostRef}
              style={{
                position: "absolute",
                inset: 0,
                opacity: loaded ? 1 : 0,
                transition: "opacity 220ms ease",
              }}
            />
            {!loaded && (
              <span className="agent-3d-fallback">
                {cachedThumb ? (
                  <img src={cachedThumb} alt={preset.name} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                ) : (
                  <span style={{ fontSize: Math.max(12, Math.round(size * 0.36)), fontWeight: 700, color: "#FAF7F2" }}>
                    {preset.monogram}
                  </span>
                )}
              </span>
            )}
          </>
        ) : cachedThumb ? (
          <img
            src={cachedThumb}
            alt={preset.name}
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
        ) : (
          <span className="agent-3d-fallback">
            <span style={{ fontSize: Math.max(11, Math.round(size * 0.4)), fontWeight: 700, color: "#FAF7F2" }}>
              {preset.monogram}
            </span>
          </span>
        )}
      </span>
    </span>
  );
}
