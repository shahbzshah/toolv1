#!/usr/bin/env node
/** LOGIN-UI-ORDER 2026-12-25 guards: split login/signup, earth video right, reduced-motion poster. */
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond) => {
  console.log((cond ? "PASS" : "FAIL") + " " + name);
  if (!cond) fails++;
};

const videoPath = fileURLToPath(new URL("public/earth-rotating.mp4", root));
const imagePath = fileURLToPath(new URL("public/earth.png", root));
check(
  "L1 earth assets exist (looping video + poster fallback)",
  existsSync(videoPath) && existsSync(imagePath) &&
    statSync(videoPath).size > 500_000 && statSync(imagePath).size > 100_000
);

const earth = read("src/components/EarthBackdrop.tsx");
check(
  "L2 EarthBackdrop: muted autoplay loop playsInline centered object-cover video, no controls",
  earth.includes("autoPlay") &&
    earth.includes("muted") &&
    earth.includes("loop") &&
    earth.includes("playsInline") &&
    earth.includes("poster=\"/earth.png\"") &&
    earth.includes("/earth-rotating.mp4") &&
    earth.includes("object-cover object-center") &&
    earth.includes("aria-hidden=\"true\"") &&
    !earth.includes("controls")
);
check(
  "L3 prefers-reduced-motion shows earth.png poster instead of playing video",
  earth.includes("prefers-reduced-motion: reduce") &&
    earth.includes("window.matchMedia") &&
    earth.includes("useState(true)") &&
    earth.includes("src=\"/earth.png\"") &&
    /reduceMotion \? \([\s\S]*earth\.png[\s\S]*\) : \([\s\S]*<video/.test(earth)
);
check(
  "L4 desktop right 58% full-height earth panel, mobile top strip",
  earth.includes("lg:grid-cols-[42%_58%]") === false && // grid is on pages
    earth.includes("order-first h-44") &&
    earth.includes("lg:col-start-2 lg:row-start-1") &&
    earth.includes("lg:min-h-dvh") &&
    earth.includes("lg:order-none")
);

const login = read("src/app/login/page.tsx");
const register = read("src/app/register/page.tsx");
check(
  "L5 login + register use split layout: left form card, right EarthBackdrop 42/58",
  login.includes("import EarthBackdrop") &&
    register.includes("import EarthBackdrop") &&
    login.includes("lg:grid-cols-[42%_58%]") &&
    register.includes("lg:grid-cols-[42%_58%]") &&
    login.includes("<EarthBackdrop />") &&
    register.includes("<EarthBackdrop />") &&
    login.includes("max-w-[420px]") &&
    register.includes("max-w-[420px]") &&
    login.includes("TheTool") &&
    register.includes("TheTool")
);
check(
  "L6 login form/functionality unchanged (email, password, Sign in, GitHub, Create one, Forgot)",
  login.includes("fetch(\"/api/auth/login\"") &&
    login.includes("Sign in") &&
    login.includes("Continue with GitHub") &&
    login.includes("Create one") &&
    login.includes("Forgot password?") &&
    login.includes("id=\"login-password\"")
);
check(
  "L7 no overflow-safe mobile stack (flex-col, Earth order-first, form flex-1)",
  login.includes("relative flex min-h-dvh w-full flex-col overflow-hidden bg-background") &&
    login.includes("flex-1 flex-col justify-center") &&
    register.includes("relative flex min-h-dvh w-full flex-col overflow-hidden bg-background") &&
    register.includes("flex-1 flex-col justify-center")
);
check(
  "L8 dark blend overlay into page background (no emoji)",
  earth.includes("bg-gradient-to-r from-background/85") &&
    !/[\u{1F300}-\u{1FAFF}]/u.test(earth) &&
    !/[\u{1F300}-\u{1FAFF}]/u.test(login)
);

console.log(fails === 0 ? "\nALL PASS" : `\n${fails} FAILED`);
if (fails > 0) process.exit(1);
