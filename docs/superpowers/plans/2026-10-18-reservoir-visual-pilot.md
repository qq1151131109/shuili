# Reservoir Visual Pilot Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans for execution. User requested autonomous implementation and delivery only after quality verification.

**Goal:** Replace the visual test blockout with a credible, detailed reservoir scene; validate native UE visuals and interaction before exposing it through streaming.

**Architecture:** New independent `/Game/VisualPilot` assets and map in the existing project. Maintain scene geometry separately from UE materials, lighting, camera, and capture. Generated terrain and engineered geometry are clearly described as a fictional demonstration, with scanned CC0 surface/vegetation assets where available.

**Tech Stack:** Blender 4.5.9 headless asset export, UE 5.8 Python editor automation, existing C++ orbit pawn, Poly Haven CC0 assets, existing Pixel Streaming infrastructure.

**Spec:** `visual-pilot/VISUAL-BRIEF.md`.

## Global Constraints

- Do not purchase assets, accept new account terms, delete existing projects, or stop unrelated GPU workloads.
- Do not claim industry leadership without comparison and evidence.
- Preserve old map and streaming infrastructure; work in a separate map.
- Initial assets use 2K textures and scene budget suitable for 8GB VRAM.
- Keep at least 25GiB free disk; new pilot data budget 5GiB.
- Source attribution and asset provenance remain in `visual-pilot/manifest.json` and research notes.

## Review Focus

- Terrain and water backface winding must face upward and remain visible after FBX axis conversion.
- Vegetation must actually export and appear in the UE render.
- Texture colors use sRGB, normals and roughness are linear; normals use correct DirectX convention.
- Camera orbit cannot expose a finite rectangular world boundary or enter near terrain in approved shots.
- Captures must wait for rendering and texture settling; local network tests are not external user performance evidence.

### Task 1: Build separate corrected geometry and obtain real vegetation

Files: `visual-pilot/scripts/build_pilot_assets.py`, `visual-pilot/models/*`, `visual-pilot/scene-manifest.json`.

- [ ] Obtain a modest CC0 vegetation model via documented public asset downloads; verify checksums and source.
- [ ] Generate natural multiscale terrain with a reservoir basin, valley dam abutments and background slopes.
- [ ] Generate closed, outward-facing dam, gates, piers, spillway, roads, railings and ancillary structures separately, with meters as authoring units.
- [ ] Validate finite bounds, normals, closed engineered solids, terrain/water upward faces and split objects.
- [ ] Export FBX files and a manifest naming semantic material groups.

### Task 2: Assemble UE scene and native materials

Files: `visual-pilot/scripts/build_ue_pilot.py`, project `/Game/VisualPilot`.

- [ ] Import textures and meshes into isolated content paths, preserving per-object material assignment.
- [ ] Build world-scale textured concrete/rock/ground materials and a separate animated reflective water material.
- [ ] Add actual vegetation instances, rocks, terrain material blending and bounded camera views.
- [ ] Use explicit lighting and exposure settings, measured rather than repeatedly guessing lux values.
- [ ] Save the new map and verify saved actor/asset state in a separate read.

### Task 3: Capture and review actual UE rendering

Files: `visual-pilot/scripts/capture_pilot.py`, `visual-pilot/renders/*`, `visual-pilot/VALIDATION.md`.

- [ ] Use native editor rendering before packaging and capture overview + close-up after rendering settles.
- [ ] Check visible geometry, asset inclusion, shoreline, material readability, exposure, composition.
- [ ] Fix evidence-backed failures with one controlled change per verification cycle.
- [ ] Record rendering platform, resolution and actual frame-time evidence if available.

### Task 4: Package and verify interaction/streaming

- [ ] Only after visual acceptance, package incrementally using the already built game target; verify map and binary timestamps.
- [ ] Start one identified streamer and preserve its PID and logs; never use broad process-name kills.
- [ ] Verify actual frames, left-drag orbit, release stop, zoom limits and initial view; report local/external verification limits.
- [ ] Publish actual screenshots and measured results. If target is unmet, describe the limitation instead of claiming leadership.
