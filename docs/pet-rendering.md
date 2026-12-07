# Windows desktop companion

The helper receives short state messages from the extension over its standard streams. The current main-model route selects an atlas tile. Only the bounded display label and tile number are sent to the desktop surface. Dragging sends a physical screen position back to VS Code, which saves it in local extension state. The figure returns to a visible work area after a display change.

A premultiplied-alpha DIB is presented with UpdateLayeredWindow. The same 20-family atlas is used by the board and the desktop. Windows text is rendered at the monitor's DPI. The balloon changes sides near a screen edge.

The shipped PNG files under `assets/` are baked by `assets/pet-motion.frag`. The OpenGL host is glslViewer 3.5.2. The six motion curves, twelve effect frames, and translucent speech balloon are included in the VSIX; release users only need the installed extension. To reproduce them, make glslViewer available on PATH or set TEAMAGENT_GLSL_VIEWER to its executable. The build helper in `src/bake_pet_motion.py` accepts an empty scratch directory and can compare a render with the committed PNGs. The board and offline demo sample the same motion curves as the native helper.

The desktop helper is built from `desktop/FishPet.cs` with the .NET Framework C# compiler for Windows, targeting winexe and referencing System, System.Core, System.Windows.Forms, System.Drawing and System.Web.Extensions. To rebuild the VSIX and offline demo, run `python src/build.py`. The default release uses the project's redistributable pixel portraits.
