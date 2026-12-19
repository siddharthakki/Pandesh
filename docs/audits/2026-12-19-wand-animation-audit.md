# Magic Wand panda animation audit (2026-12-19)

Model audited: `PandeshPrivate\avatar\pandesh-21\v5\Pandesh-21-H35-companion.glb` (Blender 5.2 headless import, CPU only).

## Findings

- 97 clips, 24 fps, one armature (65 Mixamo bones, `mixamorig:*`), one skinned body mesh. 198 channels per clip.
- No wand object, no wand bone, nothing parented to `mixamorig:RightHand` or `LeftHand`. (An `Icosphere` that appears on import is the importer's bone-shape helper, not part of the file.)
- Usable parts: `cast_a_spell` (5.38 s; the right hand sweeps from about chest height forward to 0.43 units ahead and back; one gesture, no raise or return, no failure), `idle`, `wave_goodbye_01`, `greet_01`, `cheer`, `frustrated_01`, `complain_01`. None is a wand pose, a directional swoosh, or a fizzle.
- Scale: the character is about 0.72 units tall; arm 0.1 + forearm 0.08; forward is -Y, the character's right is -X.
- So the earlier statement (one reused clip, no wand clips) is confirmed.

## What was authored (scripts/avatar/wand_clips.py, Blender headless)

New model `Pandesh-21-H35-companion-wand.glb` next to the original (original untouched, fallback). 101 clips (97 + 4). Original clips and rig unchanged; one added bone `Wand` (child of `mixamorig:RightHand`) with a small wand mesh (tapered rod and bead tip, own two materials).

Hidden by default: the mesh is modelled at 1/400 size, so every old clip (which has a `Wand` scale of 1) shows nothing; the wand clips scale the bone by 400 while the wand is in hand.

| Clip | Seconds | Content |
|---|---|---|
| wand_raise | 1.08 | idle pose to wand appearing and raised beside the head |
| wand_cast | 1.50 | wind-up back and up, fast forward-down swoosh arc with a forward lean, hold |
| wand_return | 1.00 | arm lowers to the idle pose, wand shrinks away |
| wand_fail | 1.33 | wand wobbles, head shakes, arm droops with a slump, wand pops away |

Poses are solved with a two-bone solve of the right arm to hand targets on top of the idle pose; checked on the exported file (hand targets reached, elbows below and outside the hand, raise starts and return ends on the idle pose).

## Mapping (code)

press: wand_raise; capsule opened: wand_cast then wand_return; nothing captured, capsule failed, or the task failed or was cancelled: wand_fail (never a success clip; `SUCCESS_CLIPS` is tested). Completed task keeps the existing cheer. A model without the new clips falls back to `cast_a_spell` for the cast and to `frustrated_01` or `wait` for failure. `avatarLibrary` prefers the `-wand` file for the companion.

## Needs a live visual check

Pose readability at the real window size (wand length, the swoosh direction as seen from the camera), the crossfade between raise and cast (the engine returns to idle between playOnce calls, the next clip starts 0.1 s before the previous ends), and that the wand is invisible in all old clips in the real renderer. The GLB itself is not in git; it must be present in the avatar folder on the machine.
