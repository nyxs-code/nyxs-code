# Avellana

The 3D squirrel of the chat. The app doesn't run any of this: it plays the sheets rendered from
here, in `public/mascot/avellana/` (`src/lib/mascot/avellana.ts`).

```bash
node build.mjs --viewer   # the viewer (index.html, with every gesture) and the app's sheets
python pack.py            # compresses the sheets; needs Pillow
node build.mjs            # also rebuilds Avellana.glb from design.png (model.js, muzzle.js)
```

- `gestures.mjs`: the keyed poses of each gesture. `motion.mjs`: clip lengths, loops and springs.
- `rig.js`: arms, tail and ears. `eyes.js`, `muzzle.js`: the face. `props.js`, `actions.js`,
  `laptop.js`: what it holds. `coat.js`: the fur.
- Checks: `node --test check-motion.mjs` and `node check-{wave,grip,mouth,props}.mjs`.
- `node gallery.mjs` and `node reel.mjs` write a sheet and a video of every gesture.
