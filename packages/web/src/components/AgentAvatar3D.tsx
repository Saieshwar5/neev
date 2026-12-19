import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin } from "@pixiv/three-vrm";
import { AGENT_AVATARS, getAvatarPreset, type AgentAvatarId, type AgentAvatarPreset } from "../avatars/catalog.ts";

export type AgentPresenceState = "idle" | "working" | "listening" | "away";

export interface AgentAvatar3DProps {
  avatarId: AgentAvatarId;
  state?: AgentPresenceState;
  size?: number;
  /** When true, runs a live 60 FPS Three.js VRM WebGL scene; when false, uses cached 3D snapshot (safe for lists/messages). */
  live3d?: boolean;
  /** When true while live3d is mounted, pauses the rAF loop without destroying or re-parsing the WebGL/VRM scene. */
  paused?: boolean;
  /** Rounded studio bust card (for Avatar Studio) vs circular Liquid Glass medallion (for top-left portal / pills). */
  shape?: "circle" | "stage";
  /** Wider bust framing for large Avatar Studio showcase. */
  bust?: boolean;
  /** Allows user to drag horizontally/vertically to orbit the 3D companion. */
  interactiveOrbit?: boolean;
  className?: string;
}

const vrmBufferCache = new Map<string, Promise<ArrayBuffer>>();
const snapshotCache = new Map<AgentAvatarId, string>();
const snapshotListeners = new Set<() => void>();
let warmingPromise: Promise<void> | null = null;

function computeAvatarCameraTarget(
  vrm: VRM,
  preset: AgentAvatarPreset,
  bust: boolean,
): { camY: number; camZ: number; baseModelY: number } {
  vrm.scene.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(vrm.scene);
  const modelSize = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(modelSize);
  box.getCenter(center);

  vrm.scene.position.x -= center.x;
  vrm.scene.position.z -= center.z;
  const baseModelY = vrm.scene.position.y;
  vrm.scene.updateMatrixWorld(true);

  const headBone = vrm.humanoid?.getNormalizedBoneNode("head");
  const headPos = new THREE.Vector3(0, box.max.y - modelSize.y * 0.14, 0);
  if (headBone) {
    headBone.getWorldPosition(headPos);
  }

  // Keep full head + ears/hair framed cleanly (handles both human VRoid & stylized big-headed creatures like Kibo/Noa)
  const headSpan = Math.max(0.14, box.max.y - headPos.y);
  const visualFaceCenterY = headPos.y + headSpan * 0.44 + preset.cameraYOffset * 0.35;
  const scaleFactor = clamp(modelSize.y / 1.55, 0.72, 1.25);
  const headScale = clamp(headSpan / 0.24, 0.95, 2.2);

  const camY = visualFaceCenterY - (bust ? 0.045 * scaleFactor : 0.01 * scaleFactor);
  const camZ = Math.max(
    preset.cameraDistance * (bust ? 1.28 : 1.0) * scaleFactor,
    headSpan * (bust ? 4.4 : 3.7) * (headScale > 1.25 ? 1.05 : 1.0),
  );
  return { camY, camZ, baseModelY };
}

/** Sequentially renders clean 3D portrait thumbnails for all 5 avatars using ONE disposable offscreen WebGL context. */
export function warmAllAvatarSnapshots(): Promise<void> {
  if (AGENT_AVATARS.every((a) => snapshotCache.has(a.id))) return Promise.resolve();
  if (warmingPromise) return warmingPromise;

  warmingPromise = (async () => {
    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
      renderer.setPixelRatio(1);
      renderer.setSize(160, 160, false);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.02;

      const loader = new GLTFLoader();
      loader.register((parser) => new VRMLoaderPlugin(parser));

      for (const preset of AGENT_AVATARS) {
        if (snapshotCache.has(preset.id)) continue;
        try {
          const buf = await loadVrmArrayBuffer(preset.vrmUrl);
          const gltf = await new Promise<{ userData: { vrm?: VRM } }>((resolve, reject) => {
            loader.parse(buf.slice(0), "", (g) => resolve(g as unknown as { userData: { vrm?: VRM } }), reject);
          });
          const vrm = gltf.userData.vrm;
          if (!vrm) continue;
          if (vrm.meta?.metaVersion === "0") {
            vrm.scene.rotation.y = Math.PI;
          }
          setNormalizedBoneRot(vrm, "leftUpperArm", 0.05, 0.08, 1.12);
          setNormalizedBoneRot(vrm, "rightUpperArm", 0.05, -0.08, -1.12);
          vrm.expressionManager?.setValue("happy", 0.22);
          vrm.update(0.016);

          const scene = new THREE.Scene();
          scene.add(new THREE.HemisphereLight(0xfff7ee, 0x7b6d62, 1.15));
          const key = new THREE.DirectionalLight(0xfff4e8, 1.25);
          key.position.set(1.2, 1.8, 2.2);
          scene.add(key);
          const rim = new THREE.DirectionalLight(0xd99b82, 0.55);
          rim.position.set(-1.6, 1.2, -1.4);
          scene.add(rim);
          scene.add(vrm.scene);

          const camera = new THREE.PerspectiveCamera(24, 1, 0.05, 30);
          const framed = computeAvatarCameraTarget(vrm, preset, false);
          camera.position.set(0, framed.camY + 0.015, framed.camZ);
          camera.lookAt(0, framed.camY, 0);

          renderer.clear();
          renderer.render(scene, camera);
          storeSnapshot(preset.id, renderer.domElement.toDataURL("image/png"));
          scene.remove(vrm.scene);
          disposeObject3D(vrm.scene);
        } catch {
          // continue to next avatar
        }
      }
    } catch {
      // WebGL unavailable
    } finally {
      renderer?.dispose();
      warmingPromise = null;
    }
  })();

  return warmingPromise;
}

