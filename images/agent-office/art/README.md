# 🎨 The rooms of the office (Blender)

> The 3D rooms of the agent office are not drawn by the page. A few Python scripts build them in Blender, let Blender work out the soft light, and save the result. The page only loads the result.

This folder is not part of the image: `.dockerignore` keeps it out. You only need it when a room or a piece of furniture changes.

---

## 📌 What is here

| File | Job |
|---|---|
| [shapes.py](shapes.py) | The building blocks: walls, desks, lamps, plants, the light and the materials |
| [rooms.py](rooms.py) | The 18 rooms, made of those blocks, plus the baking and the saving |
| [go.py](go.py) | Runs a script inside Blender and writes `go.log` |
| [go.ps1](go.ps1) | Starts Blender from PowerShell, waits, and shows the end of the log |

---

## ▶️ How to run it

You need Blender 5.3 from the Microsoft Store, and PowerShell on Windows. From this folder:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\go.ps1 rooms.py all 160
```

- `rooms.py` is the script. `all` makes every room; `office0,coffee` makes only those two.
- `160` is how many light samples Blender uses. More is smoother and slower. Leave it out for a quick test (64).
- Start no other Blender while it runs.
- `rooms.py` uses the graphics card whose name it looks for, and else the processor, which takes much longer than 90 seconds. Change the name for your own card (the line with `"9060" in d.name` in `setup()`). For a card that is not AMD, also change `"HIP"` in both places of `setup()` where it stands (`compute_device_type = "HIP"` and the line with the name).

**It takes about 90 seconds** for all rooms. One room takes 2 to 8 seconds, plus Blender's start.

The end of the log looks like `DONE in 93 s`. If it says `FAILED`, the lines above it tell you why.

### Why there is a log

The Store version of Blender starts only through `blender-launcher.exe`, and that shows no output at all. So `go.py` sends everything Blender prints into `go.log` next to it, and `go.ps1` waits for the line `DONE` or `FAILED` and shows the last lines. `go.log` and `__pycache__` are ignored by Git.

---

## 📦 What comes out

Everything goes into [`../app/static/look/`](../app/static/look/):

| File | What it is |
|---|---|
| `rooms.json` | One record per room: the shape (packed numbers) and where its lamps, windows and screens are |
| `<room>.webp` | How much light falls on each spot of the room |
| `office0-off.webp` ... | The same with the lamps off, for the four offices only |

The color is not in the light picture, so the page can paint a wall or a rug in any agent's color.

`rooms.py` keeps the records of rooms you did not ask for, so `rooms.py office1` changes only that room. Two runs of the same room give the same lamps and windows, but a slightly different order of the corners and a little noise in the light. That is normal.

Then run `node --test tests/` in `images/agent-office`. [look.test.mjs](../tests/look.test.mjs) checks that the files are complete and that the page can read them.

---

## 🛠️ Change a room

Each room is a small function in `rooms.py`. Distances are in metres: `x` goes right, `y` goes from the front (0) to the back wall (3), `z` goes up. A room is `W` wide.

A real example, from `office()`. This line puts a mug on the desk of every office, in a color that depends on the office (`kind` is 0 to 3):

```python
mug(1.5, 1.0, 0.66, ["#e2574c", "#3f6f8f", "#d9a13b", "#f3e6cf"][kind])
```

The numbers are `x`, `y` and the height of the desk. To move the mug, change them. To make the mug of the first office green, change `"#e2574c"` to `"#4f7f55"`. Then run the four offices again:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\go.ps1 rooms.py office0,office1,office2,office3 160
```

To **add a room**:

1. Write a function like `vacant()` in `rooms.py` and add it to the `ROOMS` dictionary.
2. Run it. A new `<room>.webp` and a new record in `rooms.json` appear.
3. Add its name to `NAMES` in `tests/look.test.mjs`.
4. The page has to know what the room is for: that part is in `app/static/space.js`, not here.

Commit the new pictures together with the script, so the two always match.
