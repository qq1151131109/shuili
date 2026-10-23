# Execution ledger — 2026-10-18 reservoir visual pilot

Plan: docs/superpowers/plans/2026-10-18-reservoir-visual-pilot.md
Spec: visual-pilot/VISUAL-BRIEF.md

Ruling: Workspace is not a git repository. Work in isolated visual-pilot folder and new UE /Game/VisualPilot paths without initializing git or committing. Existing app/map remains untouched until new visual acceptance.
Ruling: User explicitly requested autonomous completion without interim approvals. Execute the approved visual direction and record evidence; never claim competitive industry ranking without a comparative benchmark.
Ruling: USACE model download is authenticated and unavailable. Do not block on it or extract viewer caches. Build a detailed fictional engineering assembly with correctly closed geometry, documenting it as synthetic. Cost: structural authorship and validation effort, no claim of real-site engineering accuracy.
Preflight: geometry export manifest consumed by UE importer uses object/material semantic names and meters→centimeters conversion. Texture manifest supplies exact files; vegetation acquisition confined to a separate folder.

Task 1: complete. Separate meshes exported and normals/closed engineering solids checked; real CC0 fir model reduced from 3,524,533 to 35,661 polygons. Scanned rock + 2K PBR sources retained.
Task 2: complete assembly, not visual acceptance. Saved map reload reports 784 actors including 700 real fir trees and 65 rocks. /Game/VisualPilot/Maps/ReservoirPilot.
Task 3 blocker: confirmed again after a settled capture with resident textures and a minimum 640x360/128MiB texture-pool/no-shadow capture: Vulkan OOM, exit 139. Unrelated Python process PID 3281798 now holds 6756MiB. No acceptable visual deliverable; first frame is explicitly rejected. Cannot satisfy GPU visual acceptance concurrently without resource decision. No unrelated process stopped.

Task 3: in progress. Editor capture crashed with confirmed Vulkan VRAM OOM while unrelated Python training uses 6.8GiB/8GiB. Low-overhead game capture runs, first image fails visual acceptance (flat terrain/weak foliage, dark dam). Pending settled capture and material diagnosis. No industry-quality claim.
Review: fixed reservoir/dam gap, added basin water and spill apron flow extension, changed rock/tree grounding to exported-grid triangle interpolation, removed invalid concrete tangent normal mapping. Full quality gate still open.
Ruling: Paused only identified old demo PID 3204777 after verifying executable path, to free its 1.2GiB for testing. Unrelated training PID 3281798 untouched. Existing streaming server and original map preserved.

