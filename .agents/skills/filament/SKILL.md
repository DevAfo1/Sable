---
name: filament
description: Google Filament engineering skills for the real-time rendering engine. Use when the person works on Filament C++ code, bindings, Android or desktop builds and tests: code review, header inclusion, static thread safety, preprocessor guards, Java/JS binding sync, build, clean and verification protocols. Guidance only: needs the Filament source checkout, C++ toolchain, Android NDK/device and a desktop GPU on a local computer. Sable cannot build, test or run Filament.
---

# Google Filament engineering skills

Upstream: https://github.com/google/filament (Apache-2.0, license in `.agents/licenses/filament-LICENSE`). The upstream `skills/` folder is copied under [`skills/`](skills/).

## Skill files

- `skills/code_review/SKILL.md` — systems, concurrency, memory-model and architecture review.
- `skills/cpp_static_thread_safety/SKILL.md` — thread-safety annotations and synchronization primitives.
- `skills/cpp_header_inclusion/SKILL.md` — header inclusion layering and ordering.
- `skills/header_self_containment/SKILL.md` — every header compiles on its own.
- `skills/preprocessor_guard_hygiene/SKILL.md` — include guards and conditional includes.
- `skills/bindings_synchronization/SKILL.md` — sync C++ API changes to Android JNI and Web/WASM bindings.
- `skills/filament_build_clean/SKILL.md` — clean and build desktop targets.
- `skills/filament_desktop_testing/SKILL.md` — desktop unit tests and benchmarks.
- `skills/filament_android_development/SKILL.md` — build, deploy and benchmark on Android.
- `skills/verification_protocols/SKILL.md` — post-change verification pipeline.

## What the person must supply

A checkout of the Filament repository (this repo has only the skill files, not the engine), the C++ toolchain (`cmake`, `ninja`/`make`, a C++ compiler), Linux, macOS or Windows desktop with a supported GPU for tests, and Android NDK plus a connected device or emulator for Android work. Sable has no shell on the person's machine and cannot build or run tests.

## Sable Chat note

This is an instruction skill, not a tool. Sable Chat runs in a Cloudflare Worker. It cannot compile C++, run tests, access an Android device or inspect a repository checkout. Use these skills to review code the person pastes, plan changes and give exact commands. Never claim a build or test passed when it was not run.