function loadVrmArrayBuffer(url: string): Promise<ArrayBuffer> {
  const existing = vrmBufferCache.get(url);
  if (existing) return existing;
  const p = fetch(url).then((res) => {
    if (!res.ok) throw new Error(`Failed to fetch ${url} (${res.status})`);
    return res.arrayBuffer();
  });
  vrmBufferCache.set(url, p);
  return p;
}

function storeSnapshot(id: AgentAvatarId, dataUrl: string) {
  if (!dataUrl || dataUrl.length < 200) return;
  snapshotCache.set(id, dataUrl);
  for (const fn of snapshotListeners) fn();
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function setNormalizedBoneRot(
  vrm: VRM,
  boneName: Parameters<NonNullable<VRM["humanoid"]>["getNormalizedBoneNode"]>[0],
  x: number,
  y: number,
  z: number,
) {
  const node = vrm.humanoid?.getNormalizedBoneNode(boneName);
  if (!node) return;
  node.rotation.set(x, y, z);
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
  const pausedRef = useRef<boolean>(paused);
  const resumeLoopRef = useRef<(() => void) | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [thumbTick, setThumbTick] = useState(0);

  // Orbit drag refs for interactive Avatar Studio
  const orbitRef = useRef({ yaw: 0, pitch: 0, dragging: false, lastX: 0, lastY: 0 });
  const pointerRef = useRef({ nx: 0, ny: 0, lastMoveAt: 0 });
  const hiddenRef = useRef(typeof document !== "undefined" ? document.hidden : false);
  const focusedRef = useRef(typeof document !== "undefined" ? document.hasFocus() : true);

  useEffect(() => {
    stateRef.current = state;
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
    return () => {
      snapshotListeners.delete(listener);
    };
  }, [live3d]);

  // Global gentle pointer look-at tracking + window focus/visibility power saving for live 3D avatars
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

  // Real-time 60 FPS Three.js + @pixiv/three-vrm Renderer
  useEffect(() => {
    if (!live3d) return;
    const container = hostRef.current;
    if (!container) return;

    let disposed = false;
    let rafId = 0;
    let renderer: THREE.WebGLRenderer | null = null;
    let currentVrm: VRM | null = null;

    setLoaded(false);
    setLoadFailed(false);
    orbitRef.current.yaw = 0;
    orbitRef.current.pitch = 0;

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
    renderer.toneMappingExposure = 1.02;

    const canvas = renderer.domElement;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    container.innerHTML = "";
    container.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(bust ? 26 : 23, width / height, 0.05, 30);

    // Calm Warm Soft Studio 3-Point Lighting (never harsh/glaring)
    const hemi = new THREE.HemisphereLight(0xfff7ee, 0x7b6d62, 1.15);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xfff4e8, 1.25);
    keyLight.position.set(1.2, 1.8, 2.2);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xd99b82, 0.55);
    rimLight.position.set(-1.6, 1.2, -1.4);
    scene.add(rimLight);

    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    let baseCamY = 1.38;
    let baseCamZ = preset.cameraDistance * (bust ? 1.36 : 1.0);
    let snapshotCaptured = false;

    const clock = new THREE.Clock();
    let elapsed = 0;
    let nextBlinkAt = 1.8 + Math.random() * 2.2;
    let blinkProgress = -1;
    let smoothYaw = 0;
    let smoothPitch = 0;
    let baseModelY = 0;

    function frameVrmCamera(vrm: VRM) {
      const framed = computeAvatarCameraTarget(vrm, preset, bust);
      baseModelY = framed.baseModelY;
      baseCamY = framed.camY;
      baseCamZ = framed.camZ;
      camera.position.set(0, baseCamY + 0.018, baseCamZ);
      camera.lookAt(0, baseCamY, 0);
    }

    loadVrmArrayBuffer(preset.vrmUrl)
      .then((buf) => {
        if (disposed) return;
        // Clone buffer so GLTFLoader never detaches our cached copy
        const copy = buf.slice(0);
        loader.parse(
          copy,
          "",
          (gltf) => {
            if (disposed) return;
            const vrm = gltf.userData.vrm as VRM | undefined;
            if (!vrm) {
              setLoadFailed(true);
              return;
            }
            if (vrm.meta?.metaVersion === "0") {
              vrm.scene.rotation.y = Math.PI;
            }

            // Natural relaxed resting arm pose (eliminates stiff T-pose!)
            setNormalizedBoneRot(vrm, "leftUpperArm", 0.05, 0.08, 1.12);
            setNormalizedBoneRot(vrm, "rightUpperArm", 0.05, -0.08, -1.12);
            setNormalizedBoneRot(vrm, "leftLowerArm", 0.0, 0.12, 0.14);
            setNormalizedBoneRot(vrm, "rightLowerArm", 0.0, -0.12, -0.14);

            rootGroup.add(vrm.scene);
            currentVrm = vrm;
            frameVrmCamera(vrm);
            vrm.update(0.016);
            renderer?.render(scene, camera);
            setLoaded(true);
            startLoop();
          },
          () => {
            if (!disposed) setLoadFailed(true);
          },
        );
      })
      .catch(() => {
        if (!disposed) setLoadFailed(true);
      });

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
      if (disposed || !renderer) {
        loopRunning = false;
        return;
      }
      if (pausedRef.current || hiddenRef.current) {
        loopRunning = false;
        return;
      }
      rafId = requestAnimationFrame(animate);

      // Power-aware frame pacing:
      // - 60 FPS when working, listening, dragging orbit, or actively moving cursor (<1.2s)
      // - ~18 FPS (55ms) when calm & idle in foreground (cuts GPU/CPU by ~70% with smooth breathing!)
      // - ~6 FPS (170ms) when Electron/browser window is unfocused in background
      const st = stateRef.current;
      const highMotion =
        st === "working" ||
        st === "listening" ||
        orbitRef.current.dragging ||
        now - pointerRef.current.lastMoveAt < 1200;
      const minFrameMs = !focusedRef.current ? 170 : highMotion ? 0 : 55;
      if (minFrameMs > 0 && lastRenderAt > 0 && now - lastRenderAt < minFrameMs) {
        return;
      }
      lastRenderAt = now;

      const dt = Math.min(clock.getDelta(), 0.08);
      elapsed += dt;

      if (currentVrm) {
        const st = stateRef.current;
        const speed = st === "working" ? 2.3 : st === "listening" ? 1.55 : st === "away" ? 1.35 : 0.9;

        // 1. Natural breathing + gentle floating vitality
        const breath = Math.sin(elapsed * 1.8 * speed);
        const sway = Math.sin(elapsed * 0.72 * speed);
        currentVrm.scene.position.y = baseModelY + breath * (st === "working" ? 0.008 : 0.004);

        const chest = currentVrm.humanoid?.getNormalizedBoneNode("chest") ?? currentVrm.humanoid?.getNormalizedBoneNode("spine");
        if (chest) {
          chest.rotation.x = breath * 0.025 + (st === "listening" ? 0.05 : 0);
          chest.rotation.z = sway * 0.018;
        }

        // 2. Smooth natural pointer head-tracking + state choreography
        const targetYaw = interactiveOrbit
          ? orbitRef.current.yaw * 0.35 + pointerRef.current.nx * 0.16
          : pointerRef.current.nx * 0.24 + (st === "working" ? Math.sin(elapsed * 2.1) * 0.12 : sway * 0.06);
        const targetPitch =
          -pointerRef.current.ny * 0.13 +
          (st === "working" ? Math.sin(elapsed * 3.4) * 0.055 - 0.04 : st === "listening" ? 0.04 : 0);

        smoothYaw += (targetYaw - smoothYaw) * Math.min(1, dt * 6);
        smoothPitch += (targetPitch - smoothPitch) * Math.min(1, dt * 6);

        const head = currentVrm.humanoid?.getNormalizedBoneNode("head");
        const neck = currentVrm.humanoid?.getNormalizedBoneNode("neck");
        if (head) {
          head.rotation.y = clamp(smoothYaw * 0.72, -0.34, 0.34);
          head.rotation.x = clamp(smoothPitch * 0.75, -0.22, 0.22);
          head.rotation.z = st === "working" ? Math.sin(elapsed * 1.7) * 0.06 : sway * 0.035;
        }
        if (neck) {
          neck.rotation.y = clamp(smoothYaw * 0.28, -0.16, 0.16);
          neck.rotation.x = clamp(smoothPitch * 0.25, -0.1, 0.1);
        }

        // Subtle animated arm expressiveness when working/listening
        const armLift = st === "working" ? Math.sin(elapsed * 2.8) * 0.07 : st === "listening" ? 0.05 : 0;
        setNormalizedBoneRot(currentVrm, "leftUpperArm", 0.05 + armLift, 0.08, 1.12 - armLift * 0.4);
        setNormalizedBoneRot(currentVrm, "rightUpperArm", 0.05 - armLift * 0.7, -0.08, -1.12 + armLift * 0.4);

        // 3. Orbit rotation for Avatar Studio interactive spin
        rootGroup.rotation.y = interactiveOrbit ? orbitRef.current.yaw : 0;
        rootGroup.rotation.x = interactiveOrbit ? clamp(orbitRef.current.pitch, -0.28, 0.28) : 0;

        // 4. Natural eye blinking + facial expressions via VRM ExpressionManager
        const expr = currentVrm.expressionManager;
        if (expr) {
          if (elapsed >= nextBlinkAt && blinkProgress < 0) {
            blinkProgress = 0;
          }
          let blinkVal = 0;
          if (blinkProgress >= 0) {
            blinkProgress += dt / 0.16;
            if (blinkProgress >= 1) {
              blinkProgress = -1;
              nextBlinkAt = elapsed + 2.6 + Math.random() * 2.8;
              blinkVal = 0;
            } else {
              blinkVal = Math.sin(blinkProgress * Math.PI);
            }
          }
          expr.setValue("blink", blinkVal);
          expr.setValue("happy", st === "listening" ? 0.42 : st === "working" ? 0.26 : 0.18);
          expr.setValue("relaxed", st === "idle" ? 0.22 : 0.06);
          expr.setValue("surprised", st === "away" ? 0.18 : 0);
          // Subtle lively mouth resonance while actively working/speaking
          expr.setValue("aa", st === "working" ? Math.max(0, Math.sin(elapsed * 7.5)) * 0.14 : 0);
        }

        currentVrm.update(dt);
        renderer.render(scene, camera);

        // Capture a clean 3D snapshot once right after initial framing (before any user orbit)
        if (!snapshotCaptured && elapsed > 0.16 && !orbitRef.current.dragging && Math.abs(orbitRef.current.yaw) < 0.05) {
          snapshotCaptured = true;
          try {
            storeSnapshot(avatarId, canvas.toDataURL("image/png"));
          } catch {
            // ignore tainted canvas edge cases
          }
        }
      } else {
        renderer.render(scene, camera);
      }
    }

    function startLoop() {
      if (disposed || !renderer || loopRunning || pausedRef.current || hiddenRef.current) return;
      loopRunning = true;
      lastRenderAt = 0;
      clock.getDelta();
      rafId = requestAnimationFrame(animate);
    }

    resumeLoopRef.current = startLoop;
    startLoop();

    return () => {
      disposed = true;
      loopRunning = false;
      resumeLoopRef.current = null;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      if (currentVrm) {
        rootGroup.remove(currentVrm.scene);
        disposeObject3D(currentVrm.scene);
        currentVrm = null;
      }
      if (renderer) {
        renderer.dispose();
        renderer = null;
      }
      if (container) container.innerHTML = "";
    };
  }, [avatarId, live3d, bust, interactiveOrbit, preset.vrmUrl, preset.cameraDistance, preset.cameraYOffset, size]);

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
              orbitRef.current.lastX = e.clientX;
              orbitRef.current.lastY = e.clientY;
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
              orbitRef.current.yaw += dx * 0.012;
              orbitRef.current.pitch = clamp(orbitRef.current.pitch + dy * 0.008, -0.32, 0.32);
            }
          : undefined
      }
      onPointerUp={
        interactiveOrbit
          ? (e) => {
              orbitRef.current.dragging = false;
              try {
                (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
              } catch {
                // ignore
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
                transition: "opacity 240ms ease",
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
