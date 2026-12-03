<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import lottie, { type AnimationItem } from "lottie-web/build/player/lottie_light";
import { resolveUseAnimation } from "@/lib/useAnimationsRegistry";

const props = withDefaults(
  defineProps<{
    icon?: string;
    tag?: string;
    disabled?: boolean;
  }>(),
  {
    icon: "",
    tag: "span",
    disabled: false,
  },
);

const STYLE_ID = "tra-useanimations-styles";
const USEANIMATIONS_CSS = [
  `:where([data-useanimations]){display:inline-flex;align-items:center;justify-content:center;width:1em;height:1em;flex-shrink:0;vertical-align:middle;line-height:1}`,
  `:where([data-useanimations] svg){width:100%;height:100%;display:block;overflow:visible}`,
  `:where([data-useanimations] path[stroke^="rgb"]:not([stroke="rgb(255,255,255)"])){stroke:var(--ua-stroke,currentColor)!important}`,
  `:where([data-useanimations] path[fill="rgb(0,0,0)"]){fill:var(--ua-fill,var(--ua-stroke,currentColor))!important}`,
  `:where([data-useanimations] path[stroke="rgb(255,255,255)"]){stroke:var(--ua-knockout,Canvas)}`,
  `:where([data-useanimations] path[fill="rgb(255,255,255)"]){fill:var(--ua-knockout,Canvas)}`,
].join("");

function ensureStylesInjected(el: HTMLElement) {
  const doc = el.ownerDocument;
  if (!doc || doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = USEANIMATIONS_CSS;
  doc.head?.appendChild(style);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

const hostEl = ref<HTMLElement | null>(null);
let anim: AnimationItem | null = null;
let hoverTarget: HTMLElement | null = null;
let hoverHandler: (() => void) | null = null;

function teardown() {
  if (hoverTarget && hoverHandler) {
    hoverTarget.removeEventListener("mouseenter", hoverHandler);
  }
  hoverTarget = null;
  hoverHandler = null;
  if (anim) {
    anim.destroy();
    anim = null;
  }
  if (hostEl.value) {
    hostEl.value.innerHTML = "";
  }
}

function mountAnimation() {
  teardown();
  const el = hostEl.value;
  if (!el) return;

  ensureStylesInjected(el);
  const { asset, startAtEnd } = resolveUseAnimation(props.icon);
  if (!asset?.animationData) return;

  const isContinuousLoop = asset.interaction === "loop" && !startAtEnd;
  const reduced = prefersReducedMotion();

  try {
    anim = lottie.loadAnimation({
      container: el,
      renderer: "svg",
      loop: isContinuousLoop && !reduced,
      autoplay: isContinuousLoop && !reduced,
      animationData: structuredClone(asset.animationData),
    });

    if (startAtEnd) {
      const endFrame = Math.max(0, (anim.totalFrames || 1) - 1);
      anim.goToAndStop(endFrame, true);
      return;
    }

    if (!isContinuousLoop) {
      anim.goToAndStop(0, true);
      if (!reduced && !props.disabled) {
        const interactiveParent = el.closest("button, a, .v-tab, .v-chip, .v-list-item");
        hoverTarget = (interactiveParent as HTMLElement | null) ?? el;
        hoverHandler = () => {
          if (!anim || props.disabled) return;
          anim.stop();
          anim.play();
        };
        hoverTarget.addEventListener("mouseenter", hoverHandler);
      }
    }
  } catch {
    // Graceful no-op in non-SVG DOM environments (e.g., jsdom tests)
  }
}

onMounted(() => {
  mountAnimation();
});

watch(
  () => props.icon,
  () => {
    mountAnimation();
  },
);

onBeforeUnmount(() => {
  teardown();
});
</script>

<template>
  <component :is="tag" ref="hostEl" data-useanimations="" aria-hidden="true" />
</template>
