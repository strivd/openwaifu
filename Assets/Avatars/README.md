# Bundled character files

OpenWaifu includes Hiyori and Ren as Live2D characters. The six other designs use [Canvas drawing functions](../../mobile/src/avatars.mjs).

## Preview your own Live2D export

For a local preview, use a copy of the two model folders outside the repository. The current [build script](../../mobile/prepare.mjs) and [picker](../../mobile/src/companions.ts) use two fixed character slots. Adding a third folder does not register it.

1. Copy the [Live2D](Live2D/) directory to a working location, such as `$HOME/openwaifu-models`. Keep the Hiyori folder intact.
2. In that copy, replace the contents of `Ren/` with your own Cubism runtime export. Name its manifest `Ren.model3.json`. Keep the referenced filenames and subdirectories intact, including the `.moc3`, textures, motions and expressions. Use relative paths.
3. With Node 24, run the following from the repository root on macOS or Linux.

   ```sh
   cd mobile
   npm ci
   OPENWAIFU_LIVE2D_DIR="$HOME/openwaifu-models" npm run dev
   ```

4. Select Ren in the picker. Check the framing, blinking and mouth movement. The slot retains Ren’s name and voice. Some motions depend on the parameters in your rig. To include your export in a phone build, set the same environment variable when following the [native build guide](../../mobile/README.md).

Keep local exports outside Git. The [release checks](../../OPEN_SOURCE_PLAN.md) verify the original assets by hash.

## Redistribution

The model files, motions, artwork and audio have separate terms. The project’s Apache license covers project-owned code.

- Hiyori Momose uses sample data owned and copyrighted by Live2D Inc. The creator of this application is responsible for this use. Keep the character design unchanged and review the [sample data terms](https://www.live2d.com/en/learn/sample/model-terms/), [material license](https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html) and [Cubism SDK license](https://www.live2d.com/en/sdk/license/).
- Ren is the project’s original Studio runtime export. Retain the attribution and provenance of its source artwork separately from the runtime files.
- Voice model acknowledgments are in [the speech notice](../../mobile/native/speech/NOTICE.txt). Keep the notices shipped with each native dependency.

Before distributing a fork or an app, check the permissions for each model, the runtime, voices and previews. See the [project notices](../../NOTICE.md).
