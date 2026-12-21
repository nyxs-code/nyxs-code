# Third-party code

Code adapted from other projects, with the licence it came under. A whole package that Nyxs installs is listed by
its own package manager and isn't repeated here.

## animation-engine

- Source: https://github.com/nocodehack/animation-engine
- Licence: Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0)
- Adapted (changed: ported from Python and GLSL to the 3D kit's TypeScript and WebGL 2 passes):
  - `src-tauri/resources/video-template/nyxs/kit3d/pipeline.ts`: the crease and contact shade (`AO_FRAG`), the
    bright-tap weight of the lens blur (`GATHER_FRAG`), the light rays of a low sun (`RAYS_FRAG`), the grain and the
    shutter samples of the camera's motion blur (`MOTION_FRAG`), after `engine/renderer/shaders/finish.frag.glsl`
    and `engine/renderer/__init__.py`.
  - `src-tauri/resources/video-template/nyxs/kit3d/breath.ts`: breath in cold air, after `Air.breath` in
    `engine/effects/__init__.py`.
